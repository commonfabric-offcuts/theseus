import test from 'node:test';
import assert from 'node:assert/strict';
import { AskChoices } from '../web/ask-choice-controls.mjs';

const row = { ask_id: 'ask', actor_id: 'reader', revision: 4, can_choose: true, options: ['Tuesday', 'Friday'] };
const receipt = request => ({ instance_id: 'fixture', operation_id: request.operation_id, kind: request.kind, status: 'committed', recorded: true, result: {
  message_id: row.ask_id, choice: { ordinal: request.args.ordinal, option: row.options[request.args.ordinal], reply_id: 'answer' }
} });
function setup(command, view, authority = () => ({ authority_id: 'fixture-authority', authority_epoch: 2 })) {
  return new AskChoices({
    instanceId: 'fixture', api: { command, view }, authority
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

for (const learned of ['answer', 'another-answer']) {
  test('a choice completing after a refresh reports only its own accepted answer: ' + learned, async () => {
    let finish, saved, answered;
    const choices = setup(request => new Promise(resolve => {
      saved = receipt(request);
      finish = () => resolve(saved);
    }));
    const pending = choices.choose(row, 1, () => {}, null, result => { answered = result; });
    choices.learn({ ...row, answer: { reply_id: learned } });
    finish();
    await pending;
    assert.equal(answered, learned === 'answer' ? saved : undefined);
    assert.equal(choices.state(row), undefined);
  });
}

test('a saved choice completes only when its matching answer is drawn', async () => {
  let answered = 0;
  const choices = setup(async request => receipt(request));
  await choices.choose(row, 1, () => {}, null, () => { answered++; });
  assert.equal(answered, 0);
  choices.learn({ ...row, answer: { reply_id: 'answer' } });
  assert.equal(answered, 0);
  await Promise.resolve();
  assert.equal(answered, 1);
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

const editedAsk = { ...row, can_choose: false, can_reply_after_edit: true };
const unknown = request => ({ instance_id: request.instance_id, operation_id: request.operation_id,
  status: 'unknown', recorded: false });

for (const [outcome, result, reply] of [
  ['absent', unknown, undefined],
  ['rejected', request => ({ ...receipt(request), status: 'rejected', result: null,
    error: { code: 'REVISION_CONFLICT' } }), undefined],
  ['saved', receipt, 'answer'],
]) test('checking an edited Ask reads the exact ' + outcome + ' choice without resending', async () => {
  const writes = [], reads = [];
  const choices = setup(async request => { writes.push(request); throw Error('Connection lost'); },
    async (...args) => { reads.push(args); return result(writes[0]); });
  const change = () => {};
  await choices.choose(row, 1, change);
  await choices.checkEditedChoice(row, change);
  assert.equal(reads.length, 0);
  await choices.checkEditedChoice(editedAsk, change);
  assert.deepEqual(reads, [['operation', { operation_id: writes[0].operation_id }, { readClass: 'foreground' }]]);
  assert.equal(writes.length, 1);
  assert.equal(choices.state(row)?.request, undefined);
  assert.equal(choices.state(row)?.reply, reply);
});

test('an edited Ask keeps the exact choice blocked if confirmation fails or the runtime changes', async () => {
  let epoch = 2, request;
  const results = [
    () => { throw Error('Connection lost'); },
    () => ({ ...unknown(request), operation_id: 'another-operation' }),
    () => ({ ...receipt(request), result: null }),
    () => { epoch = 3; return unknown(request); },
    () => unknown(request),
  ];
  const choices = setup(async command => { request = command; throw Error('Connection lost'); },
    async () => results.shift()(), () => ({ authority_id: 'fixture-authority', authority_epoch: epoch }));
  const change = () => {};
  await choices.choose(row, 1, change);
  for (let index = 0; index < 4; index++) {
    await choices.checkEditedChoice(editedAsk, change);
    assert.equal(choices.state(row).request, request);
    assert.equal(choices.state(row).checkFailed, true);
  }
  await choices.checkEditedChoice(editedAsk, change);
  assert.equal(results.length, 1);
  epoch = 2;
  await choices.checkEditedChoice(editedAsk, change);
  assert.equal(choices.state(row), undefined);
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

const staleRow = { ...row, can_close_stale: true, stale_generation: 0 };
const staleReceipt = request => ({ ...receipt(request), result: {
  message_id: row.ask_id, choice: { reply_id: 'stale-reply', kind: 'stale', ordinal: null },
} });

test('a late stale close receipt cannot disable choices on the next waiting generation', async () => {
  let finish;
  const choices = setup(request => new Promise(resolve => { finish = () => resolve(staleReceipt(request)); }));
  const change = () => {};
  const closing = choices.changeStale(staleRow, {}, change);
  assert.equal(choices.staleState(staleRow).busy, true);
  const reopened = { ...staleRow, stale_generation: 1 };
  choices.learn(reopened);
  finish();
  await closing;
  assert.equal(choices.staleState(reopened), null);
  assert.equal(choices.staleState(staleRow), null);
});

test('an unconfirmed stale close keeps and retries its original operation', async () => {
  const calls = [], choices = setup(async request => {
    calls.push(request);
    if (calls.length === 1) throw Error('Connection lost after sending');
    return staleReceipt(request);
  });
  const change = () => {};
  const group = {};
  await choices.changeStale(staleRow, group, change);
  assert.match(choices.staleState(staleRow).notice, /unconfirmed/);
  await choices.choose(staleRow, 0, change, group);
  assert.equal(calls.length, 1);
  await choices.changeStale(staleRow, group, change);
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(calls[0].args, { generation: 0 });
  assert.equal(calls[0].expected.message_revision, row.revision);
});
