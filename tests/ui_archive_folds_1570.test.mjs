import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { returnIntent } from '../web/pane-keys.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { renderer799 } from './fixtures/renderer799.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const entry = (fold, i) => ({ message_id: fold + i, seq: i + 1, order_key: i + 1, aside_revision: 1,
  aside_done: fold === 'done', name: 'Record ' + i, latest: i + 1, count: 1, unread: 1 });
const page = (items, next_cursor = null, remaining = 0) => ({ items, next_cursor, remaining });
function fixture({ counts = { archived: 25, done: 1, trashed: 1 }, store = new Map(), read } = {}) {
  const { list } = renderer799(), doc = list.ownerDocument, requests = [];
  doc.body = doc.createElement('body');
  doc.body.root = true;
  const rail = doc.createElement('aside');
  rail.id = 'things';
  doc.body.append(rail);
  const original = doc.getElementById.bind(doc);
  doc.getElementById = id => doc.body.querySelector('#' + id) ?? original(id);
  doc.querySelector = selector => doc.body.querySelector(selector);
  doc.defaultView = { addEventListener() {}, sessionStorage: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  } };
  const feed = { list, state: {}, archiveTopic: 'survey', instanceId: 'test', arrange() {}, moreChanged() {},
    press: { over: async () => {} }, pending: new Map(), standIns: new Map(),
    readNamed: async (name, args) => {
      const base = { topic_id: 'survey', instance_id: 'test' };
      requests.push({ ...args, view: name });
      const answer = await read(args);
      return { ...base, ...answer };
    } };
  const shelf = StackFeed.prototype.archiveShelf.call(feed);
  shelf.beside = () => true;
  shelf.setDossierCounts(counts);
  const keys = () => ThingsRail.prototype.treeRows.call({
    drawnOnce: true, host: rail, sectionRows: () => [],
  }, false).map(row => row.key);
  return { doc, shelf, requests, keys };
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

for (const done of [1, 24]) {
  test('1570 only the requested fold is read with ' + done + ' done in the topic', async () => {
    const sizes = { done, archived: 25 - done };
    const { shelf, requests } = fixture({ counts: { done, archived: 25, trashed: 1 },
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
      assert.equal(requests.at(-1).view, 'dossier_archive');
      assert.equal(requests.at(-1).limit, 24);
    }
    assert.equal(shelf.replicas.size, 25);
    first.toggle.onclick();
    assert.equal(second.list.length, 24);
    assert.equal(second.panel.hidden, false);
    assert.equal(shelf.trash.summary.hidden, false);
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
  const { shelf } = fixture({ store, read: args => new Promise(resolve => pending.push({ args, resolve })) });
  const { done, archived } = shelf;
  done.toggle.onclick();
  await settle();
  done.toggle.onclick();
  done.toggle.onclick();
  archived.toggle.onclick();
  await settle();
  shelf.setDossierCounts({ archived: 0, done: 0, trashed: 1 });
  shelf.setDossierCounts({ archived: 1, done: 1, trashed: 1 });
  await settle();
  assert.equal(archived.toggle.hidden, true);
  assert.equal(archived.count.textContent, '');
  assert.equal(pending.length, 4);
  assert.equal(pending[3].args.fold, 'done');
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

for (const button of ['.archive-shelf-more', '.kept-dossier-toast button'])
test('1570 Return activates ' + button + ' after pointer focus even without a keyboard ring', () => {
  const target = { matches: selector => selector.split(', ').includes(button), closest: () => null };
  const doc = { activeElement: target, querySelector: () => null };
  const feed = { contains: () => false, querySelectorAll: () => [] };
  assert.equal(returnIntent({ key: 'Enter', target }, doc, feed, undefined, false), null);
});

test('1636 the empty shelf disappears and a receipt survives arranging the same snapshot', async () => {
  const counts = { archived: 0, done: 0, trashed: 0 };
  const { shelf, requests, keys } = fixture({ counts });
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
