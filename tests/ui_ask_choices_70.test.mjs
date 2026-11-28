import test from 'node:test';
import assert from 'node:assert/strict';
import { AskChoices } from '../web/ask-choice-controls.mjs';

const row = { ask_id: 'ask', actor_id: 'reader', revision: 4, can_choose: true, options: ['Tuesday', 'Friday'] };
const receipt = request => ({ instance_id: 'fixture', status: 'committed', result: {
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
