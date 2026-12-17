import test from 'node:test';
import assert from 'node:assert/strict';
import { renderer799 } from './fixtures/renderer799.mjs';
import { arrangeStacks, entries, stackState, holdVisibleReplyPlaces, forgetSeenReplyOffers, releaseReplyPlaces } from '../web/reply-stacks.mjs';
import { foldCard, show as showFold } from '../web/fold.mjs';

// Actual renderer and reconcile; only DOM scroll/event behavior is modelled.
// A move resets connected descendants as detaching a scroll box can do.
// This counts getters/writes, not layout cost, native events or browser time.
function fixture({ dropHidden = false } = {}) {
  const f = renderer799('reader'), doc = f.list.ownerDocument;
  const offsets = new WeakMap(), listeners = new WeakMap(), events = [];
  let phase = 'setup';
  function watch(node) {
    offsets.set(node, { left: 0, top: 0 }); listeners.set(node, []);
    for (const [property, axis] of [['scrollLeft', 'left'], ['scrollTop', 'top']]) Object.defineProperty(node, property, {
      get() { events.push({ kind: 'read', node, axis, phase }); return offsets.get(node)[axis]; },
      set(value) {
        events.push({ kind: 'write', node, axis, value, phase });
        // Browser behavior under test: a box under display:none cannot keep
        // a restored offset. This is a DOM model, not a layout measurement.
        if (dropHidden) for (let at = node; at; at = at.parentElement) if (at.hidden) return;
        offsets.get(node)[axis] = value;
      },
    });
    const listen = node.addEventListener, query = node.querySelectorAll, insert = node.insertBefore;
    node.addEventListener = function(type, callback, options) { listeners.get(this).push({ type, callback, options }); listen.call(this, type, callback, options); };
    node.querySelectorAll = function(selector) { if (selector === '*') events.push({ kind: 'scan', node, phase }); return query.call(this, selector); };
    node.insertBefore = function(moving, before) {
      const connected = moving.isConnected;
      events.push({ kind: 'move', node: moving, parent: this, connected, phase });
      if (connected) for (const box of [moving, ...moving.descendants()]) {
        const position = offsets.get(box); if (position) { position.left = 0; position.top = 0; }
      }
      return insert.call(this, moving, before);
    };
    return node;
  }
  watch(f.list);
  const make = doc.createElement; doc.createElement = tag => watch(make(tag));
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  const draw = () => arrangeStacks(f.list, f.messages, { doc, viewer: 'reader' });
  const card = id => entries(f.list).find(node => node.dataset.id === id);
  // Scroll does not bubble. Deliver it only to capturing ancestors and to
  // its own target, so a missing capture option is a real assertion failure.
  function scroll(box, left, top) {
    Object.assign(offsets.get(box), { left, top });
    const path = []; for (let node = box; node; node = node.parentElement) path.unshift(node);
    for (const node of path) for (const listener of listeners.get(node) ?? []) {
      if (listener.type === 'scroll' && (node === box || listener.options === true || listener.options?.capture)) listener.callback({ target: box });
    }
  }
  const inspect = (name, action) => { events.length = 0; phase = name; action(); return [...events]; };
  return { ...f, doc, offsets, listeners, events, draw, card, scroll, inspect };
}
const message = (id, seq, reply_to = null) => ({ id, seq, topic_id: 'fixture-topic', author_id: 'fixture-writer', reply_to, acts: {} });
function reading(options) {
  const f = fixture(options); f.add([message('a', 1), message('ar', 2, 'a'), message('b', 3), message('br', 4, 'b')]);
  const table = f.doc.createElement('div'); table.className = 'table-scroll';
  table.append(f.doc.createElement('table')); f.card('a').querySelector('.message-preview').append(table);
  const long = f.card('ar'); long.classList.add('long-message');
  f.scroll(table, 137, 0); f.scroll(long, 0, 241);
  return { ...f, table, long };
}
const order = f => [...f.list.children].filter(node => node.classList.contains('reply-stack')).map(node => node.dataset.stack);
const change = {
  move(f) { f.messages.get('a').acts.placed = 10; f.draw(); },
  join(f) { f.messages.get('a').acts.joined = { into: 'b', by: 'fixture-writer', at_ms: 1 }; f.draw(); },
  reply(f) { f.add([message('new', 5, 'a')]); },
};

test('888 each feed owns one capturing passive scroll listener across repeated arrangements', () => {
  const f = reading(); f.draw(); f.draw();
  const registered = f.listeners.get(f.list).filter(each => each.type === 'scroll');
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0].options, { capture: true, passive: true });
});
test('888 a captured scroll reads only its target once per axis, including a box added after opening', () => {
  const f = reading(), later = f.doc.createElement('div'); f.card('b').querySelector('.message-preview').append(later);
  const trace = f.inspect('scroll', () => f.scroll(later, 15, 26));
  assert.deepEqual(trace.filter(event => event.kind === 'read').map(event => event.axis), ['left', 'top']);
  assert.ok(trace.every(event => event.node === later));
  assert.equal(trace.filter(event => event.kind === 'scan' || event.kind === 'write').length, 0);
  f.messages.get('b').acts.joined = { into: 'a', by: 'fixture-writer', at_ms: 2 }; f.draw();
  assert.deepEqual(f.offsets.get(later), { left: 15, top: 26 });
});
for (const action of ['move', 'join', 'reply']) {
  test('888 actual ' + action + ' preserves the scrolled table and long message with no position reads or subtree scans', t => {
    const f = reading(), initialTable = f.table, initialLong = f.long;
    assert.deepEqual(order(f), ['b', 'a']);
    const trace = f.inspect(action, () => change[action](f));
    t.diagnostic('888 reconcile trace ' + JSON.stringify({ action, moves: trace.filter(event => event.kind === 'move').length,
      connectedMoves: trace.filter(event => event.kind === 'move' && event.connected).length,
      scrollReads: trace.filter(event => event.kind === 'read').length, descendantScans: trace.filter(event => event.kind === 'scan').length,
      restoreWrites: trace.filter(event => event.kind === 'write').length, table: f.offsets.get(f.table), longMessage: f.offsets.get(f.long) }));
    assert.ok(trace.some(event => event.kind === 'move' && event.connected), 'the real reconcile moved a connected subtree');
    assert.deepEqual(order(f), action === 'join' ? ['b'] : ['a', 'b']);
    assert.equal(f.card('a').querySelector('.table-scroll') === initialTable, true, 'the current card contains the original table'); assert.equal(f.card('ar'), initialLong);
    assert.deepEqual(f.offsets.get(f.table), { left: 137, top: 0 });
    assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 241 });
    assert.equal(trace.filter(event => event.kind === 'read').length, 0, 'no scroll getter during the entire arrangement');
    assert.equal(trace.filter(event => event.kind === 'scan').length, 0, 'no descendant scan to discover scroll boxes');
    const writes = trace.filter(event => event.kind === 'write');
    assert.ok(writes.every(event => event.node === f.table || event.node === f.long), 'only tracked boxes are restored');
    assert.equal(new Set(writes.map(event => event.node)).size, 2, 'both tracked boxes are restored');
    const lastMove = trace.findLastIndex(event => event.kind === 'move');
    assert.ok(writes.length && trace.findIndex(event => event.kind === 'write') > lastMove, 'restoration follows all nested and outer moves');
  });
}
test('888 scroll events replace both offsets, including negative horizontal positions', () => {
  const f = reading(); f.scroll(f.table, -37, 19); f.scroll(f.long, 8, 366);
  const trace = f.inspect('move', () => change.move(f));
  assert.deepEqual(f.offsets.get(f.table), { left: -37, top: 19 }); assert.deepEqual(f.offsets.get(f.long), { left: 8, top: 366 });
  assert.equal(trace.filter(event => event.kind === 'read').length, 0);
});
test('888 a box scrolled back to zero leaves the tracked set and receives no restore writes', () => {
  const f = reading(); f.scroll(f.table, 0, 0);
  const trace = f.inspect('move', () => change.move(f));
  assert.deepEqual(f.offsets.get(f.table), { left: 0, top: 0 }); assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 241 });
  assert.equal(trace.filter(event => event.kind === 'write' && event.node === f.table).length, 0);
  assert.equal(trace.filter(event => event.kind === 'read').length, 0);
});
test('888 returning only one axis to zero keeps the other axis tracked', () => {
  const f = reading(); f.scroll(f.table, 32, 49); f.scroll(f.table, 0, 49);
  f.inspect('join', () => change.join(f)); assert.deepEqual(f.offsets.get(f.table), { left: 0, top: 49 });
});
test('888 detached tracked boxes are forgotten and reinserting their node cannot restore an old offset', () => {
  const f = reading(); f.table.remove();
  let trace = f.inspect('removed', () => f.draw());
  assert.equal(trace.filter(event => event.kind === 'write' && event.node === f.table).length, 0);
  Object.assign(f.offsets.get(f.table), { left: 0, top: 0 }); f.card('a').querySelector('.message-preview').append(f.table);
  trace = f.inspect('reinserted', () => change.move(f));
  assert.deepEqual(f.offsets.get(f.table), { left: 0, top: 0 });
  assert.equal(trace.filter(event => event.kind === 'write' && event.node === f.table).length, 0);
});
test('888 a feed without any scroll events makes no scroll reads or writes while moving cards', () => {
  const f = fixture(); f.add([message('a', 1), message('b', 2)]);
  const trace = f.inspect('move', () => change.move(f)); assert.deepEqual(order(f), ['a', 'b']);
  assert.ok(trace.some(event => event.kind === 'move' && event.connected));
  assert.equal(trace.filter(event => ['read', 'write', 'scan'].includes(event.kind)).length, 0);
});
test('888 two feed owners preserve only their own scrolled boxes', () => {
  const a = reading(), b = reading(); b.scroll(b.table, 73, 0); b.scroll(b.long, 0, 81);
  a.inspect('join', () => change.join(a)); const trace = b.inspect('move', () => change.move(b));
  assert.deepEqual(a.offsets.get(a.table), { left: 137, top: 0 }); assert.deepEqual(a.offsets.get(a.long), { left: 0, top: 241 });
  assert.deepEqual(b.offsets.get(b.table), { left: 73, top: 0 }); assert.deepEqual(b.offsets.get(b.long), { left: 0, top: 81 });
  assert.equal(trace.filter(event => event.kind === 'read').length, 0);
  assert.notEqual(stackState(a.list), stackState(b.list));
});


// Item 896 uses this same move/getter instrument and the shipped renderer.
const writesOf = (trace, box) => trace.filter(event => event.kind === 'write' && (!box || event.node === box));
const noReads896 = trace => assert.equal(trace.filter(event => event.kind === 'read' || event.kind === 'scan').length, 0);
test('896 an arrangement moving no nodes writes no remembered box or newer offset', () => {
  const f = reading();
  // A keyboard/caret/Reader scroll has happened but its event is still queued.
  Object.assign(f.offsets.get(f.table), { left: 188, top: 0 });
  Object.assign(f.offsets.get(f.long), { left: 0, top: 355 });
  const trace = f.inspect('unchanged', () => f.draw());
  assert.equal(trace.filter(event => event.kind === 'move').length, 0);
  assert.equal(writesOf(trace).length, 0);
  assert.deepEqual(f.offsets.get(f.table), { left: 188, top: 0 });
  assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 355 }); noReads896(trace);
});
test('896 moving another dossier leaves an unmoved remembered box untouched', () => {
  const f = reading(), other = f.card('br'); f.scroll(other, 0, 91);
  Object.assign(f.offsets.get(other), { left: 0, top: 123 });
  const trace = f.inspect('only a moves', () => change.move(f));
  assert.ok(trace.some(event => event.kind === 'move' && event.connected));
  assert.ok(!trace.some(event => event.kind === 'move' && event.node.contains(other)), 'the other dossier did not move');
  assert.equal(writesOf(trace, other).length, 0); assert.deepEqual(f.offsets.get(other), { left: 0, top: 123 });
  assert.deepEqual(f.offsets.get(f.table), { left: 137, top: 0 }); assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 241 });
  noReads896(trace);
});
test('896 a hidden move consumes its failed restore and cannot replay on an unrelated arrangement or later move', () => {
  const f = reading({ dropHidden: true }), parent = f.long.parentElement, next = f.long.nextElementSibling;
  const fold = foldCard(f.long, { ...f.messages.get('ar'), addressees: ['someone-else'] }, f.doc); parent.insertBefore(fold, next);
  showFold(fold, true); f.scroll(f.long, 0, 241); f.draw();
  showFold(fold, false);
  const hidden = f.inspect('hidden move', () => change.move(f));
  assert.equal(f.long.hidden, true); assert.ok(hidden.some(event => event.kind === 'move' && event.connected && event.node.contains(f.long)));
  assert.equal(writesOf(hidden, f.long).length, 2, 'one attempt, both axes');
  assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 0 }, 'hidden box dropped the write'); noReads896(hidden);
  showFold(fold, true);
  const later = f.inspect('shown, unrelated arrange', () => f.draw());
  assert.equal(writesOf(later, f.long).length, 0); assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 0 }); noReads896(later);
  const movedAgain = f.inspect('move again without scroll event', () => change.join(f));
  assert.ok(movedAgain.some(event => event.kind === 'move' && event.node.contains(f.long)));
  assert.equal(writesOf(movedAgain, f.long).length, 0); assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 0 }); noReads896(movedAgain);
});
test('896 a successful restore is consumed, and a later scroll event records a fresh move', () => {
  const f = reading(); change.move(f);
  const withoutEvent = f.inspect('join without another scroll', () => change.join(f));
  assert.ok(withoutEvent.some(event => event.kind === 'move' && event.node.contains(f.long)));
  assert.equal(writesOf(withoutEvent).length, 0); noReads896(withoutEvent);
  f.scroll(f.table, -43, 12); f.scroll(f.long, 7, 330);
  f.messages.get('a').acts.joined = null;
  const fresh = f.inspect('split after fresh scroll', () => f.draw());
  assert.ok(fresh.some(event => event.kind === 'move' && event.connected));
  assert.equal(writesOf(fresh, f.table).length, 2); assert.equal(writesOf(fresh, f.long).length, 2);
  assert.deepEqual(f.offsets.get(f.table), { left: -43, top: 12 }); assert.deepEqual(f.offsets.get(f.long), { left: 7, top: 330 }); noReads896(fresh);
});
test('896 an unmoved remembered box remains eligible for its eventual move', () => {
  const f = reading(); f.draw();
  const trace = f.inspect('eventual move', () => change.move(f));
  assert.equal(writesOf(trace, f.table).length, 2); assert.equal(writesOf(trace, f.long).length, 2);
  assert.deepEqual(f.offsets.get(f.table), { left: 137, top: 0 }); assert.deepEqual(f.offsets.get(f.long), { left: 0, top: 241 }); noReads896(trace);
});
test('896 a singleton gaining its first reply restores a box carried only by the inner section reconcile', () => {
  const f = fixture(); f.add([message('a', 1)]);
  const head = f.card('a'), section = head.parentElement, table = f.doc.createElement('div'); table.className = 'table-scroll';
  head.querySelector('.message-preview').append(table); f.scroll(table, 64, 9);
  const trace = f.inspect('single gains reply', () => f.add([message('ar', 2, 'a')]));
  assert.ok(trace.some(event => event.kind === 'move' && event.node === head && event.connected));
  assert.ok(!trace.some(event => event.kind === 'move' && event.node === section));
  assert.equal(writesOf(trace, table).length, 2); assert.deepEqual(f.offsets.get(table), { left: 64, top: 9 }); noReads896(trace);
});


test('1210 samples only the receiving dossier in a long feed and uses its pre-paint place until release', () => {
  const f = fixture();
  f.doc.defaultView = { innerHeight: 800 };
  f.add(Array.from({ length: 160 }, (_, index) => message('d' + index, index + 1)));
  const state = stackState(f.list), measured = [];
  let top = 790;
  for (const [id, section] of state.sections) {
    section.getBoundingClientRect = () => {
      measured.push(id);
      return { top, bottom: top + 100, height: 100 };
    };
  }
  const incoming = message('arrival', 161, 'd0');
  holdVisibleReplyPlaces(f.list, new Set([incoming.id]), new Map([...f.messages, [incoming.id, incoming]]), f.card, 'reader');
  assert.deepEqual(measured, ['d0'], 'only the arriving reply\'s dossier reads layout');
  top = 850;
  f.add([incoming]);
  assert.equal(order(f).at(-1), 'd0', 'a box moved by the paint still uses its old place');
  assert.equal(releaseReplyPlaces(f.list, { offscreen: true }), true);
  f.draw();
  assert.equal(order(f)[0], 'd0', 'leaving the viewport restores the saved order');
});

test('1210 an explicit jump releases even a visible New line held on its own', () => {
  const f = reading(), state = stackState(f.list);
  const line = f.doc.createElement('div');
  line.dataset.line = 'new';
  line.getBoundingClientRect = () => ({ top: 100, bottom: 124, height: 24 });
  f.list.append(line);
  state.newLine = line;
  f.doc.defaultView = { innerHeight: 800 };
  for (const section of state.sections.values())
    section.getBoundingClientRect = () => ({ top: 810, bottom: 890, height: 80 });
  const incoming = message('arrival', 5, 'a');
  holdVisibleReplyPlaces(f.list, new Set([incoming.id]), new Map([...f.messages, [incoming.id, incoming]]), f.card, 'reader');
  assert.equal(state.replyPlaces.size, 0);
  assert.equal(state.replyLineHeld, line);
  assert.equal(releaseReplyPlaces(f.list, { offscreen: true }), false);
  assert.equal(releaseReplyPlaces(f.list), true);
  assert.equal(state.replyLineHeld, null);
});

test('1210 a partially scrolled header keeps only unseen replies eligible for New above', () => {
  const f = fixture();
  f.doc.defaultView = { innerHeight: 800 };
  f.add([message('low', 1), message('high', 2)]);
  const state = stackState(f.list);
  let lowTop = 790;
  state.sections.get('low').getBoundingClientRect = () => ({ top: lowTop, bottom: lowTop + 100, height: 100 });
  const first = message('first', 3, 'low'), second = message('second', 4, 'low');
  for (const reply of [first, second]) {
    holdVisibleReplyPlaces(f.list, new Set([reply.id]), new Map([...f.messages, [reply.id, reply]]), f.card, 'reader');
    f.add([reply]);
  }
  lowTop = 900;
  const offered = [];
  const release = () => releaseReplyPlaces(f.list, { offscreen: true, offerAbove: id => offered.push(id) });
  assert.equal(release(), false);
  assert.deepEqual(offered.splice(0), ['first', 'second']);
  forgetSeenReplyOffers(f.list, new Set(['first']));
  assert.equal(release(), false);
  assert.deepEqual(offered, ['second']);
  assert.equal(order(f).at(-1), 'low');
  assert.equal(releaseReplyPlaces(f.list, { offscreen: true }), true);
  f.draw();
  assert.equal(order(f)[0], 'low');
});

function positioned(id, seq, replyTo = null, below = false) {
  return { ...message(id, seq, replyTo), stack_position: {
    root_id: replyTo ?? id, order_key: seq, order_tie: seq, at: { acts: 1, messages: seq },
    place_revision: 1, aside_revision: 1, below,
  } };
}

function holdAtHeader(f, replies) {
  const messages = new Map(f.messages);
  for (const item of replies) messages.set(item.id, item);
  holdVisibleReplyPlaces(f.list, new Set(replies.map(item => item.id)), messages, f.card, 'reader', { includeOffscreen: true });
}

for (const moreOpen of [false, true]) {
  test('1310 a reply lifts an archived dossier past open dossiers held at the header, More open = ' + moreOpen, () => {
    const f = fixture(), state = stackState(f.list);
    f.doc.defaultView = { innerHeight: 800 };
    state.moreOpen = moreOpen;
    f.add([positioned('a', 20), positioned('b', 21, null, true), positioned('c', 22)]);
    assert.ok(state.below.has('b'));
    state.sections.get('a').getBoundingClientRect = () => ({ top: 30, bottom: 150, height: 120 });
    state.sections.get('c').getBoundingClientRect = () => ({ top: 850, bottom: 970, height: 120 });
    // Reawakening advances the saved order without a manual place or archive revision.
    const returning = positioned('b3', 23, 'b');
    holdAtHeader(f, [returning]);
    assert.equal(state.replyPlaces.has('b'), false);
    f.add([returning]);
    assert.deepEqual(order(f), ['b', 'c', 'a']);
    assert.ok(!state.below.has('b') && !state.replyPlaces.has('b'));
    const replies = [positioned('a2', 24, 'a'), positioned('c2', 25, 'c')];
    holdAtHeader(f, replies);
    f.add(replies);
    assert.deepEqual(order(f), ['b', 'c', 'a'], 'both visible and offscreen open dossiers stay put');
    assert.deepEqual(new Set(state.replyPlaces.keys()), new Set(['a', 'c']));
    releaseReplyPlaces(f.list);
    f.draw();
    assert.deepEqual(order(f), ['c', 'a', 'b'], 'release reads the saved positions');
  });
}

test('1310 a previously captured place cannot pin a returning archived dossier', () => {
  const f = fixture(), state = f.add([positioned('b', 21, null, true), positioned('c', 22)]);
  state.replyPlaces.set('b', { orderKey: 21, orderTie: 21, placeRevision: 1, asideRevision: 1, arrivals: new Set() });
  f.add([positioned('b3', 23, 'b')]);
  assert.deepEqual(order(f), ['b', 'c']);
  assert.equal(state.replyPlaces.size, 0);
});

test('1310 hidden coordination gains no header hold when a public reply brings it into view', () => {
  const f = fixture(), state = f.add([message('b', 21), message('c', 22)]);
  arrangeStacks(f.list, f.messages, { viewer: 'reader', quiet: item => item.id === 'b' });
  assert.ok(state.coordination.has('b') && !state.showCoordination);
  const reply = message('b3', 23, 'b');
  holdAtHeader(f, [reply]);
  assert.equal(state.replyPlaces.size, 0);
  f.add([reply]);
  assert.deepEqual(order(f), ['b', 'c']);
});

test('1310 hiding a fetched dossier head drops the old hold on its loaded branch', () => {
  const f = fixture(), state = stackState(f.list);
  state.showCoordination = true;
  f.add([{ ...positioned('b', 20), dossierSource: true }, positioned('branch', 21, 'b'), positioned('c', 22)]);
  const paint = () => arrangeStacks(f.list, f.messages, { viewer: 'reader', quiet: item => item.id !== 'c' && item.id !== 'public' });
  paint();
  const agent = positioned('agent', 23, 'b');
  holdAtHeader(f, [agent]);
  f.add([agent]);
  paint();
  assert.ok(state.replyPlaces.has('b'));
  assert.deepEqual(order(f), ['c', 'b']);
  state.showCoordination = false;
  paint();
  assert.ok(state.coordination.has('b'));
  assert.equal(state.replyPlaces.has('b'), false);
  const incoming = positioned('public', 24, 'b');
  holdAtHeader(f, [incoming]);
  f.add([incoming]);
  assert.deepEqual(order(f), ['b', 'c']);
});

test('1310 a link reveal leaves the archive boundary intact until a reply reopens the dossier', () => {
  const f = fixture(), state = f.add([positioned('b', 21, null, true), positioned('c', 22)]);
  state.here.set('b', { place: 'b:1' });
  f.draw();
  assert.equal(state.below.has('b'), false, 'temporarily shown in the feed');
  const incoming = positioned('b3', 23, 'b');
  f.messages.get('b').stack_position = incoming.stack_position;
  holdAtHeader(f, [incoming]);
  f.add([incoming]);
  assert.deepEqual(order(f), ['b', 'c']);
});
