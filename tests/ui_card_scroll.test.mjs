// Interleaved source reads must not undo a person's explicit Show full choice.
// Native reading checks hold the real geometry, menu, and page lifetime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CardScroll } from '../web/card-scroll.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const fixture = () => {
  const doc = miniDocument(); doc.createTextNode = text => ({ text });
  const card = doc.byId('message'), preview = doc.createElement('span'), cue = doc.createElement('span');
  preview.className = 'message-preview'; cue.className = 'message-preview-cue';
  card.ownerDocument = preview.ownerDocument = doc; preview.getBoundingClientRect = () => ({ height: 100 });
  card.getBoundingClientRect = () => ({ height: 150 }); card.style = {}; card.scrollTop = 0;
  card.append(preview, cue);
  return { card, preview, cue, item: { id: 'm', preview: true, body: 'Excerpt' } };
};
const source = { source_ref: { id: 'm' }, body: 'The complete source.' };
const busy = () => Object.assign(Error('Busy'), { status: 503, details: { error: { code: 'SERVER_BUSY' } } });

test('636 a focused preview recovers from a busy background lane through one foreground source read', async () => {
  const f = fixture(), reads = []; f.card.ownerDocument.activeElement = f.card;
  const scroll = new CardScroll({ read: async (id, readClass) => {
    reads.push([id, readClass]); if (readClass === 'background') throw busy(); return source;
  } });
  assert.equal(await scroll.expand(f.card, f.item), true);
  assert.deepEqual(reads, [['m', 'background'], ['m', 'foreground']]);
  assert.equal(f.card.dataset.whole, 'shown'); assert.ok(f.preview.text.includes(source.body));
});

test('636 a second busy answer preserves the excerpt without a third attempt', async () => {
  const f = fixture(), reads = []; f.card.ownerDocument.activeElement = f.card; f.preview.textContent = 'Excerpt';
  const scroll = new CardScroll({ read: async (id, readClass) => { reads.push(readClass); throw busy(); } });
  assert.equal(await scroll.expand(f.card, f.item), false);
  assert.deepEqual(reads, ['background', 'foreground']); assert.equal(f.preview.text, 'Excerpt');
  assert.equal(f.card.dataset.whole, undefined);
});

test('636 focus loss, retirement, hidden preview and edited epoch prevent foreground recovery', async () => {
  for (const change of ['focus', 'retire', 'hide', 'edit']) {
    const f = fixture(), reads = []; f.card.ownerDocument.activeElement = f.card;
    const scroll = new CardScroll({ read: async (id, readClass) => {
      reads.push(readClass);
      if (change === 'focus') f.card.ownerDocument.activeElement = null;
      if (change === 'retire') f.card.root = false;
      if (change === 'hide') f.preview.getBoundingClientRect = () => ({ height: 0 });
      if (change === 'edit') scroll.forget(id);
      throw busy();
    } });
    assert.equal(await scroll.expand(f.card, f.item), false, change);
    assert.deepEqual(reads, ['background'], change); assert.equal(f.card.dataset.whole, undefined, change);
  }
});

test('636 permission and authority refusals and unfocused hover never enter foreground', async () => {
  for (const code of ['FORBIDDEN', 'INVALID_BINDING', 'AUTHORITY_CHANGED', 'SERVER_BUSY']) {
    const f = fixture(), reads = []; if (code !== 'SERVER_BUSY') f.card.ownerDocument.activeElement = f.card;
    const scroll = new CardScroll({ read: async (id, readClass) => {
      reads.push(readClass); throw Object.assign(Error(code), { details: { error: { code } } });
    } });
    assert.equal(await scroll.expand(f.card, f.item), false, code);
    assert.deepEqual(reads, ['background'], code);
  }
});

test('a late hover read cannot recap a message explicitly shown full', async () => {
  const f = fixture(), reads = [], scroll = new CardScroll({ read: () => new Promise(resolve => reads.push(resolve)) });
  const hovering = scroll.expand(f.card, f.item), full = scroll.showFull(f.card, f.item);
  reads[1](source); assert.equal(await full, true);
  reads[0](source); assert.equal(await hovering, false);
  assert.equal(f.card.style.maxHeight, 'none');
  assert.equal(f.card.classList.contains('scroll-in-place'), false);
  assert.equal(f.cue.hidden, true);
  assert.ok(f.preview.text.includes(source.body));
});

test('an unavailable or wrong source preserves the excerpt and permits a later retry', async () => {
  const f = fixture(); let answer = { ...source, source_ref: { id: 'other' } };
  const scroll = new CardScroll({ read: async () => answer });
  f.preview.textContent = 'Excerpt';
  await assert.rejects(scroll.showFull(f.card, f.item), /could not be read whole/);
  assert.equal(f.preview.text, 'Excerpt'); assert.equal(f.card.dataset.full, undefined);
  answer = source; await scroll.showFull(f.card, f.item);
  assert.equal(f.card.dataset.full, 'shown'); assert.equal(f.card.style.maxHeight, 'none');
});

test('a source arriving after the feed card is retired paints nothing', async () => {
  const f = fixture(); let resolve;
  const scroll = new CardScroll({ read: () => new Promise(done => { resolve = done; }) });
  const loading = scroll.showFull(f.card, f.item);
  f.card.root = false; resolve(source);
  assert.equal(await loading, false); assert.equal(f.card.dataset.full, undefined);
});

test('dossier ends load whole words and return the previous end to its kept cap', async () => {
  const first = fixture(), next = fixture(), reads = [], held = [];
  next.item.id = 'newest';
  const scroll = new CardScroll({
    read: async (id, lane) => { reads.push([id, lane]); return { source_ref: { id }, body: `Full words for ${id}.` }; },
    hold: paint => { held.push(true); paint(); },
  });
  scroll.dossierEnds(new Map([[first.card, first.item]]));
  await new Promise(setImmediate);
  assert.equal(first.card.dataset.dossierEnd, 'true');
  assert.equal(first.card.dataset.whole, 'shown');
  assert.equal(scroll.clipped(first.card, first.item), false);
  assert.equal(first.card.style.maxHeight, '150px');
  assert.ok(first.preview.text.includes('Full words for m.'));

  scroll.dossierEnds(new Map([[next.card, next.item]]));
  await new Promise(setImmediate);
  assert.equal(first.card.dataset.dossierEnd, undefined);
  assert.equal(first.card.style.maxHeight, '150px');
  assert.equal(first.card.dataset.whole, 'shown');
  assert.equal(next.card.dataset.whole, 'shown');
  assert.deepEqual(reads, [['m', 'background'], ['newest', 'background']]);
  assert.equal(held.length, 2);
});

test('Show all on a pending dossier end joins its source read and keeps its cap', async () => {
  const end = fixture(), reads = [];
  let finish;
  const scroll = new CardScroll({ read: (id, lane) => {
    reads.push([id, lane]);
    return new Promise(resolve => { finish = resolve; });
  } });
  scroll.dossierEnds(new Map([[end.card, end.item]]));
  await new Promise(setImmediate);
  assert.equal(end.card.dataset.whole, undefined);
  assert.equal(scroll.clipped(end.card, end.item), true);

  const shown = scroll.showFull(end.card, end.item);
  finish(source);
  assert.equal(await shown, true);
  assert.deepEqual(reads, [['m', 'background']]);
  assert.equal(scroll.clipped(end.card, end.item), false);
  assert.equal(end.card.dataset.full, undefined);
  assert.equal(end.card.style.maxHeight, '150px');
});

test('Show all still uncaps a dossier end demoted during its source read', async () => {
  for (const phase of ['background', 'foreground']) {
    const { card, item, preview } = fixture(), reads = new Map();
    const scroll = new CardScroll({ read: (id, lane) => new Promise((resolve, reject) => {
      reads.set(lane, { resolve, reject });
    }) });
    scroll.dossierEnds(new Map([[card, item]]));
    await new Promise(setImmediate);
    const shown = scroll.showFull(card, item);
    if (phase === 'foreground') {
      reads.get('background').reject(busy());
      await new Promise(setImmediate);
    }
    scroll.dossierEnds(new Map());
    reads.get(phase).resolve(source);
    assert.equal(await shown, true, phase);
    assert.equal(card.dataset.full, 'shown', phase);
    assert.equal(card.style.maxHeight, 'none', phase);
    assert.equal(scroll.clipped(card, item), false, phase);
    assert.ok(preview.text.includes(source.body), phase);
  }
});

test('a visible dossier end offers a foreground retry after a failed source read and redraw', async () => {
  const { card, item, preview } = fixture(), reads = [];
  let unavailable;
  const scroll = new CardScroll({ read: async (id, lane) => {
    reads.push([id, lane]);
    if (lane === 'background') return new Promise((resolve, reject) => { unavailable = reject; });
    return source;
  } });
  scroll.dossierEnds(new Map([[card, item]]));
  await new Promise(setImmediate);
  assert.equal(scroll.clipped(card, item), true, 'the pending read leaves Show all available');
  unavailable(busy());
  await new Promise(setImmediate);
  const redrawn = { ...item };
  scroll.dossierEnds(new Map([[card, redrawn]]));
  await new Promise(setImmediate);
  assert.deepEqual(reads, [['m', 'background']]);
  assert.equal(card.dataset.dossierEnd, 'true');
  assert.equal(card.dataset.whole, undefined);
  assert.equal(scroll.clipped(card, redrawn), true, 'the still-visible excerpt offers a retry');
  assert.equal(await scroll.showFull(card, redrawn), true);
  assert.deepEqual(reads, [['m', 'background'], ['m', 'foreground']]);
  assert.ok(preview.text.includes(source.body));
  assert.equal(scroll.clipped(card, redrawn), false, 'whole words leave no retry action');
  scroll.dossierEnds(new Map());
  assert.equal(card.dataset.dossierEnd, undefined);
  assert.equal(card.style.maxHeight, '150px', 'a newer reply restores the middle-card cap');
  assert.equal(card.dataset.full, undefined, 'the retry does not permanently expand the card');
  assert.equal(card.classList.contains('show-full'), false);
  assert.ok(preview.text.includes(source.body), 'the capped card retains the source');
});

test('an old endpoint cannot paint after the dossier has been folded', async () => {
  const f = fixture(); let resolve;
  const scroll = new CardScroll({ read: () => new Promise(done => { resolve = done; }) });
  scroll.dossierEnds(new Map([[f.card, f.item]]));
  await new Promise(setImmediate);
  scroll.dossierEnds(new Map());
  resolve(source);
  await new Promise(setImmediate);
  assert.equal(f.card.dataset.dossierEnd, undefined);
  assert.equal(f.card.dataset.whole, undefined);
});

test('1862 an opening endpoint uses only its own simultaneous preview measurement and releases it', () => {
  for (const mode of ['same', 'stale', 'missing', 'hidden', 'demoted', 'offscreen']) {
    const { card, item, preview } = fixture();
    let send, reads = 0, measurements = 0;
    const watched = new Set();
    card.ownerDocument.defaultView = {
      IntersectionObserver: class {
        constructor(report) { send = report; }
        observe(target) { watched.add(target); }
        unobserve(target) { watched.delete(target); }
      },
    };
    const scroll = new CardScroll({ read: () => { reads++; return new Promise(() => {}); } });
    preview.getBoundingClientRect = () => { measurements++; return { height: 0 }; };
    scroll.dossierEnds(new Map([[card, item]]));
    assert.ok(watched.has(preview));
    if (mode === 'demoted') scroll.dossierEnds(new Map());
    if (mode === 'hidden') card.setAttribute('hidden', '');
    const entries = [{ target: card, time: 5, isIntersecting: mode !== 'offscreen' }];
    if (mode !== 'missing') entries.push({ target: preview, time: mode === 'stale' ? 4 : 5, boundingClientRect: { height: 100 } });
    send(entries);
    assert.equal(watched.has(preview), false, mode);
    assert.equal(reads, mode === 'same' ? 1 : 0, mode);
    assert.equal(measurements, ['stale', 'missing', 'hidden'].includes(mode) ? 1 : 0, mode);
    scroll.dossierEnds(new Map());
    assert.equal(watched.size, 0);
  }
});

test('an edited visible endpoint retries when its obsolete source read settles', async () => {
  const { card, item, preview } = fixture();
  const reads = [];
  card.ownerDocument.defaultView = {
    IntersectionObserver: class {
      constructor(report) { this.report = report; }
      unobserve() {}
      observe(target) { queueMicrotask(() => this.report([{ target, isIntersecting: true }])); }
    },
  };
  const scroll = new CardScroll({ read: () => new Promise(resolve => reads.push(resolve)) });
  scroll.dossierEnds(new Map([[card, item]]));
  await new Promise(setImmediate);
  assert.equal(reads.length, 1);

  scroll.forget(item.id, card);
  scroll.dossierEnds(new Map([[card, { ...item, revision: 2 }]]));
  await new Promise(setImmediate);
  assert.equal(reads.length, 1, 'wait for the old read to release the card');
  reads[0](source);
  await new Promise(setImmediate);

  assert.equal(reads.length, 2, 'the visible edit requests its source without another scroll');
  assert.equal(card.dataset.whole, undefined, 'the obsolete source did not paint');
  reads[1]({ ...source, revision: 2, body: 'The edited whole source.' });
  await new Promise(setImmediate);
  assert.equal(card.dataset.whole, 'shown');
  assert.ok(preview.text.includes('The edited whole source.'));
});

test('item 721 an invalidated source read never caches or paints over the newer whole revision', async () => {
  const f = fixture(), reads = [], scroll = new CardScroll({ read: () => new Promise(resolve => reads.push(resolve)) });
  const old = scroll.showFull(f.card, f.item);
  const rejected = assert.rejects(old, /changed while it was being read/);
  scroll.forget('m');
  const current = scroll.showFull(f.card, f.item);
  reads[1]({ ...source, body: 'The newer complete source.' }); await current;
  reads[0](source); await rejected;
  assert.equal(scroll.known('m'), 'The newer complete source.');
  assert.ok(f.preview.text.includes('The newer complete source.'));
});

test('item 721 a whole-source read that lost its reply owner paints nothing', async () => {
  const f = fixture(); let resolve, owned = true;
  const scroll = new CardScroll({ read: () => new Promise(done => { resolve = done; }) });
  const loading = scroll.showFull(f.card, f.item, () => owned);
  owned = false; resolve(source);
  assert.equal(await loading, false); assert.equal(f.card.dataset.full, undefined);
});

test('838 a late hover read retains the source height measured before the reply docked', async () => {
  const f = fixture(); let resolve;
  const scroll = new CardScroll({ read: () => new Promise(done => { resolve = done; }) });
  const loading = scroll.expand(f.card, f.item);
  f.card.style.getPropertyValue = name => name === '--reply-card-height' ? '150px' : '';
  f.card.getBoundingClientRect = () => ({ height: 450 });
  resolve(source);
  assert.equal(await loading, true);
  assert.equal(f.card.style.maxHeight, '150px', 'undocking must not leave a composer-sized message');
  assert.equal(f.card.dataset.full, undefined, 'loading the whole text does not expand the card');
});

test('a partially read cover resumes only on actual pointer movement', () => {
  const doc = miniDocument(), cover = doc.byId('cover'), listeners = {};
  cover.closest = () => cover;
  cover.scrollTop = 300;
  let pending;
  doc.addEventListener = (type, handle) => { listeners[type] = handle; };
  doc.elementFromPoint = () => cover;
  doc.defaultView = {
    addEventListener: doc.addEventListener,
    MutationObserver: class { disconnect() {} },
    setTimeout(callback, ms) { assert.equal(ms, 500); pending = callback; return callback; },
    clearTimeout(id) { if (pending === id) pending = null; },
  };
  new CardScroll({}).watchCovers(doc);
  const active = () => cover.classList.contains('scroll-in-place');
  const point = (type, x, extra) => listeners[type]({ type, target: cover, pointerType: 'mouse',
    clientX: x, clientY: 40, screenX: x, screenY: 40, ...extra });
  point('pointermove', 50, { target: null });
  point('pointerover', 50);
  listeners.wheel();
  // WebKit may update screen coordinates when it retargets a stationary pointer.
  point('pointermove', 50, { screenX: 150 });
  point('pointermove', 51, { buttons: 1 });
  point('pointermove', 52, { pointerType: 'touch' });
  assert.equal(active(), false);
  point('pointermove', 53);
  assert.equal(active(), true);
  assert.equal(pending, null);
  point('pointerout', 60);
  assert.equal(active(), false);
  cover.scrollTop = 0;
  point('pointermove', 55);
  assert.equal(active(), false);
  pending();
  assert.equal(active(), true);
});
