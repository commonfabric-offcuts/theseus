import test from 'node:test';
import assert from 'node:assert/strict';
import { askWords } from './src/ask.mjs';
import { teamAskWords } from './src/feed-ask.mjs';

test('the card omits the quoted passage and leading addresses while keeping the authored markup', () => {
  const question = '**Book the [hall](https://example.com/hall)?**';
  const description = '1. **Morning** with @tony\n2. Afternoon\n\nCheck with @reader.';
  assert.deepEqual(askWords('> First line\n> Second line\n\n@tony, @reader ' + question + '\n\n' + description),
    { question, description });
  assert.deepEqual(askWords(null, '@tony: ' + question), { question, description: '' });
});

test('Team never borrows a different, stale, preview or unavailable message body', () => {
  const row = { topic_id: 'garden', message_id: 'm', wait: {
    ask_id: 'm', actor_id: 'reader', revision: 2, text: '@reader **Book?**',
  } };
  const question = { state: 'waiting', waiting_on: ['reader'], can_answer_by_reply: true };
  function words(change, topic = 'garden', reader = 'reader') {
    const item = { id: 'm', revision: 2, question, body: '@reader **Book?**\n\nAt the hall.', ...change };
    return teamAskWords(row, new Map([['m', item]]), topic, reader);
  }
  const prompt = { question: '**Book?**', description: '' };
  assert.deepEqual(words({}), { ...prompt, description: 'At the hall.' });
  assert.deepEqual(words({}, 'elsewhere'), prompt);
  assert.deepEqual(words({}, 'garden', 'other'), prompt);
  for (const change of [{ revision: 3 }, { id: 'other' }, { question: { ...question, state: 'answered' } },
    { withheld: true }, { whisper: true }, { preview: true }, { withdrawal: {} }, { removal: {} }])
    assert.deepEqual(words(change), prompt);
});
