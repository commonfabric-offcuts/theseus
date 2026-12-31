import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicPanelSpace } from '../web/topic-preview.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { outlineSnapshotKey } from '../web/outline-snapshot.mjs';

const bootstrap = { instance_id: 'garden', actor: 'jo', authority: { authority_id: 'reader', authority_epoch: '1' },
  person: true, outline_session: 'session' };

function fixture() {
  const doc = miniDocument();
  doc.getElementById = doc.byId;
  doc.documentElement = doc.byId('html');
  const make = doc.createElement;
  doc.createElement = name => Object.assign(make(name), { style: {} });
  doc.defaultView = { innerWidth: 390, ResizeObserver: class {
    constructor(callback) { this.send = callback; }
    observe() {}
    disconnect() { this.closed = true; }
  } };
  const pins = doc.byId('topic-pins'), feed = doc.byId('feed-wheelhouse'), main = doc.byId('main');
  for (const host of [pins, feed]) {
    host.style.setProperty = (key, value) => { host.style[key] = value; };
    host.style.removeProperty = key => { delete host.style[key]; };
  }
  main.append(feed, pins);
  pins.after = node => main.append(node);
  Object.defineProperty(feed, 'firstElementChild', { get: () => feed.children[0] });
  const panels = new TopicPanelSpace(doc);
  const open = (options = {}, topic = 'roses', binding = bootstrap) => {
    panels.close();
    feed.replaceChildren();
    pins.replaceChildren();
    pins.hidden = true;
    panels.open(binding, topic, { single: false, top: true, session: 1, ...options });
  };
  const measure = (summary = 222.25, strip = 141.125) => {
    feed.replaceChildren(Object.assign(make('article'), { className: 'wheelhouse' }));
    pins.hidden = false;
    panels.pinsReady(true);
    panels.observer.send([{ target: pins, borderBoxSize: [{ blockSize: strip }] },
      { target: feed, borderBoxSize: [{ blockSize: summary }] }]);
  };
  return { doc, main, feed, pins, panels, open, measure };
}

test('Feed remembers fractional panel heights only at the top and never puts a summary in One', () => {
  const { open, measure, main, pins, feed, panels } = fixture();
  open();
  assert.equal(main.children.length, 2);
  assert.equal(feed.firstElementChild.className, 'feed-summary-space');
  assert.equal(feed.firstElementChild.style.height, undefined);
  measure();
  const old = panels.observer;
  open({ top: false });
  assert.equal(old.closed, true);
  assert.equal(feed.children.length, 0);
  assert.equal(main.children.length, 2);
  old.send([{ target: pins, borderBoxSize: [{ blockSize: 999 }] }]);
  open({ single: true });
  assert.equal(feed.children.length, 0);
  assert.equal(main.children[2].style.height, '141.125px');
  panels.pinsReady(false);
  assert.equal(main.children.length, 2);
  open();
  assert.equal(feed.firstElementChild.style.height, '222.25px');
  assert.equal(main.children[2].style.height, '141.125px');
  panels.pinsReady(true);
  assert.equal(main.children.length, 2);
  open();
  assert.equal(main.children.length, 2, 'confirmed empty pins remove their reservation on future visits');
  panels.close();
  assert.equal(feed.children.length, 0);
});

test('1882 a quiet first visit reserves blank space until a measured layout supersedes it', () => {
  const { open, measure, feed } = fixture();
  open({ quietFeed: 'plain' });
  const space = feed.firstElementChild;
  assert.equal(space.dataset.quiet, 'plain');
  assert.equal(space.getAttribute('aria-hidden'), 'true');
  assert.equal(space.children.length, 0);
  open({ quietFeed: 'coordinator' });
  assert.equal(feed.firstElementChild.dataset.quiet, 'coordinator');
  measure(213.5);
  open({ quietFeed: 'coordinator' });
  assert.equal(feed.firstElementChild.dataset.quiet, undefined);
  assert.equal(feed.firstElementChild.style.height, '213.5px');
  open({ quietFeed: 'coordinator', top: false });
  assert.equal(feed.children.length, 0);
  open({ quietFeed: 'coordinator', single: true });
  assert.equal(feed.children.length, 0);
  open({}, 'other');
  assert.equal(feed.firstElementChild.dataset.quiet, undefined);
  assert.equal(feed.firstElementChild.style.height, undefined);
});

test('2034 an unread phone Feed gives each visit the same compact placeholder', () => {
  const { doc, feed, open, panels } = fixture();
  doc.defaultView.matchMedia = () => ({ matches: true });
  const unread = { top: false, unreadFeed: true, summaryEstimate: 'plain' };
  open(unread);
  const slot = feed.firstElementChild;
  assert.equal(slot.getAttribute('aria-hidden'), 'true');
  assert.equal(slot.dataset.quiet, undefined, 'the compact placeholder has no chart estimate');
  assert.equal(feed.dataset.fixedFeedSummary, '');
  assert.equal(slot.style.height, undefined, 'the placeholder takes its size from CSS');
  assert.equal(slot.style.minBlockSize, undefined);
  const fresh = new TopicPanelSpace(doc);
  panels.close();
  fresh.open(bootstrap, 'roses', { ...unread, single: false, session: 1 });
  assert.equal(feed.firstElementChild.style.minBlockSize, undefined);
  assert.equal(feed.dataset.fixedFeedSummary, '');
  fresh.close();
  assert.equal(feed.dataset.fixedFeedSummary, undefined);
  open({ ...unread, unreadFeed: false });
  assert.equal(feed.children.length, 0, 'a saved place or link keeps its own anchor');
  doc.defaultView.innerWidth = 1280;
  doc.defaultView.matchMedia = query => ({ matches: query.includes('pointer: coarse') });
  open({ summaryEstimate: 'plain' });
  assert.equal(feed.dataset.fixedFeedSummary, undefined, 'a wide touch screen uses the full Feed summary');
});

test('1882 the Note glyph follows only the current opening until success, refusal or departure', () => {
  const { doc, open, panels } = fixture();
  const right = doc.byId('right');
  right.className = 'phone-header-right';
  doc.defaultView.matchMedia = () => ({ matches: true });
  const button = () => {
    const note = doc.createElement('button');
    note.hidden = true;
    note.after = icon => right.append(icon);
    right.append(note);
    return note;
  };
  const first = button();
  open({ pendingNote: first });
  const icon = right.querySelector('.preview-draft');
  assert.equal(icon.getAttribute('aria-hidden'), 'true');
  assert.equal(icon.querySelector('button, a, [tabindex]'), null);
  assert.equal(first.hidden, true);
  const second = button();
  open({ pendingNote: second }, 'other');
  assert.equal(icon.isConnected, false);
  panels.clearNoteSpace(first);
  assert.ok(right.querySelector('.preview-draft'));
  panels.clearNoteSpace(second);
  assert.equal(right.querySelector('.preview-draft'), null);
  assert.equal(right.dataset.noteSlot, '', 'refusal keeps the chip and menu in place');
  assert.equal(second.hidden, true);
  open({ pendingNote: second });
  panels.observer.send([{ target: second }]);
  assert.ok(right.querySelector('.preview-draft'));
  second.hidden = false;
  panels.observer.send([{ target: second }]);
  assert.equal(right.querySelector('.preview-draft'), null);
  open({ pendingNote: second });
  assert.equal(right.querySelector('.preview-draft'), null);
  doc.defaultView.matchMedia = () => ({ matches: false });
  open({ pendingNote: first });
  assert.equal(right.dataset.noteSlot, undefined);
  assert.equal(right.querySelector('.preview-draft'), null);
});

test('1882 a pending Note tap opens once and only on the same authorized, enabled phone button', () => {
  for (const state of ['grant', 'preview', 'denied', 'stale', 'left', 'replaced', 'desktop', 'open']) {
    const { doc, main, open, panels } = fixture();
    let phone = true, clicks = 0, prevented = 0, stopped = 0;
    doc.defaultView.matchMedia = () => ({ matches: phone });
    const button = doc.createElement('button');
    button.hidden = true;
    button.click = () => ++clicks;
    button.after = icon => main.append(icon);
    main.append(button);
    open({ pendingNote: button, noteIntent: { requested: state === 'preview' } });
    const old = panels.observer, icon = panels.noteSpace;
    if (state !== 'preview') {
      for (let n = 0; n < 2; n++) icon.onclick({
        preventDefault() { ++prevented; }, stopPropagation() { ++stopped; },
      });
      assert.deepEqual([prevented, stopped], [2, 2]);
    }
    old.send([{ target: button }]);
    assert.equal(clicks, 0);
    if (state === 'denied') panels.clearNoteSpace(button);
    else panels.allowNoteSpace(button, () => state !== 'stale');
    if (state === 'left') panels.close();
    if (state === 'replaced') open({}, 'other');
    if (state === 'desktop') phone = false;
    if (state === 'open') button.setAttribute('aria-expanded', 'true');
    button.hidden = false;
    for (let n = 0; n < 2; n++) old.send([{ target: button }]);
    assert.equal(clicks, Number(state === 'grant' || state === 'preview'), state);
    assert.equal(icon.isConnected, false);
  }
});

test('1882 a granted but busy Note waits for enablement without another resize and rechecks the visit', () => {
  for (const state of ['enable', 'denied', 'stale', 'left', 'replaced', 'desktop', 'open', 'hidden', 'detached']) {
    const { doc, main, open, panels } = fixture();
    let ready, clicks = 0, phone = true, allowed = true;
    doc.defaultView.matchMedia = () => ({ matches: phone });
    doc.defaultView.MutationObserver = class {
      constructor(callback) { this.send = callback; }
      observe(target, options) {
        assert.equal(target, button);
        assert.ok(options.attributeFilter.includes('disabled'));
        assert.equal(ready, undefined, 'observe once per queued tap');
        ready = this;
      }
      disconnect() { this.closed = true; }
    };
    const button = doc.createElement('button');
    button.hidden = button.disabled = true;
    button.click = () => { assert.ok(ready.closed); ++clicks; };
    button.after = icon => main.append(icon);
    main.append(button);
    open({ pendingNote: button, noteIntent: { requested: true } });
    panels.allowNoteSpace(button, () => allowed);
    const resize = panels.observer, icon = panels.noteSpace;
    button.hidden = false;
    resize.send([{ target: button }]);
    assert.equal(icon.isConnected, false);
    ready.send();
    assert.equal(clicks, 0);
    if (state === 'denied') panels.clearNoteSpace(button);
    if (state === 'stale') allowed = false;
    if (state === 'left') panels.close();
    if (state === 'replaced') {
      button.hidden = true;
      open({ pendingNote: button }, 'other');
      panels.allowNoteSpace(button, () => true);
      button.hidden = false;
    }
    if (state === 'desktop') phone = false;
    if (state === 'open') button.setAttribute('aria-expanded', 'true');
    if (state === 'hidden') button.hidden = true;
    if (state === 'detached') button.remove();
    button.disabled = false;
    ready.send();
    assert.equal(clicks, Number(state === 'enable'), state);
    assert.ok(ready.closed, state);
    ready.send();
    resize.send([{ target: button }]);
    assert.equal(clicks, Number(state === 'enable'), state);
    if (state === 'replaced') assert.equal(panels.pendingNote, button);
  }
});

test('leaving during restored pin and schedule reads keeps the last complete sizes', () => {
  const { open, measure, doc, feed, pins, panels } = fixture();
  open();
  measure();
  open();
  measure(130, 100);
  pins.append(Object.assign(doc.createElement('p'), { className: 'topic-pin-restoring' }));
  const pending = doc.createElement('section');
  pending.className = 'wh-upcoming';
  pending.setAttribute('hidden', '');
  feed.firstElementChild.append(pending);
  open();
  assert.equal(pins.style['--restored-pin-height'], '141.125px');
  assert.equal(feed.style['--restored-summary-height'], '222.25px');
  measure(150, 90);
  open({ top: false });
  assert.equal(pins.style['--restored-pin-height'], undefined);
  assert.equal(feed.style['--restored-summary-height'], undefined);
  open();
  assert.equal(panels.pinSpace.style.height, '90px');
  assert.equal(panels.summarySpace.style.height, '150px');
});

test('leaving while a pin reopens skips the placeholder, but a completed fold is remembered', () => {
  const { open, measure, doc, pins, panels } = fixture();
  open();
  measure(220, 730);
  open();
  measure(220, 730);
  measure(220, 136);
  pins.append(Object.assign(doc.createElement('p'), { className: 'muted topic-pin-loading' }));
  measure(220, 256);
  open();
  assert.equal(panels.pinSpace.style.height, '730px');
  measure(220, 730);
  measure(220, 136);
  open();
  assert.equal(panels.pinSpace.style.height, '136px');
});

test('an opening tile and its loaded body never count as two rows on return', () => {
  const { open, measure, doc, pins, panels } = fixture();
  open();
  measure(220, 730);
  for (const leave of ['before observation', 'during fade', 'just hidden', 'settled']) {
    open();
    measure(220, 136); // Fold, then immediately reopen.
    const line = doc.createElement('div');
    line.className = 'topic-pin-line';
    line.setAttribute('inert', '');
    pins.append(line);
    if (leave !== 'before observation') measure(220, 830);
    if (leave === 'just hidden' || leave === 'settled') line.setAttribute('hidden', '');
    if (leave === 'settled') measure(220, 750);
    open();
    assert.equal(panels.pinSpace.style.height, leave === 'settled' ? '750px' : '730px', leave);
  }
});

test('removing the loading text before the next observation cannot commit its height', () => {
  const { open, measure, doc, pins, panels } = fixture();
  open();
  measure(220, 730);
  open();
  measure(220, 136);
  const loading = doc.createElement('p');
  loading.className = 'topic-pin-loading';
  pins.append(loading);
  measure(220, 256);
  loading.remove();
  open();
  assert.equal(panels.pinSpace.style.height, '730px');
});

test('topic, viewport, appearance, authority and session changes cannot reuse the wrong panel heights', () => {
  const { open, measure, doc, main, feed } = fixture();
  const fresh = () => {
    assert.equal(feed.firstElementChild.style.height, undefined);
    assert.equal(main.children.length, 2);
  };
  open();
  measure();
  open({}, 'herbs');
  fresh();
  doc.defaultView.innerWidth = 1280;
  open();
  fresh();
  doc.defaultView.innerWidth = 390;
  doc.documentElement.dataset.look = 'black';
  open();
  fresh();
  delete doc.documentElement.dataset.look;
  open();
  assert.equal(feed.firstElementChild.style.height, '222.25px');
  open({ session: 2 });
  fresh();
  measure();
  open({ session: 2 }, 'roses', { ...bootstrap, actor: 'pat' });
  fresh();
  open({ session: 2 });
  fresh();
});

test('only the matching confirmed outline can name a destination before the workspace read', () => {
  const marker = { value: 'current' }, pages = { loaded: new Map([['w1', { title: 'Garden' }]]) };
  const rail = Object.assign(Object.create(OutlineRail.prototype), {
    snapshotKey: outlineSnapshotKey(bootstrap, marker), savedProjection: { outcomes: pages },
    sessionMarker: () => marker, sessionFenced: () => false,
  });
  const title = b => rail.knownOutcomeTitle(b, 'w1');
  assert.equal(title(bootstrap), 'Garden');
  rail.identity = rail.railIdentity(bootstrap);
  rail.pages = pages;
  rail.savedProjection = null;
  assert.equal(title(bootstrap), 'Garden');
  assert.equal(title({ ...bootstrap, actor: 'pat' }), undefined);
  assert.equal(title({ ...bootstrap, outline_session: 'changed' }), undefined);
  assert.equal(title({ ...bootstrap, authority: { ...bootstrap.authority, authority_epoch: '2' } }), undefined);
  pages.loaded.set('w1', { title: 'Partial', title_truncated: true });
  assert.equal(title(bootstrap), 'Partial…');
  pages.loaded.set('w1', { title: 'This outcome', provisional: true });
  assert.equal(title(bootstrap), undefined);
  pages.loaded.set('w1', { title: 'Garden' });
  marker.pending = true;
  assert.equal(title(bootstrap), undefined);
  marker.pending = false;
  rail.sessionFenced = () => true;
  assert.equal(title(bootstrap), undefined);
});

test('1882 a fallback grant can arrive before the button mounts, but a later choice cancels the tap', () => {
  for (const preview of [true, false]) for (const cancel of [true, false]) {
    const { doc, main, open, panels } = fixture();
    doc.defaultView.matchMedia = () => ({ matches: true });
    let gesture = 0, clicks = 0;
    const button = doc.createElement('button');
    button.hidden = !preview;
    button.click = () => ++clicks;
    button.after = icon => main.append(icon);
    main.append(button);
    open({ pendingNote: button, noteIntent: { requested: preview },
      captureNote: () => { const press = gesture; return () => press === gesture; } });
    if (!preview) {
      ++gesture;
      panels.noteSpace.onclick({ preventDefault() {}, stopPropagation() {} });
      button.hidden = false;
    } else assert.equal(panels.noteSpace, null);
    panels.allowNoteSpace(button, () => true);
    if (cancel) ++gesture;
    panels.observer.send([{ target: button }]);
    assert.equal(clicks, Number(!cancel));
  }
});
