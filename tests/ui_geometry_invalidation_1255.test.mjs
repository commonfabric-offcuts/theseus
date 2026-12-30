import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineRail } from '../web/outline-rail.mjs';
import { OutlineDossiers } from '../web/outline-dossiers.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';
import { RailTopicFold } from '../web/rail-topic-fold.mjs';

function fold(t) {
  const f = foldFixture(); t.after(f.close); f.outcome.fold.dispose();
  const events = new Map(), fonts = new Map();
  f.doc.defaultView.addEventListener = (name, fn) => events.set(name, fn);
  f.doc.defaultView.removeEventListener = (name, fn) => { if (events.get(name) === fn) events.delete(name); };
  f.doc.fonts = {
    addEventListener: (name, fn) => fonts.set(name, fn),
    removeEventListener: (name, fn) => { if (fonts.get(name) === fn) fonts.delete(name); },
  };
  const Observed = f.doc.defaultView.MutationObserver;
  class Observer extends Observed {
    constructor(fn) { super(fn); this.targets = []; this.queued = []; }
    observe(target, options) { this.targets.push({ target, options }); }
    takeRecords() { const records = this.queued; this.queued = []; return records; }
  }
  f.doc.defaultView.MutationObserver = Observer;
  f.outcome.fold = new RailTopicFold({
    area: f.area, host: f.host, footer: f.footer, button: f.button, workspaceId: f.outcome.id, storage: f.storage, doc: f.doc,
  });
  f.flush();
  const owner = f.outcome.fold;
  let measures = 0, reads = 0;
  const origMeasure = owner.measure.bind(owner);
  owner.measure = (...args) => { measures++; return origMeasure(...args); };
  for (const node of [f.host, f.footer, ...f.host.children]) {
    const rect = node.getBoundingClientRect.bind(node);
    node.getBoundingClientRect = () => { reads++; return rect(); };
    const rects = node.getClientRects.bind(node);
    node.getClientRects = () => { reads++; return rects(); };
  }
  const count = () => ({ measures, reads });
  const reset = () => { measures = 0; reads = 0; };
  const change = records => owner.mutations.callback(records);
  return { ...f, owner, count, reset, change, events, fonts };
}

test('1255 unchanged paint callbacks consume no geometry and schedule no frame after initial measure', t => {
  const f = fold(t);
  for (let n = 0; n < 25; n++) { f.owner.soon(); f.flush(); }
  assert.equal(f.count().measures, 0);
  assert.equal(f.count().reads, 0);
  assert.equal(f.button.hidden, false);
});

test('1255 real row changes coalesce into one frame without forced layout reads', t => {
  const f = fold(t);
  f.change([{ type: 'childList', target: f.host.children[0] }]);
  f.owner.soon(); f.owner.soon();
  assert.equal(f.frames.size, 1);
  f.flush();
  assert.equal(f.count().measures, 1);
  assert.equal(f.count().reads, 0);
  f.reset(); f.owner.soon(); f.flush();
  assert.equal(f.count().measures, 0);
});

test('1255 same-value class notifications and own button updates do not invalidate; actual class changes do', t => {
  const f = fold(t), row = f.host.children[0];
  f.change([{ type: 'attributes', target: row, attributeName: 'class', oldValue: row.getAttribute('class') }]);
  f.change([{ type: 'childList', target: f.button }]);
  f.flush();
  assert.equal(f.count().measures, 0);
  row.setAttribute('class', 'nav-item changed');
  f.change([{ type: 'attributes', target: row, attributeName: 'class', oldValue: 'nav-item' }]);
  f.flush();
  assert.equal(f.count().measures, 1);
});

for (const event of ['resize', 'font', 'image']) test('1255 ' + event + ' completion invalidates and its listener retires', t => {
  const f = fold(t);
  const callback = event === 'resize' ? f.events.get('resize') : event === 'font' ? f.fonts.get('loadingdone') : f.area.listeners.load;
  assert.equal(typeof callback, 'function');
  callback(); f.flush();
  assert.equal(f.count().measures, 1);
  f.owner.dispose(); f.reset(); callback(); f.flush();
  assert.equal(f.count().measures, 0);
  assert.equal(f.events.size, 0); assert.equal(f.fonts.size, 0); assert.equal(f.area.listeners.load, undefined);
});

for (const name of ['hidden', 'inert', 'open', 'class', 'data-only', 'style']) test('1255 ancestor ' + name + ' invalidation is observed before same-task paint', t => {
  const f = fold(t), parent = f.area.parentElement;
  assert.ok(f.owner.mutations.targets.some(w => w.target === parent && w.options.attributeFilter.includes(name)));
  parent.setAttribute(name, 'changed');
  f.owner.mutations.queued.push({ type: 'attributes', target: parent, attributeName: name, oldValue: null });
  f.owner.soon(); assert.equal(f.frames.size, 1); f.flush();
  assert.equal(f.count().measures, 1);
});

test('1255 current-row promotion, external hidden rows, and short-list transitions update visible rows and button', t => {
  const f = fold(t), row = f.host.children[8];
  assert.equal(row.hidden, true);
  row.setAttribute('aria-current', 'page');
  f.change([{ type: 'attributes', target: row, attributeName: 'aria-current', oldValue: null }]); f.flush();
  assert.equal(row.hidden, false);
  assert.equal(f.button.textContent, '＋ 3 more topics');

  row.removeAttribute('aria-current'); row.hidden = true; delete row.dataset.railFold; row.setAttribute('hidden', '');
  f.change([{ type: 'attributes', target: row, attributeName: 'hidden', oldValue: null }]); f.flush();
  assert.equal(row.dataset.railFold, undefined);
  assert.equal(f.button.textContent, '＋ 2 more topics');

  row.hidden = false; row.removeAttribute('hidden');
  f.change([{ type: 'attributes', target: row, attributeName: 'hidden', oldValue: '' }]); f.flush();
  assert.equal(row.dataset.railFold, 'folded');
  assert.equal(f.button.textContent, '＋ 3 more topics');

  for (const child of [...f.host.children].slice(7)) child.remove();
  f.change([{ type: 'childList', target: f.host }]); f.flush();
  assert.equal(f.button.hidden, true);
});

test('1255 resize notification invalidates and disposal fences late callbacks', t => {
  const f = fold(t);
  f.owner.sizes.callback(); f.flush();
  assert.equal(f.count().measures, 1);
  f.reset(); f.owner.sizes.callback(); assert.equal(f.frames.size, 1);
  f.owner.dispose(); f.flush();
  f.owner.mutations.callback([{ type: 'childList', target: f.host }]);
  f.owner.sizes.callback(); f.owner.soon(); f.flush();
  assert.equal(f.count().measures, 0); assert.equal(f.frames.size, 0);
});

function stars() {
  let callback, scans = 0;
  class Observer { constructor(fn) { callback = fn; } observe() {} }
  const outline = { doc: { defaultView: { MutationObserver: Observer } }, list: { querySelectorAll() { scans++; return []; } }, host: { closest: () => null }, handles: {} };
  const owner = new OutlineDossiers(outline);
  outline.starLists = [owner];
  outline.syncStarLists = OutlineRail.prototype.syncStarLists.bind(outline);
  OutlineRail.prototype.watchStarParents.call(outline);
  return { owner, callback: records => callback(records), scans: () => scans, outline };
}

test('1255 starred-child paint does not rescan topic geometry; parent topology still does', () => {
  const f = stars(), inside = { closest: () => ({}) };
  f.callback([{ type: 'childList', target: inside }]);
  assert.equal(f.scans(), 0);
  const parent = { closest: () => null, getAttribute: () => null };
  f.callback([{ type: 'attributes', attributeName: 'hidden', oldValue: null, target: parent }]);
  assert.equal(f.scans(), 0);
  f.callback([{ type: 'attributes', attributeName: 'hidden', oldValue: '', target: parent }]);
  assert.equal(f.scans(), 1);
  f.callback([{ type: 'childList', target: parent }]);
  assert.equal(f.scans(), 2);
});

test('2057 the three starred lists share one geometry read per parent', () => {
  const f = stars();
  let reads = 0;
  const parent = { dataset: { topicId: 't' }, closest: () => null, getClientRects: () => { reads++; return [{}]; } };
  f.outline.list.querySelectorAll = () => [parent];
  f.outline.handles.bootstrap = { read_formats: { image_stars: ['image-stars-v1'] } };
  f.outline.starLists = [f.owner, new OutlineDossiers(f.outline, { pages: true }), new OutlineDossiers(f.outline, { pictures: true })];
  for (const stars of f.outline.starLists) {
    stars.states.set('t', { id: 't', parent, visible: true, inViewport: false });
  }
  f.outline.syncStarLists();
  assert.equal(reads, 1);
  f.outline.syncStarLists();
  assert.equal(reads, 2, 'a later paint takes a fresh read');
});

test('1255 one refresh takes one current parent scan and retains read results', async () => {
  const f = stars(); assert.deepEqual(await f.owner.refresh(), []);
  assert.equal(f.scans(), 1);
});
