import test from 'node:test';
import assert from 'node:assert/strict';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';
import { book, rowKey } from '../web/outline-order.mjs';

function mixedRail(t) {
  const f = foldFixture();
  t.after(f.close);
  const { rail, doc, host, rows } = f;
  const folders = ['first', 'middle', 'last'].map(id => {
    const box = doc.createElement('div');
    box.className = 'ol-folder';
    box.dataset.folderId = id;
    const nested = doc.createElement('a');
    nested.dataset.topicId = 'nested-' + id;
    box.append(nested);
    return { folder: { id }, box };
  });
  rail.foldersAtLevel = () => folders;
  rail.pages.order = { level: true };
  const topics = rows.map(row => rowKey('topic', row.id));
  const order = (...ids) => {
    book.scopes.set(rail.scope, { ids });
    rail.paint(true);
    f.flush();
  };
  const attach = id => {
    const stars = doc.createElement('div');
    stars.className = 'ol-dossiers';
    stars.dataset.parentTopicId = id;
    stars.append(doc.createElement('button'));
    host.querySelector('a[data-topic-id="' + id + '"]').after(stars);
    return stars;
  };
  const visible = () => [...host.children].filter(node => !node.hidden).map(node =>
    node.dataset.topicId ?? node.dataset.folderId ?? (node === f.button ? 'fold' : 'stars-' + node.dataset.parentTopicId));
  return { ...f, folders, topics, order, attach, visible };
}

test('1492 fold follows visible topic attachments and precedes trailing folders in both states', t => {
  const { topics, order, attach, visible, button, doc, emit, folders, rail, flush, frames } = mixedRail(t);
  const lastQuiet = attach('t9');
  const needed = attach('t7'); // unread, so it takes one of the seven slots
  order('folder:first', ...topics.slice(0, 8), 'folder:middle', ...topics.slice(8), 'folder:last');
  const folded = ['first', 't0', 't1', 't2', 't3', 't4', 't5', 't7', 'stars-t7', 'fold', 'middle', 'last'];
  assert.deepEqual(visible(), folded);
  assert.equal(needed.hidden, false);
  assert.equal(lastQuiet.hidden, true);
  assert.equal(button.textContent, '＋ 3 more topics');
  emit(button, 'click');
  assert.deepEqual(visible(), ['first', 't0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 'stars-t7',
    'middle', 't8', 't9', 'stars-t9', 'fold', 'last']);
  assert.equal(button.textContent, '− Show fewer');
  assert.ok(doc.activeElement === button);
  emit(button, 'click');
  assert.deepEqual(visible(), folded);
  assert.ok(doc.activeElement === button);
  assert.ok(folders.every(({ box }) => !box.hidden && !box.firstChild.hidden));

  // A passive repaint and its observer callback must leave a focused toggle in place.
  button.remove = () => assert.fail('a settled fold control was detached');
  rail.paint(true);
  flush();
  assert.deepEqual(visible(), folded);
  assert.equal(frames.size, 0);
});

test('1492 fold moves with a newly revealed current topic and with reordered folders', t => {
  const { rows, topics, order, visible, button, doc, rail, flush } = mixedRail(t);
  order(...topics.slice(0, 8), 'folder:first', ...topics.slice(8), 'folder:middle', 'folder:last');
  assert.deepEqual(visible().slice(-5), ['t7', 'fold', 'first', 'middle', 'last']);
  button.focus();
  rail.updateCurrent(rows[9]);
  flush();
  assert.deepEqual(visible().slice(-6), ['t7', 'first', 't9', 'fold', 'middle', 'last']);
  assert.ok(doc.activeElement === button);
  order('folder:first', 'folder:middle', 'folder:last', ...topics);
  assert.deepEqual(visible().slice(-3), ['t7', 't9', 'fold']);
  assert.ok(doc.activeElement === button);
  order(...topics, 'folder:last', 'folder:middle', 'folder:first');
  assert.deepEqual(visible().slice(-5), ['t9', 'fold', 'last', 'middle', 'first']);
  assert.ok(doc.activeElement === button);
});

test('1492 leading folders keep the original end slot and the same button survives a shorter list', t => {
  const { area, host, button, rail, rows, order, topics, flush } = mixedRail(t);
  const folders = ['folder:first', 'folder:middle', 'folder:last'];
  order(...folders, ...topics);
  assert.ok(host.nextElementSibling === button);
  order(...topics, ...folders);
  assert.ok(button.nextElementSibling.dataset.folderId === 'first');
  for (const row of rows.slice(7)) rail.pages.loaded.delete(row.id);
  rail.paint(true);
  flush();
  assert.equal(button.hidden, true);
  for (const row of rows.slice(7)) rail.pages.loaded.set(row.id, row);
  rail.paint(true);
  flush();
  assert.equal(button.hidden, false);
  assert.equal(area.querySelectorAll('.ol-topic-more').length, 1);
  assert.equal(button.nextElementSibling.dataset.folderId, 'first');
});
