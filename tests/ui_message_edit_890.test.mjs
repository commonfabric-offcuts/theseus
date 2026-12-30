// Actual message-bar owners on an in-memory DOM. Native pointer/keyboard
// gestures remain a separate check; no store, server or browser is opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageMenu } from '../web/message-menu.mjs';
import { TopicPins } from '../web/topic-pins.mjs';
import { mayEdit } from '../web/message-edit-writing.mjs';
import { miniDocument, matches } from './fixtures/mini_dom.mjs';

function fixture({ author = 'person890', kind = 'human', unavailable = false, reached = false } = {}) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => {
    const n = create(tag); n.style = {}; n.tabIndex = 0;
    n.contains = child => n === child || [...n.descendants()].includes(child);
    n.matches = selector => matches(n, selector);
    n.getClientRects = () => n.hidden ? [] : [{}];
    Object.defineProperty(n, 'parentElement', { get: () => n.parent });
    return n;
  };
  doc.body = doc.createElement('body'); doc.body.root = true;
  const host = doc.createElement('section'), card = doc.createElement('div');
  card.className = 'message-card'; card.dataset.id = 'm890'; host.append(card); doc.body.append(host);
  const query = card.querySelector.bind(card);
  card.querySelector = selector => selector.includes(' > ') && !selector.startsWith(':scope > .message-preview') ? null : query(selector);
  const rights = { actor: 'person890', actorKind: kind, unavailable, reached }, calls = [];
  const item = { id: 'm890', topic_id: 't890', author_id: author, body: 'Exact own words' };
  let offered = true;
  const menu = Object.assign(Object.create(MessageMenu.prototype), { doc, host, viewer: rights.actor, kind, lit: card,
    item: id => id === item.id ? item : null, barless: () => false, clipped: () => false, foldState: () => null, behind: new Set(), place() {},
    acted: id => calls.push(['acted', id]), claim: () => {},
    editChoice: (source, anchor) => offered && mayEdit(source, rights) ? { label: 'Edit', glyph: 'pencil', act: () => calls.push(['edit', source.id, anchor]) } : null,
    inlineReply: (id, anchor) => calls.push(['reply', id, anchor]), more: () => calls.push(['more']) });
  menu.bar = menu.buildBar(); menu.paintBar();
  return { doc, host, card, menu, item, rights, calls, offer: value => { offered = value; } };
}
const visible = menu => Object.values(menu.buttons).filter(button => !button.hidden).map(button => button.dataset.act);
const pressTab = (menu, shiftKey = false) => {
  const e = { key: 'Tab', shiftKey, preventDefault() { this.prevented = true; } }; menu.tab(e); return e;
};

test('1460 the bar leaves Edit, thumb and Reply to the card and keeps More when pinning is unavailable', () => {
  const f = fixture();
  assert.deepEqual(visible(f.menu), ['more']);
  assert.deepEqual(Object.keys(f.menu.buttons), ['thumb', 'reply', 'emoji', 'yes', 'no', 'update', 'full', 'pin', 'fold', 'more', 'keep']);
  assert.ok(f.menu.editChoice(f.item, f.card));
  f.menu.act('reply');
  assert.equal(f.calls.at(-1)[0], 'reply');
});
test('1907 keep the touch bar in place through a press on the Chat parent link only', () => {
  const { menu, doc } = fixture();
  const echo = doc.createElement('button'), words = doc.createElement('span');
  echo.className = 'reply-echo';
  echo.append(words);
  menu.touch = true;
  assert.equal(menu.ownsControls(words), false);
  echo.dataset.chatSide = 'peer';
  assert.equal(menu.ownsControls(words), true);
  assert.equal(menu.ownsControls(echo), true);
  menu.touch = false;
  assert.equal(menu.ownsControls(words), false);
});

test('1907 touch reserves the measured bar below either bubble, including at the viewport edge', () => {
  const { menu, card, doc } = fixture();
  doc.documentElement = Object.assign(doc.createElement('html'), { clientWidth: 390, clientHeight: 800 });
  doc.documentElement.toggleAttribute('data-touch-card-tools', true);
  menu.touch = true;
  menu.feedTop = () => 48;
  menu.fitBar = () => 220;
  menu.bar.offsetHeight = 52;
  card.style.setProperty = (key, value) => { card.style[key] = value; };
  card.style.removeProperty = key => { delete card.style[key]; };
  const surface = { getBoundingClientRect: () => ({ top: 730, bottom: 772, left: 56, right: 334 }) };
  card.querySelector = selector => selector === ':scope > .chat-surface' ? surface : null;
  for (const [side, left] of [['peer', '56px'], ['own', '114px']]) {
    card.dataset.chatBubble = side;
    MessageMenu.prototype.place.call(menu);
    assert.equal(menu.bar.style.left, left);
    assert.equal(menu.bar.style.top, '776px');
    assert.equal(card.style['--chat-bar-space'], '60px');
  }
  doc.documentElement.toggleAttribute('data-touch-card-tools', false);
  MessageMenu.prototype.place.call(menu);
  assert.equal(card.style['--chat-bar-space'], undefined);
  assert.equal(menu.bar.style.top, '682px');

  // Hover alone keeps the floating desktop position. The first click
  // pins the bar below, including on a card already lit by the pointer.
  menu.passages = { follow() {} };
  menu.sizes = { observe() {}, disconnect() {} };
  assert.equal(menu.pressOwnBubble(card), false);
  MessageMenu.prototype.place.call(menu);
  assert.equal(menu.bar.style.top, '776px');
  assert.equal(card.style['--chat-bar-space'], '60px');
  assert.equal(menu.pressOwnBubble(card, false), false);
  assert.equal(menu.pressOwnBubble(card), true);
  assert.equal(menu.lit, null);
  assert.equal(menu.bar.hidden, true);
  assert.equal(menu.pressOwnBubble(card), false);
  menu.light(null);
  menu.light(card);
  assert.equal(menu.pressOwnBubble(card), false);
  card.dataset.cardEdit = '';
  menu.paintBar();
  assert.equal(menu.bar.hidden, true);
  delete card.dataset.cardEdit;
  assert.equal(menu.pressOwnBubble(card), false);
});

test('2107 hover and focus anchor to the same top-right edge for either author, even for a tiny bubble', () => {
  const { menu, card, doc } = fixture();
  doc.documentElement = { clientWidth: 1280, clientHeight: 900 };
  menu.feedTop = () => 48;
  menu.fitBar = () => 220;
  menu.bar.offsetHeight = 40;
  card.style.removeProperty = key => { delete card.style[key]; };
  const box = { top: 180, bottom: 224, left: 552, right: 600 };
  card.querySelector = selector => selector === ':scope > .chat-surface' ? { getBoundingClientRect: () => box } : null;
  for (const side of ['peer', 'outline', 'own']) {
    card.dataset.chatBubble = side;
    MessageMenu.prototype.place.call(menu);
    assert.equal(menu.bar.style.left, '380px');
    assert.equal(menu.bar.style.top, '144px');
    assert.equal(card.style['--chat-bar-space'], undefined);
  }
  Object.assign(box, { top: 55, bottom: 99, left: 60, right: 120 });
  MessageMenu.prototype.place.call(menu);
  assert.equal(menu.bar.style.left, '8px');
  assert.equal(menu.bar.style.top, '95px', 'the pinned header forces the bar below the words');
  box.bottom = 1200;
  MessageMenu.prototype.place.call(menu);
  assert.equal(menu.bar.style.top, '856px', 'tools on a tall bubble stay in reach');
  Object.assign(box, { top: 855, bottom: 899 });
  MessageMenu.prototype.place.call(menu);
  assert.equal(menu.bar.style.top, '819px');
});

for (const view of ['cards', 'chat']) test('2141 protect the parent link in ' + view + ' without moving a clear bar', () => {
  const { menu, card, doc } = fixture();
  doc.documentElement = { clientWidth: 390, clientHeight: 844 };
  menu.feedTop = () => 48;
  menu.fitBar = () => 144;
  menu.bar.offsetHeight = 48;
  const box = { top: 240, bottom: 420, left: 20, right: 370, width: 350 };
  card.getBoundingClientRect = () => box;
  card.style.setProperty = (key, value) => { card.style[key] = value; };
  card.style.removeProperty = key => { delete card.style[key]; };
  if (view === 'chat') {
    card.dataset.chatBubble = 'peer';
  }
  const echo = doc.createElement('button');
  const rect = { top: 194, bottom: 238, left: 20, right: 370, width: 350 };
  echo.getBoundingClientRect = () => rect;
  card.previousElementSibling = echo;
  card.dataset.replyEcho = '';
  const top = () => {
    MessageMenu.prototype.place.call(menu);
    return parseFloat(menu.bar.style.top);
  };
  const normal = view === 'chat' ? 196 : 216;
  echo.className = 'reply-echo-marker';
  assert.equal(top(), normal, 'a condensed reference has no separate row');
  echo.className = 'reply-echo';
  assert.equal(top() + menu.bar.offsetHeight, rect.top);
  assert.equal(menu.echoPath.echo, echo);
  const prev = doc.createElement('div');
  prev.getBoundingClientRect = () => ({ top: 60, bottom: 188, left: 20, right: 370, width: 350 });
  echo.previousElementSibling = prev;
  const space = view === 'chat' ? '--chat-bar-space' : '--reply-bar-space';
  assert.equal(top(), box.bottom - 4, 'the previous footer occupies the upper slot');
  assert.equal(card.style[space], '56px', 'reserve room before the following link');
  assert.equal(menu.echoPath, null);
  Object.assign(rect, { right: 110, width: 90 });
  assert.equal(top(), normal, 'a short link outside the bar stays put');
  assert.equal(card.style[space], undefined);
  assert.equal(menu.echoPath, null);
  echo.previousElementSibling = null;
  Object.assign(rect, { top: 80, bottom: 124, right: 370, width: 350 });
  Object.assign(box, { top: 126, bottom: 306 });
  assert.equal(top(), box.bottom - 4, 'no room above the link under the pinned header');
  assert.equal(menu.echoPath, null);
  box.bottom = 1200;
  assert.equal(top(), 792, 'More stays in reach when the reply runs past the viewport');
  assert.equal(card.style[space], undefined, 'no extra space beyond a tall reply');
});

test('2107 Chat reuses the thumb action and Fold, without leaking either button to touch or Cards', () => {
  const { menu, card, item, calls, doc } = fixture({ author: 'peer' });
  menu.foldMessage = message => calls.push(['fold', message.id]);
  menu.thumb = (message, on) => calls.push(['thumb', message.id, on]);
  card.dataset.chatBubble = 'peer';
  menu.paintBar();
  const { thumb, fold } = menu.buttons;
  assert.deepEqual(visible(menu), ['thumb', 'fold', 'more']);
  assert.equal(fold.textContent, '⌃');
  assert.equal(fold.getAttribute('aria-label'), 'Fold message');
  card.focus();
  pressTab(menu);
  assert.equal(doc.activeElement, thumb);
  thumb.onclick();
  assert.deepEqual(calls.at(-1), ['thumb', item.id, true]);
  menu.pending = () => true;
  menu.paintBar();
  assert.equal(thumb.disabled, true);
  card.focus();
  pressTab(menu);
  assert.equal(doc.activeElement, fold);
  menu.pending = () => null;
  item.reactions = { version: 1, thumbs: [{ actor_id: menu.viewer }], answers: [], thumb_revision: 1, answer_revision: 0 };
  menu.paintBar();
  assert.equal(thumb.getAttribute('aria-pressed'), 'true');
  assert.equal(thumb.getAttribute('aria-label'), 'Remove thumbs up, 1 total');
  thumb.onclick();
  assert.deepEqual(calls.at(-1), ['thumb', item.id, false]);
  fold.onclick();
  assert.deepEqual(calls.at(-1), ['fold', item.id]);
  item.author_id = menu.viewer;
  card.dataset.chatBubble = 'own';
  menu.paintBar();
  assert.deepEqual(visible(menu), ['fold', 'more']);
  item.author_id = 'peer';
  card.dataset.chatBubble = 'outline';
  menu.paintBar();
  assert.deepEqual(visible(menu), ['thumb', 'fold', 'more']);
  doc.documentElement = doc.createElement('html');
  doc.documentElement.toggleAttribute('data-touch-card-tools', true);
  menu.touch = true;
  menu.paintBar();
  assert.deepEqual(visible(menu), ['more']);
  doc.documentElement.toggleAttribute('data-touch-card-tools', false);
  menu.paintBar();
  assert.deepEqual(visible(menu), ['thumb', 'fold', 'more']);
  calls.length = 0;
  fold.onclick();
  doc.documentElement.toggleAttribute('data-touch-card-tools', true);
  fold.onclick(); // touch pointerdown on a Fold revealed by the mouse
  assert.equal(calls.filter(([name]) => name === 'fold').length, 2);
  doc.documentElement.toggleAttribute('data-touch-card-tools', false);
  delete card.dataset.chatBubble;
  menu.paintBar();
  assert.deepEqual(visible(menu), ['more']);
});

test('1907 the shared bar offers Reply and emoji only on bubbles with those actions', () => {
  const { menu, card, doc, calls } = fixture();
  const reply = doc.createElement('button'), emoji = doc.createElement('button');
  reply.className = 'message-card-reply';
  emoji.className = 'emoji-add';
  let pickerAnchor;
  emoji.openPicker = anchor => { pickerAnchor = anchor; };
  card.append(reply, emoji);
  menu.paintBar();
  assert.deepEqual(visible(menu), ['more']);
  card.dataset.chatBubble = 'own';
  menu.paintBar();
  assert.deepEqual(visible(menu), ['reply', 'emoji', 'more']);
  menu.buttons.reply.onclick();
  assert.equal(calls.at(-1)[0], 'reply');
  assert.equal(calls.at(-1)[2], card);
  menu.buttons.emoji.onclick();
  assert.equal(pickerAnchor, menu.buttons.emoji);
  emoji.remove();
  menu.paintBar();
  assert.deepEqual(visible(menu), ['reply', 'more']);
  card.append(emoji);
  reply.remove();
  menu.paintBar();
  assert.deepEqual(visible(menu), ['emoji', 'more']);
  card.append(reply);
  menu.paintBar();
  assert.deepEqual(visible(menu), ['reply', 'emoji', 'more']);
  delete card.dataset.chatBubble;
  menu.paintBar();
  assert.deepEqual(visible(menu), ['more']);
});

test('1554 only clipped readable cards offer Show full message between Update and Pin', async () => {
  const { card, doc, item, menu } = fixture();
  let clipped = true;
  menu.clipped = () => clipped;
  menu.updateChoice = () => ({ state: () => ({}), label: 'Ask for update', glyph: 'refresh' });
  menu.pinChoices = () => [{ key: 'pin-message', glyph: 'pin' }];
  menu.paintBar();
  assert.deepEqual(visible(menu), ['update', 'full', 'pin', 'more']);
  const { full, update } = menu.buttons;
  assert.equal(full.children[0].getAttribute('data-glyph'), 'full');
  assert.equal(full.getAttribute('aria-label'), 'Show full message');
  for (const unavailable of ['withheld', 'removal', 'withdrawal']) {
    item[unavailable] = true;
    menu.paintBar();
    assert.equal(full.hidden, true);
    delete item[unavailable];
  }
  card.hidden = true;
  menu.paintBar();
  assert.equal(full.hidden, true);
  card.hidden = false;
  menu.paintBar();
  update.focus();
  pressTab(menu);
  assert.equal(doc.activeElement?.dataset.act, 'full');
  menu.showFull = (target, message) => {
    assert.equal(target, card);
    assert.equal(message, item);
    clipped = false;
  };
  full.onclick();
  await Promise.resolve();
  assert.deepEqual(visible(menu), ['update', 'pin', 'more']);
  assert.equal(doc.activeElement?.dataset.act, 'more');
  clipped = true;
  menu.paintBar();
  assert.equal(full.hidden, false);
});

test('1554 clipped card toolbar evicts Show full message without losing focus and restores it on resize', () => {
  const { menu, doc } = fixture();
  menu.clipped = () => true;
  menu.pinChoices = () => [{ key: 'pin-message', glyph: 'pin' }];
  menu.paintBar();
  menu.bar.getBoundingClientRect = () => ({ width: visible(menu).length * 44 });
  menu.fitBar(320);
  assert.deepEqual(visible(menu), ['full', 'pin', 'more']);
  menu.buttons.full.focus();
  menu.fitBar(390, 90);
  assert.deepEqual(visible(menu), ['pin', 'more']);
  assert.equal(doc.activeElement?.dataset.act, 'more');
  menu.paintBar();
  assert.equal(menu.buttons.full.hidden, true);
  menu.fitBar(390);
  assert.deepEqual(visible(menu), ['full', 'pin', 'more']);
});

test('1460 Pin precedes More in both DOM and keyboard order and uses the current act', () => {
  const f = fixture(), calls = [];
  const pins = glyph => [{ key: 'pin-message', glyph, act: () => calls.push(glyph) }];
  f.menu.pinChoices = () => pins('pin');
  f.menu.paintBar();
  assert.deepEqual(visible(f.menu), ['pin', 'more']);
  const pin = f.menu.buttons.pin;
  assert.equal(pin.children[0].getAttribute('data-glyph'), 'pin');
  assert.equal(pin.getAttribute('aria-label'), 'Pin to top');
  assert.equal(pin.getAttribute('aria-pressed'), 'false');
  f.doc.activeElement = f.card;
  assert.equal(pressTab(f.menu).prevented, true);
  assert.equal(f.doc.activeElement.dataset.act, 'pin');
  pressTab(f.menu); assert.equal(f.doc.activeElement.dataset.act, 'more');
  pressTab(f.menu, true); assert.equal(f.doc.activeElement.dataset.act, 'pin');
  pressTab(f.menu, true); assert.equal(f.doc.activeElement === f.card, true);
  pin.onclick();
  f.menu.pinChoices = () => pins('unpin');
  f.menu.paintBar();
  assert.equal(pin.getAttribute('aria-pressed'), 'true');
  assert.equal(pin.getAttribute('aria-label'), 'Unpin');
  pin.onclick();
  f.menu.pinChoices = () => [];
  pin.focus();
  pin.onclick();
  assert.ok(pin.hidden);
  assert.equal(f.doc.activeElement === f.menu.buttons.more, true);
  assert.deepEqual(calls, ['pin', 'unpin']);
});
test('1460 the same pin choices disappear on unavailable, withdrawn, removed and outside cards', () => {
  const f = fixture();
  const source = { ...f.item, stack_position: { root_id: 'opening' } };
  const pins = Object.assign(Object.create(TopicPins.prototype), {
    topicId: source.topic_id, current: () => true, rows: new Map(), abort: new AbortController(),
  });
  f.menu.pinChoices = item => pins.menuItems(item);
  for (const change of [{ withheld: true }, { withdrawal: {} }, { removal: {} }, { topic_id: 'other' },
    { acts: { trashed: true } }, { stack_position: null }]) {
    f.menu.item = () => source;
    f.menu.paintBar();
    assert.deepEqual(visible(f.menu), ['pin', 'more']);
    f.menu.item = () => ({ ...source, ...change });
    f.menu.paintBar();
    assert.deepEqual(visible(f.menu), ['more']);
  }
  f.menu.item = () => source;
  pins.current = () => false;
  f.menu.paintBar();
  assert.deepEqual(visible(f.menu), ['more']);
});
test('1460 Close is an opening shortcut and rechecks eligibility on a stale press', () => {
  const f = fixture(), calls = [];
  let head = false;
  f.menu.keepChoice = () => ({ head, act: () => calls.push('close') });
  f.menu.pinChoices = () => [{ key: 'pin-dossier', glyph: 'pin' }, { key: 'pin-cover', glyph: 'unpin' }];
  f.menu.paintBar();
  assert.deepEqual(visible(f.menu), ['pin', 'more']);
  assert.equal(f.menu.buttons.pin.getAttribute('aria-pressed'), 'true');
  assert.equal(f.menu.buttons.pin.getAttribute('aria-haspopup'), 'menu');
  head = true;
  f.menu.paintBar();
  assert.deepEqual(visible(f.menu), ['pin', 'more', 'keep']);
  f.menu.buttons.keep.onclick();
  head = false;
  f.menu.buttons.keep.onclick();
  assert.deepEqual(calls, ['close']);
});
test('1460 narrow bars keep go-ahead and More, return optional controls when there is room', () => {
  const f = fixture(), { menu } = f;
  f.item.author_id = 'other';
  f.item.go_ahead = true;
  f.item.addressees = ['person890'];
  menu.pinChoices = () => [{ key: 'pin-message', glyph: 'pin' }];
  menu.keepChoice = () => ({ head: true });
  menu.updateChoice = () => ({ state: () => ({}), label: 'Ask for update', glyph: 'refresh' });
  menu.paintBar();
  menu.bar.getBoundingClientRect = () => ({ width: visible(menu).length * 44 });
  menu.fitBar(320);
  assert.deepEqual(visible(menu), ['yes', 'no', 'pin', 'more']);
  f.doc.activeElement = menu.buttons.pin;
  menu.fitBar(390, 144);
  assert.deepEqual(visible(menu), ['yes', 'no', 'more']);
  assert.equal(f.doc.activeElement.dataset.act, 'more');
  menu.fitBar(390);
  assert.deepEqual(visible(menu), ['yes', 'no', 'update', 'pin', 'more', 'keep']);
});
for (const [label, options] of [['other author', { author: 'other890' }], ['agent reader', { kind: 'agent' }], ['unavailable', { unavailable: true }], ['reached', { reached: true }]]) {
  test('890 Edit is absent for ' + label, () => {
    const f = fixture(options); assert.equal(visible(f.menu).includes('edit'), false); f.menu.act('edit');
    assert.equal(visible(f.menu).includes('reply'), false);
    assert.deepEqual(f.calls.filter(([name]) => name === 'edit'), []);
  });
}
test('890 Edit shortcut invokes the supplied shared Edit action with its current item and card', () => {
  const f = fixture(); f.menu.act('edit');
  assert.equal(f.calls.filter(([name]) => name === 'edit').length, 1);
  assert.equal(f.calls.at(-1)[1], 'm890'); assert.equal(f.calls.at(-1)[2] === f.card, true);
});
test('890 a stale Edit shortcut rechecks shared availability and current author at activation', () => {
  for (const change of ['menu removed Edit', 'author changed', 'access lost', 'outcome reached']) {
    const f = fixture(); assert.ok(f.menu.editChoice(f.item, f.card));
    const stale = () => f.menu.act('edit');
    if (change === 'menu removed Edit') f.offer(false);
    if (change === 'author changed') f.item.author_id = 'other890';
    if (change === 'access lost') f.rights.unavailable = true;
    if (change === 'outcome reached') f.rights.reached = true;
    stale(); assert.deepEqual(f.calls.filter(([name]) => name === 'edit'), [], change);
    assert.equal(f.menu.editChoice(f.item, f.card), null);
  }
});

test('1550 the glyph dips on a pin press, never on an unpin, repaint or reduced motion press', () => {
  const f = fixture(), motions = [], writes = [];
  let reduce = false, pinned = false;
  f.doc.defaultView = { matchMedia: query => {
    assert.equal(query, '(prefers-reduced-motion: reduce)');
    return { matches: reduce };
  } };
  const button = f.menu.buttons.pin;
  button.querySelector('svg').animate = (frames, options) => { motions.push({ frames, options }); };
  f.menu.pinChoices = () => [{ key: 'pin-message', glyph: pinned ? 'unpin' : 'pin', act: () => writes.push(!pinned) }];
  f.menu.paintBar();
  button.onclick();
  assert.equal(motions.length, 1);
  assert.equal(motions[0].options.duration, 200);
  assert.deepEqual(motions[0].frames.map(step => step.transform),
    ['translateY(0)', 'translateY(3px)', 'translateY(-1px)', 'translateY(0)']);
  pinned = true;
  f.menu.paintBar();
  button.onclick();
  pinned = false;
  reduce = true;
  f.menu.paintBar();
  button.onclick();
  assert.deepEqual(writes, [true, false, true]);
  assert.equal(motions.length, 1);
});
