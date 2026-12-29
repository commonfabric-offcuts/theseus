import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { drawCoverActions, finishCoverRecovery, runServices } from '../web/cover-actions.mjs';
import { configureCoverActions, coverKey } from '../web/dossier-cover.mjs';

const action = { id: 'soil', text: 'Check the soil', owner: 'fern', runs: [],
  schedule: { kind: 'every_hours', every_hours: 1, tz: 'UTC' } };
const cover = { revision: 7, actions: [action] };

function setup(t) {
  const doc = miniDocument(), root = doc.byId('root'), host = doc.createElement('div');
  host.className = 'cover-actions';
  root.append(host);
  const state = { ready: false, permitted: true, current: true, human: true };
  const ctx = { viewer: 'lee', rootId: 'message', topicId: 'garden', nameOf: id => id, current: () => state.current };
  const runs = runServices({ writingReady: () => state.ready, canRun: id => state.permitted && id === 'garden',
    canSchedule: () => state.human, binding: () => assert.fail('recovery must not create a request') });
  configureCoverActions({ runs });
  t.after(() => configureCoverActions(null));
  const draw = (context = {}, value = action) => {
    drawCoverActions(doc, host, { ...cover, actions: value ? [value] : [] }, { ...ctx, ...context }, runs);
    return { run: host.querySelector('.cover-action-run'), chip: host.querySelector('.cover-action-schedule') };
  };
  return { doc, host, root, state, runs, draw, key: () => coverKey(cover, ctx) };
}

test('1870 the scheduled row keeps its nodes and focus through recovery without a feed repaint', async t => {
  const { doc, root, state, draw, key } = setup(t);
  root.focus();
  const pending = key(), { run, chip } = draw();
  assert.ok(run.disabled && chip.disabled);
  assert.equal(chip.onclick, null);
  assert.match(chip.text, /Every 1 h/);
  await run.onclick({ stopPropagation() {} });
  finishCoverRecovery(root);
  assert.ok(run.disabled && chip.disabled, 'an incomplete recovery never enables commands');
  state.ready = true;
  assert.notEqual(key(), pending);
  finishCoverRecovery(root);
  assert.equal(run.disabled, false);
  assert.equal(chip.disabled, false);
  assert.equal(typeof chip.onclick, 'function');
  assert.equal(root.querySelector('.cover-action-schedule'), chip);
  assert.equal(root.querySelector('.cover-action-run'), run);
  assert.equal(doc.activeElement, root);
});

test('1870 a pending cover still needs a writer, a current source and a schedulable human', t => {
  const { state, draw, key } = setup(t);
  for (const scope of [{ readOnly: true }, { viewer: null }, { rootId: null }, { topicId: 'other' }])
    assert.deepEqual(draw(scope), { run: null, chip: null });
  state.current = false;
  assert.deepEqual(draw(), { run: null, chip: null });
  state.ready = true;
  assert.deepEqual(draw(), { run: null, chip: null });
  state.ready = false;
  state.current = true;
  assert.equal(draw({ privateRoot: true }).chip, null);
  state.human = false;
  const { chip, run } = draw();
  assert.equal(chip, null);
  assert.ok(run.disabled);
  const pending = key();
  state.permitted = false;
  assert.notEqual(key(), pending);
  assert.deepEqual(draw(), { run: null, chip: null });
});

test('1870 revocation and removal during recovery cannot revive a schedule', async t => {
  const { state, root, draw } = setup(t);
  const { run } = draw();
  state.permitted = false;
  state.ready = true;
  finishCoverRecovery(root);
  assert.equal(root.querySelector('.cover-action-controls').children.length, 0);
  await run.onclick({ stopPropagation() {} });
  state.ready = false;
  state.permitted = true;
  draw();
  draw({}, null);
  state.ready = true;
  finishCoverRecovery(root);
  assert.equal(root.querySelector('.cover-action'), null);
});

test('1870 stale recovery keeps both controls disabled until a current paint can send once', async t => {
  const { state, root, runs, draw } = setup(t);
  const sent = [];
  runs.request = (root, id, revision) => ({ root, id, revision });
  runs.send = async request => { sent.push(request); };
  const { chip, run } = draw();
  state.current = false;
  state.ready = true;
  finishCoverRecovery(root);
  const stale = { run: run.disabled, clock: chip.disabled, handler: chip.onclick, mounted: root.contains(chip) && root.contains(run) };
  const press = () => run.onclick({ stopPropagation() {} });
  await press();
  assert.equal(sent.length, 0);
  state.current = true;
  const restored = draw();
  assert.equal(restored.run, run);
  assert.equal(restored.chip, chip);
  assert.ok(!run.disabled && !chip.disabled && typeof chip.onclick === 'function');
  await press();
  assert.deepEqual(sent, [{ root: 'message', id: 'soil', revision: 7 }]);
  assert.deepEqual(stale, { run: true, clock: true, handler: null, mounted: true });
});

test('1870 a retained stale row loses its controls if permission is revoked', async t => {
  const { state, root, draw } = setup(t);
  const { chip, run } = draw();
  state.current = false;
  state.ready = true;
  finishCoverRecovery(root);
  state.permitted = false;
  finishCoverRecovery(root);
  assert.ok(!root.contains(chip) && !root.contains(run));
  state.current = state.permitted = true;
  await run.onclick({ stopPropagation() {} });
});

test('1870 a late plan takes the existing clock slot before or after readiness', t => {
  const { root, state, draw } = setup(t);
  for (const early of [true, false]) {
    state.ready = false;
    const { chip, run } = draw({}, { ...action, schedule: null });
    assert.equal(chip.text, '');
    if (early) draw();
    state.ready = true;
    finishCoverRecovery(root);
    if (!early) draw();
    assert.equal(root.querySelector('.cover-action-schedule'), chip);
    assert.equal(root.querySelector('.cover-action-run'), run);
    assert.match(chip.text, /Every 1 h/);
    assert.equal(chip.disabled, false);
  }
});
