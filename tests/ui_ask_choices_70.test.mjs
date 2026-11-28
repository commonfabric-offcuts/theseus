import test from 'node:test';
import assert from 'node:assert/strict';
import { AskChoices } from '../web/ask-choice-controls.mjs';

const row = { ask_id: 'ask', actor_id: 'reader', revision: 4, can_choose: true, options: ['Tuesday', 'Friday'] };
const receipt = request => ({ instance_id: 'fixture', operation_id: request.operation_id, kind: request.kind, status: 'committed', recorded: true, result: {
  message_id: row.ask_id, choice: { ordinal: request.args.ordinal, option: row.options[request.args.ordinal], reply_id: 'answer' }
} });
function setup(command) {
  return new AskChoices({
    instanceId: 'fixture', api: { command }, authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 })
  });
}

test('an uncertain choice retries the exact command and blocks a competing ordinal', async () => {
  const calls = [];
  const choices = setup(async request => {
    calls.push(request);
    if (calls.length === 1) throw Error('Connection lost after sending');
    return receipt(request);
  });
  const change = () => {};
  await choices.choose(row, 1, change);
  assert.match(choices.state(row).notice, /unconfirmed/);
  await choices.choose(row, 0, change);
  assert.equal(calls.length, 1);
  await choices.choose(row, 1, change);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(calls[0].expected.message_revision, 4);
  assert.equal(choices.state(row).reply, 'answer');
  choices.learn({ ...row, answer: { reply_id: 'answer' } });
  assert.equal(choices.state(row), undefined);
});

test('a refreshed canonical answer clears pending and a late unconfirmed result cannot restore it', async () => {
  let finish;
  const choices = setup(() => new Promise(resolve => { finish = resolve; }));
  const pending = choices.choose(row, 0, () => {});
  assert.equal(choices.state(row).busy, true);
  choices.learn({ ...row, answer: { reply_id: 'other-tab-answer' } });
  finish(undefined);
  await pending;
  assert.equal(choices.state(row), undefined);
});

test('a newer open Ask enables fresh choices without accepting stale events', async () => {
  const sent = [], choices = setup(async request => {
    sent.push(request); throw Error('Connection lost');
  });
  await choices.choose(row, 1, () => {});
  const revised = { ...row, revision: 5 };
  choices.learn(revised);
  assert.equal(choices.state(revised), undefined);
  await choices.choose(revised, 0, () => {});
  choices.learn(row);
  assert.equal(choices.state(revised).request.expected.message_revision, 5);
  assert.notEqual(sent[0].operation_id, sent[1].operation_id);
});

test('a busy retry preserves the operation whose earlier answer was lost', async () => {
  const calls = [];
  const choices = setup(async request => {
    calls.push(request);
    if (calls.length === 1) throw Error('Connection lost after sending');
    if (calls.length === 2) return { instance_id: 'fixture', operation_id: request.operation_id, kind: request.kind,
      status: 'retryable', recorded: false, error: { code: 'DATABASE_BUSY' } };
    return receipt(request);
  });
  const change = () => {};
  await choices.choose(row, 1, change);
  await choices.choose(row, 1, change);
  await choices.choose(row, 0, change);
  assert.equal(calls.length, 2);
  await choices.choose(row, 1, change);
  assert.equal(calls.length, 3);
  for (const attempt of calls) assert.deepEqual(attempt, calls[0]);
});

for (const order of ['before', 'after']) test('an unsend observed ' + order + ' the receipt releases the same Ask revision', async () => {
  let finish, repaints = 0;
  const removed = new Set();
  const choices = new AskChoices({
    instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
    removed: id => removed.has(id), api: { command: request => new Promise(resolve => { finish = () => resolve(receipt(request)); }) }
  });
  const choose = choices.choose(row, 0, () => { repaints++; });
  const unsend = () => { removed.add('answer'); choices.removeReply('answer'); };
  if (order === 'before') unsend();
  finish();
  await choose;
  if (order === 'after') unsend();
  assert.equal(choices.state(row), undefined);
  assert.ok(repaints >= 2);
});
