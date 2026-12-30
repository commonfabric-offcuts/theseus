import assert from 'node:assert/strict';
import test from 'node:test';
import { AttemptError } from '../web/api.mjs';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { answerFeedback, answerRefusal, topicWaitFeedback, waitingAnswered } from '../web/answer-feedback.mjs';
import { visibleWaitTotal } from '../web/dossier-waits.mjs';
import { Reactions } from '../web/reactions.mjs';

const authority = () => ({ authority_id: 'bound', authority_epoch: 1 });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const receipt = (request, result) => ({
  instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
  status: 'committed', recorded: true, result,
});
const row = { ask_id: 'ask', actor_id: 'tony', revision: 1, options: ['Ship', 'Wait'], can_choose: true };
const ask = { id: 'ask', revision: 1, reactions: { version: 0, thumbs: [], answers: [], thumb_revision: 0, answer_revision: 0 } };

function fixture() {
  const doc = { defaultView: {}, querySelectorAll: () => [] };
  const group = { ownerDocument: doc, contains: () => false };
  const commands = [], reads = [], notices = [];
  const api = {
    command(request) { const gate = deferred(); commands.push({ request, ...gate }); return gate.promise; },
    view(name, args) { const gate = deferred(); reads.push({ name, args, ...gate }); return gate.promise; },
  };
  let pin = authority();
  const ports = { api, instanceId: 'fixture', authority: () => pin };
  const choices = new AskChoices(ports);
  const reactions = new Reactions({ ...ports, viewer: 'tony', doc, recorded: answer => notices.push(answer) });
  const state = () => answerFeedback(doc, row.ask_id, row.actor_id, row.revision);
  return { doc, group, choices, reactions, state, commands, reads, notices, setAuthority: next => { pin = next; } };
}

test('an option settles from its exact receipt even if the cover has not reread the answer', async () => {
  const f = fixture();
  const pending = f.choices.choose(row, 0, () => {}, f.group);
  assert.equal(f.state().selection, 0);
  assert.equal(f.state().phase, 'sending');
  assert.equal(waitingAnswered(f.doc, row), true);
  const first = f.commands[0];
  first.resolve(receipt(first.request, { message_id: 'ask', choice: { ordinal: 0, option: 'Ship', reply_id: 'reply' } }));
  await pending;
  assert.equal(f.state().phase, 'saved');
  assert.equal(f.state().replyId, 'reply');
  assert.equal(f.choices.state(row).notice, undefined);
  assert.deepEqual(f.reads, []);
});

test('a go-ahead settles before its background read finishes', async () => {
  const f = fixture();
  const pending = f.reactions.answer(ask, 'yes');
  assert.equal(f.state().selection, 'yes');
  assert.equal(waitingAnswered(f.doc, row), true);
  const first = f.commands[0];
  first.resolve(receipt(first.request, { message_id: 'ask', answer: 'yes', answer_revision: 1, reply_id: 'reply' }));
  const saved = await pending;
  assert.equal(saved.result.reply_id, 'reply');
  assert.equal(f.state().phase, 'saved');
  assert.equal(f.notices.length, 1);
  assert.equal(f.reads[0].name, 'reactions');
  f.reads[0].reject(Error('Fixture held this read'));
});

test('losing a go-ahead receipt keeps the selection and replays only the same operation', async () => {
  const f = fixture();
  const pending = f.reactions.answer(ask, 'yes');
  const first = f.commands[0];
  first.reject(new AttemptError('Fixture lost the connection'));
  assert.equal(await pending, null);
  assert.equal(f.state().phase, 'uncertain');
  assert.equal(waitingAnswered(f.doc, row), true);
  assert.equal(await f.reactions.answer(ask, 'no'), null);
  const retry = f.reactions.answer(ask, 'yes');
  const second = f.commands[1];
  assert.equal(second.request, first.request);
  second.resolve(receipt(second.request, { message_id: 'ask', answer: 'yes', answer_revision: 1, reply_id: 'reply' }));
  await retry;
  assert.equal(f.state().phase, 'saved');
  for (const read of f.reads) read.reject(Error('Fixture held this read'));
});

test('a matching read after a lost go-ahead receipt holds the saved feedback without publishing a receipt', async () => {
  const f = fixture(), resolved = [];
  let finishHold;
  f.doc.defaultView.setTimeout = (callback, delay) => {
    assert.equal(delay, 650);
    finishHold = callback;
    return 1;
  };
  f.doc.defaultView.clearTimeout = () => {};
  f.reactions.resolved = id => resolved.push(id);
  const pending = f.reactions.answer(ask, 'yes');
  f.commands[0].reject(new AttemptError('The response was lost after Core saved the answer'));
  assert.equal(await pending, null);
  assert.equal(f.state().phase, 'uncertain');
  f.reads[0].resolve({ instance_id: 'fixture', message_id: 'ask', go_ahead: true,
    reactions: { ...ask.reactions, version: 1, answer_revision: 1, answers: [{ actor_id: 'tony', answer: 'yes' }] } });
  await new Promise(setImmediate);
  assert.equal(f.state()?.phase, 'saved');
  assert.equal(f.state().showingSaved, true);
  assert.deepEqual(resolved, []);
  finishHold();
  await new Promise(setImmediate);
  assert.equal(f.state(), null);
  assert.equal(f.commands.length, 1);
  assert.deepEqual(f.notices, []);
  assert.deepEqual(resolved, ['ask']);
});

test('an exact refusal restores the wait and keeps the reason on the same revision', async () => {
  const f = fixture();
  const pending = f.reactions.answer(ask, 'no');
  const first = f.commands[0];
  first.resolve({ ...receipt(first.request, null), status: 'rejected',
    error: { code: 'QUESTION_CHANGED', message: 'Read the edited request before answering.' } });
  assert.equal(await pending, null);
  assert.equal(f.state().phase, 'refused');
  assert.equal(f.state().words, 'The question changed while you chose. Read it again, then choose.');
  assert.equal(waitingAnswered(f.doc, row), false);
  assert.equal(answerFeedback(f.doc, row.ask_id, row.actor_id, 2), null);
  f.reads[0].reject(Error('Fixture held this read'));
});

test('an option refusal applies only to the revision that was pressed', async () => {
  const f = fixture();
  const pending = f.choices.choose(row, 0, () => {}, f.group);
  const first = f.commands[0];
  first.resolve({ ...receipt(first.request, null), status: 'rejected',
    error: { code: 'CHOICE_REVISION_STALE', message: 'Review the edited Ask.' } });
  await pending;
  assert.equal(f.choices.state(row).refused, 0);
  f.choices.learn({ ...row, revision: 2, can_choose: false, can_reply_after_edit: true });
  assert.equal(f.choices.state(row).refused, undefined);
  assert.equal(f.choices.state(row).notice, 'This question changed. Read it again, then choose.');
});

test('authority recovery retires an uncertain option and the next press gets a new operation', async () => {
  const f = fixture();
  const pending = f.choices.choose(row, 0, () => {}, f.group);
  f.commands[0].reject(new AttemptError('Fixture lost the connection'));
  await Promise.resolve();
  f.reads[0].reject(new Error('operation unavailable'));
  await pending;
  assert.equal(waitingAnswered(f.doc, row), false);
  assert.equal(f.state().phase, 'uncertain');
  f.setAuthority({ authority_id: 'other', authority_epoch: 2 });
  await f.choices.choose(row, 0, () => {}, f.group);
  assert.equal(f.state(), null);
  assert.equal(f.commands.length, 1);
  const retried = f.choices.choose(row, 0, () => {}, f.group);
  const second = f.commands[1];
  assert.notEqual(second.request.operation_id, f.commands[0].request.operation_id);
  assert.equal(second.request.expected.authority.authority_id, 'other');
  second.resolve(receipt(second.request, { message_id: 'ask', choice: { ordinal: 0, option: 'Ship', reply_id: 'reply' } }));
  await retried;
});

test('a topic takes only the confirmed revision’s local wait out of its subtitle and count', async () => {
  const f = fixture();
  const sent = f.choices.choose(row, 0, () => {}, f.group);
  const first = f.commands[0];
  const chosen = { message_id: 'ask', actor_id: 'tony' };
  const otherAsk = { message_id: 'another-ask', actor_id: 'tony' };
  const otherPerson = { message_id: 'ask', actor_id: 'another-person' };
  const topic = { asks: [chosen, otherAsk, otherPerson], waiting_on: ['tony'] };
  assert.deepEqual(topicWaitFeedback(f.doc, topic, 'tony', () => 1).asks, [otherAsk, otherPerson]);
  assert.equal(topicWaitFeedback(f.doc, topic, 'tony', () => 2), topic);
  first.resolve({ ...receipt(first.request, null), status: 'rejected',
    error: { code: 'QUESTION_CHANGED', message: 'Review the edited Ask.' } });
  await sent;
  assert.equal(topicWaitFeedback(f.doc, topic, 'tony', () => 1), topic);
});

test('answering one question keeps its dossier counted while another answer or acceptance is due', async () => {
  const f = fixture();
  const sent = f.choices.choose(row, 0, () => {}, f.group);
  const first = f.commands[0];
  const current = { message_id: 'ask', actor_id: 'tony' };
  const other = { message_id: 'other', actor_id: 'tony' };
  const question = { asks: [current], wait_counts: { questions: 1, to_accept: 0 } };
  const cover = { owner: 'tony', payload: { message_id: 'preview' } };
  const ownDossier = () => ({ root: 'dossier', cover });
  const feedback = (topic, dossier = ownDossier) => topicWaitFeedback(f.doc, topic, 'tony', () => 1, dossier);

  assert.deepEqual(feedback({ ...question, asks: [current, other] }).wait_counts, question.wait_counts);
  assert.deepEqual(feedback(question).wait_counts, { questions: 0, to_accept: 1 });
  assert.deepEqual(feedback(question, () => ({ root: 'dossier', cover: null })).wait_counts,
    { questions: 0, to_accept: 0 });
  const answeredRoot = { root_id: 'dossier', cover_revision: 2 };
  const otherRoot = { root_id: 'other-dossier', cover_revision: 1 };
  const dismissals = new Map([[answeredRoot.root_id, answeredRoot.cover_revision]]);
  const withRoots = { ...question, wait_counts: { questions: 2, to_accept: 0 },
    waiting_roots: [answeredRoot, otherRoot] };
  const settled = feedback(withRoots, () => ({ root: 'dossier', cover: null }));
  assert.deepEqual(settled.waiting_roots, [otherRoot]);
  assert.equal(visibleWaitTotal(settled.wait_counts, settled.waiting_roots, dismissals), 1);
  assert.deepEqual(withRoots.waiting_roots, [answeredRoot, otherRoot]);
  const accepting = feedback(withRoots);
  assert.deepEqual(accepting.waiting_roots, [answeredRoot, otherRoot]);
  assert.equal(visibleWaitTotal(accepting.wait_counts, accepting.waiting_roots, dismissals), 1);
  const refreshed = feedback({ ...question, waiting_roots: [otherRoot] });
  assert.deepEqual(refreshed.wait_counts, question.wait_counts);
  const checking = { ...other, checking: true };
  const mixed = { ...question, asks: [current, checking] };
  const linkedCheck = () => ({ root: 'dossier', cover: { owner: 'tony', waiting: [{ ask_id: 'other' }] } });
  assert.deepEqual(feedback(mixed, linkedCheck).wait_counts, { questions: 0, to_accept: 0 });
  const countsElsewhere = { ...question, asks: [{ ...current, checking: true }, other] };
  assert.equal(feedback(countsElsewhere), countsElsewhere);
  first.resolve({ ...receipt(first.request, null), status: 'rejected',
    error: { code: 'QUESTION_CHANGED', message: 'Review the edited Ask.' } });
  await sent;
  assert.equal(feedback(question), question);
});

test('the answer refusal names the situation without displaying Core internals', () => {
  assert.deepEqual(answerRefusal({ code: 'REVISION_CONFLICT', current_versions: { message_revision: 2 } }),
    { words: 'The question changed while you chose. Read it again, then choose.', canRetry: false });
  assert.deepEqual(answerRefusal({ code: 'QUESTION_NOT_WAITING' }),
    { words: "This question isn't waiting anymore.", canRetry: false });
  assert.deepEqual(answerRefusal({ code: 'QUESTION_NOT_WAITING', message: 'Reopen the stale Ask before answering' }),
    { words: 'This question was closed as stale.', canRetry: false });
  assert.deepEqual(answerRefusal({ code: 'AUTHORITY_CHANGED' }),
    { words: "That didn't save. Try again.", canRetry: true });
  assert.deepEqual(answerRefusal({ code: 'OTHER', message: 'Internal fixture detail' }),
    { words: "That didn't save.", canRetry: false });
});

test('count reads reconcile a confirmed answer independently of the topic and choice reads', async () => {
  const f = fixture();
  const sent = f.choices.choose(row, 0, () => {}, f.group);
  const first = f.commands[0], choice = { ordinal: 0, option: 'Ship', reply_id: 'reply' };
  first.resolve(receipt(first.request, { message_id: 'ask', choice, reply_commit_seq: 12 }));
  await sent;
  f.choices.learn({ ...row, answer: choice });
  assert.equal(waitingAnswered(f.doc, row), false);

  const root = { root_id: 'dossier', cover_revision: 2, answers: { asks: [['ask', 1]], acceptance: false } };
  const topic = { asks: [], wait_counts: { questions: 1, to_accept: 0 },
    waiting_roots: [root], wait_counts_at: 11 };
  const feedback = current => topicWaitFeedback(f.doc, current, 'tony', () => 1, () => ({ root: 'dossier' }));
  assert.deepEqual(feedback(topic).wait_counts, { questions: 0, to_accept: 0 });
  assert.deepEqual(feedback(topic).waiting_roots, []);
  const manual = { root_id: 'manual', cover_revision: 1, answers: null };
  const stale = { ...topic, first_ask_id: 'ask', waiting_roots: [root, manual],
    wait_counts: { questions: 2, to_accept: 0 } };
  assert.equal(feedback(stale).first_ask_id, null, 'a manual wait cannot keep a locally answered Ask lit');
  const another = { root_id: 'other', cover_revision: 3, answers: { asks: [['other-ask', 1]] } };
  assert.equal(feedback({ ...stale, waiting_roots: [root, another] }).first_ask_id, 'other-ask',
    'target the remaining counted Ask even before its topic entry loads');
  const mixed = { ...stale, waiting_roots: [{ ...root, answers: null }, manual],
    asks: [{ actor_id: 'tony', message_id: 'ask' }, { actor_id: 'tony', message_id: 'other-ask' }] };
  assert.equal(feedback(mixed).first_ask_id, 'other-ask', 'a sibling Ask can share a manual wait');
  assert.equal(feedback({ ...mixed, first_ask_id: null }).first_ask_id, null);
  const bounded = { ...mixed, waiting_roots: undefined };
  assert.equal(feedback(bounded).first_ask_id, 'other-ask', 'large opening without counted roots');
  assert.equal(feedback({ ...bounded, asks: [mixed.asks[0]] }).first_ask_id, null);
  assert.equal(feedback({ ...bounded, first_ask_id: null }).first_ask_id, null);
  assert.equal(stale.first_ask_id, 'ask', 'keep the received snapshot intact');
  const replaced = { ...root, answers: { asks: [['replacement', 1]], acceptance: false } };
  const renewed = { ...topic, waiting_roots: [replaced], wait_counts_at: 12,
    asks: [{ message_id: 'ask', actor_id: 'tony' }] };
  assert.deepEqual(feedback(renewed).wait_counts, { questions: 1, to_accept: 0 });
  assert.deepEqual(feedback(renewed).waiting_roots, [replaced]);
  assert.deepEqual(feedback({ ...topic, wait_counts_at: 13 }).wait_counts, { questions: 1, to_accept: 0 });
});

test('a confirming read retires the local choice so a later wait can show', async () => {
  const f = fixture();
  const pending = f.choices.choose(row, 0, () => {}, f.group);
  const first = f.commands[0], choice = { kind: 'choice', ordinal: 0, option: 'Ship', reply_id: 'reply' };
  first.resolve(receipt(first.request, { message_id: 'ask', choice }));
  await pending;
  assert.equal(waitingAnswered(f.doc, row), true, 'the local confirmation stays while reads are outstanding');
  f.choices.learn({ ...row, answer: choice });
  assert.equal(waitingAnswered(f.doc, row), false, 'a later wait displays from the authoritative projection');
});

test('a read during the saved hold still completes the Reader answer exactly once', async () => {
  const f = fixture(), finished = [], committed = [];
  f.doc.defaultView.setTimeout = () => assert.fail('A choice must not install a saved hold');
  const pending = f.choices.choose(row, 0, () => {}, f.group,
    answer => finished.push(answer), answer => committed.push(answer));
  const first = f.commands[0], choice = { kind: 'choice', ordinal: 0, option: 'Ship', reply_id: 'reply' };
  const answer = receipt(first.request, { message_id: 'ask', choice });
  first.resolve(answer);
  await Promise.resolve();
  assert.equal(f.state().phase, 'saved');
  assert.equal(f.state().showingSaved, undefined);
  f.choices.learn({ ...row, answer: choice });
  f.choices.learn({ ...row, answer: choice });
  await pending;
  assert.deepEqual(finished, [answer]);
  assert.deepEqual(committed, [answer]);
  assert.equal(f.state(), null);
  f.choices.learn({ ...row, answer: choice });
  await Promise.resolve();
  assert.deepEqual(finished, [answer]);
});

test('a lost choice response cannot override a read that confirmed the same answer', async () => {
  const f = fixture(), phases = [];
  const pending = f.choices.choose(row, 0, () => phases.push(f.state()?.phase), f.group);
  const choice = { kind: 'choice', ordinal: 0, option: 'Ship', reply_id: 'reply' };
  f.choices.learn({ ...row, answer: choice });
  f.commands[0].reject(new AttemptError('The response was lost after Core committed'));
  await Promise.resolve();
  f.reads[0].reject(new Error('operation unavailable'));
  await pending;
  assert.ok(phases.includes('saved'), 'the confirming read produces the saved mark');
  assert.ok(!phases.includes('uncertain'));
  assert.equal(f.state(), null, 'the confirming read takes over after the hold');
});
