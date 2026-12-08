import assert from 'node:assert/strict';
import test from 'node:test';
import { outlineSnapshotKey, readOutlineSnapshot, writeOutlineSnapshot } from '../web/outline-snapshot.mjs';

const bootstrap = {
  instance_id: 'instance', actor: 'reader', person: { name: 'Reader' },
  authority: { authority_id: 'authority', authority_epoch: 'epoch' },
};
const marker = { value: 'session', pending: false };
const key = outlineSnapshotKey(bootstrap, marker);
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
};

function tab() {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  writeOutlineSnapshot(storage, key, projection);
  return { storage, entries };
}

test('the outline restores through the same outcome and topic page validators', () => {
  const { storage } = tab();
  const saved = readOutlineSnapshot(storage, key, bootstrap.instance_id);
  assert.deepEqual(saved.outcomes.items, projection.outcomes.items);
  const pages = saved.topics.get('outcome').get('active');
  assert.deepEqual(pages.items, [topic]);
  assert.equal(pages.readAt, 1);
  assert.equal(pages.started, true);
});

test('a different instance, reader, authority or People session discards the tab outline', () => {
  const different = [
    outlineSnapshotKey({ ...bootstrap, instance_id: 'other' }, marker),
    outlineSnapshotKey({ ...bootstrap, actor: 'someone-else' }, marker),
    outlineSnapshotKey({ ...bootstrap, authority: { ...bootstrap.authority, authority_id: 'other' } }, marker),
    outlineSnapshotKey({ ...bootstrap, authority: { ...bootstrap.authority, authority_epoch: 'other' } }, marker),
    outlineSnapshotKey(bootstrap, { ...marker, value: 'new-session' }),
    outlineSnapshotKey(bootstrap, { ...marker, pending: true }),
    outlineSnapshotKey(bootstrap, undefined),
  ];
  for (const other of different) {
    assert.notEqual(other, key);
    const { storage, entries } = tab();
    assert.equal(readOutlineSnapshot(storage, other, bootstrap.instance_id), null);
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
    writeOutlineSnapshot(storage, key, corrupted);
    assert.equal(readOutlineSnapshot(storage, key, bootstrap.instance_id), null);
    assert.equal(entries.size, 0);
  }
});
