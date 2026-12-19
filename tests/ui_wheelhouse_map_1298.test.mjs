import test from 'node:test';
import assert from 'node:assert/strict';
import { dossierTiles, dossierMap } from '../web/wheelhouse-map.mjs';

const rows = Array.from({ length: 12 }, (_, i) => ({
  root_id: 'm-' + i, title: 'Trail ' + i, stage: null, unread: 0, waits: false,
  placement: { observed_through: 100 - i },
}));

test('1298 limits the map to the first nine open dossiers in Dossiers order, skipping closed and grouped entries', () => {
  const closed = { ...rows[0], kept: true }, group = { root_id: '@notices', title: 'Notices' };
  for (const n of [0, 1, 8, 9, 10, 12]) {
    const { tiles, total } = dossierTiles([closed, group, ...rows.slice(0, n)]);
    assert.equal(total, n);
    assert.deepEqual(tiles.map(tile => tile.id), rows.slice(0, Math.min(9, n)).map(row => row.root_id));
  }
});

test('1298 recent replies and unread activity affect size without moving the rows or treating manual order as activity', () => {
  const list = rows.map(row => ({ ...row }));
  list[7].unread = 4;
  list[6].placement = { order_key: 5000, observed_through: 2 };
  list[8].placement = { order_key: 1, observed_through: 130 };
  const { tiles } = dossierTiles(list);
  assert.equal(tiles[7].size, 'large');
  assert.equal(tiles[8].size, 'medium');
  assert.equal(tiles[6].size, 'small');
  assert.equal(tiles.filter(tile => tile.size === 'large').length, 1);
  assert.equal(tiles.filter(tile => tile.size === 'medium').length, 4);
  assert.deepEqual(tiles.map(tile => tile.title), rows.slice(0, 9).map(row => row.title));
});

test('1298 wait, work and new states can coexist and clear independently', () => {
  const tile = changes => dossierTiles([{ ...rows[0], ...changes }]).tiles[0];
  const wait = { waits: true, wait_counts: { questions: 2, to_accept: 1 }, stage: 'Working', unread: 5 };
  const states = changes => {
    const { waiting, working, unread } = tile({ ...wait, ...changes });
    return [waiting, working, unread];
  };
  assert.deepEqual(states({}), [3, true, 5]);
  assert.deepEqual(states({ waits: false }), [0, true, 5]);
  assert.deepEqual(states({ wait_counts: undefined, stage: 'Checking', unread: 0 }), [1, false, 0]);
  assert.deepEqual(states({ waits: false, stage: null, unread: 0 }), [0, false, 0]);
});

test('1298 live map changes reuse only the supplied rows and preserve focus without repainting unchanged tiles', () => {
  const doc = {};
  const node = (tag, className, textContent) => ({
    tag, className, textContent, dataset: {}, ownerDocument: doc, children: [],
    setAttribute(name, value) { this[name] = value; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    focus() { doc.activeElement = this; },
  });
  const section = node('section'), openCount = node('span');
  let opener;
  const update = dossierMap(section, { node, openCount, link: (id, label, kind) => node('a', kind, label),
    current: () => true, openDock: button => { opener = button; } });
  update(rows);
  const grid = () => section.children[1];
  assert.equal(grid().children.length, 10);
  const tile = grid().children[1], openerButton = grid().children.at(-1);
  assert.equal(openCount.textContent, ' · 12 open dossiers');
  assert.equal(tile.children.at(-1).textContent, '');
  assert.doesNotMatch(tile['aria-label'], /unread/);
  tile.focus();
  update(rows.map(row => ({ ...row, reply_draft: true })));
  assert.equal(grid().children[1], tile);
  update([rows[1], rows[0], ...rows.slice(2)]);
  assert.equal(doc.activeElement, grid().children[0]);
  const more = grid().children.at(-1);
  assert.equal(more.textContent, '+3 in Dossiers');
  assert.equal(more, openerButton);
  more.onclick();
  assert.equal(opener, more);
  update([{ ...rows[1], unread: 1 }, { ...rows[0], kept: true }]);
  assert.equal(grid().children[0].children.at(-1).textContent, '1 unread');
  assert.match(grid().children[0]['aria-label'], /1 unread/);
  assert.equal(openCount.textContent, ' · 1 open dossier');
  update([]);
  assert.equal(openCount.textContent, ' · 0 open dossiers');
  assert.equal(section.children.length, 0);
});
