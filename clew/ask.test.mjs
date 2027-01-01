import test from 'node:test';
import assert from 'node:assert/strict';
import { askWords } from './src/ask.mjs';
import { teamAskWords } from './src/feed-ask.mjs';

test('the card omits the quoted passage and leading addresses while keeping the authored markup', () => {
  const question = '**Book the [hall](https://example.com/hall)?**';
  const description = '1. **Morning** with @tony\n2. Afternoon\n\nCheck with @reader.';
  assert.deepEqual(askWords('> First line\n> Second line\n\n@tony, ' + question + '\n\n' + description, 'Book the hall?', 'tony'),
    { question, description });
  assert.deepEqual(askWords(null, '@tony: ' + question, 'tony'), { question, description: '' });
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
  assert.deepEqual(words({ body: 'Only the facts remain.' }), { ...prompt, description: 'Only the facts remain.' });
  assert.deepEqual(words({}, 'elsewhere'), prompt);
  assert.deepEqual(words({}, 'garden', 'other'), { question: row.wait.text, description: '' });
  for (const change of [{ revision: 3 }, { id: 'other' }, { question: { ...question, state: 'answered' } },
    { withheld: true }, { whisper: true }, { preview: true }, { withdrawal: {} }, { removal: {} }])
    assert.deepEqual(words(change), prompt);
});

test('the stored question identifies the right paragraph even if shortened, marked or missing', () => {
  const place = 'The hall is free on both days.';
  const question = '**Which [day](https://example.com/day)\nshould I book?**';
  const body = place + '\n\n' + question + '\n\nOther facts.';
  for (const text of ['Which day should I book?', 'Which day should…', '…day should I book?'])
    assert.deepEqual(askWords(body, text, 'reader'), { question, description: place + '\n\nOther facts.' });
  assert.deepEqual(askWords(place, 'Book it?', 'reader'), { question: 'Book it?', description: place });
});

test('remove only a leading plain address to the reader and preserve a subject stripped by the CLI', () => {
  const question = '@worker is free. Start the build?';
  const body = '@reader, ' + question;
  assert.deepEqual(askWords(body, 'is free. Start the build?', 'reader'), { question, description: '' });
  assert.equal(askWords('', '@reader-two, start?', 'reader').question, '@reader-two, start?');
  assert.equal(askWords('', '**@reader** start?', 'reader').question, '**@reader** start?');
});

test('the stored link wins if an edit changes its destination, even when the label stays the same', () => {
  const question = 'Use [this room](https://example.com/first)?';
  const description = 'Use [this room](https://example.com/second)?';
  assert.deepEqual(askWords(description, question, 'reader'), { question, description });
});
