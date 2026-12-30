import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { dossierRailSetting } from '../web/dossier-rail-view.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';

const bootstrap = { actor_kind: 'human', instance_id: 'test', actor: 'reader',
  dossier_rail_view: { view: 'automatic', revision: 0 } };
const pin = { authority_id: 'host', authority_epoch: 1 };
const committed = ({ operation_id, instance_id, kind, args, expected }) => ({
  recorded: true, status: 'committed', operation_id, instance_id, kind,
  result: { view: args.view, revision: expected.rail_view_revision + 1, changed: true },
});

function setting(overrides = {}) {
  const doc = miniDocument(), row = doc.byId('row'), sent = [], seen = [];
  doc.querySelector = () => row;
  const control = dossierRailSetting({ doc, shell: {}, bootstrap, current: () => true,
    authority: () => pin, operationId: () => 'op-' + sent.length, changed: view => seen.push(view),
    refresh: () => bootstrap.dossier_rail_view, ...overrides,
    send(request, options) {
      sent.push({ request, ...options });
      return (overrides.send ?? committed)(request);
    } });
  const [group, status] = row.children;
  return { row, control, sent, seen, status, buttons: group?.children,
    pick: name => group.children.find(b => b.dataset.value === name).onclick(),
    selected: () => group.querySelector('[aria-pressed=true]').dataset.value };
}

test('the Dossiers view switch requires a reader and a confirmed initial preference', () => {
  for (const change of [{ actor_kind: 'agent' }, { dossier_rail_view: null },
    { dossier_rail_view: { revision: -1, view: 'calendar' } }]) {
    const { row, control } = setting({ bootstrap: { ...bootstrap, ...change } });
    assert.equal(control, null);
    assert.equal(row.children.length, 0);
  }
});

test('one preference write at a time, with no speculative rail change or duplicate callback', async () => {
  let finish;
  const s = setting({ send: request => new Promise(resolve => { finish = () => resolve(committed(request)); }) });
  await s.pick('automatic');
  const first = s.pick('calendar');
  await s.pick('list');
  assert.equal(s.sent.length, 1);
  assert.equal(s.selected(), 'automatic');
  assert.ok(s.buttons.every(b => b.disabled));
  const { request, onChecked } = s.sent[0];
  assert.deepEqual(request, { v: 1, kind: 'dossier_rail_view.set', operation_id: 'op-0', instance_id: 'test',
    target: {}, args: { view: 'calendar' }, expected: { authority: pin, rail_view_revision: 0 } });
  finish();
  await first;
  onChecked(committed(request));
  assert.deepEqual(s.seen, ['calendar']);
  assert.equal(s.selected(), 'calendar');
  assert.ok(s.buttons.every(b => !b.disabled));
});

test('a lost response keeps the same operation until the choice or authority changes', async () => {
  let epoch = 1;
  const s = setting({ send: () => { throw Error('lost'); }, authority: () => ({ ...pin, authority_epoch: epoch }) });
  await s.pick('calendar');
  assert.equal(s.status.hidden, false);
  await s.pick('calendar');
  epoch++;
  await s.pick('calendar');
  await s.pick('list');
  const [a, b, c, d] = s.sent;
  assert.equal(a.request, b.request);
  assert.notEqual(c.request.operation_id, a.request.operation_id);
  assert.notEqual(d.request.operation_id, c.request.operation_id);
  a.onChecked(committed(a.request));
  assert.equal(s.selected(), 'automatic');
  d.onChecked(committed(d.request));
  assert.deepEqual(s.seen, ['list']);
  assert.equal(s.status.hidden, true);
});

test('a stale write refreshes the other device’s choice before retrying', async () => {
  const s = setting({ send: req => req.expected.rail_view_revision ? committed(req) :
    { ...committed(req), status: 'rejected', error: { code: 'REVISION_CONFLICT' } },
    refresh: () => ({ view: 'list', revision: 3 }) });
  await s.pick('calendar');
  assert.equal(s.selected(), 'list');
  assert.equal(s.status.hidden, false);
  await s.pick('calendar');
  assert.equal(s.sent[1].request.expected.rail_view_revision, 3);
  assert.notEqual(s.sent[0].request.operation_id, s.sent[1].request.operation_id);
  assert.deepEqual(s.seen, ['list', 'calendar']);
});

test('unmatched answers and late checks after disposal cannot move the rail', async () => {
  for (const change of [{ instance_id: 'elsewhere' }, { kind: 'another' }, { operation_id: 'other' },
    { recorded: false }, { result: { changed: true, revision: 2, view: 'calendar' } },
    { result: { changed: true, revision: 1, view: 'list' } }]) {
    const s = setting({ send: req => ({ ...committed(req), ...change }) });
    await s.pick('calendar');
    assert.equal(s.selected(), 'automatic');
    s.control.dispose();
    assert.equal(s.row.children.length, 0);
    s.sent[0].onChecked(committed(s.sent[0].request));
    assert.deepEqual(s.seen, []);
  }
});

test('Automatic remembers reaching 20, and a topic override lasts until toggled to the effective default', () => {
  const doc = miniDocument(), saved = new Map();
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, calendarKey: 'topic', button: doc.createElement('button'), readCurrent: () => true,
    railView: 'automatic', win: { localStorage: {
      setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key),
    } }, paint() {},
  });
  const toggle = () => dock.calendarButton().onclick({ preventDefault() {}, stopPropagation() {} });
  dock.setCount(19, 1);
  assert.equal(dock.calendarEnabled, false);
  dock.setRailView('list');
  dock.setCount(20, 2);
  dock.setCount(19, 3);
  assert.equal(dock.calendarEnabled, false);
  dock.setRailView('automatic');
  assert.equal(dock.calendarEnabled, true);
  toggle();
  assert.equal(saved.get('topic'), 'list');
  dock.setRailView('list');
  dock.setRailView('calendar');
  assert.equal(dock.calendarEnabled, false);
  toggle();
  assert.equal(saved.has('topic'), false);
  dock.setRailView('list');
  assert.equal(dock.calendarEnabled, false);
});

test('a save overtaken by topic navigation reaches the new rail, even across a stale bootstrap', async () => {
  const shell = {};
  let finish;
  const old = setting({ shell, send: request => new Promise(resolve => { finish = () => resolve(committed(request)); }) });
  const saving = old.pick('calendar');
  old.control.dispose();
  const next = setting({ shell });
  finish();
  await saving;
  assert.equal(next.selected(), 'calendar');
  assert.deepEqual(old.seen, []);
  assert.deepEqual(next.seen, ['calendar']);
  next.control.dispose();
  const stale = setting({ shell });
  assert.equal(stale.control.view, 'calendar');
  stale.control.dispose();
  const other = setting({ shell, bootstrap: { ...bootstrap, actor: 'someone-else' } });
  assert.equal(other.control.view, 'automatic');
});

test('same-reader verification defers a save repaint until the session resumes', async () => {
  let current = true, resume;
  const ready = new Promise(resolve => { resume = resolve; });
  const s = setting({ current: () => current, waitForPeople: () => ready });
  const saving = s.pick('calendar');
  current = false;
  await saving;
  assert.deepEqual(s.seen, []);
  current = true;
  resume();
  await ready;
  assert.deepEqual(s.seen, ['calendar']);
  assert.equal(s.selected(), 'calendar');
  assert.ok(s.buttons.every(b => !b.disabled));
});
