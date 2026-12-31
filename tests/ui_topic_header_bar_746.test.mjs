import test from 'node:test';
import assert from 'node:assert/strict';
import * as dossierWaits from '../web/dossier-waits.mjs';
import { TopicHeaderBar, oldestCoverWait, placeTopicPeople, topicPeopleFit } from '../web/topic-header-bar.mjs';

test('the header subtracts only active roots dismissed at the current cover revision', () => {
  const { visibleWaitTotal } = dossierWaits;
  const dismissal = new Map([['old-wait', 0], ['answered', 2], ['other-topic', 4]]);
  const counts = { questions: 1, to_accept: 1 };
  const roots = [{ root_id: 'old-wait', cover_revision: 0 }, { root_id: 'active', cover_revision: 1 }];
  assert.equal(visibleWaitTotal(counts, roots, dismissal), 1);
  assert.equal(visibleWaitTotal(counts, [{ ...roots[0], cover_revision: 1 }, roots[1]], dismissal), 2);
  assert.equal(visibleWaitTotal({ questions: 1, to_accept: 0 }, [roots[1]], dismissal), 1);
});

test('an omitted array retains complete waiting roots only at the same commit', () => {
  const { retainWaitingRoots } = dossierWaits;
  const previous = { waiting_roots: [{ root_id: 'old-wait', cover_revision: 3 }] };
  const pending = { wait_counts: { questions: 0, to_accept: 1 } };
  assert.deepEqual(retainWaitingRoots(previous, pending, true), { ...pending, ...previous });
  assert.equal(retainWaitingRoots(previous, pending, false), pending);
  const empty = { ...pending, waiting_roots: [] };
  assert.equal(retainWaitingRoots(previous, empty, true), empty);
});

test('desktop topic people start with waiting agents, then unread, then the reader last', () => {
  const people = ['rest', 'reader', 'later', 'unread', 'oldest', 'most'];
  const waiting = { most: { count: 3 }, oldest: { count: 1 }, later: { count: 1 }, reader: { count: 8 } };
  const oldest = new Map([['oldest', 1], ['later', 2]]);
  assert.deepEqual(placeTopicPeople(people, [], waiting, { unread: 2 }, oldest, 'reader', new Set()),
    ['most', 'oldest', 'later', 'unread', 'rest', 'reader']);
});

test('new waits move forward without changing the other pills’ relative order', () => {
  const previous = ['a', 'b', 'c', 'd', 'reader'];
  const people = ['d', 'c', 'reader', 'b', 'a'];
  const update = (waiting, promote) => placeTopicPeople(people, previous, waiting, { d: 3 }, new Map(), 'reader', new Set(promote));
  assert.deepEqual(update({ c: { count: 1 } }, []), previous);
  assert.deepEqual(update({ c: { count: 1 } }, ['c']), ['c', 'a', 'b', 'd', 'reader']);
  assert.deepEqual(update({}, []), previous);
});

test('the sum and unread mark on More count toward the single row’s width', () => {
  const widths = [52, 55, 63, 59];
  assert.equal(topicPeopleFit(widths, 247, () => 27), 4);
  assert.equal(topicPeopleFit(widths, 165, () => 34), 2);
  assert.equal(topicPeopleFit(widths, 155, index => index === 2 ? 49 : 29), 1);
  assert.equal(topicPeopleFit(widths, 50, () => 35), 0);
});

test('the aggregate uses loaded cover source times, with dossier order as the fallback', () => {
  const destinations = ['first-dossier', 'second-dossier'];
  const times = new Map([['first-dossier', 120], ['second-dossier', 110]]);
  assert.equal(oldestCoverWait(destinations, id => times.get(id)), 'second-dossier');
  times.delete('first-dossier');
  assert.equal(oldestCoverWait(destinations, id => times.get(id)), 'first-dossier');
});

function makeHeaderHarness({ trayWidth = 400, pillWidth = 60, moreWidth = 64, clampInChips = false,
  finePointer = true, knowledge, knowledgeHref } = {}) {
  let resizeCallback = null;
  let pillClones = 0;
  let moreClones = 0;
  let probeReplacements = 0;
  let domMutations = 0;
  let currentMoreWidth = moreWidth;
  let computedFont = '650 13px system-ui';
  const frames = [];

  class Node {
    constructor(tag, doc) {
      this.tag = tag;
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.classes = new Set();
      this.style = { inlineSize: '', maxInlineSize: '' };
      this.hidden = false;
      this.textContent = '';
      this.clientWidth = 0;
      this.boxWidth = pillWidth;
    }
    get childElementCount() { return this.children.length; }
    set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classes].join(' '); }
    get classList() {
      return {
        add: name => this.classes.add(name),
        remove: name => this.classes.delete(name),
        contains: name => this.classes.has(name),
      };
    }
    setAttribute(name, value) { domMutations++; this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) { domMutations++; this.attributes.delete(name); }
    toggleAttribute(name, force) {
      domMutations++;
      const on = force === undefined ? !this.attributes.has(name) : Boolean(force);
      if (on) this.attributes.set(name, '');
      else this.attributes.delete(name);
      return on;
    }
    addEventListener() {}
    removeEventListener() {}
    detach() {
      if (!this.parentNode) return;
      if (this.ownerDocument.activeElement && this.contains(this.ownerDocument.activeElement)) {
        this.ownerDocument.activeElement = null;
      }
      this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    }
    append(...nodes) {
      for (const node of nodes) {
        if (node instanceof Node) {
          node.detach();
          node.parentNode = this;
        }
        this.children.push(node);
      }
    }
    prepend(...nodes) {
      const rest = [...this.children];
      this.children = [];
      this.append(...nodes, ...rest);
    }
    replaceChildren(...nodes) {
      if (this.classes.has('topic-header-measure') && nodes.length) probeReplacements++;
      for (const child of [...this.children]) {
        if (child instanceof Node) {
          if (this.ownerDocument.activeElement && child.contains(this.ownerDocument.activeElement)) {
            this.ownerDocument.activeElement = null;
          }
          child.parentNode = null;
        }
      }
      this.children = [];
      this.append(...nodes);
      domMutations++;
    }
    insertBefore(node, before) {
      domMutations++;
      if (node instanceof Node) node.detach();
      const index = before ? this.children.indexOf(before) : -1;
      if (node instanceof Node) node.parentNode = this;
      if (index < 0) this.children.push(node);
      else this.children.splice(index, 0, node);
    }
    before(node) { this.parentNode?.insertBefore(node, this); }
    after(...nodes) {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      const next = this.parentNode.children[index + 1] ?? null;
      for (const node of nodes) this.parentNode.insertBefore(node, next);
    }
    remove() { this.detach(); }
    contains(target) {
      return target === this || this.children.some(child => child instanceof Node && child.contains(target));
    }
    closest(selector) {
      if (selector === '.title-row' && this.classes.has('title-row')) return this;
      return this.parentNode?.closest?.(selector) ?? null;
    }
    cloneNode(deep) {
      if (this.classes.has('topic-header-more')) moreClones++;
      else pillClones++;
      const copy = new Node(this.tag, this.ownerDocument);
      copy.className = this.className;
      copy.boxWidth = this.classes.has('topic-header-more') ? currentMoreWidth : this.boxWidth;
      if (deep) copy.textContent = this.textContent;
      return copy;
    }
    getBoundingClientRect() {
      if (this.classes.has('topic-header-more')) return { left: 0, width: currentMoreWidth };
      if (clampInChips && this.parentNode === chips && this.style.maxInlineSize !== 'none') {
        return { left: 0, width: Math.min(this.boxWidth, bar.tray.clientWidth) };
      }
      return { left: 0, width: this.boxWidth };
    }
    focus() { if (this.isConnected) this.ownerDocument.activeElement = this; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  let pinCallback, typeCallback, fontsChanged;
  let phone = false;
  const jumps = [];
  const win = {
    innerWidth: 1280,
    devicePixelRatio: 2,
    getComputedStyle: () => ({ font: computedFont }),
    matchMedia: query => ({ get matches() { return query.startsWith('(max-width:') ? phone : finePointer; },
      addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; },
    cancelAnimationFrame: id => { if (frames[id - 1]) frames[id - 1] = null; },
    IntersectionObserver: class {
      constructor(cb) { pinCallback = cb; }
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      constructor(cb) { typeCallback = cb; }
      observe() {}
      disconnect() { typeCallback = null; }
    },
    ResizeObserver: class {
      constructor(cb) { resizeCallback = cb; }
      unobserve() {}
      observe() {}
      disconnect() {}
    },
  };
  const doc = {
    defaultView: win,
    activeElement: null,
    documentElement: null,
    fonts: {
      addEventListener(event, callback) { if (event === 'loadingdone') fontsChanged = callback; },
      removeEventListener(event, callback) { if (event === 'loadingdone' && fontsChanged === callback) fontsChanged = null; },
    },
    createElement: tag => new Node(tag, doc),
    createElementNS: (_ns, tag) => new Node(tag, doc),
    createComment: () => new Node('#comment', doc),
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = doc.createElement('html');

  const header = doc.createElement('header');
  const titleRow = doc.createElement('div');
  titleRow.className = 'title-row';
  const title = doc.createElement('h1');
  titleRow.append(title);
  const people = doc.createElement('div');
  const chips = doc.createElement('div');
  people.append(chips);
  const team = doc.createElement('button');
  header.append(titleRow, people);
  doc.documentElement.append(header);

  const bar = new TopicHeaderBar({
    header, title, people, team, reader: 'tony',
    feed: () => {}, agents: () => {}, knowledge, knowledgeHref,
    refresh: () => {}, jump: target => jumps.push(target), done: () => {},
    sourceTime: () => 100,
  });
  if (bar.tray) bar.tray.clientWidth = trayWidth;

  const makeRoster = ids => {
    const pills = new Map();
    const rows = [];
    for (const id of ids) {
      const chip = doc.createElement('span');
      chip.className = 'person-pill';
      chip.textContent = id;
      pills.set(id, { chip });
      rows.push({ id, kind: id === 'tony' ? 'human' : 'agent' });
    }
    return { pills, rows };
  };

  return {
    bar, doc, win, people, chips, frames, jumps, makeRoster,
    typeChanged: () => typeCallback?.(),
    fontsChanged: () => fontsChanged?.(),
    setPhone: value => { phone = value; bar.switchMedia(); },
    firePin: top => pinCallback?.([{ boundingClientRect: { top } }]),
    fireBoxes: (nodes, inlineSize) => resizeCallback(nodes.map(target => ({ target, borderBoxSize: [{ inlineSize }] }))),
    fireResize: (width = trayWidth) => { bar.tray.clientWidth = width; resizeCallback?.([]); },
    flushFrames: () => {
      while (frames.some(Boolean)) {
        const idx = frames.findIndex(Boolean);
        const fn = frames[idx];
        frames[idx] = null;
        fn();
      }
    },
    setTypeMode: (type, nextMoreWidth, nextFont) => {
      if (type === 'instrument-sans') doc.documentElement.setAttribute('data-ui-type', type);
      else doc.documentElement.removeAttribute('data-ui-type');
      if (type && type !== 'instrument-sans') doc.documentElement.setAttribute('data-type', type);
      else doc.documentElement.removeAttribute('data-type');
      currentMoreWidth = nextMoreWidth;
      if (nextFont) computedFont = nextFont;
    },
    counts: () => ({ pillClones, moreClones, probeReplacements }),
    mutations: () => domMutations,
  };
}

test('retiring a connected topic header cancels its work without unmounting the outgoing bar', () => {
  const h = makeHeaderHarness(), { bar, doc, win } = h;
  const stopped = [];
  bar.frame = win.requestAnimationFrame(() => assert.fail('late header layout'));
  bar.rosterMotion.add({ cancel: () => stopped.push('animation') });
  bar.stopOutside = () => stopped.push('outside');
  bar.cancelPillHold = () => stopped.push('pill');
  bar.fitProbes = { pending: new Map([[bar.probe, 'pending']]) };
  for (const observer of ['pinObserver', 'resize', 'typeObserver']) {
    const original = bar[observer].disconnect.bind(bar[observer]);
    bar[observer].disconnect = () => { stopped.push(observer); original(); };
  }
  for (const query of [bar.phoneQuery, bar.desktopQuery]) {
    query.removeEventListener = (kind, fn) => {
      assert.equal(kind, 'change');
      assert.equal(fn, bar.switchMedia);
      stopped.push('media');
    };
  }
  assert.ok(doc.documentElement.hasAttribute('data-topic-header-bar'));
  const before = h.mutations();
  bar.dispose({ retiring: true });
  h.firePin(-5);
  h.flushFrames();
  assert.equal(h.mutations(), before + 1, 'only clears the root attribute');
  assert.equal(doc.documentElement.hasAttribute('data-topic-header-bar'), false);
  assert.equal(bar.active, false);
  assert.equal(bar.fitProbes, null);
  assert.equal(bar.rosterMotion.size, 0);
  assert.ok([bar.peopleHome, bar.pinEdge, bar.bar].every(node => node.isConnected));
  assert.deepEqual(stopped.sort(), ['animation', 'media', 'media', 'outside', 'pill', 'pinObserver', 'resize', 'typeObserver']);

  const standalone = makeHeaderHarness().bar;
  standalone.dispose();
  assert.equal(standalone.active, false);
  assert.ok([standalone.peopleHome, standalone.pinEdge, standalone.bar].every(node => !node.isConnected));
  assert.equal(standalone.team.parentNode, standalone.people);
});

test('initial topic open mounts fitting pills without scheduling rAF or cloning into the probe', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  const { pills, rows } = h.makeRoster(['agent-a', 'agent-b', 'tony']);
  h.bar.paintTopic({ id: 't1', title: 'Today', state: 'active', wait_counts: null, asks: [] }, false, null);
  assert.equal(h.bar.place(pills, h.chips, rows, null), true);

  assert.equal(h.frames.length, 0, 'opening does not queue rAF before first card');
  assert.equal(h.chips.children.length, 3, 'fitting pills mount synchronously in the opening pass');

  h.fireResize(400);
  assert.equal(h.frames.length, 0, 'initial ResizeObserver does not queue a Frame #2 rAF');
  assert.deepEqual(h.counts(), { pillClones: 0, moreClones: 0, probeReplacements: 0 });

  const beforeSecondResize = h.mutations();
  h.fireResize(400);
  assert.equal(h.frames.length, 0, 'unchanged ResizeObserver width is a no-op');
  assert.equal(h.mutations(), beforeSecondResize);
  h.bar.dispose();
});

test('the Knowledge tab keeps its overview link and handles plain clicks even while selected', () => {
  const opened = [];
  const knowledgeHref = '?topic=t1&view=knowledge';
  const { bar } = makeHeaderHarness({ knowledge: opener => opened.push(opener), knowledgeHref });
  const tab = bar.knowledgeTab;
  for (const view of ['feed', 'agents', 'knowledge']) {
    bar.select(view);
    assert.equal(tab.href, knowledgeHref);
    let prevented = false;
    tab.onclick({ button: 0, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
  }
  tab.onclick({ button: 0, metaKey: true, preventDefault: () => assert.fail('Modified link was intercepted') });
  tab.onclick({ button: 1, preventDefault: () => assert.fail('Middle click was intercepted') });
  assert.deepEqual(opened, [tab, tab, tab]);
  bar.dispose();
});

test('Knowledge puts its keeper and researcher first and Feed restores the existing order', () => {
  const h = makeHeaderHarness();
  const usual = ['builder', 'researcher', 'keeper', 'tony'];
  h.bar.select('knowledge');
  h.bar.setKnowledgePeople('keeper', 'researcher');
  assert.deepEqual(h.bar.displayOrder(usual), ['keeper', 'researcher', 'builder', 'tony']);
  h.bar.setKnowledgePeople('keeper', 'keeper');
  assert.deepEqual(h.bar.displayOrder(usual), ['keeper', 'builder', 'researcher', 'tony']);
  h.bar.setKnowledgePeople('unavailable-keeper', 'researcher');
  assert.deepEqual(h.bar.displayOrder(usual), ['researcher', 'builder', 'keeper', 'tony']);
  h.bar.select('feed');
  assert.deepEqual(h.bar.displayOrder(usual), usual);
  h.bar.dispose();
});

test('overflowing initial open folds from clean ResizeObserver layout and bounds More measurements', () => {
  const h = makeHeaderHarness({ trayWidth: 210, pillWidth: 60, moreWidth: 64 });
  const ids = [...Array.from({ length: 29 }, (_, i) => `agent-${i}`), 'tony'];
  const { pills, rows } = h.makeRoster(ids);
  h.bar.paintTopic({ id: 't1', title: 'Busy topic', state: 'active', wait_counts: null, asks: [] }, false, null);
  h.bar.place(pills, h.chips, rows, null);

  assert.equal(h.frames.length, 0);
  h.fireResize(210);
  assert.equal(h.frames.length, 0, 'overflow folding completes before first paint without Frame #2 rAF');
  assert.equal(h.counts().pillClones, 0, 'already-mounted opening pills are measured in place without cloning');
  assert.ok(h.counts().moreClones <= 4, `expected bounded More clones, got ${h.counts().moreClones}`);
  assert.equal(h.chips.children.length, 3, 'two 60px pills + 64px More fit in 210px with 6px gaps');
  assert.equal(h.chips.children[2], h.bar.more);
  assert.equal(h.bar.more.getAttribute('aria-label'), '28 more in this topic');
  assert.equal(h.bar.popupPeople.children.length, 28);
  h.bar.dispose();
});

test('1862 overflow probes use native box sizes and fold before another animation frame', () => {
  const h = makeHeaderHarness({ trayWidth: 210, pillWidth: 60, moreWidth: 64 });
  const { pills, rows } = h.makeRoster(['one', 'two', 'three', 'four', 'tony']);
  h.bar.paintTopic({ id: 't1', title: 'Garden', state: 'active', wait_counts: null, asks: [] }, false, null);
  h.bar.place(pills, h.chips, rows, null);
  h.fireBoxes([h.bar.tray], 210);
  const probes = [...h.bar.probe.children];
  assert.ok(probes.length > 0 && probes.length <= 4);
  for (const probe of probes) probe.getBoundingClientRect = () => assert.fail('synchronous probe measurement');
  h.fireBoxes(probes, 64);
  assert.equal(h.bar.probe.childElementCount, 0);
  assert.equal(h.chips.children.length, 3);
  assert.equal(h.chips.children[2].getAttribute('aria-label'), '3 more in this topic');
  assert.equal(h.frames.length, 0);
  h.bar.dispose();
});

test('1862 a clamped name and its overflow label are measured together without a forced layout', () => {
  const h = makeHeaderHarness({ trayWidth: 80, pillWidth: 128, moreWidth: 64, clampInChips: true });
  const { pills, rows } = h.makeRoster(['one']);
  h.bar.paintTopic({ id: 't1', title: 'Garden', state: 'active', wait_counts: null, asks: [] }, false, null);
  h.bar.place(pills, h.chips, rows, null);
  h.fireBoxes([h.bar.tray], 80);
  const [name, more] = h.bar.probe.children;
  for (const probe of [name, more]) probe.getBoundingClientRect = () => assert.fail('forced layout');
  h.fireBoxes([name], 128);
  h.fireBoxes([more], 64);
  assert.equal(h.bar.probe.childElementCount, 0);
  assert.deepEqual([...h.chips.children], [h.bar.more]);
  h.bar.dispose();
});

test('936 type switches and loaded fonts refit the same-width desktop tray in one frame', () => {
  const h = makeHeaderHarness({ trayWidth: 200, pillWidth: 60, moreWidth: 64 });
  const { pills, rows } = h.makeRoster(['one', 'two', 'three', 'four']);
  h.bar.place(pills, h.chips, rows, {});
  h.fireResize(200);
  assert.equal(h.bar.lastFit, 2);

  h.setTypeMode('editorial', 86);
  h.typeChanged();
  h.fontsChanged();
  assert.equal(h.frames.filter(Boolean).length, 1);
  h.flushFrames();
  assert.equal(h.bar.lastFit, 1);

  h.setTypeMode('editorial', 64);
  h.fontsChanged();
  h.flushFrames();
  assert.equal(h.bar.lastFit, 2);
  h.bar.dispose();
  h.typeChanged();
  h.fontsChanged();
  assert.equal(h.frames.filter(Boolean).length, 0);
});

test('a zero-width tray folds every pill cleanly and stays folded across live updates until widened', () => {
  const h = makeHeaderHarness({ trayWidth: 0, pillWidth: 60, moreWidth: 64 });
  const { pills, rows } = h.makeRoster(['agent-a', 'agent-b', 'agent-c', 'tony']);
  h.bar.paintTopic({ id: 't1', title: 'Narrow window', state: 'active', wait_counts: null, asks: [] }, false, null);
  h.bar.place(pills, h.chips, rows, {});

  h.fireResize(0);
  assert.equal(h.chips.children.length, 0, 'no raw pills or More overflow a 0-width tray');
  assert.equal(h.bar.popupPeople.children.length, 4);

  // Subsequent live update at 0px must keep chips empty, never dumping cap pills back in.
  h.bar.place(pills, h.chips, rows, { unread_by_author: { 'agent-b': 1 } });
  h.flushFrames();
  assert.equal(h.chips.children.length, 0);
  assert.equal(h.bar.popupPeople.children.length, 4);

  h.fireResize(140);
  assert.equal(h.chips.children.length, 2, 'widening the tray restores 1 pill + More');
  assert.equal(h.chips.children[1], h.bar.more);
  h.bar.dispose();
});

test('availability toggles without an intervening resize frame and pre-place resize frames still fold overflow', () => {
  // Scenario A: ResizeObserver fires before first place().
  const early = makeHeaderHarness({ trayWidth: 140, pillWidth: 60, moreWidth: 64 });
  early.fireResize(140);
  const roster = early.makeRoster(['agent-a', 'agent-b', 'agent-c', 'tony']);
  early.bar.place(roster.pills, early.chips, roster.rows, {});
  early.flushFrames();
  assert.equal(early.chips.children.length, 2);
  assert.equal(early.chips.children[1], early.bar.more);
  early.bar.dispose();

  // Scenario B: setAvailable(false) -> setAvailable(true) while backgrounded (no ResizeObserver frame between them).
  const bg = makeHeaderHarness({ trayWidth: 140, pillWidth: 60, moreWidth: 64 });
  const r2 = bg.makeRoster(['agent-a', 'agent-b', 'agent-c', 'tony']);
  bg.bar.place(r2.pills, bg.chips, r2.rows, {});
  bg.fireResize(140);
  assert.equal(bg.chips.children.length, 2);

  bg.bar.setAvailable(false);
  bg.bar.setAvailable(true);
  bg.bar.place(r2.pills, bg.chips, r2.rows, { unread_by_author: { 'agent-a': 1 } });
  bg.flushFrames();
  assert.equal(bg.chips.children.length, 2, 'restoring availability without a resize notification still folds');
  assert.equal(bg.chips.children[1], bg.bar.more);
  bg.bar.dispose();
});

test('probe mounts inside #topic-people while active and unclamps a single pill wider than a narrow tray', () => {
  const h = makeHeaderHarness({ trayWidth: 80, pillWidth: 128, moreWidth: 64, clampInChips: true });
  assert.equal(h.bar.probe.parentNode, h.people, 'probe inherits #topic-people pill rules while active');
  const { pills, rows } = h.makeRoster(['header-helper-00']);
  h.bar.place(pills, h.chips, rows, {});
  h.fireResize(80);
  assert.equal(h.chips.children.length, 1);
  assert.equal(h.chips.children[0], h.bar.more, '128px pill clamped to 80px in chips is re-measured unclamped and folded');
  assert.equal(h.bar.popupPeople.children.length, 1);

  h.bar.mount(false);
  assert.equal(h.bar.probe.parentNode, null, 'probe leaves #topic-people in compact mode');
  h.bar.dispose();
});

test('Instrument Sans invalidates the System fit even before the font load notification', () => {
  const h = makeHeaderHarness({ trayWidth: 195, pillWidth: 60, moreWidth: 64 });
  const { pills, rows } = h.makeRoster(['one', 'two', 'three', 'four']);
  h.bar.place(pills, h.chips, rows, {});
  h.fireResize(196);
  assert.equal(h.bar.lastFit, 2);
  for (const [type, width, fit] of [['instrument-sans', 76, 1], ['', 64, 2]]) {
    h.setTypeMode(type, width);
    h.bar.place(pills, h.chips, rows, {});
    h.flushFrames();
    assert.equal(h.bar.lastFit, fit);
  }
  h.bar.dispose();
});

test('moreWidths cache invalidates on Terminal type switches without a devicePixelRatio change', () => {
  const h = makeHeaderHarness({ trayWidth: 195, pillWidth: 60, moreWidth: 64 });
  const { pills, rows } = h.makeRoster(['agent-a', 'agent-b', 'agent-c', 'tony']);
  h.bar.place(pills, h.chips, rows, {});
  h.fireResize(196);
  assert.equal(h.chips.children.length, 3, '2 pills + 64px More fit in 196px under System type');

  // Switch to Terminal type where More widens from 64px to 76px (DPR stays 2).
  h.setTypeMode('terminal', 76, '650 13px monospace');
  h.bar.place(pills, h.chips, rows, {});
  h.flushFrames();
  assert.equal(h.chips.children.length, 2, 'wider Terminal More invalidates cache and folds to 1 pill + More');
  h.bar.dispose();
});

test('pre-paint synchronous place preserves focus when reordering across the opening cap', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  h.win.innerWidth = 200; // cap = ceil(206 / 24) = 9
  const ids = [...Array.from({ length: 11 }, (_, i) => `agent-${i}`), 'tony'];
  const { pills, rows } = h.makeRoster(ids);
  h.bar.place(pills, h.chips, rows, null);
  const movedIn = pills.get('agent-10').chip;
  h.bar.openMore();
  movedIn.focus();
  assert.equal(h.doc.activeElement, movedIn);

  // Attention arrives before first ResizeObserver frame, promoting agent-10 into initial chips.
  h.bar.place(pills, h.chips, rows, { waiting_by_author: { 'agent-10': { count: 2, first_message_id: 'm1' } } });
  assert.equal(h.doc.activeElement, movedIn, 'focus survives pre-paint reparenting into chips');
  h.bar.dispose();
});

test('pinning defers hidden roster measurements and unpinning restores the live fit', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  const { pills, rows } = h.makeRoster(['agent-a', 'agent-b', 'tony']);
  h.bar.paintTopic({ id: 't1', title: 'Today', state: 'active', wait_counts: null, asks: [] }, false, null);
  h.bar.place(pills, h.chips, rows, null);
  h.fireResize();
  const opened = h.counts();

  h.firePin(-1);
  h.fireResize(0);
  const framesWhilePinned = h.frames.length;
  h.bar.place(pills, h.chips, rows, { unread_by_author: { 'agent-b': 1 } });
  assert.equal(h.frames.length, framesWhilePinned, 'roster updates while pinned skip scheduling rAF measurements');
  assert.equal(h.bar.bar.hasAttribute('data-pinned'), true);
  assert.deepEqual(h.counts(), opened);
  assert.equal(h.chips.children.length, 3);

  h.firePin(0);
  h.fireResize(150);
  assert.equal(h.bar.bar.hasAttribute('data-pinned'), false);
  assert.ok(h.bar.popupPeople.children.length > 0);
  h.bar.dispose();
});

test('changing the header layout measures the new More chip and keeps focus out of a hidden roster', () => {
  const h = makeHeaderHarness({ trayWidth: 150, pillWidth: 60 });
  const { pills, rows } = h.makeRoster(['agent-a', 'agent-b', 'agent-c', 'tony']);
  h.bar.place(pills, h.chips, rows, null);
  h.fireResize();
  assert.ok(h.bar.moreWidths.size > 0);

  h.setPhone(true);
  assert.equal(h.bar.tray.parentNode, h.bar.header, 'the phone roster is above the sticky bar');
  assert.equal(h.bar.moreWidths.size, 0);
  h.fireResize();
  assert.ok(h.bar.moreWidths.size > 0);

  h.firePin(-1);
  h.bar.more.focus();
  h.setPhone(false);
  assert.equal(h.bar.tray.parentNode, h.bar.bar);
  assert.equal(h.bar.moreWidths.size, 0);
  assert.equal(h.doc.activeElement, h.bar.compact);
  h.bar.dispose();
});

test('a wide viewport without a pointer keeps the original header until it enters phone layout', () => {
  const h = makeHeaderHarness({ finePointer: false });
  const topicHeader = h.people.parentNode;
  assert.equal(h.bar.visible, false);
  assert.equal(h.bar.bar, undefined);

  h.bar.setAvailable(false);
  h.setPhone(true);
  assert.equal(h.bar.visible, false);
  assert.equal(h.bar.tray.hidden, true);
  h.bar.setAvailable(true);
  assert.equal(h.bar.visible, true);
  assert.equal(h.bar.tray.parentNode, topicHeader);

  const name = h.doc.createElement('button');
  h.chips.append(name);
  name.focus();
  h.setPhone(false);
  assert.equal(h.bar.visible, false);
  assert.equal(h.people.parentNode, topicHeader);
  assert.equal(h.doc.activeElement, name);
  h.setPhone(true);
  assert.equal(h.doc.activeElement, name);
  h.bar.dispose();
});

test('the pinned waiting button uses the first Ask in the visible-wait projection', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  const topic = { id: 't1', title: 'Today', state: 'active', wait_counts: { questions: 1, to_accept: 0 },
    asks: [{ actor_id: 'tony', message_id: 'archived-ask', since_ms: 1 }] };
  h.bar.paintTopic({ ...topic, first_ask_id: 'visible-ask' }, false, null);
  h.firePin(-1);
  h.bar.wait.onclick();
  assert.deepEqual(h.jumps, ['visible-ask']);
  h.bar.dispose();
});

test('the pinned waiting button skips Checking when using the raw topic Asks', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  h.bar.paintTopic({ id: 't1', title: 'Today', state: 'active',
    wait_counts: { questions: 2, to_accept: 0 },
    asks: [
      { actor_id: 'tony', message_id: 'checked-ask', since_ms: 1, checking: true },
      { actor_id: 'tony', message_id: 'snoozed', since_ms: 1, until_ms: Date.now() + 60000 },
      { actor_id: 'tony', message_id: 'newest-active-ask', since_ms: 3 },
      { actor_id: 'tony', message_id: 'oldest-active-ask', since_ms: 2 },
    ],
  }, false, null);
  h.firePin(-1);
  h.bar.wait.onclick();
  assert.deepEqual(h.jumps, ['oldest-active-ask']);
  h.bar.dispose();
});

test('fitting opens skip overflow popover creation, make zero ResizeObserver DOM mutations, and skip no-op attention rAFs', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  const { pills, rows } = h.makeRoster(['agent-a', 'agent-b', 'tony']);
  h.bar.paintTopic({ id: 't1', title: 'Today', state: 'active', wait_counts: null, asks: [] }, false, null);
  assert.equal(h.bar.actions.hidden, true, 'actions container hides directly when neither waits nor review show');
  assert.equal(h.bar.feedTab.classList.contains('topic-header-tab'), true);
  assert.equal(h.bar.team.classList.contains('topic-header-tab'), true);

  h.bar.place(pills, h.chips, rows, null);
  assert.equal(h.bar.popup, null, 'non-overflowing open does not build the hidden overflow popover');

  const beforeResize = h.mutations();
  h.fireResize(400);
  assert.equal(h.mutations(), beforeResize, 'ResizeObserver pass on fitting pills performs zero DOM/attribute mutations');
  assert.equal(h.bar.popup, null);

  // Background topic_dossier_counts arrival with zero waits/unreads locks opening order without scheduling rAF.
  const framesBefore = h.frames.length;
  h.bar.place(pills, h.chips, rows, { waiting_by_author: {}, unread_by_author: {} });
  assert.equal(h.frames.length, framesBefore, 'unchanged background attention snapshot does not queue a forced-reflow rAF');
  assert.deepEqual(h.bar.order, ['agent-a', 'agent-b', 'tony'], 'first attention snapshot still locks opening order');

  // When pill content changes in place (e.g., wake light added), signature invalidates and queues rAF layout.
  pills.get('agent-b').chip.textContent = 'agent-b · delayed';
  h.bar.place(pills, h.chips, rows, { waiting_by_author: {}, unread_by_author: {} });
  assert.equal(h.frames.length, framesBefore + 1, 'changed pill text invalidates layout signature and schedules rAF');
  h.flushFrames();
  h.bar.dispose();
});

test('actions container tracks wait and review visibility and detached retirement clears document bar marker without unmount churn', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  const { pills, rows } = h.makeRoster(['agent-a', 'tony']);
  h.bar.paintTopic({ id: 't1', title: 'Review topic', state: 'review', wait_counts: null, asks: [] }, true, null);
  assert.equal(h.bar.actions.hidden, false);
  assert.equal(h.bar.review.hidden, false);
  assert.equal(h.bar.wait.hidden, true);

  h.bar.paintTopic({ id: 't1', title: 'Review topic', state: 'done', wait_counts: null, asks: [] }, true, null);
  assert.equal(h.bar.actions.hidden, true);
  assert.equal(h.bar.review.hidden, true);

  h.bar.paintTopic({
    id: 't1', title: 'Waiting topic', state: 'active',
    wait_counts: { questions: 1, to_accept: 0 },
    asks: [{ actor_id: 'tony', message_id: 'm-archived', since_ms: 10, withheld: false }],
    first_ask_id: 'm-visible',
  }, false, { waiting_by_author: {} });
  assert.equal(h.bar.askTarget, 'm-visible', 'attention first_ask_id overrides archived topic.asks entries');
  assert.equal(h.bar.actions.hidden, false);
  assert.equal(h.bar.wait.hidden, false);

  h.bar.place(pills, h.chips, rows, {});
  h.fireResize(400);
  assert.equal(h.doc.documentElement.hasAttribute('data-topic-header-bar'), true);

  // Simulate in-place navigation retirement where the old header is already detached.
  const detachedHeader = h.doc.createElement('header');
  h.bar.header = detachedHeader;
  const beforeDispose = h.mutations();
  h.bar.dispose();
  assert.equal(h.doc.documentElement.hasAttribute('data-topic-header-bar'), false, 'clears root bar attribute on detached retirement');
  assert.equal(h.mutations(), beforeDispose + 1, 'only clears documentElement bar attribute without detached header unmount churn');
  assert.equal(h.bar.active, false);
});

test('a Conversation acceptance without an Ask leaves the header clear', () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  h.bar.paintTopic({
    id: 't-conv', kind: 'conversation', title: 'Today', state: 'active',
    wait_counts: { questions: 0, to_accept: 1 }, asks: [],
  }, false, null);
  assert.equal(h.bar.actions.hidden, true);
  assert.equal(h.bar.wait.hidden, true);
  h.bar.wait.onclick();
  assert.deepEqual(h.jumps, []);
  h.bar.dispose();
});

test('only an active Ask here enables the combined For you count and its opener', async () => {
  const h = makeHeaderHarness({ trayWidth: 400, pillWidth: 60 });
  const topic = { id: 'here', title: 'Mixed', state: 'active', wait_counts: { questions: 1, to_accept: 1 },
    waiting_roots: [{ root_id: 'cover-and-ask', answers: null }, { root_id: 'payload', answers: null }],
    asks: [{ actor_id: 'tony', message_id: 'raw' }] };
  h.bar.setAnswerCount(3);
  const active = { ...topic, first_ask_id: 'active' };
  h.bar.paintTopic(active, false, null);
  assert.equal(h.bar.wait.hidden, false, 'mixed cover and Ask in one dossier');
  assert.equal(h.bar.wait.getAttribute('aria-label'), '2 for you · 3 answers');
  h.bar.paintTopic(active, false, null, 0);
  assert.equal(h.bar.wait.hidden, true, 'dismissed waits');
  h.bar.paintTopic({ ...active, wait_counts: { questions: 0, to_accept: 1 } }, false, null);
  assert.equal(h.bar.wait.hidden, true, 'local answer left only a payload');
  h.bar.paintTopic({ ...topic, first_ask_id: null }, false, null);
  assert.equal(h.bar.wait.hidden, true, 'cover alone wins over a stale raw Ask');
  h.bar.forYou = () => { throw Error('hidden opener ran'); };
  await h.bar.openWait();
  for (const inactive of [{ checking: true }, { withheld: true }, { until_ms: Date.now() + 60000 }, { actor_id: 'other' }]) {
    h.bar.paintTopic({ ...topic, asks: [{ ...topic.asks[0], ...inactive }] }, false, null);
    assert.equal(h.bar.wait.hidden, true);
  }
  h.bar.paintTopic({ ...topic, asks: [], wait_counts: null }, false, null);
  assert.equal(h.bar.wait.hidden, true, 'unread answers alone');
  h.bar.dispose();
});

test('the header opens For you when it can and otherwise lands on the existing wait', async () => {
  const opened = [];
  const header = {
    topic: { id: 'topic' },
    wait: { isConnected: true, hidden: false },
    askTarget: 'oldest',
    jumpToWait: TopicHeaderBar.prototype.jumpToWait,
    forYou: async opener => {
      assert.equal(opener, header.wait);
      return false;
    },
    jump: id => opened.push(id),
  };
  await TopicHeaderBar.prototype.openWait.call(header);
  assert.deepEqual(opened, ['oldest']);

  header.forYou = async () => true;
  await TopicHeaderBar.prototype.openWait.call(header);
  assert.deepEqual(opened, ['oldest']);

  header.forYou = async () => null;
  await TopicHeaderBar.prototype.openWait.call(header);
  assert.deepEqual(opened, ['oldest']);

  header.forYou = async () => {
    header.topic = { id: 'different-topic' };
    return false;
  };
  await TopicHeaderBar.prototype.openWait.call(header);
  assert.deepEqual(opened, ['oldest']);
});
