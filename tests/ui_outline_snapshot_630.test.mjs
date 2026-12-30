import assert from 'node:assert/strict';
import test from 'node:test';
import { outlineSnapshotKey, readOutlineSnapshot, writeOutlineSnapshot } from '../web/outline-snapshot.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';

const bootstrap = {
  instance_id: 'instance', actor: 'reader', person: { name: 'Reader' }, outline_session: 'login',
  authority: { authority_id: 'authority', authority_epoch: 'epoch' },
};
const marker = { value: 'session', pending: false };
const key = outlineSnapshotKey(bootstrap, marker);
const version = 'outcome-list-version';
const topic = { id: 'topic', workspace_id: 'outcome', title: 'Workshop', list_position: 1 };
const projection = {
  outcomes: {
    instance_id: 'instance',
    items: [{ id: 'outcome', title: 'Planning', owner_id: 'reader', title_truncated: false, version: 1 }],
    next_cursor: null,
  },
  topics: [{
    id: 'outcome', name: 'active', readAt: 1,
    page: { instance_id: 'instance', items: [topic], next_cursor: null },
  }],
  scrollTop: 185.5,
};

function tab() {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  writeOutlineSnapshot(storage, key, version, projection);
  return { storage, entries };
}

test('the outline restores through the same outcome and topic page validators', () => {
  const { storage } = tab();
  const saved = readOutlineSnapshot(storage, key, bootstrap.instance_id, version);
  assert.deepEqual(saved.outcomes.items, projection.outcomes.items);
  const pages = saved.topics.get('outcome').get('active');
  assert.deepEqual(pages.items, [topic]);
  assert.equal(pages.readAt, 1);
  assert.equal(pages.started, true);
  assert.equal(saved.scrollTop, 185.5);
});

test('older outline snapshots and invalid offsets leave browser scroll alone', () => {
  for (const scrollTop of [undefined, -30, '185.5']) {
    const { storage } = tab();
    writeOutlineSnapshot(storage, key, version, { ...projection, scrollTop });
    assert.equal(readOutlineSnapshot(storage, key, bootstrap.instance_id, version).scrollTop, null);
  }
});

function railDocument(collapsed = false) {
  return {
    documentElement: { hasAttribute: name => collapsed && name === 'data-rail-collapsed' },
    defaultView: { matchMedia: () => ({ matches: false }) },
  };
}

test('2049 a settled but collapsed rail keeps its saved scroll until shown', () => {
  const rail = { clientHeight: 0, scrollHeight: 0, scrollTop: 0 };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    host: { closest: () => rail }, doc: railDocument(true), savedScrollTop: 80,
  });
  outline.restoreSnapshotScroll(true);
  assert.equal(rail.scrollTop, 0);
  assert.equal(outline.savedScrollTop, 80);
  outline.doc = railDocument();
  Object.assign(rail, { clientHeight: 720, scrollHeight: 840 });
  outline.restoreSnapshotScroll();
  assert.equal(rail.scrollTop, 80);
  assert.equal(outline.savedScrollTop, null);
});

test('a partial first rail paint cannot consume its saved scroll position', () => {
  const rail = { clientHeight: 720, scrollHeight: 720, scrollTop: 0 };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    host: { closest: () => rail }, doc: railDocument(),
    savedScrollTop: 80,
  });
  outline.restoreSnapshotScroll();
  assert.equal(rail.scrollTop, 0);
  assert.equal(outline.savedScrollTop, 80);
  rail.scrollHeight = 840;
  outline.restoreSnapshotScroll();
  assert.equal(rail.scrollTop, 80);
  assert.equal(outline.savedScrollTop, null);
});

test('a shorter settled rail lets the browser clamp once and clears the saved offset', () => {
  let top = 0;
  const rail = { clientHeight: 720, scrollHeight: 750,
    set scrollTop(saved) { top = Math.min(saved, this.scrollHeight - this.clientHeight); } };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    host: { closest: () => rail }, doc: railDocument(),
    savedScrollTop: 80,
  });
  outline.restoreSnapshotScroll(true);
  assert.equal(top, 30);
  assert.equal(outline.savedScrollTop, null);
});

test('a different instance, reader, authority or People session discards the tab outline', () => {
  const different = [
    outlineSnapshotKey({ ...bootstrap, instance_id: 'other' }, marker),
    outlineSnapshotKey({ ...bootstrap, actor: 'someone-else' }, marker),
    outlineSnapshotKey({ ...bootstrap, authority: { ...bootstrap.authority, authority_id: 'other' } }, marker),
    outlineSnapshotKey({ ...bootstrap, authority: { ...bootstrap.authority, authority_epoch: 'other' } }, marker),
    outlineSnapshotKey({ ...bootstrap, outline_session: 'other-login' }, marker),
    outlineSnapshotKey({ ...bootstrap, outline_session: undefined }, marker),
    outlineSnapshotKey(bootstrap, { ...marker, value: 'new-session' }),
    outlineSnapshotKey(bootstrap, { ...marker, pending: true }),
    outlineSnapshotKey(bootstrap, undefined),
  ];
  for (const other of different) {
    assert.notEqual(other, key);
    const { storage, entries } = tab();
    assert.equal(readOutlineSnapshot(storage, other, bootstrap.instance_id, version), null);
    assert.equal(entries.size, 0);
  }
});

test('a changed or unavailable outcome-list version clears the saved outline before restoring it', () => {
  for (const changed of ['new-outcome-list-version', undefined]) {
    const { storage, entries } = tab();
    assert.equal(readOutlineSnapshot(storage, key, bootstrap.instance_id, changed), null);
    assert.equal(entries.size, 0);
  }
});

test('an invalid topic owner or cursor drops the whole saved outline', () => {
  for (const changed of [
    { items: [{ ...topic, workspace_id: 'other' }] },
    { next_cursor: 'invalid' },
  ]) {
    const { storage, entries } = tab();
    const corrupted = structuredClone(projection);
    Object.assign(corrupted.topics[0].page, changed);
    writeOutlineSnapshot(storage, key, version, corrupted);
    assert.equal(readOutlineSnapshot(storage, key, bootstrap.instance_id, version), null);
    assert.equal(entries.size, 0);
  }
});


test('918 a second outcome’s refresh leaves an earlier outcome’s remaining folders eligible', async () => {
  let continueFirst, startedFirst, startedSecond;
  const firstStarted = new Promise(resolve => { startedFirst = resolve; });
  const secondStarted = new Promise(resolve => { startedSecond = resolve; });
  const releaseFirst = new Promise(resolve => { continueFirst = resolve; });
  const outcome = (id, load) => ({ id, li: {}, folders: { rows: new Map([['folder', {}]]), paint() {}, load } });
  let firstCurrent;
  const first = outcome('first', async (_, current) => {
    startedFirst(); await releaseFirst; firstCurrent = current();
    return true;
  });
  const second = outcome('second', async () => { startedSecond(); return true; });
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    run: 1,
    doc: { defaultView: { requestAnimationFrame: callback => callback() } },
    handles: { bootstrap: { instance_id: 'test' }, view: async () => ({ instance_id: 'test',
      folder_counts: { first: {}, second: {} } }) },
    pages: { loaded: new Map([['first', first], ['second', second]]) },
    isOpen: () => true,
  });
  outline.refreshFolders(first);
  await firstStarted;
  outline.refreshFolders(second);
  await secondStarted;
  continueFirst();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(firstCurrent, true);
  assert.equal(first.folders.projected, true);
  assert.equal(second.folders.projected, true);
});
