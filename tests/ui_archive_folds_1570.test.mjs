import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { returnIntent } from '../web/pane-keys.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { renderer799 } from './fixtures/renderer799.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const tag = { key: 'coast', name: 'Coast', count: 25, count_more: false };
const tags = { items: [tag], next_cursor: null, next_count: 0, total: 1 };
const entry = (fold, i) => ({ message_id: fold + i, seq: i + 1, order_key: i + 1, aside_revision: 1,
  aside_done: fold === 'done', name: 'Record ' + i, latest: i + 1, count: 1, unread: 1 });
const page = (items, next_cursor = null, remaining = 0) => ({ items, next_cursor, remaining });
function fixture({ counts = { archived: 25, done: 1, trashed: 1 }, picked = null, store = new Map(), read, tagged = counts, readTags = () => tags, learnCount, readCounts = async () => tagged } = {}) {
  const { list } = renderer799(), doc = list.ownerDocument, requests = [];
  doc.body = doc.createElement('body');
  doc.body.root = true;
  const rail = doc.createElement('aside');
  rail.id = 'things';
  doc.body.append(rail);
  const original = doc.getElementById.bind(doc);
  doc.getElementById = id => doc.body.querySelector('#' + id) ?? original(id);
  doc.querySelector = selector => selector.startsWith('#things .rail-tag-clear') ? null : doc.body.querySelector(selector);
  doc.defaultView = { addEventListener() {}, sessionStorage: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  } };
  const feed = { list, state: {}, archiveTopic: 'survey', instanceId: 'test', arrange() {}, moreChanged() {},
    press: { over: async () => {} }, pending: new Map(), standIns: new Map(),
    tagSwitches: { picked: () => picked, readCounts, learnCount, choose() {} },
    readNamed: async (name, args) => {
      const base = { topic_id: 'survey', instance_id: 'test' };
      if (name === 'dossier_topic_tags') return { ...base, ...await readTags(args.cursor) };
      requests.push({ ...args, view: name });
      const answer = await read(args);
      return { ...base, ...answer, ...(args.name && { key: 'coast', tag_folds: { ...tags, selected_count: tag } }) };
    } };
  const shelf = StackFeed.prototype.archiveShelf.call(feed);
  shelf.beside = () => true;
  shelf.setDossierCounts(counts);
  const keys = () => ThingsRail.prototype.treeRows.call({
    drawnOnce: true, host: rail, sectionRows: () => [],
  }, false).map(row => row.key);
  return { doc, shelf, requests, keys, choose(next) { picked = next; shelf.tagChanged(next); } };
}

test('1570 Done is optional during rollout and otherwise bounded by the mixed total', () => {
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const validator = source.slice(source.indexOf('function validDossierCounts('), source.indexOf('function paintDossierCounts('));
  const validate = Function(validator + '\nreturn validDossierCounts;')();
  const counts = { open: 0, archived: 25 }, answer = { topic_id: 'survey', counts };
  assert.equal(validate(answer, 'survey'), counts);
  for (counts.done of [0, 1, 25]) assert.equal(validate(answer, 'survey'), counts);
  for (counts.trashed of [0, 1, 26]) assert.equal(validate(answer, 'survey'), counts);
  for (counts.trashed of [-1, 0.1, null, '1', Infinity, NaN]) assert.throws(() => validate(answer, 'survey'), /counts/);
  delete counts.trashed;
  for (counts.done of [-1, 26, 0.1, null, '1', Infinity, NaN]) assert.throws(() => validate(answer, 'survey'), /counts/);
});

for (const done of [1, 24]) for (const picked of [null, tag]) {
  test('1570 only the requested fold is read with ' + done + ' done ' + (picked ? 'under a tag' : 'in the topic'), async () => {
    const sizes = { done, archived: 25 - done };
    const { shelf, requests } = fixture({ counts: { done, archived: 25, trashed: 1 }, picked,
      read: ({ fold }) => page(Array.from({ length: sizes[fold] }, (_, i) => entry(fold, i))) });
    await settle();
    assert.equal(requests.length, 0);
    assert.equal(shelf.root.dataset.view, 'list');
    const first = done === 1 ? shelf.done : shelf.archived, second = first === shelf.done ? shelf.archived : shelf.done;
    for (const fold of [first, second]) {
      assert.equal(fold.count.textContent, String(sizes[fold.key]));
      assert.equal(fold.toggle.hidden, false);
      assert.equal(fold.panel.hidden, true);
      fold.toggle.onclick();
      await settle();
      assert.equal(fold.list.length, sizes[fold.key]);
      assert.equal(fold.count.textContent, String(sizes[fold.key]));
      assert.ok(fold.toggle.getAttribute('aria-description').includes('new'));
      assert.equal(fold.row.querySelectorAll('.shelf-done').length, 0);
      assert.equal(fold.toggle.getAttribute('aria-expanded'), 'true');
      assert.equal(fold.more.hidden, true);
      assert.deepEqual(requests.map(r => r.fold), fold === first ? [first.key] : [first.key, second.key]);
      assert.equal(requests.at(-1).view, picked ? 'dossier_archive_by_tag' : 'dossier_archive');
      assert.equal(requests.at(-1).limit, 24);
    }
    assert.equal(shelf.replicas.size, 25);
    first.toggle.onclick();
    assert.equal(second.list.length, 24);
    assert.equal(second.panel.hidden, false);
    assert.equal(shelf.trash.summary.hidden, Boolean(picked));
  });
}

test('1570 independent cursors, keyboard parents and retries survive a sibling page', async () => {
  let wrong = true;
  const { shelf, requests, keys } = fixture({ counts: { archived: 50, done: 25 }, read: ({ fold, cursor }) => {
    if (fold === 'done' && wrong) { wrong = false; return page([entry('archived', 100)]); }
    return cursor ? page([entry(fold, 24)]) : page(Array.from({ length: 24 }, (_, i) => entry(fold, i)), [fold, 1, 2, 3], 1);
  } });
  const { done, archived } = shelf;
  done.toggle.onclick();
  archived.toggle.onclick();
  await settle();
  assert.equal(done.more.textContent, 'Retry');
  assert.equal(done.list.length, 0);
  const old = shelf.replicas.get('archived0');
  await done.more.onclick();
  assert.equal(done.more.textContent, 'Show 1 more');
  await done.more.onclick();
  assert.equal(shelf.replicas.get('archived0'), old);
  assert.equal(done.list.length, 25);
  assert.equal(archived.list.length, 24);
  assert.deepEqual(archived.cursor, ['archived', 1, 2, 3]);
  await archived.more.onclick();
  assert.deepEqual(requests.filter(r => r.cursor).map(r => r.cursor[0]), ['done', 'archived']);
  assert.equal(archived.list.length, 25);
  assert.ok(keys().includes('done:done24'));
  assert.ok(keys().includes('archive:archived24'));
  done.toggle.onclick();
  assert.ok(!keys().includes('done:done24'));
  assert.ok(keys().includes('archive:archived24'));
});

test('1570 closed, superseded and zero-count folds reject late pages and preserve stored choices', async () => {
  const pending = [], store = new Map();
  const { shelf, choose } = fixture({ store, read: args => new Promise(resolve => pending.push({ args, resolve })),
    tagged: { done: 1, archived: 1 } });
  const { done, archived } = shelf;
  done.toggle.onclick();
  await settle();
  done.toggle.onclick();
  done.toggle.onclick();
  archived.toggle.onclick();
  await settle();
  choose(tag);
  await settle();
  assert.equal(archived.toggle.hidden, true);
  assert.equal(archived.count.textContent, '');
  assert.equal(pending.length, 4);
  assert.equal(pending[3].args.name, 'Coast');
  pending[3].resolve(page([entry('done', 4)]));
  pending.slice(0, 3).forEach(({ args, resolve }, i) => resolve(page([entry(args.fold, i)])));
  await settle();
  assert.deepEqual([...shelf.replicas.keys()], ['done4']);
  assert.equal(archived.panel.hidden, true);
  done.toggle.onclick();
  const next = fixture({ store, read: ({ fold }) => page([entry(fold, 10)]) });
  await settle();
  assert.deepEqual(next.requests.map(r => r.fold), ['archived']);
  next.shelf.setDossierCounts({ archived: 0, done: 0 });
  assert.equal(next.shelf.archived.toggle.hidden, true);
  assert.equal(next.shelf.done.toggle.hidden, true);
  assert.equal(next.shelf.view.trigger.hidden, true);
});

test('1570 no Done count retains one mixed read, then a split response discards that cursor', async () => {
  const { shelf, requests } = fixture({ counts: { archived: 25 }, read: () =>
    page([entry('done', 1), entry('archived', 2)], ['mixed', 1, 2, 3], null) });
  await settle();
  assert.equal(requests.length, 1);
  assert.ok(!Object.hasOwn(requests[0], 'fold'));
  assert.equal(shelf.done.toggle.hidden, true);
  assert.equal(shelf.archived.count.textContent, '25 · 2 new');
  assert.equal(shelf.archived.list.length, 2);
  shelf.setDossierCounts({ archived: 25, done: 1 });
  await settle();
  assert.equal(shelf.archived.cursor, null);
  assert.equal(shelf.replicas.size, 0);
  assert.equal(shelf.done.count.textContent, '1');
  assert.equal(shelf.archived.count.textContent, '24');
});

test('1570 a tagged count with no Done field falls back without a filtered read', async () => {
  const { shelf, requests } = fixture({ picked: tag, tagged: { archived: 2 },
    read: () => page([entry('done', 1), entry('archived', 2)]) });
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].name, tag.name);
  assert.ok(!Object.hasOwn(requests[0], 'fold'));
  assert.equal(shelf.done.toggle.hidden, true);
  assert.equal(shelf.archived.list.length, 2);
});

test('1570 shelf actions refresh the split even when the tagged Dock has no dirty rows', async () => {
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function taggedDossierCounts('), source.indexOf('function learnRailTagCount('));
  const page = { tag, dirty: true };
  const dock = { railPage: page, async currentRows() {
    if (page.dirty) {
      page.counts = { archived: 1, done: 0 };
      page.dirty = false;
    }
    return true;
  } };
  const read = async (args, current, picked) => {
    assert.deepEqual(args, { limit: 1 });
    assert.equal(current(), true);
    assert.equal(picked, tag);
    return { counts: { archived: 1, done: 1 } };
  };
  const counts = Function('openDossiers', 'railTag', 'readOpenDossiers', body + '\nreturn taggedDossierCounts;')(dock, tag, read);
  assert.equal((await counts(tag)).done, 0);
  assert.equal((await counts(tag)).done, 1);
});

test('1570 a tag with only open dossiers hides the entire empty shelf but keeps its tag switch', async () => {
  const { shelf, requests, choose } = fixture({ picked: tag, tagged: { archived: 0, done: 0 } });
  await settle();
  assert.equal(shelf.root.hidden, true);
  assert.equal(shelf.tagPanel.hidden, false);
  assert.equal(requests.length, 0);
  choose(null);
  await settle();
  assert.equal(shelf.root.hidden, false);
  assert.equal(shelf.trash.summary.hidden, false);
});

for (const button of ['.archive-shelf-more', '.kept-dossier-toast button'])
test('1570 Return activates ' + button + ' after a pointer tag pick even without a keyboard ring', () => {
  const target = { matches: selector => selector.split(', ').includes(button), closest: () => null };
  const doc = { activeElement: target, querySelector: () => null };
  const feed = { contains: () => false, querySelectorAll: () => [] };
  assert.equal(returnIntent({ key: 'Enter', target }, doc, feed, undefined, false), null);
});

test('1570 a selected tag beyond the first page keeps its resource total, then reaches zero without archive reads', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...tag, key: 'other' + i, last_used: 100 - i }));
  const picked = { ...tag, count: 1 }, cursors = [];
  let extra = [{ ...tag, count: 3 }];
  const { shelf, requests } = fixture({ picked, tagged: { archived: 0, done: 0, open: 1 },
    learnCount: count => Object.assign(picked, count),
    readTags(cursor) {
      cursors.push(cursor);
      return cursor ? { items: [...rows.slice(24), ...extra], next_cursor: null, next_count: 0 }
        : { items: rows.slice(0, 24), next_cursor: [77, 'other23'], next_count: 6 + extra.length, total: 30 + extra.length };
    } });
  await settle();
  assert.equal(picked.count, 3);
  assert.equal(shelf.tags.controls.get(tag.key).count.textContent, '3');
  assert.equal(shelf.tags.rows.length, 6);
  assert.deepEqual(shelf.tags.cursor, [95, 'other5']);
  extra = [];
  shelf.refresh();
  await settle();
  assert.equal(picked.count, 0);
  assert.equal(shelf.tags.controls.get(tag.key).count.textContent, '0');
  assert.deepEqual(cursors, [undefined, [77, 'other23'], undefined, [77, 'other23']]);
  assert.deepEqual(requests, []);
});

for (const part of ['tag list', 'counts']) test('1570 failure reading ' + part + ' keeps the other result and offers Retry', async () => {
  let failed = true;
  const { shelf, requests, keys } = fixture({ picked: tag,
    readTags: () => {
      if (failed && part === 'tag list') throw Error('Tag list unavailable');
      return tags;
    },
    readCounts: async () => {
      if (failed && part === 'counts') throw Error('Counts unavailable');
      return { archived: 1, done: 1 };
    } });
  await settle();
  if (part === 'tag list') assert.equal(shelf.done.count.textContent, '1');
  else assert.equal(shelf.tags.controls.get(tag.key).count.textContent, '25');
  assert.equal(shelf.tagPanel.hidden, false);
  assert.equal(shelf.tags.more.hidden, false);
  assert.equal(shelf.tags.more.textContent, 'Retry');
  assert.ok(keys().includes('tags:more'));
  failed = false;
  shelf.tags.more.onclick();
  await settle();
  assert.equal(shelf.done.toggle.hidden, false);
  assert.equal(shelf.done.count.textContent, '1');
  assert.equal(shelf.tags.more.hidden, true);
  assert.equal(shelf.tags.controls.get(tag.key).count.textContent, '25');
  assert.deepEqual(requests, []);
});

test('1570 a late failure cannot offer retry for another tag or change its counts', async () => {
  let reject;
  const delayed = new Promise((_, fail) => { reject = fail; });
  let first = true;
  const { shelf, choose } = fixture({ picked: tag, readTags: () => first ? delayed : tags,
    readCounts: async picked => ({ archived: 2, done: picked.key === tag.key ? 1 : 2 }) });
  await settle();
  assert.equal(shelf.done.count.textContent, '1');
  first = false;
  choose({ ...tag, key: 'second' });
  await settle();
  reject(Error('Old page'));
  await settle();
  assert.equal(shelf.done.count.textContent, '2');
  assert.equal(shelf.tags.more.hidden, true);
});

test('1636 the empty shelf disappears and a receipt survives arranging the same snapshot', async () => {
  const counts = { archived: 0, done: 0, trashed: 0 };
  const { shelf, requests, keys, choose } = fixture({ counts });
  assert.equal(shelf.root.hidden, true);
  shelf.paint([{ stack: { id: 'stale', dossier: 'stale', head: { id: 'stale', seq: 1, body: 'Previous replica' }, replies: [] } }]);
  assert.equal(shelf.root.hidden, true);
  shelf.paint([]);
  assert.equal(shelf.trash.summary.hidden, true);
  assert.ok(!keys().includes('trash'));
  const result = { message_id: 'one', trashed: true, changed: true };
  shelf.trashChanged(result, true);
  shelf.setDossierCounts(counts, false);
  shelf.paint([]);
  assert.equal(counts.trashed, 0);
  assert.equal(shelf.root.hidden, false);
  assert.equal(shelf.trash.count.textContent, '1');
  assert.ok(keys().includes('trash'));
  shelf.trashChanged({ ...result, changed: false });
  assert.equal(shelf.trash.count.textContent, '1');
  shelf.setDossierCounts({ ...counts, trashed: 35 });
  assert.equal(shelf.trash.count.textContent, '35');
  choose(tag);
  await settle();
  assert.equal(shelf.trash.summary.hidden, true);
  choose(null);
  assert.equal(shelf.trash.count.textContent, '35');
  assert.equal(requests.length, 0);
  shelf.setDossierCounts({ ...counts });
  assert.equal(shelf.root.hidden, true);
});

for (const [done, archived, target] of [[1, 2, 'done'], [0, 1, 'archived'], [0, 0, 'heading']]) {
  test('1636 last restore focuses ' + target + ' and Undo leaves Trash folded', async () => {
    const { doc, shelf, requests } = fixture({ counts: { done, archived, trashed: 1 }, read: () => page([]) });
    const heading = doc.createElement('button');
    doc.body.append(heading);
    shelf.focusOpenHeading = () => heading.focus();
    await shelf.trash.summary.onclick();
    shelf.trash.summary.focus();
    assert.equal(shelf.trash.root.hidden, false);
    assert.equal(shelf.trash.count.textContent, '1');
    const result = { message_id: 'one', trashed: false, changed: true };
    shelf.trashChanged(result);
    assert.equal(shelf.root.hidden, !archived);
    assert.equal(shelf.trash.summary.hidden, true);
    assert.equal(shelf.trash.root.hidden, true);
    assert.equal(doc.activeElement, target === 'heading' ? heading : shelf[target].toggle);
    shelf.trashChanged({ ...result, trashed: true });
    assert.equal(shelf.trash.summary.hidden, false);
    assert.equal(shelf.trash.summary.getAttribute('aria-expanded'), 'false');
    assert.equal(shelf.trash.count.textContent, '1');
    assert.equal(requests.length, 1);
  });
}

test('1636 a saved open Trash fold reads just once on the first move', async () => {
  const store = new Map([['theseus-shelf-trash', 'open']]);
  const { shelf, requests } = fixture({ counts: { archived: 0, done: 0, trashed: 0 }, store, read: () => page([]) });
  assert.equal(requests.length, 0);
  shelf.trashChanged({ message_id: 'one', trashed: true, changed: true });
  await settle();
  assert.equal(shelf.trash.root.hidden, false);
  assert.equal(shelf.trash.count.textContent, '1');
  assert.deepEqual(requests.map(r => r.view), ['dossier_trash']);
  shelf.trashChanged({ message_id: 'two', trashed: true, changed: true }, true);
  await settle();
  assert.equal(shelf.trash.count.textContent, '2');
  assert.deepEqual(requests.map(r => r.view), ['dossier_trash', 'dossier_trash']);
});

for (const n of [1, 2]) for (const first of ['receipt', 'counts']) {
  test(`1636 restoring one of ${n} with ${first} first applies once and preserves focus through Undo`, async () => {
    const counts = { archived: 0, done: 0, trashed: n, commit_seq: 10 };
    const store = new Map();
    const { doc, shelf } = fixture({ counts, store, read: () => page([]) });
    const heading = doc.createElement('button');
    doc.body.append(heading);
    let handoffs = 0;
    shelf.focusOpenHeading = () => { handoffs++; heading.focus(); };
    await shelf.trash.summary.onclick();
    shelf.trash.summary.focus();
    const move = (trashed, commit) => {
      const receipt = () => shelf.trashChanged({ message_id: 'one', changed: true, trashed, trash_commit_seq: commit });
      const refresh = () => shelf.setDossierCounts({ ...counts, trashed: trashed ? n : n - 1, commit_seq: commit });
      const expected = trashed ? n : n - 1;
      for (const deliver of first === 'receipt' ? [receipt, refresh] : [refresh, receipt]) {
        deliver();
        assert.equal(shelf.counts.trashed, expected);
        assert.equal(shelf.trash.summary.hidden, !expected);
        assert.equal(shelf.trash.root.hidden, n === 1);
        assert.equal(store.get('theseus-shelf-trash'), n === 1 ? 'closed' : 'open');
        assert.equal(handoffs, n === 1 ? 1 : 0);
        if (n === 1) assert.equal(doc.activeElement, heading);
      }
    };
    move(false, 11);
    await settle();
    move(true, 12);
  });
}

test('1636 a delayed count confirms only the moves in that snapshot', () => {
  const counts = { archived: 0, done: 0, trashed: 0, commit_seq: 1 };
  const { shelf } = fixture({ counts });
  const trash = { message_id: 'one', changed: true, trashed: true, trash_commit_seq: 3 };
  shelf.trashChanged(trash);
  shelf.trashChanged({ ...trash, message_id: 'two', trash_commit_seq: 5 });
  shelf.setDossierCounts({ ...counts, commit_seq: 2 });
  assert.equal(shelf.counts.trashed, 2);
  shelf.setDossierCounts({ ...counts, trashed: 1, commit_seq: 4 });
  assert.equal(shelf.counts.trashed, 2);
  shelf.setDossierCounts({ ...counts, trashed: 2, commit_seq: 6 });
  shelf.trashChanged(trash);
  assert.equal(shelf.counts.trashed, 2);
});
