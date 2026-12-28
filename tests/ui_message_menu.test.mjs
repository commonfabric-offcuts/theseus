// A message's menu (docs/links.md, "A message's menu"), below the browser: what
// it lists, where it sits, how keys and presses move and close it, the words
// the ⋯ says after Copy Link, and the clipboard's answer. The native checks in
// tests/links_native.mjs press it in a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountToast } from '../web/toast-tray.mjs';
import { showDossierUndo } from '../web/dossier-undo-notice.mjs';
import { openMessageMenu, refreshOpenBringBackLabel, sayOn, copyText, copyLinkWithNotice } from '../web/message-menu.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { copyKey, selectAllKey } from '../web/writing-input.mjs';
import { Element, miniDocument } from './fixtures/mini_dom.mjs';

// A document whose elements have boxes and styles, listening on the way down
// as the menu does, with a window of a given size.
function page({ width = 1440, height = 900 } = {}) {
  const doc = miniDocument(), listeners = [];
  doc.addEventListener = (type, fn, capture) => { assert.equal(capture, true, 'heard on the way down'); listeners.push({ type, fn }); };
  doc.removeEventListener = (type, fn) => { const at = listeners.findIndex(l => l.type === type && l.fn === fn); if (at >= 0) listeners.splice(at, 1); };
  doc.fire = (type, event) => { for (const { fn } of listeners.filter(l => l.type === type)) fn(event); };
  doc.listening = () => listeners.length;
  doc.body = doc.byId('body');
  doc.querySelectorAll = selector => selector === 'dialog:modal' ? [] : doc.body.querySelectorAll(selector);
  const make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { style: {}, offsetWidth: 140, offsetHeight: 90 });
  Element.prototype.contains ??= function contains(node) { for (let at = node; at; at = at.parent) if (at === this) return true; return false; };
  Element.prototype.getBoundingClientRect ??= function box() { return this.box ?? { top: 0, left: 0, right: 0, bottom: 0 }; };
  const win = { innerWidth: width, innerHeight: height };
  const anchor = Object.assign(doc.createElement('button'), { box: { top: 100, bottom: 136, left: 900, right: 936 } });
  doc.body.append(anchor);
  return { doc, win, anchor };
}
const key = (root, name) => {
  const event = { key: name, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
  root.listeners.keydown(event); return event;
};
const tap = button => button.onclick({ stopPropagation() {} });
const labels = menu => menu.root.children.map(button => button.textContent);
const pointer = (type, target, extra = {}) => ({
  type, target, button: 0, pointerId: 5, detail: 1, ...extra,
  preventDefault() { this.defaultPrevented = true; },
  stopImmediatePropagation() { this.stopped = true; },
});

test('an off-page unsend relabels the open Bring back row after the press without replacing its action', async () => {
  const { doc, win, anchor } = page({ width: 390 }); win.matchMedia = () => ({ matches: true });
  let held = true, release, brings = 0;
  const over = new Promise(resolve => { release = resolve; });
  const press = { within: () => held, over: () => over };
  const views = new TopicViews({ instanceId: 'i', topicId: 't', archiveCountChanged: () => refreshOpenBringBackLabel(press) });
  const root = { id: 'root' };
  views.messages.set(root.id, root);
  const position = (count, acts) => ({ root_id: root.id, below: true, member_count: count, at: { messages: 4, acts } });
  views.learnPositions([{ message_id: root.id, stack_position: position(4, 1) }], null, null, views.windowKnowledge);
  const count = () => views.confirmedArchiveCount(root.stack_position);
  const open = () => {
    const total = count();
    return openMessageMenu({ anchor, sheet: true, label: 'This dossier', doc, win,
      items: [{ key: 'aside', glyph: 'back', label: `Bring back: ${total} messages`,
        bringBackCountCurrent: () => count() === total, act: () => { ++brings; } }],
    });
  };
  const menu = open(), button = doc.activeElement;
  assert.equal(button.getAttribute('aria-label'), 'Bring back: 4 messages');
  views.learnRemoval('older-off-page-reply', { kind: 'unsent' });
  assert.equal(button.getAttribute('aria-label'), 'Bring back: 4 messages', 'defer the relabel while the pointer owns the row');
  held = false;
  refreshOpenBringBackLabel(press);
  assert.equal(button.getAttribute('aria-label'), 'Bring back: 4 messages', 'pointerup paint precedes click');
  release();
  await over;
  assert.deepEqual([button.text, button.getAttribute('aria-label'), button.dataset.menuLabel], Array(3).fill('Bring back dossier'));
  assert.equal(doc.activeElement, button);
  assert.equal(menu.root.querySelector('[data-menu-key=aside]'), button);
  assert.equal(menu.root.isConnected, true);
  tap(button);
  assert.equal(brings, 1, 'the same row still performs its original action');
  views.learnPositions([{ message_id: root.id, stack_position: position(3, 2) }], null, null, views.windowKnowledge);
  const fresh = open();
  assert.equal(doc.activeElement.getAttribute('aria-label'), 'Bring back: 3 messages');
  fresh.close(true);
});


test('a dossier address focuses its requested menu item without running it, on desktop and phone', () => {
  for (const phone of [false, true]) {
    const { doc, win, anchor } = page(); win.matchMedia = () => ({ matches: phone });
    let changes = 0;
    const menu = openMessageMenu({ anchor, sheet: true, focusKey: 'move-up', items: [
      { key: 'copy', label: 'Copy Link', glyph: 'link', act() {} },
      { key: 'move-up', label: 'Move its stack up', glyph: 'up', act() { ++changes; } },
    ], doc, win });
    assert.ok(doc.activeElement === menu.root.children[1], 'requested choice owns the focus'); assert.equal(changes, 0);
    tap(doc.activeElement); assert.equal(changes, 1);
  }
});

test('1091 a message palette orders its marks, takes focus, and one act closes it with focus restored', () => {
  const { doc, win, anchor } = page(), done = [];
  const menu = openMessageMenu({ anchor, items: [{ label: 'Copy Link', glyph: 'link', act: () => done.push('copy') }, { label: 'Mark unread', glyph: 'unread', act: () => done.push('mark') }], label: 'This message', doc, win });
  const choices=menu.root.querySelectorAll('button');
  assert.deepEqual(choices.map(b=>b.getAttribute('aria-label')),['Mark unread','Copy link']);
  assert.deepEqual([menu.root.getAttribute('role'), menu.root.getAttribute('aria-label'), choices.map(b => b.getAttribute('role'))], ['menu', 'This message', ['menuitemcheckbox', 'menuitem']]);
  assert.equal(menu.root.parent, doc.body, 'outside a dialog it belongs to the page');
  assert.equal(anchor.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, choices[0], 'a palette without ordinary rows starts on its first mark');
  tap(choices[0]);
  assert.deepEqual(done, ['mark'], 'that item, once');
  assert.deepEqual([menu.root.parent, anchor.getAttribute('aria-expanded'), doc.activeElement, doc.listening()], [null, 'false', anchor, 0], 'closed, the focus back, nothing left listening');
});

test('a live change that removes the notice menu anchor closes its popup and returns focus to the card', () => {
  const { doc, win, anchor } = page();
  const section = doc.createElement('section'), group = doc.createElement('div'), card = doc.createElement('article');
  section.dataset.noticeCard = '';
  Object.defineProperty(section, 'parentElement', { value: doc.body });
  group.className = 'notice-actions';
  card.dataset.id = 'notice';
  card.getClientRects = () => [{}];
  doc.body.append(section);
  section.append(card, group);
  group.append(anchor);
  let changed, disconnected = false;
  win.MutationObserver = class {
    constructor(callback) { changed = callback; }
    observe(list) { assert.equal(list, doc.body); }
    disconnect() { disconnected = true; }
  };
  const menu = openMessageMenu({ anchor, items: [{ label: 'Copy Link', glyph: 'link', act() {} }], doc, win });
  changed();
  assert.ok(menu.root.isConnected);
  group.remove();
  changed();
  assert.equal(menu.root.isConnected, false);
  assert.equal(anchor.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, card);
  assert.equal(doc.listening(), 0);
  assert.ok(disconnected);
});

test('Up and Down step through a menu and wrap, Home and End go to its ends, and Escape or Tab closes it and gives the focus back', () => {
  for (const closing of ['Escape', 'Tab']) {
    const { doc, win, anchor } = page();
    const menu = openMessageMenu({ anchor, items: ['A', 'B', 'C'].map(label => ({ label, glyph: 'link', act: () => assert.fail('no item is chosen') })), doc, win });
    const at = () => menu.root.children.indexOf(doc.activeElement);
    const steps = [];
    for (const name of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'Home', 'ArrowUp']) { assert.equal(key(menu.root, name).prevented, true, name); steps.push(at()); }
    assert.deepEqual(steps, [1, 2, 0, 2, 2, 0, 2]);
    assert.equal(key(menu.root, 'x').prevented, false, 'any other key is the page\'s');
    const escape = pointer('keydown', anchor, { key: 'Escape' });
    if (closing === 'Escape') {
      doc.fire('keydown', escape);
      assert.equal(escape.defaultPrevented, true);
    } else assert.equal(key(menu.root, closing).prevented, true);
    assert.deepEqual([menu.root.parent, doc.activeElement], [null, anchor], closing + ' closes it and gives the focus back');
  }
});

test('a press outside closes a menu and leaves the focus where it lands; the same ⋯ pressed again closes it; another opening closes the first', () => {
  const { doc, win, anchor } = page(), outside = doc.createElement('p'), items = [{ label: 'Copy Link', glyph: 'link', act() {} }];
  doc.body.append(outside);
  let menu = openMessageMenu({ anchor, items, doc, win });
  doc.fire('pointerdown', { target: menu.root.children[0] });
  doc.fire('pointerdown', { target: anchor });
  assert.equal(menu.root.parent, doc.body, 'a press on the menu, or on the ⋯ that opened it, is not outside');
  const press = pointer('pointerdown', outside);
  doc.fire('pointerdown', press);
  assert.equal(press.defaultPrevented, true, 'the dismissal owns the press');
  assert.equal(press.stopped, true);
  assert.equal(menu.root.parent, null);
  doc.fire('blur', { target: menu.root.children[0] });
  const dismissal = pointer('click', outside);
  doc.fire('click', dismissal);
  assert.equal(dismissal.defaultPrevented, true, 'the matching click cannot reach the page');
  doc.fire('click', pointer('click', outside));
  assert.equal(doc.listening(), 0);
  assert.notEqual(doc.activeElement, anchor, 'the focus is not pulled back from where the press went');
  menu = openMessageMenu({ anchor, items, doc, win });
  assert.equal(openMessageMenu({ anchor, items, doc, win }), null, 'the ⋯ again closes it');
  assert.deepEqual([menu.root.parent, doc.activeElement], [null, anchor]);
  const first = openMessageMenu({ anchor, items, doc, win });
  const card = Object.assign(doc.createElement('button'), { box: { top: 300, bottom: 400, left: 200, right: 1000 } });
  doc.body.append(card);
  const second = openMessageMenu({ anchor: card, at: { x: 500, y: 350 }, items, doc, win });
  assert.deepEqual([first.root.parent, second.root.parent], [null, doc.body], 'one menu is open at a time');
  // A right-click on the card again opens it where the pointer now is.
  const third = openMessageMenu({ anchor: card, at: { x: 520, y: 360 }, items, doc, win });
  assert.deepEqual([second.root.parent, third.root.style.left, third.root.style.top], [null, '520px', '360px']);
  assert.equal(openMessageMenu({ anchor, items: [], doc, win }), null, 'nothing to offer opens nothing');
  assert.equal(third.root.parent, null);
});

test('a canceled dismissing press and a keyboard click do not swallow the next activation', () => {
  const { doc, win, anchor } = page(), outside = doc.createElement('button');
  doc.body.append(outside);
  const items = [{ label: 'Copy Link', glyph: 'link', act() {} }];
  openMessageMenu({ anchor, items, doc, win });
  doc.fire('pointerdown', pointer('pointerdown', outside));
  const keyboard = pointer('click', outside, { detail: 0, pointerId: -1 });
  doc.fire('click', keyboard);
  assert.equal(keyboard.defaultPrevented, undefined);
  doc.fire('pointercancel', pointer('pointercancel', outside));
  const afterCancel = pointer('click', outside);
  doc.fire('click', afterCancel);
  assert.equal(afterCancel.defaultPrevented, undefined);
  assert.equal(doc.listening(), 0);

  openMessageMenu({ anchor, items, doc, win });
  doc.fire('pointerdown', pointer('pointerdown', outside));
  doc.fire('pointerdown', pointer('pointerdown', outside, { pointerId: 9 }));
  const nextClick = pointer('click', outside, { pointerId: 9 });
  doc.fire('click', nextClick);
  assert.equal(nextClick.defaultPrevented, undefined);
});

test('a secondary dismissal owns WebKit’s trailing primary click', () => {
  const { doc, win, anchor } = page(), outside = doc.createElement('a');
  doc.body.append(outside);
  openMessageMenu({ anchor, items: [{ label: 'Copy Link', glyph: 'link', act() {} }], doc, win });
  const secondary = { button: 2 };
  doc.fire('pointerdown', pointer('pointerdown', outside, secondary));
  const context = pointer('contextmenu', outside, secondary);
  doc.fire('contextmenu', context);
  assert.equal(context.defaultPrevented, true);
  doc.fire('auxclick', pointer('auxclick', outside, secondary));
  const trailing = pointer('click', outside);
  doc.fire('click', trailing);
  assert.equal(trailing.defaultPrevented, true);
  doc.fire('click', pointer('click', outside));
  assert.equal(doc.listening(), 0);
});

test('a menu sits under its ⋯ with their right edges lined up, above it when there is no room below, at the pointer for a right-click, and always inside the window', () => {
  const place = (box, options = {}, size = {}) => {
    const { doc, win, anchor } = page(size); anchor.box = box;
    const { root } = openMessageMenu({ anchor, items: [{ label: 'Copy Link', glyph: 'link', act() {} }], doc, win, ...options });
    return [root.style.position, root.style.left, root.style.top];
  };
  assert.deepEqual(place({ top: 100, bottom: 136, left: 900, right: 936 }), ['fixed', '796px', '140px'], 'under it: 936 - 140 wide, 4 below');
  assert.deepEqual(place({ top: 800, bottom: 836, left: 900, right: 936 }), ['fixed', '796px', '706px'], 'above it: 800 - 4 - 90 high');
  assert.deepEqual(place({ top: 10, bottom: 46, left: 900, right: 936 }, {}, { height: 120 }), ['fixed', '796px', '50px'], 'no room above either: under it');
  assert.deepEqual(place({ top: 100, bottom: 136, left: 4, right: 40 }), ['fixed', '8px', '140px'], 'never past the left edge');
  assert.deepEqual(place({ top: 300, bottom: 400, left: 0, right: 1440 }, { at: { x: 1400, y: 320 } }), ['fixed', '1292px', '320px'], 'at the pointer, kept inside the right edge');
  assert.deepEqual(place({ top: 300, bottom: 400, left: 0, right: 390 }, { at: { x: 30, y: 820 } }, { width: 390, height: 844 }), ['fixed', '30px', '730px'], 'at the pointer near the bottom: above it');
});

test('inside the Reader a menu belongs to the Reader\'s dialog, so it shows above the page', () => {
  const { doc, win, anchor } = page(), dialog = doc.createElement('dialog');
  dialog.attributes.open = ''; doc.body.append(dialog); dialog.append(anchor);
  const { root } = openMessageMenu({ anchor, items: [{ label: 'Wide layout', glyph: 'layout', act() {} }], doc, win });
  assert.equal(root.parent, dialog);
});

test('the ⋯ says what was just done until the next press has landed or a key is pressed anywhere, then shows ⋯ again', () => {
  const { doc, anchor } = page();
  anchor.textContent = '⋯';
  sayOn(anchor, 'Link copied', doc);
  assert.deepEqual([anchor.textContent, anchor.classList.contains('said')], ['Link copied', true]);
  sayOn(anchor, 'Link copied', doc);
  doc.fire('keydown', {});
  assert.deepEqual([anchor.textContent, anchor.classList.contains('said'), doc.listening()], ['⋯', false, 0], 'said twice, still ⋯ after one key');
  sayOn(anchor, 'Link copied', doc);
  doc.fire('pointerdown', { target: anchor });
  assert.equal(anchor.textContent, 'Link copied', 'a press that has only started keeps the words, so it lands on the button they size');
  doc.fire('click', { target: anchor });
  assert.deepEqual([anchor.textContent, doc.listening()], ['⋯', 0], 'the press landed: ⋯ again');
});

test('the copy key is ⌘C on a Mac and Ctrl-C elsewhere, with no other modifier, as Select All is ⌘A and Ctrl-A', () => {
  const key = (more, code = 'KeyC') => ({ key: code === 'KeyC' ? 'c' : 'a', code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...more });
  assert.equal(copyKey(key({ metaKey: true }), true), true, '⌘C on a Mac');
  assert.equal(copyKey(key({ ctrlKey: true }), false), true, 'Ctrl-C elsewhere');
  assert.equal(copyKey(key({ ctrlKey: true }), true), false, 'Ctrl-C on a Mac is not copy');
  assert.equal(copyKey(key({ metaKey: true }), false), false, 'the Windows key with C elsewhere is not copy');
  for (const extra of ['shiftKey', 'altKey']) assert.equal(copyKey(key({ metaKey: true, [extra]: true }), true), false, `with ${extra} it is another key (⇧⌘C is the Reader's)`);
  assert.equal(copyKey(key({ metaKey: true }, 'KeyA'), true), false, '⌘A is not copy');
  assert.equal(copyKey({ key: 'с', code: 'KeyC', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, true), true, 'a layout with no Latin letters: the key in C\'s place');
  assert.equal(copyKey({ key: 'c', code: 'KeyI', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, true), true, 'a layout that puts C elsewhere: the key it names C');
  assert.equal(selectAllKey(key({ metaKey: true }, 'KeyA'), true), true, 'Select All is unchanged');
});

test('copying answers whether the words are on the clipboard', async () => {
  const written = [];
  assert.equal(await copyText('https://a.example/?topic=t&message=m', { clipboard: { writeText: async text => { written.push(text); } } }), true);
  assert.deepEqual(written, ['https://a.example/?topic=t&message=m']);
  assert.equal(await copyText('x', { clipboard: { writeText: async () => { throw Error('NotAllowedError'); } } }), false);
  assert.equal(await copyText('x', {}), false, 'no clipboard here');
});

test('a quiet link retry clears its refusal and preserves newer status', async () => {
  const line = { firstChild: null }, link = 'https://fixture.example/?workspace=w';
  const notice = textContent => { line.firstChild = textContent ? { nodeType: 3, textContent } : null; };
  const write = (copy, url = link) => copyLinkWithNotice(url, { line, notice, copy });
  await write(async () => false);
  const refused = line.firstChild;
  assert.ok(refused.textContent.endsWith(link));
  await write(async () => true, 'https://fixture.example/?workspace=other');
  assert.equal(line.firstChild, refused);
  await write(async () => true);
  assert.equal(line.firstChild, null);

  await write(async () => false);
  let succeed;
  const retry = write(() => new Promise(resolve => { succeed = resolve; }));
  notice('A different action failed.');
  succeed(true);
  await retry;
  assert.equal(line.firstChild.textContent, 'A different action failed.');

  let fail;
  const first = write(() => new Promise(resolve => { fail = resolve; }));
  await write(async () => true);
  fail(false);
  await first;
  assert.equal(line.firstChild.textContent, 'A different action failed.');
});

test('a pointer rail menu confirms the same buttons without moving focus or accepting a pending press', () => {
  const { anchor, doc, win } = page();
  const rail = doc.createElement('aside'), other = doc.createElement('main');
  const picked = [];
  const copy = { key: 'copy', label: 'Copy Link', glyph: 'link', act: () => picked.push('cached copy') };
  const archive = { key: 'archive', label: 'Archive', glyph: 'link', awaiting: true, act: () => picked.push('archive') };
  const options = { anchor, at: { x: 900, y: 100 }, items: [archive, copy], label: 'This topic',
    status: 'Checking…', scrollContainer: rail, doc, win };
  const menu = openMessageMenu(options);
  const [archiveButton, copyButton, foot] = menu.root.children;
  assert.equal(archiveButton.getAttribute('aria-disabled'), 'true');
  assert.equal(foot.textContent, 'Checking…');
  assert.equal(doc.activeElement, copyButton);
  tap(archiveButton);
  assert.deepEqual(picked, []);

  anchor.box = { ...anchor.box, top: 160 };
  doc.fire('scroll', { target: other });
  assert.equal(menu.root.parent, doc.body);

  menu.root.listeners.pointerdown({ target: archiveButton });
  menu.settle([archive, { ...copy, act: () => picked.push('confirmed copy') }]);
  assert.deepEqual(menu.root.children, [archiveButton, copyButton, foot]);
  assert.equal(doc.activeElement, copyButton);
  assert.equal(archiveButton.getAttribute('aria-disabled'), null);
  assert.equal(foot.textContent, '');
  archiveButton.onclick({ detail: 1, stopPropagation() {} });
  assert.deepEqual(picked, [], 'a press that began on a muted row does not activate it');
  tap(copyButton);
  assert.deepEqual(picked, ['confirmed copy']);
  menu.settle([archive], 'Late result');
  assert.equal(foot.textContent, '', 'a late read cannot update a closed menu');

  const next = openMessageMenu(options);
  const [nextArchive, , nextFoot] = next.root.children;
  next.settle([{ ...archive, label: 'Bring back' }, copy]);
  assert.equal(nextArchive.textContent, 'Archive');
  assert.equal(nextArchive.getAttribute('aria-disabled'), 'true');
  assert.equal(nextFoot.textContent, 'Topic changed. Reopen this menu.');
  doc.fire('scroll', { target: rail });
  assert.equal(next.root.parent, null);
});

test('keyboard activation begun on a muted action is suppressed through confirmation and release', () => {
  for (const activation of [' ', 'Enter']) {
    const { anchor, doc, win } = page();
    const picked = [];
    const archive = { key: 'archive', label: 'Archive', glyph: 'link', act: () => picked.push('archive') };
    const copy = { key: 'copy', label: 'Copy Link', glyph: 'link', act() {} };
    const menu = openMessageMenu({ anchor, items: [{ ...archive, awaiting: true }, copy],
      label: 'This topic', status: 'Checking…', doc, win });
    const archiveButton = menu.root.children[0];
    key(menu.root, 'Home');
    assert.equal(doc.activeElement, archiveButton);
    const sendKey = (type, repeat = false) => {
      const event = { key: activation, repeat, target: archiveButton, prevented: false,
        preventDefault() { this.prevented = true; }, stopPropagation() {} };
      menu.root.listeners[type](event);
      return event.prevented;
    };
    assert.equal(sendKey('keydown'), true);
    menu.settle([archive, copy]);
    assert.equal(doc.activeElement, archiveButton);
    assert.equal(sendKey('keydown', true), true);
    assert.equal(sendKey('keyup'), true);
    assert.equal(sendKey('keydown'), false);
    assert.equal(sendKey('keyup'), false);
    tap(archiveButton);
    assert.deepEqual(picked, ['archive']);
  }
});

const choices = [{ label: 'Copy link', glyph: 'link', act() {} }];

test('opening a menu clears shown and promoted Undo offers and releases the tray', async () => {
  for (const phone of [true, false]) {
    const { doc, win, anchor } = page();
    win.matchMedia = () => ({ matches: phone });
    const timers = new Set(), removed = [];
    const show = id => {
      const node = doc.createElement('div');
      mountToast(doc, node, { undo: true, duration: 5000, removed: () => removed.push(id),
        timers: { setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); } } });
      return node;
    };
    // Hover protects the first three slots, leaving the fourth Undo queued.
    for (let i = 0; i < 3; i++) show(i).listeners.pointerenter();
    show(3);
    assert.equal(doc.body.querySelector('.toast-tray').children.length, 3);
    assert.equal(openMessageMenu({ anchor, doc, win, items: [] }), null);
    assert.deepEqual(removed, []);
    const menu = openMessageMenu({ anchor, doc, win, items: choices, sheet: true });
    try {
      await Promise.resolve();
      assert.deepEqual(removed.sort(), [0, 1, 2, 3]);
      assert.equal(doc.body.querySelector('.toast-tray'), null);
      // An Unpinned receipt can arrive after the menu was opened.
      show(4);
      await Promise.resolve();
      assert.equal(removed.at(-1), 4);
      assert.equal(timers.size, 0);
      assert.equal(doc.activeElement, menu.root.children[0]);
    } finally { menu.close(false); }
  }
});

test('a menu retires ordinary Undo only in its layer and keeps errors, Retry and unrelated notices', async () => {
  const { doc, win, anchor } = page();
  const dialog = doc.createElement('dialog');
  dialog.setAttribute('open', '');
  doc.body.append(dialog);
  dialog.append(anchor);
  function add(host, options) {
    const node = doc.createElement('div');
    mountToast(doc, node, { host, ...options });
    return node;
  }
  const other = add(doc.body, { undo: true });
  const retry = add(dialog, { undo: true, persistent: true, tone: 'trouble' });
  const note = add(dialog, { tone: 'note' });
  const offer = add(dialog, { undo: true });
  const menu = openMessageMenu({ anchor, win, doc, items: choices });
  try {
    assert.equal(offer.isConnected, false);
    const later = add(doc.body, { undo: true });
    await Promise.resolve();
    for (const node of [retry, other, note, later]) assert.equal(node.isConnected, true);
  } finally { menu.close(false); }
});

test('an Undo pressed just before a menu opens retains its owner until the request completes', async () => {
  const { doc, win, anchor } = page();
  let finish, removed = 0, restored = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  const done = showDossierUndo(doc, 'Draft moved', async () => {
    assert.equal(removed, 0);
    await pending;
    restored++;
    done();
  }, undefined, 'Undo', { dismissOnUndo: false, removed: () => removed++ });
  const undo = doc.body.querySelector('.toast-tray').querySelector('button').onclick();
  const menu = openMessageMenu({ anchor, win, doc, items: choices });
  try {
    assert.equal(doc.body.querySelector('.toast-tray'), null);
    assert.equal(removed, 0);
  } finally {
    finish();
    await undo;
    menu.close(false);
  }
  assert.equal(restored, 1);
  assert.equal(removed, 1);
  assert.equal(doc.body.querySelector('.toast-tray'), null);
});

test('a menu cancels the display timer without losing the draft cleanup deadline', () => {
  const { doc, win, anchor } = page();
  let now = 0, forgotten = 0, removed = 0;
  const events = new Map();
  const node = doc.createElement('div');
  const toast = mountToast(doc, node, { undo: true, duration: 6000,
    expire: () => forgotten++, removed: () => removed++, now: () => now,
    timers: { setTimeout(fn, ms) { events.set(fn, ms); return fn; }, clearTimeout(fn) { events.delete(fn); } } });
  now += 2000;
  const menu = openMessageMenu({ anchor, doc, win, items: choices });
  try {
    toast.dismiss();
    assert.equal(removed, 1);
    assert.equal(forgotten, 0);
    assert.deepEqual([...events.values()], [4000]);
    [...events.keys()][0]();
    assert.equal(forgotten, 1);
  } finally { menu.close(false); }
});

test('a failed restore can still offer Retry after its pending view was retired', () => {
  const { doc, win, anchor } = page();
  const node = doc.createElement('div');
  const toast = mountToast(doc, node, { undo: true });
  toast.pause();
  const menu = openMessageMenu({ anchor, doc, win, items: choices });
  try {
    assert.equal(node.isConnected, false);
    node.dataset.tone = 'trouble';
    toast.resume();
    assert.equal(node.isConnected, true);
  } finally { toast.dismiss(); menu.close(false); }
});

test('menus inside non-modal readers share the page layer for shown and late Undo', async () => {
  const { doc, win, anchor } = page();
  doc.defaultView = { HTMLDialogElement: class {} };
  const reader = doc.createElement('dialog');
  reader.setAttribute('open', '');
  doc.body.append(reader);
  reader.append(anchor);
  const closest = reader.closest.bind(reader);
  reader.closest = selector => selector === 'dialog:modal' ? null : closest(selector);
  const offer = (host = doc.body) => {
    const node = doc.createElement('div');
    mountToast(doc, node, { host, undo: true });
    return node;
  };
  const pinned = offer(), local = offer(reader);
  const menu = openMessageMenu({ anchor, doc, win, items: choices });
  try {
    assert.equal(menu.root.parent, reader);
    assert.equal(pinned.isConnected, false);
    assert.equal(local.isConnected, false);
    const late = offer();
    await Promise.resolve();
    assert.equal(late.isConnected, false);
  } finally { menu.close(false); }
  assert.equal(offer().isConnected, true);
});

test('a closed Snooze dialog awaiting removal leaves Undo available unless another menu is open', async () => {
  for (const nested of [false, true]) {
    const { doc, win, anchor } = page();
    const dialog = doc.createElement('dialog');
    const list = nested ? doc.createElement('div') : dialog;
    list.className = 'message-menu-list';
    if (nested) dialog.append(list);
    dialog.setAttribute('open', '');
    doc.body.append(dialog);
    // close() drops [open] now. The close event removes the dialog later.
    dialog.removeAttribute('open');
    const offer = () => {
      const notice = doc.createElement('div');
      mountToast(doc, notice, { host: doc.body, undo: true });
      return notice;
    };
    const saved = offer();
    await Promise.resolve();
    assert.equal(saved.isConnected, true, 'a closing menu cannot retire a new offer');
    const menu = openMessageMenu({ anchor, doc, win, items: choices, sheet: true });
    try {
      assert.equal(saved.isConnected, false);
      const late = offer();
      await Promise.resolve();
      assert.equal(late.isConnected, false, 'scan past the closed dialog to the open menu');
    } finally { menu.close(false); }
  }
});

test('a menu heading keeps the full title for hover even when the words are clamped', () => {
  const heading = 'Bridge inspection '.padEnd(300, 'W');
  const menu = openMessageMenu({ ...page(), heading, label: 'This page',
    items: [{ label: 'Copy link', glyph: 'link', act() {} }] });
  const caption = menu.root.querySelector('.menu-heading');
  assert.equal(caption.textContent, heading);
  assert.equal(caption.title, heading);
  menu.close(true);
});
