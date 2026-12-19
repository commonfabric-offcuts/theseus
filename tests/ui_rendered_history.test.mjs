import test from 'node:test';
import assert from 'node:assert/strict';
import {RenderedHistory} from '../web/rendered-history.mjs';

const state = (body, start = body.length, end = start) => ({body, caret:{start, end}});

test('rendered typing groups Unicode words with trailing spaces and separates punctuation', () => {
  const history = new RenderedHistory();
  let body = '';
  for (const char of 'cafe\u0301 你好!') {
    history.record(state(body), state(body + char), 'insertText', char);
    body += char;
  }
  const states = [state(''), state('cafe\u0301 '), state('cafe\u0301 你好'), state(body)];
  for (const step of states.slice(0, -1).reverse()) assert.deepEqual(history.undo(), step);
  assert.equal(history.undo(), undefined);
  for (const step of states.slice(1)) assert.deepEqual(history.redo(), step);
  assert.equal(history.redo(), undefined);
});

test('a selection and an explicit navigation boundary split adjacent typing', () => {
  const history = new RenderedHistory();
  history.record(state('b', 0), state('ab', 1), 'insertText', 'a');
  history.record(state('ab', 1, 2), state('ac'), 'insertText', 'c');
  history.breakTyping();
  history.record(state('ac'), state('acd'), 'insertText', 'd');
  assert.deepEqual(history.undo(), state('ac'));
  assert.deepEqual(history.undo(), state('ab', 1, 2));
  assert.deepEqual(history.undo(), state('b', 0));
  assert.deepEqual(history.redo(), state('ab', 1));
});

test('an expanded browser target cannot merge a correction into the preceding word', () => {
  const history = new RenderedHistory();
  history.record(state(''), state('cat'), 'insertText', 'cat');
  history.record(state('cat'), state('cut'), 'insertText', 'cut');
  assert.deepEqual(history.undo(), state('cat'));
  assert.deepEqual(history.undo(), state(''));
});

test('each command is atomic between typed words, even for a single inserted letter', () => {
  for (const type of ['insertFromPaste', 'insertFromComposition', 'insertFromDictation',
    'insertReplacementText', 'insertParagraph', 'formatBold', 'table', 'deleteContentBackward', undefined]) {
    const history = new RenderedHistory();
    history.record(state(''), state('a'), 'insertText', 'a');
    history.record(state('a'), state('ab'), type, 'b');
    history.record(state('ab'), state('abc'), 'insertText', 'c');
    assert.deepEqual(history.undo(), state('ab'), type);
    assert.deepEqual(history.undo(), state('a'), type);
    assert.deepEqual(history.redo(), state('ab'), type);
  }
});

test('no-op keeps redo, a new edit replaces it, and redoing ends a word', () => {
  const history = new RenderedHistory();
  history.record(state(''), state('a'), 'insertText', 'a');
  history.undo();
  history.record(state(''), state(''));
  assert.deepEqual(history.redo(), state('a'));
  history.record(state('a'), state('ab'), 'insertText', 'b');
  assert.deepEqual(history.undo(), state('a'));
  history.record(state('a'), state('ac'), 'insertText', 'c');
  assert.equal(history.redo(), undefined);
  assert.deepEqual(history.undo(), state('a'));
  assert.deepEqual(history.undo(), state(''));
});

test('the field only retains its last 50 steps and drops both stacks on reset', () => {
  const history = new RenderedHistory();
  for (let i = 0; i < 55; i++) history.record(state(String(i)), state(String(i + 1)));
  for (let i = 54; i >= 5; i--) assert.deepEqual(history.undo(), state(String(i)));
  assert.equal(history.undo(), undefined);
  assert.deepEqual(history.redo(), state('6'));
  history.clear();
  assert.equal(history.undo(), undefined);
  assert.equal(history.redo(), undefined);
});
