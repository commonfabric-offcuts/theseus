import { withReaderArchive } from './fixtures/reader_archive.mjs';
// Actual outline, topic-list and key-tree owners. This adapter supplies DOM
// structure/events, local storage and read answers only: no browser, geometry,
// subprocess, Core, HTTP, application server or native-input claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as rails from '../web/rails.mjs';
import { instrument } from '../tools/release_speed_probe.mjs';
import { OutlineRail, Opened } from '../web/outline-rail.mjs';
import { sidebarInvalidation } from '../web/sidebar-refresh.mjs';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { Element, matches } from './fixtures/mini_dom.mjs';
import { book, scopeOf } from '../web/outline-order.mjs';
import { KEY_WORDS } from '../web/pane-keys.mjs';
import { RULES } from '../web/interaction-guide.mjs';
import { topicPosition } from '../web/topic-navigation.mjs';
import { OutcomeColorPicker } from '../web/outcome-color-picker.mjs';

class OutlineElement extends Element {
  get ownerDocument() { return this.document; }
  get parentElement() { return this.parent; }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] ?? null; }
  get firstElementChild() { return this.children.find(child => typeof child === 'object') ?? null; }
  get nextElementSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
  get textContent() { return (this.words ?? '') + this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.words = String(value); }
  get text() { return this.textContent; }
  get href() { return this.getAttribute('href') ?? ''; }
  set href(value) { this.setAttribute('href', value); }
  setAttribute(name, value) {
    super.setAttribute(name, value);
    if (name === 'class') this.className = String(value);
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value);
  }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  contains(node) { return node === this || [...this.descendants()].includes(node); }
  after(...nodes) {
    const parent = this.parent;
    for (const node of nodes) { node.remove(); node.parent = parent; }
    parent.children.splice(parent.children.indexOf(this) + 1, 0, ...nodes);
  }
  cloneNode(deep) {
    const copy = this.document.createElement(this.tag);
    Object.assign(copy, { className: this.className, id: this.id, words: this.words, attributes: { ...this.attributes }, dataset: { ...this.dataset } });
    if (deep) copy.append(...this.children.map(child => typeof child === 'string' ? child : child.cloneNode(true)));
    return copy;
  }
  matches(selector) { return selector === ':focus-visible' ? this.document.activeElement === this : matches(this, selector); }
  checkVisibility() {
    if (!this.isConnected) return false;
    for (let at = this; at; at = at.parent) if (at.hidden || at.inert) return false;
    return true;
  }
  getClientRects() { return this.checkVisibility() ? [{}] : []; }
  addEventListener(type, listener, options = false) {
    (this.listeners[type] ??= []).push({ listener, capture: options === true || options?.capture === true });
  }
  removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] ?? []).filter(entry => entry.listener !== listener); }
  focus(options) { this.focusOptions = options; this.document.activeElement = this; emit(this, 'focusin'); }
  blur() { this.document.activeElement = this.document.body; emit(this, 'focusout', { relatedTarget: this.document.body }); }
}

function emit(target, type, options = {}) {
  const event = { type, target, button: 0, detail: 1, defaultPrevented: false, stopped: false, ...options,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  const path = [];
  for (let at = target; at; at = at.parent) path.push(at);
  const call = (node, capture) => {
    for (const entry of node.listeners[type] ?? []) if (entry.capture === capture) entry.listener(event);
    if (!capture) node['on' + type]?.(event);
  };
  for (const node of [...path].reverse()) { call(node, true); if (event.stopped) return event; }
  for (const node of path) { call(node, false); if (event.stopped) break; }
  return event;
}

const memory = () => {
  const values = new Map(), writes = [];
  return { values, writes, get length() { return values.size; }, key: i => [...values.keys()][i], removeItem: key => values.delete(key), getItem: key => values.get(key) ?? null, setItem(key, value) { values.set(key, value); writes.push([key, value]); } };
};
const item = (id, extra = {}) => ({ id, title: 'Outcome ' + id, title_truncated: false, owner_id: 'reader', version: 1, unread: 2, addressed: 0, light: null, conversation_id: null, ...extra });
const contexts = new WeakSet();

async function fixture(t, { storage = memory(), tabStorage = storage, navigation = 'reload', home = false, monograms = null, actor = 'reader', instance = 'fixture-902', phone = false, here = 'w1', outcomes = null, topicRows = null, beforeTopics = null, navigationCurrent = null, openingTiming = null, deferArrival = false } = {}) {
  if (!contexts.has(t)) {
    contexts.add(t);
    const previous = globalThis.document, listeners = new Set(book.listeners), scopes = new Map(book.scopes);
    t.after(() => { globalThis.document = previous; book.listeners = listeners; book.scopes = scopes; });
  }
  const doc = { visibilityState: 'visible', listeners: {}, addEventListener: OutlineElement.prototype.addEventListener,
    removeEventListener: OutlineElement.prototype.removeEventListener };
  doc.createElement = tag => new OutlineElement(tag, doc);
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  doc.body = doc.createElement('body'); doc.body.root = true; doc.activeElement = doc.body;
  doc.getElementById = id => [...doc.body.descendants()].find(node => node.id === id) ?? null;
  withReaderArchive(doc);
  doc.querySelector = selector => selector === '#main > .topic-header' ? null : doc.body.querySelector(selector);
  doc.defaultView = { performance: { getEntriesByType: () => [{ type: navigation }] }, matchMedia: () => ({ matches: phone }), MutationObserver: class { observe() {} disconnect() {} } };
  const create = doc.createElement('button'); create.id = 'new-message';
  for (const drawing of ['pencil', 'folder-plus']) {
    const svg = doc.createElement('svg');
    svg.setAttribute(`data-${drawing}-glyph`, '');
    create.append(svg);
  }
  doc.body.append(create);
  const rail = doc.createElement('aside'); rail.id = 'rail'; rail.className = 'rail'; doc.body.append(rail);
  const host = doc.createElement('div'); host.id = 'outline'; rail.append(host);
  if (monograms) {
    doc.documentElement = { dataset: { oneOutcome: monograms.on ? 'on' : '' } };
    doc.defaultView.ResizeObserver = class { observe() {} disconnect() {} };
    doc.defaultView.performance = { getEntriesByType: () => [{ type: monograms.navigation }] };
    host.style = { removeProperty() {} };
  }
  globalThis.document = doc;
  const reads = [], moves = [], rows = outcomes ?? [item('w1'), item('w2'), item('w3', { unread: 0, cover_waiting: 1 })];
  let refuseTopics = false;
  const read = async (name, args, lane) => {
    reads.push([name, structuredClone(args), lane]);
    const base = { instance_id: instance, next_cursor: null };
    if (name === 'workspaces') {
      const remaining = rows.filter(row => !args.cursor || row.id > args.cursor), page = remaining.slice(0, args.limit);
      return { ...base, items: page, next_cursor: remaining.length > page.length ? page.at(-1).id : null };
    }
    if (name === 'workspace_topics') {
      if (beforeTopics) await beforeTopics(args);
      if (refuseTopics) throw Error('Topics unavailable');
      const all = topicRows?.[args.workspace_id]?.map((item,index)=>({list_position:index+1,archived:false,...item})) ??
        [{ id: 't-' + args.workspace_id, workspace_id: args.workspace_id,
           title: 'Topic ' + args.workspace_id, list_position: 1, state: 'active', archived: false, unread: 0 }];
      const start = args.cursor ? all.findIndex(item => topicPosition(item) === args.cursor) + 1 : 0;
      if (args.cursor) assert.ok(start, 'the continuation names an existing topic position');
      const items = all.slice(start, start + args.limit);
      return { ...base, groups: { done: 0, archived: 0 }, items,
        next_cursor: start + items.length < all.length ? topicPosition(items.at(-1)) : null };
    }
    if (name === 'conversation') return { instance_id: instance, conversation: null };
    if (name === 'stars' || name === 'memory_stars') {
      openingTiming?.starAttempt(name);
      return { ...base, items: [] };
    }
    assert.fail('Unexpected read: ' + name);
  };
  if (storage !== tabStorage)
    await rails.importRailFolds?.({ localStorage: storage, sessionStorage: tabStorage }, { instance_id: instance, actor });
  const outline = new OutlineRail({ host, doc, storage, tabStorage: monograms?.tabStorage ?? tabStorage, read, open: (target, title) => { moves.push([target, title]); return true; } });
  if (monograms) outline.list.before = node => host.insertBefore(node, outline.list);
  const handles = id => ({ bootstrap: { instance_id: instance, actor }, workspaceId: id, workspaceTitle: 'Outcome ' + id,
    route: { kind: 'workspace', id }, navigationCurrent, view: read, api: { command() { assert.fail('Disclosure sent a command'); } } });
  const flush = async () => {
    await outline.reload();
    for (let i = 0; i < 16; i++) await Promise.resolve();
    outline.tree.refresh();
  };
  const arrive = async (id, kind = 'workspace') => {
    outline.begin(true);
    const next = handles(id); next.route = { kind, id: kind === 'topic' ? 't-' + id : id };
    if (kind === 'topic') next.topic = { id: 't-' + id, workspace_id: id, title: 'Topic ' + id, list_position: 1, state: 'active' };
    if (openingTiming) Object.assign(next, { deferOutlineStars: true, api: { ...next.api, openingTiming } });
    outline.ready(next);
    if (openingTiming) outline.startStars(next);
    await flush();
  };
  if (home) {
    const nav = doc.createElement('nav'); nav.id = 'outcome-navigation'; doc.body.append(nav);
    outline.begin(false);
    outline.ready({ ...handles(null), route: { kind: 'root' }, homeOutcomes: { host: nav } });
  } else if (monograms?.home) {
    outline.begin(false);
    outline.ready({ ...handles(null), route: { kind: 'root' } });
  } else if (!openingTiming && !deferArrival) await arrive(here);
  return { outline, doc, storage, reads, moves, rows, arrive, flush,
    outcome: id => outline.outcomes.get(id), click: (node, options) => emit(node, 'click', options),
    key: (node, key, options) => emit(node, 'keydown', { key, ...options }), refuseTopics: () => { refuseTopics = true; } };
}

test('2047 a queued filter read cannot replace a full sidebar read’s result', async t => {
  const { outline } = await fixture(t, { deferArrival: true });
  for (const success of [false, true]) {
    const first = Promise.withResolvers(), loads = [];
    outline.load = dirty => {
      loads.push(dirty);
      return dirty === null ? first.promise : !success;
    };
    const full = outline.reload();
    const topics = id => Object.assign(new Set(['topics']), { sidebar: true, topicWorkspaces: new Set([id]) });
    const second = outline.reload(topics('w2'));
    const third = outline.reload(topics('w3'));
    assert.deepEqual(loads, [null]);
    first.resolve(success);
    const results = await Promise.all([full, second, third]);
    assert.equal(loads.length, 2);
    assert.deepEqual([...loads[1].topicWorkspaces], ['w2', 'w3']);
    assert.deepEqual(results, [success, !success, !success]);
  }
});

test('2047 an interrupted sidebar read rejects only its own callers and the queued full read still runs', async t => {
  const { outline } = await fixture(t, { deferArrival: true });
  const first = Promise.withResolvers(), loads = [];
  outline.load = dirty => {
    loads.push(dirty);
    return loads.length === 1 ? first.promise : true;
  };
  const interrupted = assert.rejects(outline.reload(new Set(['topics'])), /interrupted/);
  const a = outline.reload(new Set(['counts']));
  const b = outline.reload();
  const c = outline.reload(new Set(['topics']));
  first.reject(Error('interrupted'));
  await interrupted;
  assert.deepEqual(await Promise.all([a, b, c]), [true, true, true]);
  assert.equal(loads.length, 2);
  assert.equal(loads[1], null);
});

test('2127 a full reload queued during opening rechecks access to the visible stars', async t => {
  const storage = memory();
  storage.setItem('aim-next.outline-open.' + JSON.stringify(['fixture-902', 'reader']), JSON.stringify({ w1: true }));
  const f = await fixture(t, { openingTiming: { trackStarWork() {} }, storage, outcomes: [item('w1')] });
  const read = f.outline.read, sent = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  f.outline.read = async (name, args, lane) => {
    if (name !== 'outline_star_pages') return read(name, args, lane);
    if (++calls === 1) { sent.resolve(); await release.promise; }
    const page = { instance_id: 'fixture-902', next_cursor: null, items: [] };
    return { ...page, items: args.topic_ids.map(topic_id => calls === 1 ?
      { topic_id, stars: page, memory_stars: page } : { topic_id, error: { code: 'FORBIDDEN' } }) };
  };
  const opening = f.arrive('w1', 'topic');
  f.outline.handles.bootstrap.read_formats = { outline_star_pages: ['outline-star-pages-v1'] };
  await sent.promise;
  const full = f.outline.reload();
  release.resolve();
  await opening;
  assert.equal(await full, false);
  assert.equal(f.outline.dossiers.states.get('t-w1').error.kind, 'forbidden');
});

test('456 the opening star count waits for the first outline topic rows', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opening = new TopicOpeningTiming('switch', {
    clock: () => 0, perf: null, Observer: null, later: callback => callback(),
  });
  const entered = Promise.withResolvers(), topicRows = Promise.withResolvers();
  const storage = memory();
  storage.setItem('aim-next.outline-open.' + JSON.stringify(['fixture-902', 'reader']),
    JSON.stringify({ every: true, marks: {} }));
  const f = await fixture(t, {
    openingTiming: opening, storage, outcomes: [item('w1')],
    beforeTopics: () => { entered.resolve(); return topicRows.promise; },
  });
  const loads = f.arrive('w1', 'topic');
  await entered.promise;
  const reports = [];
  opening.finish({ topicId: 't-w1', messageCount: 1, build: 'fixture', current: () => true,
    starsStarted: Promise.resolve(true), send: report => reports.push(report.star_reads) });
  await Promise.resolve();
  t.mock.timers.tick(400);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(f.reads.map(([name]) => name).filter(name => name.endsWith('stars')), []);
  assert.deepEqual(reports, [], 'an opening with no outline rows yet does not report zero');
  topicRows.resolve();
  await loads;
  t.mock.timers.tick(350);
  await Promise.resolve();
  await Promise.resolve();
  const stars = f.reads.filter(([name]) => name === 'stars' || name === 'memory_stars');
  assert.ok(stars.length > 0);
  assert.deepEqual(reports, [stars.length]);
});

test('957 unconfirmed decoration never refuses the outline or another outcome', async t => {
  const f = await fixture(t, { instance: '957-unconfirmed', outcomes: [
    item('w1', { color: 'blue' }), item('w2', { color: 'unknown', color_revision: 1 }),
    item('w3', { color: 'blue', color_revision: 1 }),
  ] });
  assert.equal(f.outline.list.children.length, 3);
  assert.equal(f.outcome('w1').li.dataset.color, undefined);
  assert.equal(f.outcome('w2').li.dataset.color, undefined);
  assert.equal(f.outcome('w3').li.dataset.color, 'blue');
  f.rows[2].color = 'rose'; await f.flush();
  assert.equal(f.outcome('w3').li.dataset.color, undefined, 'same revision with conflicting color is unconfirmed');
  assert.equal(f.outline.list.children.length, 3);
  f.rows[2].color = null; f.rows[2].color_revision = 0; await f.flush();
  assert.equal(f.outcome('w3').li.dataset.color, 'blue', 'an older valid projection cannot reverse a confirmed choice');
});

test('957 an older workspace response leaves the title usable without offering an unconfirmed picker', async t => {
  const f = await fixture(t, { instance: '957-unconfirmed-title' });
  const title = f.doc.createElement('h1'); title.textContent = 'Readable outcome'; f.doc.body.append(title);
  const picker = new OutcomeColorPicker({ title, api: {}, bootstrap: { instance_id: '957-unconfirmed-title', actor: 'reader' }, workspaceId: 'w1' });
  t.after(() => picker.dispose());
  assert.doesNotThrow(() => picker.paint(item('w1', { color: 'blue' })));
  assert.equal(title.textContent, 'Readable outcome'); assert.equal(picker.root.hidden, true);
  picker.paint(item('w1', { color: 'blue', color_revision: 1 }));
  assert.equal(picker.root.hidden, false); assert.equal(picker.trigger.dataset.color, 'blue');
});

test('1567 count refresh accepts optional needs_you and rejects invalid counts atomically', async t => {
  const instance = '1567-counts';
  const f = await fixture(t, { instance, outcomes: [item('w1'), item('w2')] });
  const build = { unread: 1, addressed: 1 };
  const row = { unread: 2, addressed: 1, build, cover_waiting: 0, light: null };
  const refresh = (first, second = {}) => f.outline.loadCounts(async () => ({
    instance_id: instance, items: [{ ...row, id: 'w1', ...first }, { ...row, id: 'w2', ...second }],
  }), f.outline.handles, () => true);
  const loaded = () => f.outline.pages.loaded.get('w1');
  await refresh({ needs_you: 3, build: { ...build, needs_you: 1 } }, { needs_you: 0 });
  assert.equal(loaded().needs_you, 3);
  assert.equal(loaded().build.needs_you, 1);
  for (const value of [-1, 0.5, null, '1', Number.MAX_SAFE_INTEGER + 1]) {
    for (const bad of [{ needs_you: value }, { build: { ...build, needs_you: value } }]) {
      await assert.rejects(refresh({ needs_you: 4 }, bad), /counts could not be confirmed/);
      assert.equal(loaded().needs_you, 3);
    }
  }
  await assert.rejects(refresh({ unknown: 1 }), /counts could not be confirmed/);
  await refresh({ unread: 5 });
  assert.equal(loaded().unread, 5);
  assert.equal(Object.hasOwn(loaded(), 'needs_you'), false);
  assert.equal(Object.hasOwn(loaded().build, 'needs_you'), false);
});

test('957 unconfirmed count decoration cannot block counts or inherit a previous color revision', async t => {
  const f = await fixture(t, { instance: '957-unconfirmed-counts', outcomes: [item('w1', { color: 'blue', color_revision: 1 })] });
  const counts = extra => ({ id: 'w1', unread: 7, addressed: 0, build: { unread: 0, addressed: 0 }, cover_waiting: 0, light: null, ...extra });
  for (const decoration of [{ color: 'rose' }, { color: 'unknown', color_revision: 2 }, {}]) {
    await f.outline.loadCounts(async () => ({ instance_id: '957-unconfirmed-counts', items: [counts(decoration)] }), f.outline.handles, () => true);
    f.outline.paint();
    assert.equal(f.outcome('w1').item.unread, 7);
    assert.equal(f.outcome('w1').li.dataset.color, undefined);
  }
  await assert.rejects(f.outline.loadCounts(async () => ({ instance_id: '957-unconfirmed-counts', items: [counts({ unread: -1 })] }),
    f.outline.handles, () => true), /counts could not be confirmed/);
});

test('902 disclosure opens and folds two actual topic lists without navigation or an outcome-page read', async t => {
  const f = await fixture(t), second = f.outcome('w2'), third = f.outcome('w3');
  assert.equal(second.topics.hidden, true);
  for (const outcome of [second, third]) {
    assert.ok(outcome.disclosure, 'the outcome has its own disclosure');
    f.click(outcome.disclosure); await f.flush();
    assert.equal(outcome.topics.hidden, false);
    assert.equal(outcome.parts.host.querySelector('a').dataset.topicId, 't-' + outcome.id);
  }
  assert.equal(second.topics.hidden, false, 'opening another outcome keeps this one open');
  f.click(second.disclosure); await f.flush();
  assert.equal(second.topics.hidden, true); assert.equal(third.topics.hidden, false);
  assert.deepEqual(f.moves, []);
  assert.equal(f.reads.some(([name]) => name === 'workspace' || name === 'outcome_light'), false);
  assert.ok(f.reads.some(([name, args]) => name === 'workspace_topics' && args.workspace_id === 'w2'));
});

test('a folded outcome keeps its creation buttons out of the Tab order', async t => {
  const f = await fixture(t);
  const outcome = f.outcome('w2');
  assert.equal(outcome.disclosure.getAttribute('aria-expanded'), 'false');
  assert.deepEqual([outcome.newFolder.tabIndex, outcome.newTopic.tabIndex], [-1, -1]);
  assert.equal(outcome.newTopic.getAttribute('aria-label'), 'New topic in Outcome w2');
});

test('902 disclosure is a separate ordinary Tab button before the name with current expanded and controlled-list attributes', async t => {
  const f = await fixture(t), outcome = f.outcome('w2'), button = outcome.disclosure;
  assert.ok(button, 'disclosure exists');
  assert.deepEqual([button.tagName, button.type, button.tabIndex, button.disabled], ['BUTTON', 'button', 0, false]);
  assert.equal(outcome.row.children[0] === button, true); assert.equal(outcome.row.children[1] === outcome.name, true);
  assert.equal(button.getAttribute('aria-controls'), outcome.topics.id);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(button.getAttribute('aria-label'), 'Open topics in Outcome w2');
  f.click(button, { detail: 0 }); await f.flush();
  assert.equal(button.tabIndex, 0, 'the tree refresh does not remove the disclosure Tab stop');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(button.getAttribute('aria-label'), 'Fold topics in Outcome w2');
  assert.equal(button.querySelector('svg').getAttribute('data-glyph'), 'chevron');
  assert.equal(button.querySelector('svg').getAttribute('aria-hidden'), 'true');
});

test('902 phone topic and home arrival open their current outcome without folding other choices', async t => {
  const f = await fixture(t, { phone: true });
  f.outline.setOpen(f.outcome('w2'), true); await f.flush();
  await f.arrive('w3', 'topic');
  assert.deepEqual(['w1', 'w2', 'w3'].map(id => f.outcome(id).topics.hidden), [false, false, false]);
  f.outline.setOpen(f.outcome('w1'), false); await f.flush();
  await f.arrive('w2');
  assert.deepEqual(['w1', 'w2', 'w3'].map(id => f.outcome(id).topics.hidden), [true, false, false]);
  await f.arrive('w1'); assert.equal(f.outcome('w1').topics.hidden, false, 'arrival reopens the folded current outcome');
});

test('902 reconstruction restores explicit outcome choices for this reader and instance only', async t => {
  const storage = memory(), f = await fixture(t, { storage });
  f.outline.setOpen(f.outcome('w2'), true); f.outline.setOpen(f.outcome('w3'), false); await f.flush();
  const restored = await fixture(t, { storage });
  assert.deepEqual(['w1', 'w2', 'w3'].map(id => restored.outcome(id).topics.hidden), [true, false, true]);
  const otherReader = await fixture(t, { storage, actor: 'other-reader' });
  assert.equal(otherReader.outcome('w2').topics.hidden, true);
  const otherInstance = await fixture(t, { storage, instance: 'other-instance' });
  assert.equal(otherInstance.outcome('w2').topics.hidden, true);
  otherReader.outline.setOpen(otherReader.outcome('w3'), true);
  otherInstance.outline.setOpen(otherInstance.outcome('w3'), true);
  assert.equal(storage.values.size, 3, 'each reader/instance manual preference has its own record');
  restored.outline.setOpen(restored.outcome('w2'), false); await restored.flush();
  const foldedLast = await fixture(t, { storage });
  assert.equal(foldedLast.outcome('w2').topics.hidden, true, 'fold w2 last, then reconstruct: the fold was actually saved');
});

test('902 malformed or denied storage leaves controls usable and keeps page choices', async t => {
  for (const storage of [
    { getItem: () => '{broken', setItem() { throw Error('full'); } },
    { getItem() { throw Error('denied'); }, setItem() { throw Error('denied'); } },
  ]) {
    const f = await fixture(t, { storage });
    f.outline.setOpen(f.outcome('w2'), true); await f.flush(); await f.arrive('w3');
    assert.equal(f.outcome('w2').topics.hidden, false);
    f.outline.setOpen(f.outcome('w2'), false); await f.flush();
    assert.equal(f.outcome('w2').topics.hidden, true);
  }
});

test('902 only explicit boolean preferences are admitted and new outcomes default folded', () => {
  const storage = { getItem: () => '{"w1":true,"w2":false,"w3":"open","w4":1}', setItem() {} };
  const opened = new Opened(storage, 'fixture');
  assert.deepEqual(['w1', 'w2', 'w3', 'w4', 'new'].map(id => opened.isOpen(id, 'current')), [true, false, false, false, false]);
  assert.equal(opened.isOpen('current', 'current'), true);
});

test('902 New still shows every matching outcome open without overwriting kept folds', async t => {
  const f = await fixture(t);
  f.outline.setOpen(f.outcome('w1'), false); f.outline.setOpen(f.outcome('w2'), true); await f.flush();
  const saved = [...f.storage.values];
  for (const [chip, shown] of [[f.outline.onlyNew, ['w1', 'w2']]]) {
    f.click(chip); await f.flush();
    assert.deepEqual([...f.outline.outcomes.values()].filter(o => !o.li.hidden).map(o => o.id), shown);
    for (const id of shown) assert.equal(f.outcome(id).topics.hidden, false);
    assert.deepEqual([...f.storage.values], saved);
    f.click(chip); await f.flush();
    assert.deepEqual(['w1', 'w2', 'w3'].map(id => f.outcome(id).topics.hidden), [true, false, true]);
  }
});

test('902 actual tree arrows and Command arrows keep their expansion and child-focus grammar', async t => {
  const f = await fixture(t), second = f.outcome('w2');
  second.name.focus(); f.key(second.name, 'ArrowRight'); await f.flush();
  assert.equal(second.topics.hidden, false);
  f.key(second.name, 'ArrowRight'); assert.equal(f.doc.activeElement === second.balloon, true);
  f.key(second.balloon, 'ArrowRight'); assert.equal(f.doc.activeElement === second.newTopic, true);
  f.key(second.newTopic, 'ArrowLeft'); assert.equal(f.doc.activeElement === second.name, true);
  f.key(second.name, 'ArrowLeft'); await f.flush(); assert.equal(second.topics.hidden, true);
  f.key(second.name, 'ArrowRight', { metaKey: true }); await f.flush(); assert.equal(second.topics.hidden, false);
  f.key(second.name, 'ArrowLeft', { metaKey: true }); await f.flush(); assert.equal(second.topics.hidden, true);
  assert.deepEqual(f.moves, []);
});

test('1128 the arrow keys reach both paginated closed-topic groups’ More buttons', async t => {
  const f = await fixture(t), outcome = f.outcome('w1');
  f.outline.setOpen(outcome, true);
  await f.flush();
  const rail = outcome.rail;
  const [active, done, archived] = rail.lists;
  const page = { instance_id: active.pages.instanceId, next_cursor: null };
  active.pages.accept({ ...page, items: [], groups: { done: 2, archived: 2 } });
  for (const list of [done, archived]) {
    const topic = {
      id: 't-' + list.name, title: list.name, workspace_id: outcome.id, list_position: 1,
      state: list === done ? 'done' : 'active', archived: list === archived,
    };
    list.details.open = true;
    list.pages.accept({ ...page, items: [topic], next_cursor: topicPosition(topic) });
  }
  rail.paint();
  f.outline.tree.refresh();

  const lastDone = done.host.querySelector('a[data-href]');
  const lastArchived = archived.host.querySelector('a[data-href]');
  assert.equal(done.more.hidden, false);
  assert.equal(archived.more.hidden, false);
  lastDone.focus();
  f.key(lastDone, 'ArrowDown');
  assert.ok(f.doc.activeElement === done.more, 'Down from the last Done topic reaches More Done');
  f.key(done.more, 'ArrowDown');
  assert.ok(f.doc.activeElement === lastArchived, 'Down from More Done reaches the first Archived topic');
  f.key(lastArchived, 'ArrowDown');
  assert.ok(f.doc.activeElement === archived.more, 'Down from the last Archived topic reaches More Archived');
  f.key(archived.more, 'ArrowUp');
  assert.ok(f.doc.activeElement === lastArchived, 'Up from More Archived returns to the last Archived topic');
});

test('921 Shift-Command sets the default for later outcomes and keeps subsequent fold exceptions', async t => {
  const f = await fixture(t);
  f.key(f.outcome('w2').name, 'ArrowRight', { metaKey: true, shiftKey: true }); await f.flush();
  assert.equal([...f.outline.outcomes.values()].every(o => !o.topics.hidden), true);
  f.rows.push(item('w4')); await f.flush();
  assert.equal(f.outcome('w4').topics.hidden, false, 'open all includes outcomes first encountered later');
  f.outline.setOpen(f.outcome('w2'), false); await f.flush();
  const rebuilt = await fixture(t, { storage: f.storage });
  assert.equal(rebuilt.outcome('w2').topics.hidden, true, 'a later individual fold is a kept exception');
  assert.equal(rebuilt.outcome('w3').topics.hidden, false, 'the all-open default is kept too');
  f.key(f.outcome('w2').name, 'ArrowLeft', { metaKey: true, shiftKey: true }); await f.flush();
  assert.equal([...f.outline.outcomes.values()].every(o => o.topics.hidden), true);
  await f.arrive('w3');
  assert.deepEqual(['w1', 'w2', 'w3', 'w4'].map(id => f.outcome(id).topics.hidden), [true, true, true, true]);
});

test('921 a fold in one tab survives another tab arriving in a different outcome', async t => {
  const storage = memory(), a = await fixture(t, { storage });
  a.outline.setOpen(a.outcome('w3'), true); await a.flush();
  const b = await fixture(t, { storage });
  assert.equal(b.outcome('w3').topics.hidden, false);
  a.outline.setOpen(a.outcome('w3'), false); await a.flush();
  await b.arrive('w2', 'topic');
  const reconstructed = await fixture(t, { storage });
  assert.equal(reconstructed.outcome('w3').topics.hidden, true, 'arrival must not write back the other tab’s stale open choice');
  assert.equal(b.outcome('w3').topics.hidden, true, 'the navigating tab paints the merged choices');
  assert.equal(reconstructed.outcome('w2').topics.hidden, true, 'desktop arrival does not replace a missing choice with an automatic open');
});

test('921 Shift-Command open-all includes the five outcomes beyond the first twenty', async t => {
  const outcomes = Array.from({ length: 25 }, (_, i) => item('w' + String(i + 1).padStart(2, '0')));
  const f = await fixture(t, { outcomes, here: 'w01' });
  assert.equal(f.outline.pages.items.length, 20); assert.equal(f.outcome('w21'), undefined);
  f.key(f.outcome('w02').name, 'ArrowRight', { metaKey: true, shiftKey: true }); await f.flush();
  assert.equal(f.outline.more.hidden, false); await f.outline.more.onclick();
  for (const id of ['w21', 'w22', 'w23', 'w24', 'w25']) {
    assert.equal(f.outcome(id).topics.hidden, false, id + ' arrives open');
    assert.equal(f.outcome(id).disclosure.getAttribute('aria-expanded'), 'true');
  }
  assert.deepEqual(f.reads.filter(([name]) => name === 'workspaces').at(-1)[1], { limit: 20, cursor: 'w20' });
  assert.equal(f.outline.more.hidden, true); assert.deepEqual(f.moves, []);
});

test('921 the Keys legend and guide describe arrival without folding other outcomes', () => {
  const keys = KEY_WORDS.find(([name]) => name === 'Return')[1];
  const guide = RULES.find(([name]) => name === 'Moving through the panes')[1];
  for (const words of [keys, guide]) {
    assert.doesNotMatch(words, /folding every other|tidies/);
    assert.match(words, /without folding/);
  }
});

test('921 legacy choices migrate without reserving an outcome id for the all-open default', () => {
  const storage = memory(); storage.setItem('outline', JSON.stringify({ every: true, marks: false, '*': true, w2: false }));
  const opened = new Opened(storage, 'outline');
  assert.deepEqual(['every', 'marks', '*', 'w2', 'new'].map(id => opened.isOpen(id)), [true, false, true, false, false]);
  opened.set('w1', true);
  const rebuilt = new Opened(storage, 'outline');
  assert.deepEqual(['every', 'marks', '*', 'w2', 'new'].map(id => rebuilt.isOpen(id)), [true, false, true, false, false]);
  rebuilt.all(true); rebuilt.set('every', false);
  const all = new Opened(storage, 'outline');
  assert.equal(all.isOpen('new'), true); assert.equal(all.isOpen('every'), false);
});

test('921 failed tab saves remain on the page and merge same-tab choices when storage recovers', () => {
  const storage = memory(), save = storage.setItem; let full = false;
  storage.setItem = (key, value) => { if (full) throw Error('full'); save(key, value); };
  const a = new Opened(storage, 'outline'), b = new Opened(storage, 'outline');
  a.set('w1', true); full = true; a.set('w1', false); a.set('w2', true);
  assert.equal(a.isOpen('w1'), false); assert.equal(a.isOpen('w2'), true);
  full = false; b.set('w3', false); a.set('w4', true);
  const rebuilt = new Opened(storage, 'outline');
  assert.deepEqual(['w1', 'w2', 'w3', 'w4'].map(id => rebuilt.isOpen(id)), [false, true, false, true]);
});

test('902 plain name presses toggle disclosure and 1041 Option presses dim in place', async t => {
  const f = await fixture(t, { here: 'w2' }), second = f.outcome('w2');
  f.outline.setOpen(second, true); await f.flush();
  f.click(second.name); assert.equal(second.topics.hidden, true);
  f.click(second.name, { detail: 0 });
  await f.flush(); assert.equal(second.topics.hidden, false);
  assert.deepEqual(f.moves, []);
  const reads = f.reads.length;
  const beforeCommand = JSON.stringify(f.outline.dimming.choices.value);
  assert.equal(f.click(second.name, { metaKey: true }).defaultPrevented, false, 'Command belongs to the browser');
  assert.equal(JSON.stringify(f.outline.dimming.choices.value), beforeCommand);
  assert.equal(f.moves.length, 0);
  const modified = f.click(second.name, { altKey: true });
  assert.equal(modified.defaultPrevented, true); assert.equal(f.moves.length, 0);
  assert.equal(second.li.dataset.dimmed, 'true'); assert.equal(second.topics.hidden, false);
  f.click(second.name, { altKey: true }); assert.equal(second.li.dataset.dimmed, 'false');
  f.click(second.name, { altKey: true, shiftKey: true });
  assert.equal(second.li.dataset.dimmed, 'false'); assert.equal(f.outcome('w3').li.dataset.dimmed, 'true');
  assert.equal(f.moves.length, 0); assert.equal(f.reads.length, reads);
});

test('902 phone name taps expand and fold while the balloon opens the outcome', async t => {
  const f = await fixture(t, { phone: true, here: 'w2' }), second = f.outcome('w2');
  f.click(second.disclosure); await f.flush();
  let drawerLinks = 0; f.outline.host.addEventListener('click', event => { if (event.target.closest('a[data-href]')) drawerLinks++; });
  const first = f.click(second.name); await f.flush();
  assert.equal(first.stopped, true); assert.equal(second.topics.hidden, false);
  assert.deepEqual(f.moves, []); assert.equal(drawerLinks, 0);
  f.click(second.name); await f.flush();
  assert.equal(second.topics.hidden, true);
  assert.equal(f.moves.length, 0); assert.equal(drawerLinks, 0);
  f.click(second.balloon);
  assert.deepEqual(f.moves, [[{ kind: 'workspace', id: 'w2' }, 'Outcome w2']]);
  assert.equal(second.topics.hidden, true); assert.equal(f.moves.length, 1); assert.equal(drawerLinks, 1);
});

test('902 disclosure arrows, Command arrows and Return on a phone name act in place', async t => {
  const f = await fixture(t, { phone: true, here: 'w2' }), second = f.outcome('w2');
  assert.ok(second.disclosure);
  for (const metaKey of [false, true]) {
    const right = f.key(second.disclosure, 'ArrowRight', { metaKey }); await f.flush();
    assert.equal(right.defaultPrevented, true); assert.equal(second.topics.hidden, false);
    f.key(second.disclosure, 'ArrowLeft', { metaKey }); await f.flush(); assert.equal(second.topics.hidden, true);
  }
  assert.deepEqual(f.moves, []);
  f.click(second.name, { detail: 0 }); await f.flush();
  assert.equal(second.topics.hidden, false); assert.deepEqual(f.moves, []);
});

test('1284 name opens a different outcome and leaves its topics open for both click and Return', async t => {
  const f = await fixture(t, { phone: true, outcomes: [item('w1'), item('w2', { conversation_id: 'c2' })] });
  const other = f.outcome('w2');
  assert.equal(other.name.dataset.href, '?topic=c2');
  assert.equal(other.name.dataset.href, other.balloon.dataset.href);
  assert.equal(other.name.hasAttribute('title'), false);
  assert.equal(other.topics.hidden, true);
  for (const detail of [1, 0]) {
    const event = f.click(other.name, { detail }); await f.flush();
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.stopped, false, 'a navigation reaches the phone drawer');
    assert.equal(other.topics.hidden, false);
    assert.deepEqual(f.moves.pop(), [{ kind: 'topic', id: 'c2' }, 'Outcome w2']);
  }
  assert.equal(f.outcome('w1').topics.hidden, false);
  assert.deepEqual(f.moves, []);
});

test('1284 an ordinary topic in the same outcome still opens its page, where the name only folds', async t => {
  const f = await fixture(t, { outcomes: [item('w1', { conversation_id: 'home' })] });
  await f.arrive('w1', 'topic');
  const row = f.outcome('w1');
  assert.equal(row.name.hasAttribute('aria-current'), false);
  f.click(row.name); await f.flush();
  assert.deepEqual(f.moves, [[{ kind: 'topic', id: 'home' }, 'Outcome w1']]);
  assert.equal(row.topics.hidden, false);
  f.outline.handles.route = { kind: 'topic', id: 'home' };
  f.outline.handles.topic = { ...f.outline.handles.topic, id: 'home', kind: 'conversation' };
  f.outline.paint();
  assert.equal(row.name.getAttribute('aria-current'), 'page');
  for (const detail of [1, 0]) {
    assert.equal(f.click(row.name, { detail }).stopped, true);
    assert.equal(row.topics.hidden, detail === 1);
  }
  await f.arrive('w1', 'conversation');
  assert.equal(f.click(row.name).stopped, true);
  assert.equal(f.moves.length, 1);
});

test('1284 name follows the balloon as the destination changes and modified presses leave disclosure alone', async t => {
  const f = await fixture(t);
  const row = f.outcome('w2');
  assert.equal(row.name.dataset.href, '?workspace=w2');
  for (const options of [{ metaKey: true }, { ctrlKey: true }, { button: 1 }]) {
    assert.equal(f.click(row.name, options).defaultPrevented, false);
  }
  assert.equal(row.topics.hidden, true);
  assert.deepEqual(f.moves, []);
  f.click(row.name);
  assert.deepEqual(f.moves.pop(), [{ kind: 'workspace', id: 'w2' }, 'Outcome w2']);
  await f.flush();
  row.rail.pages.conversation = { id: 'new-home', unread: 2, kind: 'conversation' };
  f.outline.paintConversation(row);
  assert.equal(row.name.dataset.href, '?topic=new-home&at=unread');
  assert.equal(row.name.dataset.href, row.balloon.dataset.href);
  f.click(row.name);
  assert.deepEqual(f.moves, [[{ kind: 'topic', id: 'new-home', at: 'unread' }, 'Outcome w2']]);
});

test('1291 the outcome name and balloon skip other people’s Conversation questions', async t => {
  const f = await fixture(t);
  const row = f.outcome('w2');
  f.click(row.disclosure); await f.flush();
  const other = { actor_id: 'agent', message_id: 'other', since_ms: 1 };
  row.rail.pages.conversation = { id: 'home', kind: 'conversation', unread: 0, asks: [other],
    waiting_on: ['agent'], wait_counts: { questions: 0, to_accept: 0 } };
  f.outline.paintConversation(row);
  assert.deepEqual(f.outline.conversationTarget(row), { kind: 'topic', id: 'home' });
  for (const link of [row.balloon, row.name]) {
    assert.equal(link.dataset.href, '?topic=home');
    f.click(link);
    assert.deepEqual(f.moves.pop(), [{ kind: 'topic', id: 'home' }, 'Outcome w2']);
  }
});

test('1291 Conversation gives unread priority and resolves personal waits on arrival', async t => {
  const f = await fixture(t);
  const row = f.outcome('w2');
  f.click(row.disclosure); await f.flush();
  const mine = (message_id, since_ms) => ({ actor_id: 'reader', message_id, since_ms });
  const topic = row.rail.pages.conversation = { id: 'home', kind: 'conversation', unread: 1,
    asks: [{ actor_id: 'agent', message_id: 'other' }, { ...mine('held', 1), withheld: true },
      { ...mine('checked', 2), checking: true }, mine('later', 4), mine('first', 3)] };
  const target = () => f.outline.conversationTarget(row);
  assert.deepEqual(target(), { kind: 'topic', id: 'home', at: 'unread' });
  topic.unread = 0;
  assert.deepEqual(target(), { kind: 'topic', id: 'home', at: 'waiting' });
  f.outline.paintConversation(row);
  for (const link of [row.name, row.balloon]) assert.equal(link.dataset.href, '?topic=home&at=waiting');
  topic.asks = topic.asks.slice(0, 1);
  topic.wait_counts = { questions: 0, to_accept: 1 };
  assert.deepEqual(target(), { kind: 'topic', id: 'home', at: 'waiting' });
});

test('46 an outcome badge follows the first unread topic in the loaded rail order', async t => {
  const topics = [
    { id: 'read', title: 'Read', unread: 0, list_position: 3 },
    { id: 'unread-a', title: 'Unread A', unread: 2, list_position: 2 },
    { id: 'unread-b', title: 'Unread B', unread: 1, list_position: 1 },
  ].map(row => ({ ...row, workspace_id: 'w2', state: 'active' }));
  const f = await fixture(t, { topicRows: { w2: topics } }), outcome = f.outcome('w2');
  f.click(outcome.disclosure); await f.flush();
  book.learn(scopeOf('w2'), { ids: ['read', 'unread-b', 'unread-a'], revision: 1 });
  const topicIds = [];
  for (const row of outcome.parts.host.children) {
    if (row.matches('a[data-topic-id]')) topicIds.push(row.dataset.topicId);
    else {
      assert.ok(topicIds.length && row.classList.contains('ol-dossiers') && !row.firstChild);
      assert.equal(row.dataset.parentTopicId, topicIds.at(-1), 'empty star lists follow their topic');
    }
  }
  assert.deepEqual(topicIds, ['read', 'unread-b', 'unread-a']);
  f.click(outcome.disclosure); await f.flush();
  const beforeReads = f.reads.length, beforeWrites = f.storage.writes.length;
  const badge = outcome.unreadMark.querySelector('.rail-pip');
  f.click(badge);
  assert.deepEqual(f.moves, [[{ kind: 'topic', id: 'unread-b', at: 'unread' }, 'Unread B']]);
  assert.equal(f.reads.length, beforeReads);
  assert.equal(f.storage.writes.length, beforeWrites);
});

test('83 a cold outcome badge waits for topics and opens the first unread in rail order', async t => {
  let releaseTopics;
  const response = new Promise(resolve => { releaseTopics = resolve; });
  const topics = [
    { id: 'read', title: 'Read', unread: 0, list_position: 3 },
    { id: 'unread-a', title: 'Unread A', unread: 2, list_position: 2 },
    { id: 'unread-b', title: 'Unread B', unread: 1, list_position: 1 },
  ].map(row => ({ ...row, workspace_id: 'w2', state: 'active' }));
  const f = await fixture(t, { topicRows: { w2: topics },
    beforeTopics: ({workspace_id}) => workspace_id === 'w2' ? response : undefined,
  }), outcome = f.outcome('w2');
  book.learn(scopeOf('w2'), { ids: ['read', 'unread-b', 'unread-a'], revision: 1 });
  assert.equal(outcome.rail, null);
  const beforeWrites = f.storage.writes.length;
  const badge = outcome.unreadMark.querySelector('.rail-pip');
  f.click(badge);
  assert.deepEqual(f.moves, [], 'the home does not open while the first read is pending');
  releaseTopics();
  await outcome.rail.loading;
  assert.deepEqual(f.moves, [[{ kind: 'topic', id: 'unread-b', at: 'unread' }, 'Unread B']]);
  assert.equal(f.reads.filter(([name, args]) => name === 'workspace_topics' && args.workspace_id === 'w2').length, 1);
  assert.equal(f.storage.writes.length, beforeWrites);
});

test('83 a cold phone outcome badge opens its home after a confirmed empty rail', async t => {
  let releaseTopics;
  const response = new Promise(resolve => { releaseTopics = resolve; });
  const f = await fixture(t, { phone: true, topicRows: { w2: [] },
    beforeTopics: ({workspace_id}) => workspace_id === 'w2' ? response : undefined,
  }), outcome = f.outcome('w2');
  const beforeWrites = f.storage.writes.length;
  const press = f.click(outcome.unreadMark.querySelector('.rail-pip'));
  assert.equal(press.stopped, true, 'keep the phone drawer open while topics are pending');
  assert.deepEqual(f.moves, []);
  releaseTopics();
  await outcome.rail.loading;
  assert.deepEqual(f.moves, [[{ kind: 'workspace', id: 'w2' }, 'Outcome w2']]);
  assert.equal(outcome.topics.hidden, true);
  assert.equal(f.storage.writes.length, beforeWrites);
});

for (const hasUnread of [true, false]) {
  test('83 the badge checks a continuation before ' + (hasUnread ? 'opening the first unread topic' : 'using the outcome fallback'), async t => {
    let releasePage;
    const nextPage = new Promise(resolve => { releasePage = resolve; });
    const topics = Array.from({length: 23}, (_, index) => ({ id: 'position-' + (23 - index),
      title: 'Topic ' + (23 - index), workspace_id: 'w2', state: 'active', list_position: 23 - index,
      unread: hasUnread && index === 21 ? 1 : 0 }));
    const f = await fixture(t, { topicRows: { w2: topics }, beforeTopics(args) {
      if (args.workspace_id === 'w2' && args.cursor) return nextPage;
    } });
    const outcome = f.outcome('w2');
    f.click(outcome.unreadMark.querySelector('.rail-pip'));
    await outcome.rail.loading;
    assert.deepEqual(f.moves, [], 'a full read page with a continuation cannot establish emptiness');
    assert.ok(outcome.rail.loading, 'the next page is being read');
    releasePage();
    await outcome.rail.loading;
    assert.deepEqual(f.moves, hasUnread ? [[{kind:'topic', id:'position-2', at:'unread'}, 'Topic 2']]
      : [[{kind:'workspace', id:'w2'}, 'Outcome w2']]);
    assert.equal(f.reads.filter(([name,args]) => name === 'workspace_topics' && args.workspace_id === 'w2').length, 2);
  });
}

test('83 a failed cold read leaves the current page and allows retry from the badge', async t => {
  let fail = true;
  const f = await fixture(t, { topicRows: { w2: [] }, beforeTopics({workspace_id}) {
    if (workspace_id === 'w2' && fail) throw Error('Topics unavailable');
  } });
  const outcome = f.outcome('w2'), badge = outcome.unreadMark.querySelector('.rail-pip');
  f.click(badge);
  await outcome.rail.loading;
  assert.deepEqual(f.moves, []);
  fail = false;
  f.click(badge);
  await outcome.rail.loading;
  assert.deepEqual(f.moves, [[{ kind: 'workspace', id: 'w2' }, 'Outcome w2']]);
});

test('83 a new navigation while a cold badge awaits its read wins', async t => {
  let releaseTopics;
  const response = new Promise(resolve => { releaseTopics = resolve; });
  const f = await fixture(t, { topicRows: { w2: [] },
    beforeTopics: ({workspace_id}) => workspace_id === 'w2' ? response : undefined,
  });
  const outcome = f.outcome('w2');
  f.click(outcome.unreadMark.querySelector('.rail-pip'));
  f.click(f.outcome('w3').balloon);
  releaseTopics();
  await outcome.rail.loading;
  assert.deepEqual(f.moves, [[{ kind: 'workspace', id: 'w3' }, 'Outcome w3']]);
});

test('83 local navigation supersedes a cold badge even without a shell departure', async t => {
  let releaseTopics, landingSerial = 0;
  const response = new Promise(resolve => { releaseTopics = resolve; });
  const f = await fixture(t, {
    topicRows: { w2: [{ id: 'unread', title: 'Unread', workspace_id: 'w2', state: 'active', unread: 1 }] },
    beforeTopics: ({workspace_id}) => workspace_id === 'w2' ? response : undefined,
    navigationCurrent() {
      const chosen = landingSerial;
      return () => chosen === landingSerial;
    },
  });
  const outcome = f.outcome('w2');
  f.click(outcome.unreadMark.querySelector('.rail-pip'));
  landingSerial++;
  releaseTopics();
  await outcome.rail.loading;
  assert.deepEqual(f.moves, [], 'the earlier badge does not take over a new in-place Reader view');
});

test('902 a refused topic read keeps the disclosed outcome and exposes the existing retry', async t => {
  const f = await fixture(t), second = f.outcome('w2');
  f.refuseTopics(); assert.ok(second.disclosure); f.click(second.disclosure); await f.flush();
  assert.equal(second.topics.hidden, false); assert.equal(second.disclosure.getAttribute('aria-expanded'), 'true');
  assert.equal(second.parts.retry.hidden, false); assert.match(second.parts.message.textContent, /Topics unavailable.*Retry topics/);
  assert.deepEqual(f.moves, []);
});


test('944 desktop balloon navigation, topic arrival and reconstruction preserve manual disclosure', async t => {
  const storage = memory(), f = await fixture(t, { storage });
  assert.deepEqual(['w1','w2','w3'].map(id=>f.outcome(id).topics.hidden), [true,true,true], 'desktop reload without a choice stays folded');
  assert.equal(storage.writes.length, 0, 'initial arrival writes no disclosure');
  f.click(f.outcome('w2').disclosure); await f.flush();
  const before = storage.writes.length;
  f.click(f.outcome('w3').balloon); await f.arrive('w3');
  assert.deepEqual(f.moves.at(-1)[0], {kind:'workspace',id:'w3'});
  assert.deepEqual(['w1','w2','w3'].map(id=>f.outcome(id).topics.hidden), [true,false,true]);
  await f.arrive('w3','topic');
  assert.equal(storage.writes.length, before, 'balloon and topic arrival never write an open mark');
  const restored = await fixture(t, {storage,here:'w3'});
  assert.deepEqual(['w1','w2','w3'].map(id=>restored.outcome(id).topics.hidden), [true,false,true]);
  restored.click(restored.outcome('w2').disclosure); await restored.flush();
  const folded = storage.writes.length;
  await restored.arrive('w2','topic');
  assert.equal(restored.outcome('w2').topics.hidden, true, 'current outcome remains explicitly folded');
  assert.equal(storage.writes.length, folded);
  assert.equal((await fixture(t,{storage,here:'w2'})).outcome('w2').topics.hidden, true, 'reload does not reopen the current outcome');
});


const waitingRows981 = {
  w1: [{ id:'q981',workspace_id:'w1',title:'Quiet topic',state:'active',unread:0 }],
  w2: [{ id:'a981',workspace_id:'w2',title:'A topic waiting on the reader',state:'waiting',waiting_on:['reader'],unread:0 }],
  w3: [{ id:'c981',workspace_id:'w3',title:'A dossier cover waiting on the reader',state:'active',cover_waiting:1,unread:0 }],
};
const waitingOutcomes981 = () => [item('w1'),item('w2',{light:{light:'waiting',short:{kind:'asks',count:1}}}),item('w3',{cover_waiting:1})];
const tick981 = async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const topic981 = (f,w)=>f.outcome(w).parts.host.querySelector('a');

test('372 desktop uses the waiting pill and topic row, with no hidden cycle control',async t=>{
  const asks=[{actor_id:'reader',message_id:'m-372-old',since_ms:1},{actor_id:'reader',message_id:'m-372-next',since_ms:2}];
  const f=await fixture(t,{outcomes:[item('w2',{light:{light:'waiting',short:{kind:'asks',count:2}}})],
    topicRows:{w2:[{id:'t372-pill',workspace_id:'w2',title:'Waiting topic',state:'active',unread:0,asks}]}});
  f.outline.setOpen(f.outcome('w2'),true);await f.flush();
  assert.equal(f.outcome('w2').waiting,null);assert.equal(f.outline.list.querySelector('.ol-waiting'),null);
  assert.equal(f.outline.waitingCount.textContent,'2');f.click(f.outline.onlyWaiting);await tick981();
  const row=topic981(f,'w2');assert.equal(row.dataset.dimmed,'false');
  f.click(row);f.click(row);
  assert.deepEqual(f.moves.map(([target])=>target.message),['m-372-old','m-372-next']);
});

test('1380 the Outline keeps pointer focus quiet and rings the same row on keyboard return', async t => {
  const f = await fixture(t, { phone: true });
  const { name } = f.outcome('w1');
  f.outline.drawerOpened(false);
  assert.equal(f.doc.activeElement, name);
  assert.deepEqual(name.focusOptions, { preventScroll: true, focusVisible: true });
  f.click(name);
  assert.equal(f.doc.activeElement, name);
  assert.deepEqual(name.focusOptions, { preventScroll: true, focusVisible: false });
  for (const pointer of [false, true, false, true]) {
    f.outline.drawerOpened(pointer);
    assert.equal(f.doc.activeElement, name);
    assert.deepEqual(name.focusOptions, { preventScroll: true, focusVisible: !pointer });
  }
  f.key(name, 'ArrowDown');
  const next = f.doc.activeElement;
  assert.notEqual(next, name);
  assert.deepEqual(next.focusOptions, { preventScroll: true, focusVisible: true });
  f.key(next, 'ArrowUp');
  assert.equal(f.doc.activeElement, name);
  assert.deepEqual(name.focusOptions, { preventScroll: true, focusVisible: true });
});

test('372 phone drawer retains its visible cycle control and loses it on desktop resize',async t=>{
  const f=await fixture(t,{phone:true,outcomes:[item('w2',{light:{light:'waiting',short:{kind:'asks',count:2}}})]});
  const outcome=f.outcome('w2');assert.ok(outcome.waiting);assert.equal(outcome.waiting.hidden,false);
  const button=outcome.waiting;button.focus();
  f.doc.defaultView.matchMedia=()=>({matches:false});f.outline.paint();
  assert.equal(outcome.waiting,null);assert.equal(f.doc.activeElement,outcome.name);
  assert.deepEqual(outcome.name.focusOptions, { preventScroll: true, focusVisible: false });
  f.doc.defaultView.matchMedia=()=>({matches:true});f.outline.paint();
  assert.ok(outcome.waiting);assert.notEqual(outcome.waiting,button);
});

test('117 the phone Waiting control preserves an existing notice when its read or navigation hits a script fault', async t => {
  const f = await fixture(t, { phone: true, outcomes: [item('w1', { light: { light: 'waiting', short: { kind: 'asks', count: 1 } } })] });
  const log = t.mock.method(console, 'error', () => {});
  const waiting = f.outcome('w1').waiting;
  const refusal = Object.assign(Error('This question is unavailable.'), { code: 'FORBIDDEN' });
  const fault = new TypeError('question opener is undefined');
  f.outline.read = async () => { throw refusal; };
  await waiting.onclick();
  assert.equal(f.outline.message.textContent, refusal.message);

  f.outline.read = async () => { throw fault; };
  await waiting.onclick();
  assert.equal(f.outline.message.textContent, refusal.message);
  assert.equal(f.outline.message.hidden, false);

  f.outline.read = async () => ({ facts: [
    { kind: 'ask', topic_id: 't-w1', message_id: 'm-first', ms: 1, title: 'Waiting topic' },
  ] });
  f.outline.open = async () => { throw fault; };
  await waiting.onclick();
  assert.equal(f.outline.message.textContent, refusal.message);
  assert.deepEqual(log.mock.calls.map(call => call.arguments[0]), [fault, fault]);
  assert.equal(f.outcome('w1').asking, false);
});

test('981 waiting keeps every row and manual fold, paints said/cover waits and preserves its count without a read',async t=>{
  const f=await fixture(t,{outcomes:waitingOutcomes981(),topicRows:waitingRows981});
  for(const id of ['w1','w2','w3'])f.outline.setOpen(f.outcome(id),true);
  await f.flush();
  const rows=['w1','w2','w3'].map(id=>f.outcome(id)),links=rows.map(o=>o.parts.host.querySelector('a'));
  const count=f.outline.waitingCount.textContent,reads=f.reads.length,saved=JSON.stringify([...f.storage.values]);
  f.click(f.outline.onlyWaiting);await tick981();
  assert.deepEqual(rows.map(o=>o.li.hidden),[false,false,false],'no outcome disappears');
  assert.deepEqual(rows.map(o=>o.topics.hidden),[false,false,false],'no disclosure changes');
  assert.deepEqual(links.map(link=>link.dataset.dimmed),['true','false','false'],'said and cover waiting rows keep their original eligibility');
  assert.deepEqual(rows.map(o=>o.li.dataset.dimmed),['true','false','false']);
  assert.equal(f.outline.waitingCount.textContent,count);assert.equal(count,'2');
  assert.equal(f.reads.length,reads,'paint-only pill does not reread outcomes or topic lists');
  assert.equal(JSON.stringify([...f.storage.values]),saved);
  f.click(f.outline.onlyWaiting);await tick981();
  assert.ok(links.every(link=>link.dataset.dimmed==='false'));assert.equal(f.reads.length,reads);
  assert.equal(JSON.stringify([...f.storage.values]),saved);
});

test('981 waiting preserves a folded matching outcome and nonmatching folds instead of opening the rail',async t=>{
  const f=await fixture(t,{outcomes:waitingOutcomes981(),topicRows:waitingRows981});
  f.outline.setOpen(f.outcome('w1'),false);f.outline.setOpen(f.outcome('w2'),true);f.outline.setOpen(f.outcome('w3'),false);await f.flush();
  const folds=['w1','w2','w3'].map(id=>f.outcome(id).topics.hidden),saved=JSON.stringify([...f.storage.values]);
  f.click(f.outline.onlyWaiting);await tick981();
  assert.deepEqual(['w1','w2','w3'].map(id=>f.outcome(id).topics.hidden),folds);
  assert.deepEqual(['w1','w2','w3'].map(id=>f.outcome(id).li.hidden),[false,false,false]);
  f.click(f.outline.onlyWaiting);await tick981();assert.equal(JSON.stringify([...f.storage.values]),saved);
});

test('981 waiting composes with saved sets and0 without writing or replacing either set',async t=>{
  const f=await fixture(t,{outcomes:waitingOutcomes981(),topicRows:waitingRows981});
  for(const id of ['w1','w2','w3'])f.outline.setOpen(f.outcome(id),true);await f.flush();
  const dim=f.outline.dimming;dim.choices.toggle('w3','c981');dim.choices.select(2);dim.choices.toggle('w2','a981');dim.choices.select(1);dim.paint();
  const saved=JSON.stringify(dim.choices.value),writes=f.storage.writes.length;
  assert.ok(topic981(f,'w1'),'quiet topic exists before the pill');
  f.click(f.outline.onlyWaiting);await tick981();
  assert.equal(topic981(f,'w1').dataset.dimmed,'true');assert.equal(topic981(f,'w3').dataset.dimmed,'false','1003 reader wait overrides the saved layer');
  assert.equal(topic981(f,'w2').dataset.dimmed,'false');assert.equal(JSON.stringify(dim.choices.value),saved);assert.equal(f.storage.writes.length,writes);
  dim.choices.select(0);dim.paint();assert.equal(topic981(f,'w1').dataset.dimmed,'true','0 bypasses saved sets only');assert.equal(topic981(f,'w3').dataset.dimmed,'false');
  dim.choices.select(1);dim.paint();f.click(f.outline.onlyWaiting);await tick981();
  assert.equal(topic981(f,'w1').dataset.dimmed,'false');assert.equal(topic981(f,'w3').dataset.dimmed,'false');assert.equal(JSON.stringify(dim.choices.value),saved);
});

test('981 existing row waiting markers repaint without changing saved-set contents',async t=>{
  const f=await fixture(t,{outcomes:waitingOutcomes981(),topicRows:waitingRows981});
  f.outline.setOpen(f.outcome('w1'),true);await f.flush();const row=topic981(f,'w1');assert.ok(row,'quiet row exists before the pill');f.click(f.outline.onlyWaiting);await tick981();
  const dim=f.outline.dimming,saved=JSON.stringify(dim.choices.value);
  assert.equal(row.dataset.dimmed,'true');row.setAttribute('data-cover-waiting','');dim.paintRows();assert.equal(row.dataset.dimmed,'false');
  row.removeAttribute('data-cover-waiting');const state=f.doc.createElement('span');state.className='topic-state mine';row.append(state);dim.paintRows();assert.equal(row.dataset.dimmed,'false');
  state.remove();dim.paintRows();assert.equal(row.dataset.dimmed,'true');assert.equal(JSON.stringify(dim.choices.value),saved);
});

test('1005 topic pages and outcome homes consume one persistent rail; clearing current keeps rows until read',async t=>{
 const f=await fixture(t),outcome=f.outcome('w1'),rail=outcome.rail,nodes=[...outcome.parts.host.children];
 const bootstrap=f.outline.bootstrap,topic={id:'t-w1',workspace_id:'w1',title:'Topic w1',list_position:1,state:'active'};
 assert.equal(f.outline.topicsFor(bootstrap,topic,20),rail);assert.equal(f.outline.topicsFor(bootstrap,{...topic,title:'New title'},20),rail);
 assert.deepEqual(outcome.parts.host.children,nodes);rail.updateCurrent(null);
 assert.deepEqual(outcome.parts.host.children,nodes);assert.equal(nodes[0].getAttribute('aria-current'),null);
 await f.arrive('w2');assert.equal(f.outcome('w1').rail,rail);assert.deepEqual(outcome.parts.host.children,nodes);
});

test('1538 plain monogram presses use the name destination, even from a topic in the selected outcome', async t => {
  const f = await fixture(t, { phone: true, monograms: { on: true },
    outcomes: [item('w1', { conversation_id: 'home' }), item('w2')] });
  const { outline, moves } = f;
  const first = outline.single.tiles.get('w1'), legacy = outline.single.tiles.get('w2');
  await f.arrive('w1', 'topic');
  for (const detail of [1, 0]) {
    f.click(first, { detail });
    await Promise.resolve();
    assert.deepEqual(moves.pop(), [{ kind: 'topic', id: 'home' }, 'Outcome w1']);
  }
  outline.handles.route.id = 'home';
  f.click(legacy, { metaKey: true });
  assert.deepEqual([...outline.single.open], ['w1', 'w2']);
  f.click(first);
  assert.deepEqual([...outline.single.open], ['w1']);
  f.click(legacy, { shiftKey: true });
  f.key(legacy, ' ');
  assert.deepEqual(moves, [], 'already there, range and toggle only affect the list');
  f.click(legacy);
  await Promise.resolve();
  assert.deepEqual(moves, [[{ kind: 'workspace', id: 'w2' }, 'Outcome w2']]);
  assert.deepEqual([...outline.single.open], ['w2']);
});

test('1538 choosing the current monogram cancels an earlier unread badge lookup', async t => {
  const topics = Promise.withResolvers();
  const f = await fixture(t, { monograms: { on: false }, topicRows: { w2: [] },
    beforeTopics: ({ workspace_id }) => workspace_id === 'w2' ? topics.promise : undefined });
  const second = f.outcome('w2');
  const badge = second.unreadMark.querySelector('.rail-pip');
  assert.ok(badge);
  f.click(badge);
  f.doc.documentElement.dataset.oneOutcome = 'on';
  f.outline.paint();
  f.click(f.outline.single.tiles.get('w1'));
  topics.resolve();
  await second.rail.loading;
  assert.deepEqual([...f.outline.single.open], ['w1']);
  assert.deepEqual(f.moves, [], 'the delayed lookup must not take over the current outcome');
});

test('1538 a refused or superseded move never replaces the remembered monogram selection', async t => {
  const { outline, storage } = await fixture(t, { monograms: { on: true }, phone: true });
  const strip = outline.single;
  const saved = storage.getItem(strip.key);
  outline.open = async () => false;
  await outline.pressMonogram('w2', 'only');
  assert.deepEqual([...strip.open], ['w1']);
  assert.equal(storage.getItem(strip.key), saved);
  const pending = Promise.withResolvers();
  outline.open = () => pending.promise;
  const move = outline.pressMonogram('w2', 'only');
  await outline.pressMonogram('w3', 'toggle');
  pending.resolve(true);
  await move;
  assert.deepEqual([...strip.open], ['w1', 'w3']);
});

test('1543 a late refusal restores the previous stack, saved choice and range anchor only for that press', async t => {
  const { outline, flush, storage } = await fixture(t, { monograms: { on: true } });
  const strip = outline.single;
  const refusals = [];
  outline.open = (target, title, restore) => { refusals.push(restore); return true; };
  await outline.pressMonogram('w3', 'toggle');
  const saved = storage.getItem(strip.key);
  outline.setFilter('waiting');
  await outline.pressMonogram('w2', 'only');
  assert.deepEqual([...strip.open], ['w2']);
  assert.equal(outline.filter, null);
  assert.equal(refusals.shift()(), true);
  assert.deepEqual([...strip.open], ['w1', 'w3']);
  assert.equal(strip.id, 'w3');
  assert.equal(strip.anchor, 'w3');
  assert.equal(outline.filter, 'waiting');
  assert.equal(storage.getItem(strip.key), saved);

  await outline.pressMonogram('w2', 'only');
  await outline.pressMonogram('w3', 'toggle');
  assert.equal(refusals.shift()(), false, 'a newer rail gesture wins');
  assert.deepEqual([...strip.open], ['w2', 'w3']);
  assert.deepEqual(JSON.parse(storage.getItem(strip.key)), ['w2', 'w3']);
  await flush();
});

test('1543 overlapping plain presses restore the original choice if neither move lands', async t => {
  const { outline, flush, storage, arrive } = await fixture(t, { monograms: { on: true } });
  const strip = outline.single, saved = storage.getItem(strip.key);
  const refusals = [];
  outline.open = (target, title, restore) => { refusals.push(restore); return true; };
  for (const next of ['w2', 'w3']) {
    await outline.pressMonogram('w2', 'only');
    const queued = outline.pressMonogram(next, 'only');
    assert.equal(refusals.shift()(), false, 'the older press cannot restore over the queue');
    await queued;
    assert.deepEqual([...strip.open], [next]);
    await flush();
    assert.equal(refusals.shift()(), true);
    assert.deepEqual([...strip.open], ['w1']);
    assert.equal(storage.getItem(strip.key), saved);
  }

  await outline.pressMonogram('w2', 'only');
  await arrive('w2');
  assert.equal(refusals.shift()(), false, 'arrival commits the selection even if the strip survives');
  await outline.pressMonogram('w3', 'only');
  await flush();
  assert.equal(refusals.shift()(), true);
  assert.deepEqual([...strip.open], ['w2']);
  assert.deepEqual(JSON.parse(storage.getItem(strip.key)), ['w2']);
});

test('1543 a rejected toggle of the sole pending choice leaves recovery intact', async t => {
  const { outline, flush, storage, click } = await fixture(t, { monograms: { on: true } });
  const strip = outline.single, saved = storage.getItem(strip.key);
  let refuse;
  outline.open = (target, title, restore) => { refuse = restore; return true; };
  await outline.pressMonogram('w2', 'only');
  click(strip.tiles.get('w2'), { metaKey: true });
  assert.deepEqual([...strip.open], ['w2']);
  await flush();
  assert.equal(refuse(), true);
  assert.deepEqual([...strip.open], ['w1']);
  assert.equal(storage.getItem(strip.key), saved);
});

test('1543 a queued press rejected by the first guard also rolls back the unsettled move', async t => {
  const { outline, flush, storage } = await fixture(t, { monograms: { on: true } });
  const strip = outline.single, saved = storage.getItem(strip.key);
  outline.open = () => true;
  await outline.pressMonogram('w2', 'only');
  await flush();
  outline.open = () => false;
  await outline.pressMonogram('w3', 'only');
  assert.deepEqual([...strip.open], ['w1']);
  assert.equal(storage.getItem(strip.key), saved);
});

test('1543 a refusal before the opener resolves prevents a later optimistic selection', async t => {
  const { outline, storage } = await fixture(t, { monograms: { on: true } });
  const strip = outline.single, saved = storage.getItem(strip.key);
  outline.open = (target, title, restore) => { restore(); return true; };
  await outline.pressMonogram('w2', 'only');
  assert.deepEqual([...strip.open], ['w1']);
  assert.equal(storage.getItem(strip.key), saved);
});

test('1538 single and stacked trees hide outcome disclosures until the strip is turned off', async t => {
  const f = await fixture(t, { monograms: { on: true } });
  assert.equal(f.outcome('w1').disclosure.hidden, true);
  f.outline.pressMonogram('w2', 'toggle');
  assert.equal(f.outline.list.hasAttribute('data-stacked'), true);
  for (const id of ['w1', 'w2']) assert.equal(f.outcome(id).disclosure.hidden, true);
  f.doc.documentElement.dataset.oneOutcome = '';
  f.outline.paint();
  for (const id of ['w1', 'w2']) {
    assert.equal(f.outcome(id).disclosure.hidden, false);
    assert.equal(f.outcome(id).disclosure.disabled, false);
  }
});

test('1505 clearing an empty New filter keeps the selected tree, scroll memory and range anchor', async t => {
  const f = await fixture(t, { outcomes: ['w1', 'w2', 'w3'].map(id => item(id, { unread: 0 })) });
  const { doc, outline, storage } = f;
  doc.documentElement = { dataset: { oneOutcome: 'on' } };
  doc.defaultView.ResizeObserver = class { observe() {} disconnect() {} };
  outline.list.before = node => outline.host.insertBefore(node, outline.list);
  outline.host.style = { removeProperty() {} };
  outline.paint();
  outline.pressMonogram('w2', 'only');
  await f.flush();
  const strip = outline.single, saved = storage.getItem(strip.key);
  strip.scrolls.set('w2', 90);
  outline.setFilter('new');
  await f.flush();
  assert.equal(outline.empty.hidden, false);
  outline.setFilter(null);
  assert.equal(storage.getItem(strip.key), saved);
  assert.deepEqual([...outline.single.open], ['w2']);
  assert.equal(outline.single.scrolls.get('w2'), 90);
  assert.equal(outline.single.anchor, 'w2');
});

test('1505 scoped read marks load the newly visible unread tree without changing the saved set', async t => {
  const ids = ['w1', 'w2', 'w3'];
  const f = await fixture(t, {
    monograms: { on: true, navigation: 'navigate' },
    outcomes: ids.map(id => item(id, { unread: 1 })),
    topicRows: Object.fromEntries(ids.map(id => [id, [
      { id: 't-' + id, title: id, workspace_id: id, unread: 1, state: 'active' },
    ]])),
  });
  const { outline, storage } = f;
  outline.pressMonogram('w1', 'only');
  outline.setFilter('new');
  await f.flush();
  const saved = storage.getItem(outline.single.key);
  const topicReads = id => f.reads.filter(([name, args]) => name === 'workspace_topics' && args.workspace_id === id).length;
  assert.deepEqual([...outline.single.open], ['w1']);
  assert.equal(topicReads('w2'), 0);
  const view = outline.handles.view;
  outline.handles.view = (name, args, lane) => name !== 'workspace_counts' ? view(name, args, lane) : Promise.resolve({
    instance_id: outline.bootstrap.instance_id,
    items: args.workspace_ids.map(id => ({ id, unread: id === 'w1' ? 0 : 1,
      addressed: 0, cover_waiting: 0, light: null, build: { unread: 0, addressed: 0 } })),
  });
  const dirty = sidebarInvalidation([{ scope: { kind: 'actor' },
    items: [{ resource_kind: 'mark', resource_id: 't-w1' }] }], outline.changeContext());
  assert.deepEqual([...dirty.topicWorkspaces], ['w1']);
  assert.equal(await outline.reload(dirty), true);
  assert.deepEqual([...outline.single.open], ['w2']);
  assert.equal(topicReads('w2'), 1);
  assert.ok(f.outcome('w2').parts.host.querySelector('a[data-topic-id="t-w2"]'));
  assert.equal(await outline.reload(dirty), true);
  assert.equal(topicReads('w2'), 1, 'another mark outside the open tree does not reload it');
  assert.equal(topicReads('w3'), 0, 'other closed unread trees remain lazy');
  assert.equal(storage.getItem(outline.single.key), saved);
  outline.setFilter(null);
  assert.deepEqual([...outline.single.open], ['w1']);
});

test('1505 a reloaded document restores the exact set once, then explicit On includes the current topic', async t => {
  const storage = memory(), tabStorage = memory();
  tabStorage.setItem('aim-next.monograms.["fixture-902","reader"]', '["w2"]');
  const f = await fixture(t, { storage, monograms: { on: true, navigation: 'reload', tabStorage } });
  const { doc, outline } = f;
  assert.deepEqual([...outline.single.open], ['w2']);
  doc.documentElement.dataset.oneOutcome = '';
  outline.paint();
  await f.arrive('w3', 'topic');
  doc.documentElement.dataset.oneOutcome = 'on';
  outline.paint();
  assert.deepEqual([...outline.single.open], ['w2', 'w3']);
  assert.deepEqual(JSON.parse(storage.getItem(outline.single.key)), ['w2', 'w3']);
});

test('1505 first enable after reloading with the switch Off also includes the current outcome', async t => {
  const storage = memory(), tabStorage = memory();
  tabStorage.setItem('aim-next.monograms.["fixture-902","reader"]', '["w2"]');
  const f = await fixture(t, { storage, monograms: { on: false, navigation: 'reload', tabStorage } });
  f.doc.documentElement.dataset.oneOutcome = 'on';
  f.outline.paint();
  assert.deepEqual([...f.outline.single.open], ['w1', 'w2']);
});

const monogramKey = 'aim-next.monograms.["fixture-902","reader"]';
const selection = store => JSON.parse(store.getItem(monogramKey));
const inTab = (t, storage, tabStorage, navigation, here = 'w1', home = false) =>
  fixture(t, { storage, here, monograms: { on: true, navigation, tabStorage, home } });

test('1610 reload and history keep this tab’s single or stacked choice after a second tab changes', async t => {
  const device = memory(), a = memory(), b = memory();
  const first = await inTab(t, device, a, 'navigate');
  const second = await inTab(t, device, b, 'navigate', 'w2');
  assert.deepEqual(selection(device), ['w2']);
  assert.deepEqual(selection(a), ['w1']);
  assert.deepEqual([...(await inTab(t, device, a, 'reload')).outline.single.open], ['w1']);
  await first.outline.pressMonogram('w3', 'toggle');
  assert.deepEqual(selection(device), ['w1', 'w3']);
  await second.outline.pressMonogram('w1', 'toggle');
  assert.deepEqual(selection(b), ['w2', 'w1']);
  for (const type of ['reload', 'back_forward']) {
    const restored = await inTab(t, device, a, type, 'w2');
    assert.deepEqual([...restored.outline.single.open], ['w1', 'w3']);
    assert.deepEqual(selection(device), ['w2', 'w1'], 'restoring is not a new choice');
  }
});

test('1610 a restored stack reveals the current topic even when its outcome comes second', async t => {
  const device = memory(), tab = memory();
  device.setItem(monogramKey, '["w2"]');
  tab.setItem(monogramKey, '["w1","w3"]');
  for (const type of ['reload', 'back_forward']) {
    const { single } = (await inTab(t, device, tab, type, 'w3')).outline;
    assert.deepEqual([...single.open], ['w1', 'w3']);
    assert.equal(single.id, 'w3');
    assert.deepEqual(selection(tab), ['w1', 'w3']);
    assert.deepEqual(selection(device), ['w2']);
  }
});

test('1610 a fresh destination replaces both inherited and device selections, then arrivals add', async t => {
  const device = memory(), tab = memory();
  device.setItem(monogramKey, '["w2"]');
  tab.setItem(monogramKey, '["w3"]');
  const f = await inTab(t, device, tab, 'navigate', 'w1');
  assert.deepEqual([...f.outline.single.open], ['w1']);
  assert.deepEqual(selection(tab), ['w1']);
  assert.deepEqual(selection(device), ['w1']);
  await f.arrive('w2', 'topic');
  assert.deepEqual([...f.outline.single.open], ['w1', 'w2']);
  assert.deepEqual(selection(tab), ['w1', 'w2']);
  assert.deepEqual(selection(device), ['w1', 'w2']);
});

test('1610 home copies last used once, before any destination opens a rail', async t => {
  const device = memory(), tab = memory();
  tab.setItem(monogramKey, '["w3"]');
  device.setItem(monogramKey, '["w1","w2"]');
  const f = await inTab(t, device, tab, 'navigate', null, true);
  assert.deepEqual(selection(tab), ['w1', 'w2']);
  device.setItem(monogramKey, '["w3"]');
  await f.arrive('w1', 'topic');
  assert.deepEqual([...f.outline.single.open], ['w1', 'w2']);
  assert.deepEqual(selection(tab), ['w1', 'w2']);
  assert.deepEqual(selection(device), ['w3']);
});

test('1610 absent or malformed tab state on reload never reads another tab’s choice', async t => {
  const device = memory(), tab = memory();
  device.setItem(monogramKey, '["w2"]');
  for (const value of ['null', '{', '[42,null]']) {
    tab.setItem(monogramKey, value);
    const f = await inTab(t, device, tab, 'reload');
    assert.deepEqual([...f.outline.single.open], ['w1']);
    assert.deepEqual(selection(tab), ['w1']);
    device.setItem(monogramKey, '["w2"]');
  }
});

test('1626 Waiting follows private totals even when no active outcomes are listed', async t => {
  const { outline } = await fixture(t, { outcomes: [], here: null });
  const people = outline.peopleRail;
  const update = count => people.refreshPrivateWaiting({
    ...outline.handles,
    view: async () => ({ instance_id: outline.handles.bootstrap.instance_id, count }),
  }, () => true);
  await update(1);
  outline.setFilter('waiting');
  assert.equal(outline.waitingCount.textContent,'1');
  assert.equal(outline.empty.hidden,true);
  await update(0);
  assert.equal(outline.empty.hidden,false);
  assert.equal(outline.empty.textContent,'Nothing is waiting on you.');
  await update(1);
  assert.equal(outline.empty.hidden,true);
  outline.setFilter(null);
  assert.equal(outline.empty.hidden,false);
  assert.equal(outline.empty.textContent,'No outcomes are available yet.');
});

// Supply the two vertical offsets only. The native driver checks real geometry.
async function linkedTopic(t, options = {}) {
  const f = await fixture(t, { navigation: 'navigate', deferArrival: true, ...options });
  const rail = f.outline.host.closest('.rail'), frames = [];
  f.doc.defaultView.requestAnimationFrame = callback => frames.push(callback);
  rail.scrollTop = 0;
  rail.getBoundingClientRect = () => ({ top: 10 });
  const notices = f.doc.createElement('div');
  notices.id = 'page-notices';
  notices.offsetHeight = 30;
  rail.prepend(notices);
  await f.arrive('w3', 'topic');
  f.outcome('w3').row.getBoundingClientRect = () => ({ top: 710 });
  return { ...f, rail, paint: () => frames.splice(0).forEach(callback => callback()) };
}

test('2040 reveal only the fresh topic outcome once without moving focus or the source tab', async t => {
  const device = memory(), a = memory(), b = memory();
  const parent = await fixture(t, { storage: device, tabStorage: a, navigation: 'navigate' });
  parent.outline.setAll(true);
  await parent.flush();
  const before = [...a.values];
  const child = await linkedTopic(t, { storage: device, tabStorage: b });
  const active = child.doc.activeElement;
  child.paint();
  assert.deepEqual(child.rows.filter(r => !child.outcome(r.id).topics.hidden).map(r => r.id), ['w3']);
  assert.equal(child.rail.scrollTop, 670);
  assert.equal(child.doc.activeElement, active);
  assert.deepEqual([...a.values], before);
  child.rail.scrollTop = 123;
  await child.flush();
  child.paint();
  assert.equal(child.rail.scrollTop, 123, 'live reload leaves the rail alone');
  await child.arrive('w2', 'topic');
  child.paint();
  assert.equal(child.rail.scrollTop, 123, 'in-place arrival keeps the rail scroll');
  assert.equal(child.outcome('w2').topics.hidden, true);
});

test('2040 the reader, a later run, Home and restored choices take precedence over initial reveal', async t => {
  for (const type of ['pointerdown', 'wheel', 'keydown', 'move']) {
    const f = await linkedTopic(t);
    f.rail.scrollTop = 88;
    if (type === 'move') await f.arrive('w1', 'topic');
    else emit(f.rail, type);
    f.paint();
    assert.equal(f.rail.scrollTop, 88, type);
  }
  const tabStorage = memory();
  tabStorage.setItem('aim-next.outline-open.["fixture-902","reader"]', JSON.stringify({ every: false, marks: { w2: true } }));
  for (const options of [{ tabStorage }, { navigation: 'reload' }, { navigation: 'back_forward' }, { phone: true }]) {
    const f = await linkedTopic(t, options);
    f.paint();
    assert.equal(f.rail.scrollTop, 0);
    if (options.tabStorage) {
      assert.equal(f.outcome('w2').topics.hidden, false);
      assert.equal(f.outcome('w3').topics.hidden, true);
    }
  }
  const home = await fixture(t, { navigation: 'navigate', home: true });
  await home.arrive('w2', 'topic');
  assert.equal(home.outcome('w2').topics.hidden, true);
});

test('2055 two tabs retain independent outcomes, folders, topic folds and scroll across two returns', async t => {
  const storage = memory(), a = memory(), b = memory();
  const scope = JSON.stringify(['fixture-902', 'reader']);
  storage.setItem('aim-next.outline-open.' + scope, JSON.stringify({ every: true, marks: {} }));
  storage.setItem('aim-next.folder-open.' + scope, '{"old":true}');
  const first = await fixture(t, { storage, tabStorage: a, navigation: 'navigate' });
  const device = [...storage.values];
  const second = await fixture(t, { storage, tabStorage: b, navigation: 'navigate', here: 'w2' });
  const visible = f => ['w1', 'w2', 'w3'].filter(id => !f.outcome(id).topics.hidden);
  assert.deepEqual(visible(first), ['w1', 'w2', 'w3']);
  assert.deepEqual(visible(second), ['w2']);
  assert.equal(first.outline.folderOpened.isOpen('old'), true);
  assert.equal(second.outline.folderOpened.isOpen('old'), false);
  const scrollport = second.outline.host.closest('.rail');
  scrollport.scrollTop = 147;
  second.outline.folderOpened.set('folder', true);
  second.outcome('w2').rail.keep('done', true);
  second.outcome('w2').fold.writeStored(true);
  const saved = [...b.values];
  for (let round = 0; round < 2; round++) {
    second.doc.visibilityState = 'hidden';
    second.outline.shown();
    first.outline.setAll(true);
    await first.flush();
    first.outline.folderOpened.set('folder', false);
    first.outcome('w2').rail.keep('done', false);
    first.outcome('w2').fold.writeStored(false);
    first.outline.setAll(false);
    await first.flush();
    second.doc.visibilityState = 'visible';
    second.outline.shown();
    await second.flush();
    assert.deepEqual(visible(second), ['w2']);
    assert.equal(scrollport.scrollTop, 147);
    assert.equal(second.outline.folderOpened.isOpen('folder'), true);
    assert.equal(second.outcome('w2').rail.kept().done, true);
    assert.equal(second.outcome('w2').fold.readStored(), true);
    assert.deepEqual([...b.values], saved);
  }
  const firstReload = await fixture(t, { storage, tabStorage: a });
  assert.deepEqual(visible(firstReload), []);
  assert.equal(firstReload.outline.folderOpened.isOpen('old'), true);
  const reload = await fixture(t, { storage, tabStorage: b, here: 'w2' });
  assert.deepEqual(visible(reload), ['w2']);
  assert.equal(reload.outline.folderOpened.isOpen('folder'), true);
  assert.equal(reload.outcome('w2').rail.kept().done, true);
  reload.outline.setOpen(reload.outcome('w2'), false);
  assert.deepEqual(visible(await fixture(t, { storage, tabStorage: b, here: 'w2', navigation: 'back_forward' })), []);
  assert.deepEqual([...storage.values], device);
});

test('2055 denied tab storage retains page choices without using device storage', async t => {
  const storage = memory();
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  const f = await fixture(t, { storage, tabStorage: blocked, navigation: 'navigate' });
  f.outline.setOpen(f.outcome('w3'), true);
  f.outline.folderOpened.set('folder', true);
  await f.arrive('w2');
  assert.equal(f.outline.isOpen('w3'), true);
  assert.equal(f.outline.folderOpened.isOpen('folder'), true);
  assert.equal(storage.writes.length, 0);
});

test('2055 initial reads follow open rows, independent of folded outcomes and older topics', async t => {
  async function sample(open, history) {
    const tabStorage = memory(), storage = memory();
    const ids = Array.from({ length: 10 }, (_, i) => 'view-' + i);
    const topics = Object.fromEntries(ids.map(id => [id, Array.from({ length: history }, (_, i) => ({
      id: id + '-topic-' + i, workspace_id: id, title: 'Field note ' + i, state: 'active',
      unread: 0, list_position: history - i,
    }))]));
    const key = 'aim-next.outline-open.' + JSON.stringify(['fixture-902', 'reader']);
    storage.setItem(key, JSON.stringify({ every: true, marks: {} }));
    tabStorage.setItem(key, JSON.stringify(Object.fromEntries(ids.slice(0, open).map(id => [id, true]))));
    const f = await fixture(t, { storage, tabStorage, here: ids[0], outcomes: ids.map(id => item(id)), topicRows: topics });
    const lists = f.reads.filter(([name]) => name === 'workspace_topics').map(([, args]) => args);
    assert.deepEqual([...new Set(lists.map(args => args.workspace_id))].sort(), ids.slice(0, open));
    assert(lists.every(args => !args.cursor && args.limit <= 20));
    const totals = {};
    for (const [name] of f.reads) totals[name] = (totals[name] ?? 0) + 1;
    t.diagnostic(JSON.stringify({ open, history, totals }));
    return totals;
  }
  for (const open of [1, 4]) assert.deepEqual(await sample(open, 400), await sample(open, 20));
});

test('2055 Home first inherits the old flat outcome map, keeps edits and never seeds a second tab', async t => {
  const storage = memory(), tabStorage = memory();
  const key = 'aim-next.outline-open.' + JSON.stringify(['fixture-902', 'reader']);
  storage.setItem(key, '{"w1":false,"w3":true}');
  const home = await fixture(t, { storage, tabStorage, home: true, navigation: 'navigate' });
  const { opened } = home.outline.menus.home;
  assert.equal(opened.isOpen('w3'), true);
  assert.equal(opened.isOpen('w1', 'w1'), false);
  opened.set('w2', true);
  await home.arrive('w1');
  assert.deepEqual(home.rows.filter(r => !home.outcome(r.id).topics.hidden).map(r => r.id), ['w2', 'w3']);
  const other = await fixture(t, { storage, tabStorage: memory(), here: 'w2', navigation: 'navigate' });
  assert.deepEqual(other.rows.filter(r => !other.outcome(r.id).topics.hidden).map(r => r.id), ['w2']);
});

test('2055 the actual release probe seed preserves all visible rows and reads through repeated visits', async t => {
  // The probe installs this exact function at document creation, including on
  // delayed visits in the same tab. Only the synchronous storage seed runs here.
  const seed = new Function('localStorage', 'sessionStorage', 'window', 'document',
    '(' + instrument.toString() + ')({ instance: "fixture-902", actor: "reader" });');
  const storage = memory(), tabStorage = memory();
  const options = { storage, tabStorage, navigation: 'navigate' };
  const visit = async (label, options) => {
    seed(options.storage, options.tabStorage, {}, { addEventListener() {} });
    const f = await fixture(t, options);
    const opened = f.rows.filter(r => !f.outcome(r.id).topics.hidden).map(r => r.id);
    const reads = f.reads.filter(([name]) => name === 'workspace_topics').map(([, args]) => args.workspace_id);
    const totals = {};
    for (const [name] of f.reads) totals[name] = (totals[name] ?? 0) + 1;
    t.diagnostic(JSON.stringify({ label, opened, reads, totals }));
    assert.deepEqual(opened, ['w1', 'w2', 'w3']);
    assert.deepEqual([...new Set(reads)].sort(), opened);
    return { f, reads };
  };
  const first = await visit('cold', options);
  assert.equal(first.f.outline.opened.every, true);
  assert.equal(first.f.outline.opened.marks.size, 0);
  assert.deepEqual((await visit('reload', { ...options, navigation: 'reload' })).reads, first.reads);
  const second = await visit('reseed', options);
  assert.deepEqual(second.reads, first.reads);
  second.f.outline.setOpen(second.f.outcome('w2'), false);
  seed(storage, tabStorage, {}, { addEventListener() {} });
  const next = await fixture(t, options);
  assert.equal(next.outcome('w2').topics.hidden, true, 'the old seed cannot overwrite this tab again');
  const fresh = await fixture(t, { ...options, tabStorage: memory(), here: 'w3' });
  assert.deepEqual(fresh.rows.filter(r => !fresh.outcome(r.id).topics.hidden).map(r => r.id), ['w3']);
});
