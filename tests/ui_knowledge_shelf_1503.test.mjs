import assert from 'node:assert/strict';
import test from 'node:test';
import { OutcomeKnowledgeSections } from '../web/outcome-knowledge.mjs';
import { KnowledgeShelf, shelfContents } from '../web/knowledge-shelf.mjs';

const page = (seq, edited_ms) => ({ id: 'p' + seq, seq, edited_ms, title: 'Note ' + seq });
const link = { url: 'https://example.org/', shared: { sent_ms: 501 } };
const file = { attachment: { id: 'f' }, sent_ms: 502 };

test('Newest finds the last edit across Notebook pages and keeps undated notes last', async () => {
  const notebook = Array.from({ length: 42 }, (_, i) => page(i + 1, i || 503));
  notebook[40].edited_ms = null;
  const calls = [];
  const sections = Object.assign(Object.create(OutcomeKnowledgeSections.prototype), {
    owner: { active: () => true, view: async (name, { cursor = 0, limit }) => {
      assert.equal(name, 'outcome_knowledge_pages');
      calls.push(cursor);
      const items = notebook.slice(cursor, cursor + Math.min(limit, 20));
      return { workspace_id: 'w', items, next_cursor: cursor + items.length < notebook.length ? items.at(-1).seq : null,
        reader_may_write: true };
    }, shelf: { updatePages(items) { assert.deepEqual(items, notebook); } } },
    workspace: 'w', items: [], status: {}, retry: {}, create: { setAvailable(on) { assert.ok(on); } },
  });
  assert.equal(await sections.loadPages(), true);
  assert.deepEqual(calls, [0, 20, 40]);
  const data = shelfContents(sections.items, [file], [link], { exact: false, count: 3 });
  assert.equal(data.count, '46+');
  assert.deepEqual(data.tiles.slice(0, 3).map(t => t.item), [notebook[0], file, link]);
  assert.equal(data.tiles.at(-1).item, notebook[40]);
  assert.equal(sections.items[0].id, 'p1');
});

test('both sorts draw the same newest subset before grouping, even for links alone', () => {
  for (const n of [0, 1, 8, 14, 15, 300]) {
    const links = Array.from({ length: n }, (_, i) => ({ url: 'https://example.org/' + i, ms: i }));
    const { tiles, count } = shelfContents([], [], links);
    assert.equal(count, String(n));
    assert.equal(tiles.length, n);
    if (n) assert.equal(tiles[0].item, links.at(-1));
  }
  const data = shelfContents([page(1), page(2)], [], [], { exact: false, count: 0 });
  assert.equal(data.count, '2+');
  assert.deepEqual(data.tiles.map(t => t.item.id), ['p2', 'p1']);
});

test('a cleared outcome ignores an old Notebook read and reloads after rail access returns', async () => {
  const owner = { active: () => true };
  let reply, writable = true;
  const sections = owner.outcomeSections = Object.assign(Object.create(OutcomeKnowledgeSections.prototype), {
    owner, workspace: 'w', items: [page(1)], status: {}, retry: {}, create: { setAvailable(on) { writable = on; } },
  });
  const shelf = owner.shelf = Object.assign(Object.create(KnowledgeShelf.prototype), {
    owner, rows: new Map(), grid: { replaceChildren() {} }, panels: { replaceChildren() {} },
    count: {}, add: {}, shelf: {}, more: {}, older: {}, paint() {},
  });
  const answer = n => ({ workspace_id: 'w', items: [page(n)], next_cursor: null, reader_may_write: true });
  owner.view = () => new Promise(resolve => { reply = resolve; });
  const stale = sections.loadPages();
  shelf.clear();
  reply(answer(2));
  await stale;
  assert.equal(writable, false);
  assert.deepEqual(shelf.pages, []);
  owner.view = async () => answer(3);
  shelf.update({ images: [] }, []);
  await sections.loading;
  assert.equal(writable, true);
  assert.deepEqual(shelf.pages, [page(3)]);
});

test('marking a page read keeps the expanded Knowledge preview, but changed content or access replaces it', () => {
  const shelf = Object.assign(Object.create(KnowledgeShelf.prototype), {
    rows: new Map(), owner: {}, phone: { matches: true }, doc: { activeElement: null, body: {} },
    rail: { dossierSelection: { sync() {} } }, allowed: () => false, controls() {}, selectionRows() {},
    grid: { replaceChildren() {} }, panels: { replaceChildren() {} }, currentPage() {},
    count: {}, more: { setAttribute() {} }, older: {}, shelf: {}, tile: tile => ({ ...tile, anchor: {}, panel: {} }),
  });
  const item = { ...page(1), revision: 2, read_revision: 1, body: 'Plan', tags: [] };
  const draw = changes => {
    shelf.update({ notebook: [{ ...item, ...changes }], images: [] }, []);
    return shelf.rows.get('page:p1').panel;
  };
  const original = draw({});
  assert.equal(draw({ read_revision: 2 }), original);
  assert.equal(shelf.pages[0].read_revision, 2);
  for (const change of [{ revision: 3 }, { body: 'Steps' }, { withheld: true }, { draft: true }, { tags: ['urgent'] }]) {
    const prior = draw({});
    assert.notEqual(draw(change), prior);
  }
});
