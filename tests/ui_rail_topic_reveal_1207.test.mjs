import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OutlineRail } from '../web/outline-rail.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';

const fixture = (t, options = {}) => { const f = foldFixture(options); f.flush(); t.after(f.close); return f; };
const shownIds = f => [...f.host.children].filter(node => node.matches('a[data-topic-id]') && !node.hidden).map(node => node.dataset.topicId);

test('828 pointer hover and rest never auto-open the folded list', t => {
  const f = fixture(t);
  assert.equal(shownIds(f).length, 7);
  f.emit(f.area, 'pointerenter', { pointerType: 'mouse' });
  f.emit(f.host.children[5], 'pointermove', { pointerType: 'mouse', clientX: 20, clientY: 200 });
  f.flush();
  assert.equal(shownIds(f).length, 7);
  assert.equal(f.button.getAttribute('aria-expanded'), 'false');
  assert.equal(f.area.hasAttribute('data-topic-revealed'), false);
});

test('828 rows stay put while pointer is over the list and update once pointer leaves', t => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-hold', list_position: 100 - i,
    unread: 0, state: 'active', archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-hold', rows });
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't6']);

  // With pointer away, a quiet folded topic getting a new message joins in list order and t6 folds.
  f.rail.pages.loaded.set('t9', { ...rows[9], unread: 2 });
  f.rail.paint();
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't9']);
  assert.equal(f.button.textContent, '＋ 5 more topics');

  // With pointer over the list, t11 gets a new message: nothing moves until pointer leaves.
  f.emit(f.area, 'pointerenter', { pointerType: 'mouse' });
  f.rail.pointed = true;
  f.rail.pages.loaded.set('t11', { ...rows[11], unread: 1 });
  f.rail.paint();
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't9']);

  f.rail.pointed = false;
  f.rail.paint();
  f.emit(f.area, 'pointerleave', { pointerType: 'mouse' });
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't9', 't11']);
});

test('828 rows stay put while focus is inside the list and update once focus leaves', t => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-focus', list_position: 100 - i,
    unread: i === 8 ? 1 : 0, state: 'active', archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-focus', rows });
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't8']);

  // Focus is inside the list when t8 stops needing the reader: t8 does not vanish until focus leaves.
  f.host.children[8].focus();
  f.rail.pages.loaded.set('t8', { ...rows[8], unread: 0 });
  f.rail.paint();
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't8']);

  const outside = f.doc.createElement('button');
  outside.focus();
  f.emit(f.area, 'focusout', { relatedTarget: outside });
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't6']);
});

test('828 key tree includes the fold button with a stable key and does not open folded topics on focus', t => {
  const f = fixture(t, { count: 10 });
  f.outcome.li.toggleAttribute('data-open', true);
  f.outcome.topics.hidden = false;
  const fakeOutline = {
    newOutcome: f.doc.createElement('button'),
    list: f.outcome.li.parent,
    outcomes: new Map([[f.outcome.id, f.outcome]]),
    doc: f.doc,
  };
  const before = OutlineRail.prototype.treeRows.call(fakeOutline);
  const foldRow = before.find(row => row.el === f.button);
  assert.ok(foldRow, 'fold button sits in the key tree');
  assert.equal(foldRow.key, `${f.outcome.id}|topic-fold`);
  assert.equal(foldRow.expanded, undefined, 'KeyTree preserves button aria-expanded');
  const topicRowsBefore = before.filter(row => row.el.dataset?.topicId);
  assert.equal(topicRowsBefore.length, 7);

  // Focusing inside the list does not auto-open the fold; activating the button does and keeps the same tree key.
  f.button.focus();
  assert.equal(shownIds(f).length, 7);
  f.emit(f.button, 'click', { detail: 0 });
  const after = OutlineRail.prototype.treeRows.call(fakeOutline);
  assert.equal(after.filter(row => row.el.dataset?.topicId).length, 10);
  assert.equal(after.find(row => row.el === f.button)?.key, `${f.outcome.id}|topic-fold`);
});

test('828 stylesheet removes mask-image topic fold and projected absolute row and styles .ol-topic-more', async () => {
  const css = await readFile(new URL('../web/rails.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /data-topic-fold/);
  assert.doesNotMatch(css, /data-topic-revealed/);
  assert.doesNotMatch(css, /data-topic-current/);
  assert.doesNotMatch(css, /--topic-fold-/);
  assert.match(css, /\.ol-topics button\.ol-topic-more\{[^}]*font-size:12\.5px/);
  assert.match(css, /\.ol-topics button\.ol-topic-more\{[^}]*height:28px/);
  assert.match(css, /@media\(max-width:760px\),\(pointer:coarse\)\{\.ol-topics button\.ol-topic-more\{min-height:44px;height:44px\}\}/);
});
