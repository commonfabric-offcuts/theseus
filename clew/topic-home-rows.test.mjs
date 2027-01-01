import test from 'node:test';
import assert from 'node:assert/strict';
import { homeRows, homeSource } from './src/topic-home-rows.mjs';
import { handOf } from './src/thread-hands.mjs';

function row(id, reason, since, hands = 'yours') {
  return {
    id,
    hand: handOf({
      hands, reason, since, sign: reason === 'no_answer' ? 'no_answer_yet' : null,
      message_id: id + '-message', who: 'agent', agent_count: 1,
    }),
  };
}

test('topic home shows open Asks first, then unread answers, oldest first within each', () => {
  const threads = [
    row('old-answer', 'unread_answer', 1), row('new-ask', 'ask', 7),
    row('new-answer', 'unread_answer', 9), row('old-ask', 'ask', 6),
    row('read', null, 4, 'answered'), row('quiet', 'no_answer', 5),
  ];
  assert.deepEqual(homeRows(threads, new Map(), new Set()).map(value => value.id),
    ['old-ask', 'new-ask', 'old-answer', 'new-answer']);
  assert.deepEqual(homeRows(threads, new Map(), new Set(['old-ask-message'])).map(value => value.id),
    ['new-ask', 'old-answer', 'new-answer']);
});

test('a displayed answer remains during the visit even when marking it read changes the ownership source', () => {
  const threads = [row('seen', null, 4, 'answered'), row('other', null, 5, 'answered')];
  assert.equal(homeRows(threads, new Map(), new Set()).length, 0);
  const old = { ...row('seen', 'unread_answer', 3).hand, message: 'earlier' };
  assert.deepEqual(homeRows(threads, new Map([['seen', old]]), new Set()).map(value => value.hand.message), ['earlier']);
  const stillUnread = [row('seen', 'unread_answer', 2)];
  assert.deepEqual(homeRows(stillUnread, new Map([['seen', old]]), new Set()).map(value => value.hand.message), ['earlier']);
});

test('only a public source in the current thread can supply its Ask controls or answer', () => {
  const [ask, answer] = homeRows([row('ask', 'ask', 1), row('answer', 'unread_answer', 2)], new Map(), new Set());
  const source = { id: 'ask-message', topic_id: 'topic', stack_position: { root_id: 'ask' },
    author_id: 'agent', author_kind: 'agent', revision: 1, seq: 1, body: 'Words',
    question: { state: 'waiting', waiting_on: ['reader'], can_answer_by_reply: true } };
  assert(homeSource(source, ask, 'topic', 'reader'));
  for (const changed of [
    { whisper: true }, { withheld: true }, { removal: {} }, { withdrawal: {} },
    { stack_position: { root_id: 'other' } }, { topic_id: 'other' },
    { question: { ...source.question, waiting_on: ['another-reader'] } },
    { question: { ...source.question, state: 'answered' } },
  ]) assert(!homeSource({ ...source, ...changed }, ask, 'topic', 'reader'));
  const reply = { ...source, id: 'answer-message', stack_position: { root_id: 'answer' }, question: null };
  assert(homeSource(reply, answer, 'topic', 'reader'));
  assert(!homeSource({ ...reply, author_kind: 'human' }, answer, 'topic', 'reader'));
});
