// Routing and menu pass evidence only. This DOM model does not prove native gestures,
// CSS painting, focus modality or physical touch/keyboard hardware.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageMenu } from '../web/message-menu.mjs';
import { stackState } from '../web/reply-stacks.mjs';
import { DossierHeads } from '../web/stack-order.mjs';
import { Element } from './fixtures/mini_dom.mjs';
import { shell } from '../web/in-place-navigation.mjs';
import { panes } from '../web/panes.mjs';

function fixture({ useShell = false, distinctReply = false, messages } = {}) {
  const listeners = [];
  const doc = { activeElement: null, addEventListener(type, fn, capture = false) { listeners.push({ type, fn, capture }); }, getSelection: () => ({ isCollapsed: true }) };
  const noObserver = class { observe() {} disconnect() {} };
  class ResizeObserver {
    targets = new Set();
    constructor(notify) { this.notify = notify; }
    observe(target) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
  }
  doc.defaultView = { innerWidth: 1280, innerHeight: 900, MutationObserver: noObserver, ResizeObserver,
    addEventListener() {}, getComputedStyle: el => ({ display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible',
      outlineStyle: el.ring ? 'solid' : 'none', outlineWidth: el.ring ? '2px' : '0px', outlineColor: 'rgb(0, 0, 0)', boxShadow: 'none', ...el.css }) };
  function make(tag, cls = '', parent = null) {
    const el = new Element(tag, doc);
    Object.assign(el, { nodeType: 1, ownerDocument: doc, className: cls, style: {}, box: { left: 10, top: 50, right: 600, bottom: 150, width: 590, height: 100 } });
    Object.defineProperty(el, 'parentElement', { get() { return this.parent; } });
    el.contains = node => node === el || [...el.descendants()].includes(node);
    el.matches = selector => selector.split(',').some(raw => {
      let s = raw.trim();
      for (const match of s.matchAll(/:not\(([^)]+)\)/g)) if (el.matches(match[1])) return false;
      s = s.replace(/:not\([^)]+\)/g, '');
      if (s.includes(' ')) { const bits = s.split(/\s+/); return el.matches(bits.at(-1)) && Boolean(el.parentElement?.closest(bits.slice(0, -1).join(' '))); }
      if (s.includes(':focus-visible')) { if (!el.focusVisible) return false; s = s.replace(':focus-visible', ''); }
      const tagName = s.match(/^[a-z][a-z0-9]*/i)?.[0];
      if (tagName && el.tag !== tagName) return false;
      if ([...s.matchAll(/\.([\w-]+)/g)].some(m => !el.classList.contains(m[1]))) return false;
      if ([...s.matchAll(/#([\w-]+)/g)].some(m => el.id !== m[1])) return false;
      for (const m of s.matchAll(/\[([\w-]+)(?:=["']?([^\]"']*)["']?)?\]/g)) {
        const value = m[1].startsWith('data-') ? el.dataset[m[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] : el.getAttribute(m[1]);
        if (value == null || m[2] !== undefined && value !== m[2]) return false;
      }
      return true;
    });
    el.closest = selector => { for (let at = el; at; at = at.parentElement) if (at.matches(selector)) return at; return null; };
    el.querySelectorAll = selector => selector.split(',').flatMap(s => {
      s = s.trim();
      if (s.startsWith(':scope > ')) return el.children.filter(n => typeof n === 'object' && n.matches(s.slice(9)));
      return [...el.descendants()].filter(n => n.matches(s));
    });
    el.querySelector = selector => el.querySelectorAll(selector)[0] ?? null;
    el.getBoundingClientRect = () => el.box;
    el.getClientRects = () => el.checkVisibility() ? [el.box] : [];
    el.checkVisibility = () => !el.closest('[hidden]') && ![el, ...ancestors(el)].some(n => n.hidden || n.css?.visibility === 'hidden' || n.css?.opacity === '0');
    el.focus = () => { doc.activeElement = el; };
    parent?.append(el); return el;
  }
  function ancestors(el) { const all = []; for (let at = el.parentElement; at; at = at.parentElement) all.push(at); return all; }
  doc.createElement = tag => make(tag); doc.createElementNS = (_, tag) => make(tag);
  doc.body = make('body'); doc.body.root = true; doc.documentElement = doc.body;
  doc.querySelector = selector => doc.body.querySelector(selector);
  doc.getElementById = id => doc.body.querySelector('#' + id);
  const main = make('main', '', doc.body); main.id = 'main';
  const host = make('div', '', main); host.id = 'messages';
  const rail = make('aside', 'rail', doc.body); rail.id = 'rail';
  const link = make('a', '', rail); link.setAttribute('href', '?topic=B');
  const head = make('h1', '', main);
  const card = (id, parent = host) => { const el = make('article', 'message-card', parent); el.dataset.id = id; return el; };
  const a = card('A'), b = card('B');
  const section = make('section', 'reply-stack', host); section.dataset.stack = 'H'; section.dataset.headOpen = 'false';
  const toggle = make('button', 'stack-toggle', section);
  const h = card('H', section); h.classList.add('stack-head-card');
  const items = new Map(['A', 'B', 'H'].map(id => [id, { id }])), calls = [];
  const tools = make('div', 'stack-tools', section), dossierReply = make('button', '', tools);
  dossierReply.dataset.tool = 'reply'; dossierReply.click = () => calls.push(['reply', 'H', 'H']);
  const clickCapture = [], listen = host.addEventListener.bind(host);
  host.addEventListener = (type, fn, capture) => {
    if (type === 'click' && capture) clickCapture.push(fn);
    listen(type, fn, capture);
  };
  const menu = new MessageMenu({ host, messages: messages ?? (() => items), viewer: 'fixture', kind: 'human', doc, mac: true,
    reply: (id, card) => calls.push(['reply', id, card.dataset.id]), quote: (id, card, chosen) => calls.push(['quote', id, card.dataset.id, chosen]),
    ...(distinctReply ? { inlineReply: (id, card) => calls.push(['inlineReply', id, card.dataset.id]) } : {}),
    ...(useShell ? {} : { write: () => calls.push(['write', null]) }) });
  // Bar geometry/reaction rendering is outside this contract; keep real light,
  // capture listener, key(), entryOf(), passages ownership and reply routing.
  menu.paintBar = () => {}; menu.passages.chosen = () => null;
  let native = 0;
  function press(extra = {}) {
    const event = { key: 'Enter', target: doc.activeElement, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
    const handlers = listeners.filter(l => l.type === 'keydown');
    for (const l of handlers.filter(l => l.capture)) l.fn(event);
    if (!event.stopped) {
      for (const l of handlers.filter(l => !l.capture)) l.fn(event);
      if (!event.defaultPrevented && event.key === 'Enter' && doc.activeElement?.matches('a[href],button')) native++;
    }
    return event;
  }
  doc.activeElement = head;
  const move = target => {
    for (const l of listeners.filter(l => l.type === 'pointermove')) l.fn({ target, pointerType: 'mouse', screenX: ++move.x, screenY: 10, buttons: 0 });
  };
  move.x = 0;
  const focusIn = target => {
    doc.activeElement = target;
    for (const l of listeners.filter(l => l.type === 'focusin')) l.fn({ target });
  };
  function pointerDown(target, pointerType = 'mouse', pointerId = 1, isPrimary = true, point = {}) {
    for (const l of listeners.filter(l => l.type === 'pointerdown')) l.fn({ target, pointerType, pointerId, isPrimary, screenX: 10, screenY: 10, ...point });
  }
  function pointerCancel(pointerId) {
    for (const l of listeners.filter(l => l.type === 'pointercancel')) l.fn({ pointerId, pointerType: 'touch' });
  }
  function mouseDown(target) {
    let prevented = false;
    host.listeners.mousedown?.({ target, button: 0, preventDefault() { prevented = true; } });
    return prevented;
  }
  function captureClick(target, detail = 1, pointerId, pointerType, timeStamp = 0) {
    const event = { target, detail, pointerId, pointerType, timeStamp, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; this.immediate = true; } };
    for (const fn of clickCapture) { fn(event); if (event.immediate) break; }
    if (!event.stopped) target.onclick?.(event);
    return [event.defaultPrevented, event.stopped];
  }
  return { doc, focusIn, clickCapture, host, rail, link, head, a, b, h, toggle, section, dossierReply, menu, calls, press, pointerDown, pointerCancel, mouseDown, captureClick, make, move, native: () => native };
}

test('2117 the first touch activates Unstar on an unselected Chat bubble but still selects ordinary card space', () => {
  for (const side of ['own', 'peer']) {
    const { a, b, make, pointerDown, mouseDown, captureClick } = fixture();
    a.dataset.chatBubble = b.dataset.chatBubble = side;
    const feedback = make('div', 'starred-fold-feedback', a);
    const unstar = make('button', '', feedback);
    let actions = 0;
    unstar.onclick = () => actions++;
    pointerDown(unstar, 'mouse');
    assert.equal(mouseDown(unstar), false);
    pointerDown(unstar, 'touch');
    assert.equal(mouseDown(unstar), true, 'defer focus so the toolbar cannot move Unstar before release');
    assert.deepEqual(captureClick(unstar), [false, false]);
    assert.equal(actions, 1);
    pointerDown(b, 'touch');
    assert.deepEqual(captureClick(b), [true, true]);
  }
});

test('2107 a tap keeps its tools through the first move, then hover or a key refreshes even the same Chat bubble', () => {
  const { a, b, menu, pointerDown, move, press, doc } = fixture();
  a.dataset.chatBubble = 'peer';
  b.dataset.chatBubble = 'peer';
  const paints = [];
  menu.paintBar = () => paints.push([menu.lit.dataset.id, doc.documentElement.getAttribute('data-touch-card-tools') != null]);
  const tap = target => { pointerDown(target, 'touch'); menu.light(target); };
  tap(a);
  move(a);
  assert.deepEqual(paints.at(-1), ['A', true]);
  move(a);
  assert.deepEqual(paints.at(-1), ['A', false]);
  tap(a);
  move(b);
  assert.deepEqual(paints.at(-1), ['A', true]);
  move(b);
  assert.deepEqual(paints.at(-1), ['B', false]);
  tap(b);
  b.focus();
  paints.length = 0;
  press({ key: 'Tab' });
  assert.deepEqual(paints[0], ['B', false]);
  paints.length = 0;
  pointerDown(a, 'touch');
  assert.deepEqual(paints, [], 'do not grow the earlier bubble under a pending tap elsewhere');
});

for (const landing of ['title', 'author', 'metadata', 'section']) {
  test('1907 all capture listeners keep Chat selected for fold and reopen after a tap lands on ' + landing, () => {
    const { doc, section, h, make, menu, pointerDown, clickCapture, focusIn } = fixture();
    Object.assign(section.dataset, { view: 'chat', fold: 'open', headOpen: 'true' });
    const tab = make('span', 'stack-head', h);
    const title = make('span', 'stack-name', tab);
    const details = make('span', 'stack-head stack-tab-details', tab);
    const author = make('span', 'stack-who', details);
    const meta = make('span', 'stack-meta', details);
    const count = make('span', 'stack-count', meta);
    tab.focus = () => focusIn(tab);
    const tap = (down, target, first = false) => {
      pointerDown(down, 'touch');
      // WebKit focuses the card before delivering its (sometimes retargeted) click.
      if (first) focusIn(h);
      const event = { target, detail: 1, preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; } };
      // All listeners see the same event even when the first stops propagation.
      for (const capture of clickCapture) capture(event);
      return !event.stopped && !event.defaultPrevented && Boolean(target.closest('.stack-head'));
    };
    assert.equal(menu.lit, null);
    assert.equal(tap(landing === 'section' ? count : author, { title, author, metadata: count, section }[landing], true), false);
    assert.equal(menu.lit === h && h.classList.contains('lit'), true, 'first tap retains selection');
    assert.equal(tap(author, author), true, 'second tap reaches the fold handler');
    assert.equal(menu.before === h, true);
    assert.equal(doc.activeElement === tab, true, 'header keeps keyboard focus');
    section.dataset.fold = 'folded';
    assert.equal(tap(author, author), true, 'next tap reaches the reopen handler');
  });
}

test('1907 Chat touch selection leaves other header focus alone', () => {
  for (const [view, fold, pointer, detail] of [
    ['cards', 'open', 'touch', 1], ['chat', 'folded', 'touch', 1],
    ['chat', 'open', 'mouse', 1], ['chat', 'open', 'touch', 0],
  ]) {
    const { doc, section, h, make, menu, pointerDown, captureClick, focusIn } = fixture();
    Object.assign(section.dataset, { view, fold });
    const tab = make('span', 'stack-head', h);
    const author = make('span', 'stack-who', tab);
    tab.focus = () => focusIn(tab);
    focusIn(h);
    pointerDown(author, pointer);
    captureClick(author, detail);
    assert.equal(doc.activeElement === tab, true);
    assert.equal(menu.lit === null, true, [view, fold, pointer, detail].join(' '));
  }
});

test('1907 a phone press on a Chat author that lands on header metadata selects without folding', () => {
  const { doc, section, h, make, menu, pointerDown, pointerCancel, captureClick } = fixture();
  Object.assign(section.dataset, { view: 'chat', fold: 'open', headOpen: 'true' });
  const tab = make('span', 'stack-head', h);
  const author = make('span', 'stack-who', tab), meta = make('span', 'stack-meta', tab);
  const press = (down, target, type = 'touch', detail = 1, cancel = false) => {
    // Even a lit head would otherwise pass the click through to headClick.
    menu.light(h);
    pointerDown(down, type);
    if (cancel) pointerCancel(1);
    const [prevented, stopped] = captureClick(target, detail);
    assert.equal(prevented, stopped);
    return stopped;
  };
  assert.equal(press(author, meta), true);
  assert.equal(press(author, author), false);
  assert.equal(press(meta, meta), false);
  assert.equal(press(author, meta, 'mouse'), false);
  assert.equal(press(author, meta, 'touch', 0), false);
  assert.equal(press(author, meta, 'touch', 1, true), false);
  section.dataset.fold = 'folded';
  assert.equal(press(author, meta), false);
  Object.assign(section.dataset, { fold: 'open', view: 'cards' });
  h.focus();
  assert.equal(press(author, meta), true, 'Cards consumes the first tap to select only its tab');
  assert.equal(doc.activeElement === tab, true);
  assert.equal(menu.lit, null);
});

test('1972 opening reactions, deferred clipping and window repaint each read one fresh feed map', async () => {
  const heads = new DossierHeads({ topicId: 't' });
  heads.records.set('H', { state: 'available', item: { id: 'H', revision: 1 } });
  const loaded = new Map(['A', 'B'].map(id => [id, { id, revision: 1 }]));
  let copies = 0;
  const { menu, a, b, h, make, doc } = fixture({ messages: () => { ++copies; return heads.messages(loaded); } });
  const floating = make('article', 'message-card', doc.body);
  floating.dataset.id = 'B'; floating.dataset.floatingEntry = '';
  b.dataset.windowReference = 'reply';
  menu.cardEntries = () => [a, b, h, floating];
  const reactions = [], clips = [];
  const seen = (card, item) => [card === floating ? 'floating' : card.dataset.id, item.revision];
  menu.paintCardReactions = (card, item) => reactions.push(seen(card, item));
  menu.clipped = (card, item) => { clips.push(seen(card, item)); return false; };
  menu.paintCardTools = () => {};

  menu.paint(undefined, { openingFeed: true });
  assert.equal(copies, 1);
  assert.deepEqual(reactions, [['A', 1], ['H', 1], ['floating', 1]]);
  assert.deepEqual(clips, []);
  loaded.set('A', { id: 'A', revision: 2 });
  heads.removals = new Map([['H', { kind: 'unsent' }]]);
  await Promise.resolve(); // The fixture's onLayout uses the microtask fallback.
  assert.equal(copies, 2);
  assert.deepEqual(clips, [['A', 2], ['floating', 1]]);

  reactions.length = clips.length = 0;
  loaded.set('B', { id: 'B', revision: 3 });
  menu.paint();
  assert.equal(copies, 3);
  assert.deepEqual(reactions, [['A', 2], ['floating', 3]]);
  assert.deepEqual(clips, reactions);
  menu.paint([b]);
  assert.equal(copies, 3, 'a window reference alone needs no map');
  menu.refreshTools(floating);
  floating.remove();
  await Promise.resolve();
  assert.equal(copies, 3, 'a card detached before layout needs no map');
  loaded.set('A', { id: 'A', revision: 4 });
  menu.paintMessage('A', a);
  assert.deepEqual(reactions.at(-1), ['A', 4], 'a later single-card action reads the current item');
});

test('1611 a pointer press quiets the same focused dossier until the next navigation key', () => {
  for (const keys of [{ key: 'Tab' }, { key: 'ArrowRight', metaKey: true }, { key: 'ArrowDown' }]) {
    const { doc, host, toggle, pointerDown, press } = fixture();
    const pointer = () => host.getAttribute('data-dossier-pointer') !== null;
    doc.activeElement = toggle;
    toggle.focusVisible = true;
    assert.equal(pointer(), false);
    pointerDown(toggle);
    assert.equal(doc.activeElement, toggle);
    assert.equal(pointer(), true);
    press({ key: 'Meta', metaKey: true });
    press({ key: 'ArrowRight', isComposing: true });
    assert.equal(pointer(), true, 'a modifier or composition alone does not navigate');
    press({ ...keys, stopped: true }); // Only the capture listener controls the ring.
    assert.equal(pointer(), false, keys.key);
  }
});

test('1330 the message bar tracks page geometry only while a message is lit', () => {
  const { menu, doc, host, a, b } = fixture();
  const { sizes } = menu;
  assert.equal(sizes.targets.size, 0, 'a notice can grow above Agents before any message is lit');
  menu.light(a);
  assert.deepEqual(sizes.targets, new Set([doc.body, host, menu.buttons.more]));
  menu.light(b);
  host.hidden = true;
  sizes.notify();
  assert.equal(menu.lit, null, 'a hidden feed retires the light');
  assert.equal(sizes.targets.size, 0);
  host.hidden = false;
  menu.light(a);
  assert.equal(sizes.targets.has(doc.body), true, 'the bar follows the card again on return');
  menu.light(null);
  assert.equal(sizes.targets.size, 0);
});

test('784 no outline: rail hover and unringed hidden focus open current sheet without activation', () => {
  for (const focus of ['head', 'link', 'a']) {
    const f = fixture(); f.doc.activeElement = f[focus];
    const e = f.press();
    assert.deepEqual(f.calls, [['write', null]], focus);
    assert.equal(e.defaultPrevented, true); assert.equal(f.native(), 0);
  }
});

test('1331 a focused dossier title keeps the whole-dossier Return target through hover', () => {
  const f = fixture();
  const title = f.make('span', 'stack-head', f.h);
  title.focus();
  f.move(f.b);
  assert.equal(f.doc.activeElement, title);
  assert.equal(f.menu.lit, null);
  f.press();
  assert.deepEqual(f.calls, [['reply', 'H', 'H']]);
});

test('1331 a click on tab metadata selects the whole dossier and its Reply', () => {
  const f = fixture();
  const tab = f.make('span', 'stack-head', f.h);
  const details = f.make('span', 'stack-head stack-tab-details', tab);
  const count = f.make('span', 'stack-count', details);
  f.menu.claim(count);
  assert.equal(f.doc.activeElement === tab, true);
  f.press();
  assert.deepEqual(f.calls, [['reply', 'H', 'H']]);
});

function openTab(f) {
  Object.assign(f.section.dataset, { view: 'cards', fold: 'open' });
  const tab = f.make('span', 'stack-head', f.h);
  const state = stackState(f.host), levels = [];
  state.stacks = [{ id: 'H', head: { id: 'H' }, replies: [{ id: 'R' }] }];
  state.sections.set('H', f.section);
  state.on = { level: (stack, level) => levels.push([stack.id, level]) };
  return { tab, levels };
}

function phoneTools({ view = 'cards', shown = false, cancel = false } = {}) {
  const f = fixture(), { tab, levels } = openTab(f);
  f.section.dataset.view = view;
  const count = f.make('span', 'stack-count', tab);
  const tool = f.make('button', 'stack-tool', f.dossierReply.parentElement);
  tool.dataset.tool = 'update';
  const fired = [];
  tool.onclick = () => fired.push(tool.dataset.tool);
  f.section.css = { getPropertyValue: key => key === '--stack-tools-held' && !shown ? '0' : '1' };
  const press = (target, timeStamp, clientX = 229, type = 'touch') =>
    f.pointerDown(target, type, 7, true, { clientX, clientY: 446, timeStamp });
  press(count, 100);
  if (cancel) f.pointerCancel(7);
  else f.captureClick(view === 'chat' ? f.section : count, 1, 2, 'mouse', 150);
  f.section.css = { getPropertyValue: () => '1' };
  return { ...f, count, levels, tool, fired, press };
}

test('2081 an ignored tool tap leaves the selected Cards count available to fold', () => {
  const f = phoneTools();
  f.press(f.tool, 300);
  f.captureClick(f.tool, 1, 2, 'mouse', 310);
  assert.deepEqual(f.levels, []);
  f.press(f.count, 400, 138);
  f.captureClick(f.count, 1, 2, 'mouse', 420);
  assert.deepEqual(f.levels, [['H', 'folded']]);
  assert.deepEqual(f.fired, []);
});

for (const view of ['cards', 'chat']) {
  test(`2081 ${view} ignores a second touch under the count without extending the 500 ms window`, () => {
    const f = phoneTools({ view });
    f.press(f.tool, 300);
    assert.deepEqual(f.captureClick(f.tool, 1, 2, 'mouse', 310), [true, true]);
    f.tool.dataset.tool = 'archive';
    f.press(f.tool, 649, 246);
    assert.deepEqual(f.captureClick(f.tool, 1, 7, 'touch', 650), [true, true]);
    assert.deepEqual(f.fired, []);
    f.press(f.tool, 650, 246);
    f.captureClick(f.tool, 1, 7, 'touch', 660);
    assert.deepEqual(f.fired, ['archive']);
  });
}

test('2081 a real mouse, keyboard, distant tool, other dossier, visible row and cancelled reveal still work', () => {
  for (const mode of ['mouse', 'keyboard', 'far', 'other', 'shown', 'cancel']) {
    const f = phoneTools({ shown: mode === 'shown', cancel: mode === 'cancel' });
    if (mode === 'other') f.make('div', 'stack-tools', f.make('section', 'reply-stack', f.host)).append(f.tool);
    if (mode !== 'keyboard') f.press(f.tool, 170, mode === 'far' ? 320 : 229, mode === 'mouse' ? 'mouse' : 'touch');
    f.captureClick(f.tool, mode === 'keyboard' ? 0 : 1, 2, 'mouse', 180);
    assert.deepEqual(f.fired, ['update'], mode);
  }
});

test('2025 touches on two parts of the open tab select the dossier then fold it without lighting a card', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const details = f.make('span', 'stack-head stack-tab-details', tab);
  const who = f.make('span', 'stack-who', details), count = f.make('span', 'stack-count', details);
  const lit = [], light = f.menu.light.bind(f.menu);
  f.menu.light = entry => { if (entry) lit.push(entry.dataset.id); light(entry); };
  f.pointerDown(who, 'touch');
  assert.equal(f.mouseDown(who), true, 'the compatibility mouse press cannot focus the opening');
  assert.deepEqual(f.captureClick(who), [true, true], 'first touch stops before the card click');
  assert.equal(f.doc.activeElement === tab, true);
  f.pointerDown(count, 'touch');
  f.doc.body.focus(); // Focus can change between pointerdown and click.
  assert.deepEqual(f.captureClick(count), [true, true]);
  assert.deepEqual(levels, [['H', 'folded']]);
  assert.deepEqual(lit, [], 'neither touch lit the opening, even transiently');
});

test('2025 a WebKit compatibility click belongs to the touch even when the mouse ID differs', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const count = f.make('span', 'stack-count', tab), star = f.make('span', 'stack-act stack-star', tab);
  f.pointerDown(count, 'touch', 0);
  assert.deepEqual(f.captureClick(star, 1, 1, 'mouse'), [true, true]);
  assert.equal(f.doc.activeElement === tab, true);
  assert.deepEqual(levels, []);
  f.pointerDown(count, 'touch', 0);
  assert.deepEqual(f.captureClick(star, 1, 1, 'mouse'), [true, true]);
  assert.deepEqual(levels, [['H', 'folded']]);
  f.pointerDown(count, 'touch', 0);
  f.pointerDown(star, 'mouse', 1);
  assert.deepEqual(f.captureClick(star, 1, 1, 'mouse'), [false, false], 'a real mouse press owns the star');
  assert.equal(levels.length, 1);
});

test('2025 a different tab or a lit opening does not count as selecting this tab', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const count = f.make('span', 'stack-count', tab);
  const other = f.make('span', 'stack-head', f.a);
  other.focus(); f.pointerDown(count, 'touch');
  tab.focus(); // Native focus on the new tab cannot count as the previous selection.
  assert.deepEqual(f.captureClick(count), [true, true], 'another tab cannot arm this tab');
  f.h.focus(); f.menu.light(f.h);
  f.pointerDown(count, 'touch');
  assert.deepEqual(f.captureClick(count), [true, true], 'a selected message is not a selected tab');
  assert.equal(f.menu.lit, null);
  assert.deepEqual(levels, []);
  f.head.focus(); f.pointerDown(count);
  assert.equal(f.mouseDown(count), false, 'normal mouse focus is unchanged');
  assert.deepEqual(f.captureClick(count), [false, false], 'a mouse click acts immediately');
});

test('2025 a metadata touch redirected to a control on that tab folds once without activating the control', () => {
  for (const cls of ['stack-name', 'stack-act stack-star', 'stack-act stack-pen', 'stack-act stack-new-action']) {
    const f = fixture(), { tab, levels } = openTab(f);
    const control = f.make('span', cls, tab), count = f.make('span', 'stack-count', tab);
    f.pointerDown(count, 'touch');
    assert.equal(f.mouseDown(control), true, cls);
    assert.deepEqual(f.captureClick(control), [true, true], cls);
    assert.deepEqual(levels, [], cls);
    assert.equal(f.doc.activeElement === tab, true, cls);
    f.pointerDown(count, 'touch');
    assert.deepEqual(f.captureClick(control), [true, true], cls);
    assert.deepEqual(levels, [['H', 'folded']], cls);
    assert.equal(f.menu.lit, null, cls);
  }
});

test('2025 a second finger on the tab cannot take the first finger’s star click', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const star = f.make('button', 'stack-act stack-star', tab), count = f.make('span', 'stack-count', tab);
  tab.focus();
  f.pointerDown(star, 'touch', 7);
  f.pointerDown(count, 'touch', 8, false);
  f.pointerCancel(8);
  assert.equal(f.mouseDown(star), false);
  assert.deepEqual(f.captureClick(star, 1, 7), [false, false]);
  assert.deepEqual(levels, []);
});

test('2025 only the initiating finger can cancel or complete a tab tap', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const star = f.make('button', 'stack-act stack-star', tab), count = f.make('span', 'stack-count', tab);
  tab.focus();
  f.pointerDown(count, 'touch', 7);
  f.pointerCancel(7);
  assert.equal(f.mouseDown(star), false);
  assert.deepEqual(f.captureClick(star), [false, false], 'a cancelled press cannot intercept a compatibility click');
  f.pointerDown(count, 'touch', 9);
  f.pointerDown(star, 'touch', 10, false);
  f.pointerCancel(10);
  assert.deepEqual(f.captureClick(star, 0), [false, false], 'a keyboard click keeps its own action');
  assert.deepEqual(f.captureClick(star, 1, 11), [false, false], 'another pointer keeps its own click');
  assert.deepEqual(levels, []);
  assert.deepEqual(f.captureClick(star, 1, 9), [true, true], 'the primary tap still belongs to the tab');
  assert.deepEqual(levels, [['H', 'folded']]);
});

test('2025 a tab that folds during a metadata press still protects its star from the redirected click', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const star = f.make('button', 'stack-act stack-star', tab), count = f.make('span', 'stack-count', tab);
  let stars = 0;
  star.onclick = () => stars++;
  f.toggle.onclick = () => { f.section.dataset.fold = 'folded'; };
  tab.focus();
  f.pointerDown(count, 'touch', 7);
  f.toggle.focus();
  f.captureClick(f.toggle, 0);
  assert.equal(f.section.dataset.fold, 'folded');
  assert.deepEqual(f.captureClick(star, 1, 7), [true, true]);
  assert.equal(stars, 0);
  assert.deepEqual(levels, [], 'no second fold or reopen');
  assert.equal(f.doc.activeElement === f.toggle, true);
  f.pointerDown(star, 'touch', 8);
  f.captureClick(star, 1, 8);
  assert.equal(stars, 1, 'a direct press still activates the star');
});

test('2025 switching to Chat during a selected tab press cannot fold Chat or activate a nearby star', () => {
  const f = fixture(), { tab, levels } = openTab(f);
  const count = f.make('span', 'stack-count', tab), star = f.make('button', 'stack-star', tab);
  star.onclick = () => assert.fail('redirected click activated the star');
  tab.focus();
  f.pointerDown(count, 'touch');
  f.section.dataset.view = 'chat';
  assert.deepEqual(f.captureClick(star), [true, true]);
  assert.deepEqual(levels, []);
});

test('2025 tapping a separate control or the opening message keeps its own action', () => {
  const f = fixture();
  f.section.dataset.fold = 'open';
  const tab = f.make('span', 'stack-head', f.h);
  for (const target of [f.make('span', 'stack-name', tab), f.make('span', 'stack-act stack-star', tab),
      f.make('button', 'stack-act stack-pen', tab), f.make('span', 'stack-act stack-new-action', tab), f.toggle]) {
    f.head.focus(); f.pointerDown(target, 'touch');
    assert.equal(f.mouseDown(target), false, target.className);
    assert.deepEqual(f.captureClick(target), [false, false], target.className);
  }
  for (const cls of ['message-author', 'message-body']) {
    const target = f.make('span', cls, f.h);
    tab.focus(); f.menu.light(null); f.pointerDown(target, 'touch');
    assert.deepEqual(f.captureClick(target), [true, true], cls);
    assert.equal(f.menu.lit === f.h, true, 'the message can still take its own light');
    f.pointerDown(target, 'touch');
    assert.deepEqual(f.captureClick(target), [false, false], cls);
  }
});

test('2113 Show more owns Return even after a pointer click and a tall expansion', () => {
  const f = fixture(), button = f.make('button', 'chat-more', f.a);
  f.menu.light(f.a);
  f.pointerDown(button);
  f.focusIn(button);
  assert.deepEqual(f.captureClick(button), [false, false]);
  button.box.top = 4000;
  button.box.bottom = 4020;
  f.press();
  assert.deepEqual(f.calls, []);
  assert.equal(f.native(), 1);
});

test('784 current outlined message wins over stale focus, including a suppressed rail focus ring', () => {
  for (const focus of ['head', 'a', 'link', 'toggle']) {
    const f = fixture(); f.menu.light(f.b); f.doc.activeElement = f[focus];
    if (focus === 'link') { f.link.focusVisible = true; f.link.ring = false; }
    f.press();
    assert.deepEqual(f.calls, [['reply', 'B', 'B']], focus);
    assert.equal(f.native(), 0);
  }
});

test('784 selected and hovered dossier outline invokes its Reply owner, never rename or unfold', () => {
  for (const surface of ['head', 'toggle']) {
    const f = fixture();
    if (surface === 'head') { f.menu.light(f.h); f.doc.activeElement = f.h; }
    else f.doc.activeElement = f.toggle;
    f.press(); assert.deepEqual(f.calls, [['reply', 'H', 'H']], surface); assert.equal(f.native(), 0);
  }
});

test('784 compact dossier uses its visible folder outline when the head card has zero height', () => {
  const f = fixture(); f.h.box = { left: 10, right: 600, top: 50, bottom: 50, width: 590, height: 0 };
  f.menu.light(f.h); f.h.focus();
  f.press(); assert.deepEqual(f.calls, [['reply', 'H', 'H']]);
});

test('784 compact dossier Return activates its actual title-bar Reply owner, preserving the newest-message target', () => {
  for (const surface of ['h', 'toggle']) {
    const f = fixture(); let activated = 0;
    f.dossierReply.click = () => { activated++; f.calls.push(['newestReply', 'R']); };
    if (surface === 'h') f.menu.light(f.h);
    f[surface].focus(); f.press();
    assert.equal(activated, 1); assert.deepEqual(f.calls, [['newestReply', 'R']]);
  }
});

test('784 unquoted Return uses the current Reply arrow owner rather than the legacy Reader route', () => {
  const f = fixture({ distinctReply: true }); f.menu.light(f.a);
  f.press(); assert.deepEqual(f.calls, [['inlineReply', 'A', 'A']]);
});

test('784 an inline reply elsewhere leaves Return on this visible message; writing still owns its keys', () => {
  const f = fixture(), dialog = f.make('dialog', '', f.b);
  dialog.setAttribute('open', ''); dialog.dataset.cardReply = '';
  f.menu.light(f.a); f.press(); assert.deepEqual(f.calls, [['reply', 'A', 'A']]);
  f.calls.length = 0;
  const field = f.make('textarea', '', dialog); field.focus();
  f.press(); assert.deepEqual(f.calls, []);
});

test('784 a visible focus-ringed control keeps its own activation even with a lit message', () => {
  for (const tag of ['button', 'a']) {
    const f = fixture(), control = f.make(tag, '', f.a); control.setAttribute('href', '#target');
    f.menu.light(f.a); control.focusVisible = true; control.ring = true; control.focus();
    const e = f.press(); assert.equal(e.defaultPrevented, false); assert.deepEqual(f.calls, []); assert.equal(f.native(), 1);
  }
});

test('784 a rail link showing its actual focus ring keeps native navigation', () => {
  const f = fixture(); f.link.focusVisible = true; f.link.ring = true; f.link.focus();
  const e = f.press(); assert.equal(e.defaultPrevented, false); assert.equal(f.native(), 1); assert.deepEqual(f.calls, []);
});

test('1465 Return on Make coordinator activates the card even with no visible focus ring', () => {
  const f = fixture(), button = f.make('button', 'agent-card-coordinate', f.doc.body);
  f.menu.light(f.a);
  button.focus();
  assert.equal(f.press().defaultPrevented, false);
  assert.deepEqual(f.calls, []);
  assert.equal(f.native(), 1);
});

test('528 the focused Cover changes disclosure owns Return without a focus ring', () => {
  const f = fixture(), disclosure = f.make('button', 'stack-cover-changes', f.section);
  f.menu.light(f.a);
  f.pointerDown(disclosure);
  disclosure.focus();
  assert.equal(f.press().defaultPrevented, false);
  assert.equal(f.native(), 1);
  assert.deepEqual(f.calls, []);
});

test('784 Return cannot turn pointer focus into a ringed control owner; Tab can', () => {
  const f = fixture(); f.pointerDown(f.link); f.link.focus();
  // Native engines may begin matching focus-visible during Enter itself.
  f.link.focusVisible = true; f.link.ring = true;
  f.press(); assert.deepEqual(f.calls, [['write', null]]); assert.equal(f.native(), 0);
  f.calls.length = 0;
  f.press({ key: 'Tab' }); f.press();
  assert.deepEqual(f.calls, []); assert.equal(f.native(), 1);
  f.pointerDown(f.link); f.press({ key: 'a' }); f.press();
  assert.deepEqual(f.calls, []); assert.equal(f.native(), 2, 'a ring established by an earlier key is visible ownership too');
});

test('784 text fields and editable descendants retain Return; no competing outlined reply', () => {
  for (const tag of ['textarea', 'input', 'select', 'editable']) {
    const f = fixture(), field = f.make(tag === 'editable' ? 'div' : tag, '', f.doc.body);
    if (tag === 'editable') field.setAttribute('contenteditable', 'true');
    f.menu.light(f.a); field.focus(); const e = f.press();
    assert.equal(e.defaultPrevented, false, tag); assert.deepEqual(f.calls, [], tag);
  }
  const f = fixture(), editable = f.make('div', '', f.doc.body), child = f.make('span', '', editable);
  editable.setAttribute('contenteditable', 'true'); f.menu.light(f.a); child.focus();
  const e = f.press(); assert.equal(e.defaultPrevented, false); assert.deepEqual(f.calls, []);
});

test('784 hidden, offscreen, clipped and inert outlines cannot take Return', () => {
  for (const state of ['hidden', 'offscreen', 'clipped', 'inert', 'transparent']) {
    const f = fixture(); f.menu.light(f.a);
    if (state === 'hidden') f.a.hidden = true;
    if (state === 'transparent') f.a.css = { opacity: '0' };
    if (state === 'offscreen') f.a.box = { left: 1, right: 100, top: -200, bottom: -100, width: 99, height: 100 };
    if (state === 'clipped') { f.host.css = { overflowY: 'auto' }; f.host.box = { top: 300, bottom: 400, left: 0, right: 800 }; }
    if (state === 'inert') f.a.setAttribute('inert', '');
    f.press(); assert.deepEqual(f.calls, [['write', null]], state);
  }
});

test('784 Return keeps selected-passage quote target and modifiers/IME/popup ownership', () => {
  const f = fixture(), chosen = { start: 1, end: 4, text: 'two', revision: 2 };
  f.menu.light(f.b); f.menu.passages.chosen = () => chosen; f.press();
  assert.deepEqual(f.calls, [['quote', 'B', 'B', chosen]]);
  for (const extra of [{ metaKey: true }, { shiftKey: true }, { altKey: true }, { ctrlKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
    const g = fixture(); g.menu.light(g.a); g.press(extra); assert.deepEqual(g.calls, [], JSON.stringify(extra));
  }
  const g = fixture(), dialog = g.make('dialog', '', g.doc.body); dialog.setAttribute('open', '');
  g.menu.light(g.a); g.press(); assert.deepEqual(g.calls, []);
});

test('784 rail topic hover with unringed DOM focus cannot navigate on Return', () => {
  const f = fixture(); f.doc.activeElement = f.link;
  f.press(); assert.deepEqual(f.calls, [['write', null]]); assert.equal(f.native(), 0);
});

test('784 actual pointer routing lights a card or dossier; rail hover clears the card without selecting the topic', () => {
  for (const target of ['b', 'h', 'toggle']) {
    const f = fixture(); f.move(f[target]);
    assert.equal(target === 'toggle' ? f.doc.activeElement === f.toggle : f[target].classList.contains('lit'), true);
    f.press(); assert.deepEqual(f.calls, [['reply', target === 'b' ? 'B' : 'H', target === 'b' ? 'B' : 'H']]);
  }
  const f = fixture(); f.move(f.a); f.move(f.link);
  assert.equal(f.host.querySelector('.lit'), null, 'moving to the rail draws no message outline');
  f.press(); assert.deepEqual(f.calls, [['write', null]]); assert.equal(f.native(), 0);
});

test('784 default no-outline route uses the existing pencil sheet on this page, never shell.open', () => {
  const f = fixture({ useShell: true }), button = f.make('button', '', f.doc.body), sheet = f.make('dialog', '', f.doc.body), field = f.make('textarea', '', sheet);
  button.id = 'new-message'; sheet.id = 'new-message-sheet';
  let clicked = 0, drawerClosed = 0, rightLeft = 0;
  const main = f.host.parentElement; main.setAttribute('inert', ''); f.doc.activeElement = f.link;
  button.click = () => { assert.equal(main.getAttribute('inert'), null, 'the covering rail leaves before the pencil'); clicked++; sheet.open = true; field.focus(); };
  const before = Object.fromEntries(['doc', 'handles', 'moving', 'drawer', 'open'].map(name => [name, shell[name]]));
  const priorThings = panes.things;
  try {
    panes.things = { leave() { rightLeft++; main.removeAttribute('inert'); } };
    Object.assign(shell, { doc: f.doc, handles: {}, moving: false, drawer: { close() { drawerClosed++; } }, open() { assert.fail('Return must not navigate'); } });
    f.press(); assert.equal(clicked, 1); assert.equal(drawerClosed, 1); assert.equal(rightLeft, 1); assert.equal(sheet.open, true);
    assert.equal(f.doc.activeElement === field, true); assert.deepEqual(f.calls, []);
  } finally { Object.assign(shell, before); panes.things = priorThings; }
});

test('784 unringed rail focus over an inert feed opens New message, never the covered outline or rail topic', () => {
  const f = fixture(); f.menu.light(f.a); f.host.parentElement.setAttribute('inert', ''); f.doc.activeElement = f.link;
  f.press(); assert.deepEqual(f.calls, [['write', null]]); assert.equal(f.native(), 0);
});

test('1557 the visible outcome link keeps Return following a pointer press', () => {
  const f = fixture(), link = f.make('a', 'workspace-eyebrow-link', f.doc.body);
  link.setAttribute('href', '?conversation=w1');
  f.menu.light(f.a);
  f.pointerDown(link);
  link.focus();
  assert.equal(f.press().defaultPrevented, false);
  assert.equal(f.native(), 1);
  assert.deepEqual(f.calls, []);
});

test('2116 Return activates the selected Chat bubble once while Cards keep passage replies', () => {
  const { a, b, menu, calls, press } = fixture();
  const passage = { start: 0, end: 3, text: 'Yes' };
  menu.passages.chosen = () => passage;
  a.click = () => calls.push(['open', a.dataset.id]);
  for (const side of ['own', 'peer', 'outline']) {
    a.dataset.chatBubble = side;
    a.focus();
    menu.light(a);
    assert.equal(menu.returns(), false, 'the pointer must not promise a passage quote');
    assert.ok(press().defaultPrevented);
    press({ repeat: true });
    assert.deepEqual(calls.splice(0), [['open', 'A']]);
  }
  b.focus();
  menu.light(b);
  assert.equal(menu.returns(), true);
  press();
  assert.deepEqual(calls, [['quote', 'B', 'B', passage]]);
});
