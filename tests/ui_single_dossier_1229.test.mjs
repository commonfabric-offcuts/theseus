import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { dossierOrderPreference, SingleDossierView } from '../web/single-dossier.mjs';

test('dossier order preference requires a boolean and a nonnegative integer revision', () => {
  assert.deepEqual(dossierOrderPreference({ enabled: true, revision: 2, changed: true }), { enabled: true, revision: 2 });
  for (const malformed of [null, { enabled: 'true', revision: 2 }, { enabled: true },
    { enabled: true, revision: -1 }, { enabled: false, revision: 0.5 }])
    assert.equal(dossierOrderPreference(malformed), null);
});

test('the switch needs a workflow and a server preference, and ignores stale responses', async () => {
  const modes = [], changes = [], rows = [{ root_id: 'one' }], button = {};
  const dock = { setSingleDossierMode: mode => modes.push(mode), fullRows: () => rows,
    visibleRailRow: () => null, pinnedButton: button };
  const view = new SingleDossierView({ dock, preference: { enabled: true, revision: 5 }, paint() {},
    section: () => null, position: () => ({ offset: -340 }) });
  assert.equal(view.available, false);
  assert.equal(view.enabled, false);
  view.registerWorkflow({ changed: () => changes.push([view.enabled, view.root, view.rows()]) });
  view.select('one');
  await Promise.resolve();
  assert.deepEqual(modes, [{ available: true, enabled: true }]);
  assert.deepEqual(changes, [[true, 'one', rows]]);
  assert.equal(view.lastMessage(), 'one');
  assert.equal(view.flightTarget('one'), button);
  view.select('two');
  assert.deepEqual(view.positions.get('one'), { offset: -340 });
  view.learn({ enabled: false, revision: 4 });
  assert.equal(view.enabled, true);
  view.learn({ enabled: false, revision: 6 });
  view.learn({ enabled: true, revision: 5 });
  assert.equal(view.enabled, false);
  await Promise.resolve();
  assert.deepEqual(changes.at(-1), [false, 'two', rows]);
  view.clear();
  assert.equal(view.root, null);
  assert.deepEqual(view.positions.get('two'), { offset: -340 });
});

test('the full Dock replays a cursor after a move crosses the page boundary', async () => {
  const { OpenDossiers } = await import('../web/open-dossiers.mjs');
  const page = { cursor: null, items: new Map(), dirty: true };
  const dock = Object.create(OpenDossiers.prototype);
  const seen = [];
  const roots = Array.from({ length: 60 }, (_, n) => ({ root_id: 'root-' + (n + 1) }));
  const [crossing] = roots.slice(40);
  const reordered = [crossing, ...roots.slice(0, 40), ...roots.slice(41)];
  let requests = 0;
  Object.assign(dock, {
    singleDossier: true, unfiltered: page, countAt: 0, seen: () => true, readCurrent: () => true,
    holdLoading: () => null, paint() {}, shown() {}, setCount() {},
    rowsChanged: () => seen.push([...page.items.keys()]), archiveFolds: new Map(),
    read: async ({ cursor }) => {
      requests++;
      const items = !cursor ? (requests === 1 ? roots : reordered).slice(0, 40) : reordered.slice(40);
      return { items, commit_seq: requests, counts: { open_dossiers: 60 }, next_cursor: cursor ? null : [40, 40, 40] };
    },
  });
  const rows = await dock.loadFullRows();
  assert.equal(requests, 4);
  assert.deepEqual(rows, reordered);
  assert.deepEqual(seen, [reordered.map(row => row.root_id)]);
});

test('1267 a missing cached dossier gets one retry while the selection is current', async () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const start = app.indexOf('function ensureSingleDossier('), end = app.indexOf('async function openSingleDossier(', start);
  assert.ok(start >= 0 && end > start);
  const seen = [], center = {};
  let visible = false, current = true, changeOnRead = false;
  const ensure = runInNewContext(app.slice(start, end) + '\nensureSingleDossier', {
    selectSingleDossier(root) { seen.push(['select', root]); return visible ? center : null; },
    async loadDossierMembers(root, cursor, wanted, still, options) {
      seen.push(['read', root, cursor, wanted, options.keepPage]);
      assert.equal(still(), true);
      visible = !changeOnRead;
      if (changeOnRead) current = false;
      return true;
    },
  });
  const still = () => current;
  assert.equal(ensure('fresh', still, false), null);
  assert.deepEqual(seen.splice(0), [['select', 'fresh']]);
  assert.equal(await ensure('cached', still, true), center);
  assert.deepEqual(seen.splice(0), [['select', 'cached'], ['read', 'cached', null, null, true], ['select', 'cached']]);
  assert.equal(ensure('drawn', still, true), center);
  assert.deepEqual(seen.splice(0), [['select', 'drawn']]);
  visible = false;
  changeOnRead = true;
  assert.equal(await ensure('departing', still, true), null);
  assert.deepEqual(seen.splice(0), [['select', 'departing'], ['read', 'departing', null, null, true]]);
  assert.equal(ensure('stale', still, true), null);
  assert.deepEqual(seen, []);
});

test('center choices respect the last confirmed archive even while the Dock read lags', () => {
  const row = { root_id: 'first', unread: 1, placement: { aside_revision: 0, observed_through: 5 } };
  const newer = { root_id: 'arrived', unread: 1, placement: { aside_revision: 2, observed_through: 9 } };
  const basePosition = { below: true, aside_revision: 1, at: { messages: 5 } };
  const positions = new Map([
    ['first', { ...basePosition, root_id: 'first' }],
    ['arrived', { ...basePosition, root_id: 'arrived' }],
  ]);
  const view = new SingleDossierView({
    dock: { fullRows: () => [row, newer] }, dossierRecord: root => ({ stack_position: positions.get(root) }),
  });
  assert.deepEqual(view.rows(), [newer], 'a newer Dock placement remains eligible');
  positions.set('first', { ...positions.get('first'), starred: ['first'] });
  assert.deepEqual(view.rows(), [{ ...row, kept: true }, newer], 'a starred dossier stays in the Dock as kept');
  positions.set('first', { ...positions.get('first'), aside_revision: 2, below: false });
  assert.deepEqual(view.rows(), [row, newer], 'undo restores the dossier before the next Dock read');
  positions.set('arrived', { ...positions.get('arrived'), aside_revision: 3 });
  assert.deepEqual(view.rows(), [row, newer], 'a Dock row with a later message remains eligible');
});

test('Undo reopens a starred dossier while the Dock still says it is kept', () => {
  const row = { root_id: 'first', kept: true, unread: 1, placement: { aside_revision: 1, observed_through: 5 } };
  const position = { root_id: 'first', below: true, aside_revision: 1, at: { messages: 5 }, starred: ['first'] };
  const record = { stack_position: position, acts: { aside: null, aside_revision: 2 } };
  const view = new SingleDossierView({ dock: { fullRows: () => [row] }, dossierRecord: () => record });
  const [open] = view.rows();
  assert.equal(open.kept, undefined, 'the Undo receipt outranks the stale kept bit');
  record.stack_position = { ...position, aside_revision: 2, below: false };
  assert.deepEqual(view.rows(), [open], 'the position read confirms the same reopened projection');
  assert.equal(row.kept, true, 'the original Dock row remains intact');
});

test('a committed Archive covers a stale Dock row even if the position refresh failed', () => {
  const row = { root_id: 'first', unread: 1, placement: { aside_revision: 0, observed_through: 5 } };
  const position = { root_id: 'first', below: false, aside_revision: 0, at: { messages: 5 } };
  const record = { stack_position: position, acts: { aside: 5, aside_revision: 1 } };
  const view = new SingleDossierView({ dock: { fullRows: () => [row] }, dossierRecord: () => record });
  assert.deepEqual(view.rows(), []);
  row.placement.observed_through = 6;
  assert.deepEqual(view.rows(), [row], 'a later reply in the Dock stays eligible');
  row.placement.observed_through = 5;
  record.stack_position = { ...position, at: { messages: 6 } };
  assert.deepEqual(view.rows(), [row], 'later feed knowledge outranks the archive boundary');
  record.stack_position = { ...position, below: true, aside_revision: 1, at: {} };
  assert.deepEqual(view.rows(), [row], 'a position without an observed boundary cannot hide the row');
});
