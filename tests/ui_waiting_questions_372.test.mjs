import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { firstActiveQuestionOf, TopicRail, questionOf } from '../web/topic-navigation.mjs';
import { presses, QuestionPresses, questionTarget } from '../web/waiting-questions.mjs';

test('item 372 topic painting never advances and same-page presses reach both questions then wrap', () => {
  const item = { id: 'synthetic-372-a', asks: [
    { actor_id: 'reader', message_id: 'm-checking', since_ms: 5, checking: true },
    { actor_id: 'reader', message_id: 'm-a2', since_ms: 20 },
    { actor_id: 'someone-else', message_id: 'm-private', since_ms: 0 },
    { actor_id: 'reader', message_id: 'm-a1', since_ms: 10 },
  ] };
  presses.last.delete('topic:' + item.id);
  const rail = { lists: [{ pages: { items: [item] } }], reader: 'reader' };
  for (let n = 0; n < 3; n++) assert.equal(questionOf(item, 'reader'), 'm-a1');
  assert.deepEqual([1, 2, 3].map(() => TopicRail.prototype.question.call(rail, item.id, true)), ['m-a1', 'm-a2', 'm-a1']);
  assert.equal(questionOf(item, 'reader'), 'm-a1');
  assert.equal(TopicRail.prototype.question.call(rail, item.id, true), 'm-a2');
  item.asks = item.asks.filter(q => q.message_id !== 'm-a2');
  assert.equal(TopicRail.prototype.question.call(rail, item.id, true), 'm-a1', 'removed last question wraps to the eligible sibling');
});

test('item 372 four count identities cycle once including second Conversation, wrap and remember per place', () => {
  const storage = new Map();
  const tab = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const asks = [
    { topic_id: 'c', message_id: 'c2', ms: 30 },
    { topic_id: 'a', message_id: 'a1', ms: 10 },
    { topic_id: 'c', message_id: 'c1', ms: 20 },
    { topic_id: 'b', message_id: 'b1', ms: 10 },
  ];
  const next = place => new QuestionPresses(() => tab).next(place, asks);
  assert.deepEqual(Array.from({ length: 5 }, () => questionTarget(next('outcome:372'))), [
    { kind: 'topic', id: 'a', message: 'a1' }, { kind: 'topic', id: 'b', message: 'b1' },
    { kind: 'topic', id: 'c', message: 'c1' }, { kind: 'topic', id: 'c', message: 'c2' },
    { kind: 'topic', id: 'a', message: 'a1' },
  ]);
  assert.equal(next('conversation:372').message_id, 'a1', 'a separate place starts independently');
  assert.equal(next('outcome:372').message_id, 'b1');
});

test('item 372 Conversation inspection retains another actor destination without advancing their questions', () => {
  const item={id:'synthetic-372-inspection',kind:'conversation',asks:[{actor_id:'other',message_id:'other-ask',since_ms:1}]};
  const rail={lists:[{pages:{items:[item]}}],reader:'observer'};
  assert.equal(questionOf(item,'observer'),'other-ask');
  assert.equal(TopicRail.prototype.question.call(rail,item.id,true),'other-ask');
  assert.equal(presses.last.has('topic:'+item.id),false);
  assert.equal(questionOf({...item,kind:'topic'},'observer'),null);
  const checked = { actor_id: 'observer', message_id: 'checked-ask', since_ms: 0, checking: true };
  const checking = { ...item, asks: [checked, ...item.asks] };
  assert.equal(questionOf(checking, 'observer'), 'other-ask');
  assert.equal(questionOf({ ...checking, wait_counts: { questions: 0, to_accept: 1 } }, 'observer'), null);
});

test('a stale waiting badge rereads the personal wait after its Ask moves into Checking', async () => {
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = app.slice(app.indexOf('async function landOnTopicWait('), app.indexOf('// The header New act'));
  const opened = [];
  const topic = { id: 'example', kind: 'topic', asks: [
    { actor_id: 'reader', message_id: 'checked', since_ms: 5, checking: true },
  ] };
  const attention = { waiting_by_author: {} };
  const context = vm.createContext({
    topic, bootstrap: { actor: 'reader', instance_id: 'fixture' },
    landingSerial: 0, listAccessEpoch: 1, reader: null, retired: false, topicUnavailable: false,
    authorityReviewPending: () => false, shell: {}, $() {}, showLine() {},
    stayedWhy(error) { throw error.cause ?? error; },
    firstActiveQuestionOf, topicQuestionOf: questionOf,
    views: { dossierPaging: { agentAttention: attention } },
    registry: { disposed: false, cleanup: { list: read => read({}) } },
    api: { view(name, args) {
      opened.push([name, args.topic_id]);
      return { waiting_by_author: { agent: { first: 'dossier', first_message_id: 'preview' } } };
    } },
    checkedView: value => value, validDossierCounts: value => value,
    landOnMessage(id) { opened.push(id); return true; },
    messageWindows: { restoreForLanding() {}, landCoverWait(root, source) {
      opened.push([root, source]);
      return { focus() {} };
    } },
    lightWaitingCard() {},
  });
  vm.runInContext(handler, context);
  for (const waits of [{ agent: { first_message_id: 'checked', first_is_question: true } }, {}]) {
    attention.waiting_by_author = waits;
    assert.equal(await context.landOnTopicWait('checked'), true);
    assert.deepEqual(opened.splice(0), [['topic_dossier_counts', topic.id], ['dossier', 'preview']]);
  }
  // An unnamed waiting destination resolves from the header again, even
  // after the outline skipped a snoozed question.
  topic.asks = [{ actor_id: 'reader', message_id: 'later', since_ms: 1, until_ms: Date.now() + 60000 }];
  topic.wait_counts = { questions: 0, to_accept: 1 };
  attention.waiting_by_author = { agent: { first: 'dossier', first_message_id: 'preview', first_is_question: false } };
  assert.equal(await context.landOnTopicWait(null), true);
  assert.deepEqual(opened.splice(0), [['dossier', 'preview']]);
  attention.waiting_by_author = { agent: { first_message_id: 'later', first_is_question: true } };
  assert.equal(await context.landOnTopicWait(null), true);
  assert.deepEqual(opened.splice(0), [['topic_dossier_counts', topic.id], ['dossier', 'preview']]);
  topic.asks.push({ actor_id: 'reader', message_id: 'active', since_ms: 2 });
  topic.wait_counts.questions = 1;
  assert.equal(await context.landOnTopicWait(null), true);
  assert.deepEqual(opened.splice(0), ['active']);
});

test('1291 resolving a stale personal wait never falls through to another actor’s Conversation Ask', async () => {
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = app.slice(app.indexOf('async function landOnTopicWait('), app.indexOf('// The header New act'));
  const opened = [], notices = [];
  const topic = { id: 'home', kind: 'conversation', waiting_on: ['reader'], asks: [
    { actor_id: 'agent', message_id: 'other' },
  ] };
  const context = vm.createContext({
    topic, bootstrap: { actor: 'reader', instance_id: 'fixture' },
    landingSerial: 0, listAccessEpoch: 1, reader: null, retired: false, topicUnavailable: false,
    authorityReviewPending: () => false, shell: {}, $() {}, showLine() {}, views: {},
    stayedWhy(error) { if (error.cause) throw error.cause; notices.push(error.message); },
    firstActiveQuestionOf, topicQuestionOf: questionOf,
    registry: { disposed: false, cleanup: { list: read => read({}) } },
    api: { view: () => ({ waiting_by_author: {} }) },
    checkedView: value => value, validDossierCounts: value => value,
    landOnMessage(id) { opened.push(id); return true; },
  });
  vm.runInContext(handler, context);
  assert.equal(await context.landOnTopicWait(null), false);
  assert.deepEqual(opened, []);
  assert.match(notices[0], /no longer available/);
  assert.equal(await context.landOnTopicWait('other', undefined, { fromHeader: true }), true);
  assert.deepEqual(opened.splice(0), ['other']);
  // A named inspection still works. A new rail press picks the current oldest personal Ask.
  assert.equal(await context.landOnTopicWait('other'), true);
  assert.deepEqual(opened.splice(0), ['other']);
  const mine = (message_id, since_ms) => ({ actor_id: 'reader', message_id, since_ms });
  topic.asks.push({ ...mine('held', 1), withheld: true }, { ...mine('checked', 2), checking: true },
    mine('later', 4), mine('first', 3));
  assert.equal(await context.landOnTopicWait(null), true);
  assert.deepEqual(opened, ['first']);
});
