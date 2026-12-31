import assert from 'node:assert/strict';
import test from 'node:test';
import { keyAction, readerMessageKey } from '../web/pane-keys.mjs';
import { paneCommand } from './src/keys.mjs';

const topic = { matches: selector => selector.startsWith('#outline '), dataset: { topicId: 'oak' },
  href: '/clew/?topic=oak' };
const message = { matches: selector => selector.startsWith('#messages '), parentElement: { dataset: { threadId: 'acorns' } } };
const other = { matches: () => false };
const command = key => keyAction({ key, metaKey: true, shiftKey: key !== 'Enter' });

test('Shift-Command-Right opens outcomes or finishes exactly the focused thread', () => {
  const seen = [];
  const handlers = { openAll: row => seen.push(row), foldAll: () => seen.push('fold'), finishThread: id => seen.push(id) };
  const right = command('ArrowRight'), left = command('ArrowLeft');
  paneCommand(right, topic, {}, handlers)();
  paneCommand(left, topic, {}, handlers)();
  paneCommand(right, message, {}, handlers)();
  assert.equal(paneCommand(left, message, {}, handlers), undefined);
  assert.equal(paneCommand(right, { ...message, parentElement: { dataset: {} } }, {}, handlers), undefined);
  assert.equal(paneCommand(right, other, {}, handlers), undefined);
  assert.equal(paneCommand(right, topic, {}), undefined);
  assert.equal(paneCommand(right, message, {}), undefined);
  assert.deepEqual(seen, [topic, 'fold', 'acorns']);
});

test('Command-Return writes once at the chosen topic and uses guarded navigation for another', () => {
  const seen = [], button = { click: () => seen.push('current') };
  const page = { dataset: { topic: 'oak' }, querySelector: selector => selector === '#new-thread' && button };
  const handlers = { navigate: (...args) => seen.push(args) };
  const write = command('Enter');
  paneCommand(write, topic, page, handlers)();
  page.dataset.topic = 'elm';
  paneCommand(write, topic, page, handlers)();
  button.disabled = true;
  assert.equal(paneCommand(write, topic, page, handlers), undefined);
  assert.equal(paneCommand(write, message, page, handlers), undefined);
  assert.deepEqual(seen, ['current', [topic.href, { write: true }]]);
});

test('the shared map leaves Command-Return to menus and writing, including composition', () => {
  const event = { key: 'Enter', metaKey: true };
  const menu = { ...event, target: { closest: selector => selector.includes('[role="menu"]') } };
  assert.equal(keyAction(menu), null);
  assert.equal(readerMessageKey(menu, { menu: true }), 'reply');
  const editor = { ...event, target: { closest: selector => selector.includes('textarea') } };
  assert.equal(keyAction(editor), null);
  assert.equal(readerMessageKey(editor, { menu: true }), null);
  assert.equal(keyAction({ ...event, isComposing: true }), null);
  assert.equal(keyAction({ ...event, defaultPrevented: true }), null);
});
