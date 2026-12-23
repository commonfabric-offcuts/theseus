import assert from 'node:assert/strict';
import test from 'node:test';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { answerFeedback, waitingAnswered, topicWaitFeedback } from '../web/answer-feedback.mjs';
import { choiceUndo, confirmDone } from '../web/mark-done.mjs';

const authority = { authority_id: 'here', authority_epoch: 1 };
const row = { actor_id: 'user', ask_id: 'ask', revision: 2, options: ['North', 'South'], can_choose: true };
const result = { topic_id: 'trail', message_id: 'ask', choice: { ordinal: 0, option: 'North', reply_id: 'reply' },
  archived: { root_id: 'root', aside_revision: 4, through: 42, before: { below: false, order_key: 1.625 } } };
const saved = request => ({ instance_id: 'fixture', status: 'committed', recorded: true, operation_id: request.operation_id,
  kind: 'message.choose', result });
const turn = () => new Promise(setImmediate);

function setup() {
  const doc = { defaultView: { setTimeout: () => assert.fail('no saved hold') }, querySelectorAll: () => [] };
  const group = { ownerDocument: doc, contains: () => false };
  const commands = [], reads = [], events = [];
  const env = { active: true, pin: authority };
  const api = {
    command(request) {
      events.push('send');
      return new Promise((resolve, reject) => commands.push({ request, resolve, reject }));
    },
    async view(name, args) {
      reads.push([name, args]);
      return env.receipt;
    },
  };
  const choices = new AskChoices({ api, instanceId: 'fixture', authority: () => env.pin, current: () => env.active,
    prepareArchive: () => { events.push('prepare'); return () => events.push('archived'); } });
  const complete = () => events.push('settled');
  complete.leave = () => events.push('close');
  const press = (note = null) => choices.choose({ ...row, closes: 0 }, 0,
    () => events.push('draw'), group, complete, null, note);
  return { env, doc, choices, press, commands, reads, events };
}

test('1692 dispatch and Reader close precede any read, even with no loaded Done position', async () => {
  const { env, doc, press, commands, reads, events } = setup();
  const work = press();
  assert.deepEqual(events, ['send', 'prepare', 'draw', 'close']);
  assert.deepEqual(reads, []);
  const first = commands[0];
  assert.deepEqual(first.request.expected, { message_revision: 2, authority });
  assert.deepEqual(first.request.args, { ordinal: 0 });
  assert.equal(waitingAnswered(doc, row), true);
  env.active = false;
  env.receipt = saved(first.request);
  first.reject(Error('lost response'));
  await work;
  assert.deepEqual(reads, [['operation', { operation_id: first.request.operation_id }]]);
  assert.deepEqual(events.slice(4), ['archived']);
  assert.equal(answerFeedback(doc, 'ask', 'user', 2).phase, 'saved');
});

test('1692 unknown counts as waiting, then Retry after closing keeps the original command', async () => {
  const { doc, env, choices, press, commands, reads } = setup();
  const work = press();
  const topic = { asks: [{ actor_id: 'user', message_id: 'ask' }], wait_counts_at: 2,
    wait_counts: { questions: 1, to_accept: 0 }, waiting_roots: [{ answers: { asks: [['ask', 2]] } }] };
  const count = () => topicWaitFeedback(doc, topic, 'user', () => 2, () => ({})).wait_counts.questions;
  assert.equal(count(), 0);
  env.active = false;
  commands[0].reject(Error('lost response'));
  await work;
  assert.equal(reads[0][0], 'operation');
  assert.equal(count(), 1);
  assert.equal(choices.state(row).notice, "Couldn't save your answer.");
  const again = choices.state(row).again;
  const retry = again();
  again();
  assert.equal(commands.length, 2);
  assert.equal(commands[1].request, commands[0].request);
  commands[1].resolve(saved(commands[0].request));
  await retry;
  assert.equal(count(), 0);
});

test('1692 busy retries exactly and a retired authority cannot retry or clear a note', async () => {
  const { env, doc, choices, press, commands, events } = setup();
  const work = press({ args: { note: 'Bring rope.' }, committed: assert.fail, refused: () => events.push('refused') });
  assert.ok(!events.includes('close'));
  const { request, resolve } = commands[0];
  resolve({ ...saved(request), status: 'retryable', recorded: false, result: null, error: { code: 'DATABASE_BUSY' } });
  await work;
  assert.ok(events.includes('refused'));
  assert.equal(waitingAnswered(doc, row), false);
  const retry = choices.state(row).again();
  assert.equal(commands[1].request, request);
  env.pin = { ...authority, authority_epoch: 2 };
  commands[1].resolve(saved(request));
  await retry;
  assert.equal(choices.state(row), undefined);
  assert.equal(waitingAnswered(doc, row), false);
  assert.equal(commands.length, 2);
});

for (const timing of ['before', 'after']) test('1692 Undo ' + timing + ' receipt keeps the exact numeric key through conflict', async () => {
  let press;
  const archive = { remember: action => (press = action) };
  const current = () => true, calls = [];
  const toast = choiceUndo(null, current, archive, false);
  const api = {
    async command(command) {
      calls.push(command);
      if (calls.length === 1) return { status: 'rejected', error: { code: 'REVISION_CONFLICT' } };
      return { status: 'committed', result: { through: null, aside_revision: 6 } };
    },
    async view(name) {
      assert.equal(name, 'stack_positions');
      return { instance_id: 'fixture', topic_id: 'trail', items: [{ message_id: 'root', stack_position: {
        root_id: 'root', below: true, aside_revision: 5, aside_done: { ask_id: 'ask', reply_id: 'reply' },
      } }] };
    },
  };
  if (timing === 'before') press();
  assert.equal(calls.length, 0);
  confirmDone({ api, instanceId: 'fixture', current, authority, row, toast, refresh() {} }, result);
  if (timing === 'after') press();
  press();
  await turn();
  assert.deepEqual(calls.map(call => call.expected), [4, 5].map(aside_revision => ({ authority, aside_revision })));
  for (const call of calls) {
    assert.equal(call.kind, 'stack.aside');
    assert.deepEqual(call.target, { message_id: 'root' });
    assert.deepEqual(call.args, { through: null, key: 1.625 });
  }
});

test('1692 a legacy receipt or a previously archived dossier cannot offer Undo', () => {
  for (const before of [undefined, { below: true, order_key: 3 }, { below: false, order_key: '3' }]) {
    let cancelled = false;
    confirmDone({ toast: { cancel() { cancelled = true; }, confirm: assert.fail } },
      { ...result, archived: { ...result.archived, before } });
    assert.equal(cancelled, true);
  }
});

test('1692 a server authority change drops Retry even before the page learns its new pin', async () => {
  const { doc, choices, press, commands } = setup();
  const work = press();
  const { request, resolve } = commands[0];
  resolve({ ...saved(request), status: 'rejected', error: { code: 'AUTHORITY_CHANGED' }, result: null });
  await work;
  assert.equal(waitingAnswered(doc, row), false);
  assert.equal(choices.state(row), undefined);
  assert.equal(commands.length, 1);
});
