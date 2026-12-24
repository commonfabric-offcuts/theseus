import assert from 'node:assert/strict';
import test from 'node:test';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { answerFeedback, learnReopenedWait, waitingAnswered, watchAnswerFeedback } from '../web/answer-feedback.mjs';

const row = { ask_id: 'ask', actor_id: 'reader', revision: 3, can_close_no_response: true };
function fixture() {
  let pin = { authority_id: 'home', authority_epoch: 4 };
  const requests = [], events = [], listener = { dataset: {} };
  const doc = { defaultView: { setTimeout: () => assert.fail('no hold') }, querySelectorAll: () => [listener] };
  const api = { command(request) {
    events.push('send');
    return new Promise((resolve, reject) => requests.push({ request, resolve, reject }));
  } };
  const owner = new AskChoices({ api, instanceId: 'fixture', authority: () => pin, refresh: () => events.push('refresh') });
  const feedback = () => answerFeedback(doc, 'ask', 'reader', 3);
  watchAnswerFeedback(listener, () => events.push(waitingAnswered(doc, row) ? 'cleared' : 'visible'));
  events.length = 0;
  const press = (item = row) => owner.closeNoResponse(doc, item);
  return { requests, events, doc, press, feedback, move: () => { pin = { ...pin, authority_epoch: 5 }; } };
}

test('No reply needed sends first, clears all copies, restores on failure and retries the original request', async () => {
  const { requests, events, doc, press, feedback } = fixture();
  const pending = press();
  assert.deepEqual(events, ['send', 'cleared']);
  await press();
  assert.equal(requests.length, 1);
  const { request, reject } = requests[0];
  assert.equal(request.kind, 'message.no_response');
  assert.deepEqual(request.expected, { message_revision: 3, authority: { authority_id: 'home', authority_epoch: 4 } });
  assert.deepEqual(request.args, {});
  reject(Error('offline'));
  await pending;
  assert.equal(waitingAnswered(doc, row), false);
  assert.equal(feedback().retry, request);
  const retry = press();
  assert.equal(requests[1].request, request);
  requests[1].resolve({ ...request, status: 'committed', recorded: true, result: { message_id: 'ask', reply_id: 'quiet' } });
  await retry;
  assert.equal(waitingAnswered(doc, row), true);
  assert.equal(feedback().replyId, 'quiet');
  assert.equal(events.at(-1), 'refresh');
});

test('No reply needed ignores unrelated receipts and never retries across authority pins', async () => {
  const { requests, doc, press, move } = fixture();
  await press({ ...row, can_close_no_response: false });
  assert.equal(requests.length, 0);
  const pending = press();
  requests[0].resolve({ ...requests[0].request, status: 'committed', recorded: true,
    result: { message_id: 'other', reply_id: 'quiet' } });
  await pending;
  assert.equal(waitingAnswered(doc, row), false);
  move();
  await press();
  assert.equal(requests.length, 1);
});

test('only a confirmed retraction through this close can revive a wait in another tab', async () => {
  const { requests, doc, press } = fixture();
  const pending = press();
  const restarted = { ...row, no_response_retracted_through: 42 };
  learnReopenedWait(doc, restarted);
  assert.ok(waitingAnswered(doc, row));
  requests[0].resolve({ ...requests[0].request, status: 'committed', recorded: true,
    result: { message_id: 'ask', reply_id: 'quiet', reply_commit_seq: 42 } });
  await pending;
  for (const old of [row, { ...restarted, revision: 2 }, { ...restarted, no_response_retracted_through: 41 }]) {
    learnReopenedWait(doc, old);
    assert.ok(waitingAnswered(doc, row));
  }
  learnReopenedWait(doc, restarted);
  assert.equal(waitingAnswered(doc, row), false);
});

test('a recorded refusal restores the wait, explains the failure and retires the failed operation', async () => {
  const { requests, doc, press, feedback } = fixture();
  for (const [code, words] of [
    ['REVISION_CONFLICT', 'This question changed. Read it again before closing.'],
    ['QUESTION_NOT_WAITING', 'This question is no longer waiting.'],
    ['NOT_ASKED', 'Could not close this question. Check the latest request.'],
  ]) {
    const pending = press();
    const { request, resolve } = requests.at(-1);
    assert.notEqual(request.operation_id, requests.at(-2)?.request.operation_id);
    resolve({ ...request, status: 'rejected', recorded: true, error: { code } });
    await pending;
    assert.equal(waitingAnswered(doc, row), false);
    assert.equal(feedback().retry, undefined);
    assert.equal(feedback().words, words);
  }
});
