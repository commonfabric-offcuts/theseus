import assert from 'node:assert/strict';
import test from 'node:test';
import { keyAction, readerMessageKey } from '../web/pane-keys.mjs';
import { mountKeys, paneCommand } from './src/keys.mjs';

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

test('folder arrows use the rendered parent, keep native activation and skip hidden children', () => {
  const doc = {
    getElementById: () => ({ addEventListener() {} }), querySelector: () => null,
    addEventListener(type, listener) { assert.equal(type, 'keydown'); this.press = listener; },
  };
  const row = (selector, dataset, expanded) => ({
    dataset, expanded, ownerDocument: doc, clicks: 0, closest: () => null,
    matches: selectors => selectors.split(', ').includes(selector),
    checkVisibility() { return !this.hidden; }, getClientRects: () => [1],
    focus() { doc.activeElement = this; }, scrollIntoView() {},
    getAttribute(name) { return name === 'aria-expanded' ? String(this.expanded) : null; },
    click() { this.expanded = !this.expanded; this.clicks++; },
  });
  const root = row('#outline a[data-topic-id]', { topicId: 'root' });
  const outer = row('#outline button[data-folder]', { folder: 'outer' }, false);
  const inner = row('#outline button[data-folder]', { folder: 'inner', parentFolder: 'outer' }, false);
  const alias = row('#outline a[data-topic-id]', { topicId: 'root', parentFolder: 'inner' });
  const more = row('#outline button[data-more]', { more: 'outer', parentFolder: 'outer' });
  const last = row('#more-topics', {});
  const rows = [root, outer, inner, alias, more, last];
  const page = { ownerDocument: doc, contains: node => rows.includes(node),
    querySelectorAll: selector => rows.filter(node => node.matches(selector)) };
  mountKeys(page, new AbortController().signal);
  function press(key, target, consumed = true, options = {}) {
    let prevented = false;
    doc.press({ key, ...options, target: doc.activeElement, preventDefault() { prevented = true; } });
    assert.equal(prevented, consumed, key);
    assert.equal(doc.activeElement, target, key);
  }
  root.focus();
  inner.hidden = alias.hidden = more.hidden = true;
  press('ArrowDown', outer);
  press('Enter', outer, false);
  press('Enter', outer, true, { repeat: true });
  press('Enter', outer, false, { repeat: true, isComposing: true });
  press('Enter', outer, false, { repeat: true, shiftKey: true });
  press(' ', outer, false);
  press('ArrowRight', outer);
  press('ArrowRight', outer);
  assert.equal(outer.clicks, 1);
  inner.hidden = more.hidden = false;
  press('ArrowRight', inner);
  press('ArrowRight', inner);
  press('ArrowRight', inner);
  alias.hidden = false;
  press('ArrowRight', alias);
  press('ArrowLeft', inner);
  press('ArrowLeft', inner);
  assert.equal(inner.clicks, 2);
  alias.hidden = true;
  press('ArrowLeft', outer);
  press('End', last);
  press('ArrowUp', more);
  press('Enter', more, true, { repeat: true });
  press('ArrowLeft', outer);
  press('ArrowLeft', outer);
  assert.equal(outer.clicks, 2);
  press('Home', root);
  press('Enter', root, true, { repeat: true });
  press('Enter', root, false);
  press('ArrowLeft', root);
});
