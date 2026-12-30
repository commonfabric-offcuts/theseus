import assert from 'node:assert/strict';
import test from 'node:test';
import { TeamInlineSetup } from '../web/team-inline-setup.js';
import { miniDocument } from './fixtures/mini_dom.mjs';

const warning = 'Wait for Setup to finish saving.';

function setupForSave() {
  const doc = miniDocument(), host = doc.byId('setup');
  host.ownerDocument = doc;
  const frames = [];
  doc.defaultView = { requestAnimationFrame: fn => frames.push(fn) };
  const paint = () => frames.splice(0).forEach(fn => fn());
  const saved = Promise.withResolvers();
  const page = { current: () => true, setupAttempts: new Map(), color: () => 'red', paintIdentityColors() {} };
  const setup = new TeamInlineSetup({ host, page, row: { actor_id: 'builder' },
    colors: { palette: ['blue'], choose: () => saved.promise } });
  const revealed = [];
  setup.notice.scrollIntoView = options => revealed.push([setup.notice.textContent, options]);
  return { setup, saved, revealed, paint };
}

test('2082 a refused switch reveals the existing status immediately, then the save allows a retry', async () => {
  const { setup, saved, revealed, paint } = setupForSave();
  const writing = setup.colorSection().querySelector('button').onclick();
  for (let press = 1; press <= 2; press++) {
    assert.equal(setup.prepareToLeave(), false);
    assert.equal(revealed.length, press);
    assert.deepEqual(revealed.at(-1), [warning, { block: 'nearest', inline: 'nearest', behavior: 'instant' }]);
  }
  saved.resolve({ status: 'committed' });
  await writing;
  assert.equal(setup.prepareToLeave(), true);
  paint();
  assert.equal(setup.notice.textContent, warning);
  paint();
  assert.equal(setup.notice.textContent, '');
  assert.equal(revealed.length, 2);
});

test('2082 an editor save also reveals the warning and a failed save keeps its error', async () => {
  const { setup, saved, revealed, paint } = setupForSave();
  setup.editor = { saving: true };
  assert.equal(setup.prepareToLeave(), false);
  assert.equal(revealed[0]?.[0], warning);
  setup.editor.saving = false;
  const writing = setup.colorSection().querySelector('button').onclick();
  assert.equal(setup.prepareToLeave(), false);
  saved.resolve({ status: 'rejected', error: { message: 'Choose another color.' } });
  await writing;
  paint();
  paint();
  assert.equal(setup.notice.textContent, 'Choose another color.');
  assert.equal(setup.prepareToLeave(), true);
});

test('2082 a second refusal gets its own first frame if the save ends between paints', async () => {
  const { setup, saved, paint } = setupForSave();
  const writing = setup.colorSection().querySelector('button').onclick();
  assert.equal(setup.prepareToLeave(), false);
  paint();
  assert.equal(setup.prepareToLeave(), false);
  saved.resolve({ status: 'committed' });
  await writing;
  paint();
  assert.equal(setup.notice.textContent, warning);
  paint();
  assert.equal(setup.notice.textContent, '');
});

function changeModel(setup, saved) {
  setup.facts = { instance_id: 'demo' };
  setup.page.send = async (kind, target, args, expected, operation) => ({
    kind, operation_id: operation, instance_id: 'demo', recorded: true,
    result: { ...target, seat: { agent_id: setup.actor, version: expected.seat_revision + 1, ...args } },
    ...await saved.promise,
  });
  const runtime = { workspace_id: 'orchard', seat_request_id: 'seat', seat_revision: 1,
    model: 'first', models: ['first', 'second'], efforts: [], may_edit: true };
  const select = setup.runtime(runtime).querySelector('select');
  select.value = 'second';
  return { select, writing: select.onchange() };
}

test('2082 a fast Model confirmation follows the refusal frame without blocking an immediate retry', async () => {
  const { setup, saved, paint } = setupForSave();
  const { select, writing } = changeModel(setup, saved);
  assert.equal(setup.prepareToLeave(), false);
  saved.resolve({ status: 'committed' });
  await writing;
  assert.equal(select.value, 'second');
  assert.equal(setup.prepareToLeave(), true);
  paint();
  assert.equal(setup.notice.textContent, warning);
  paint();
  assert.equal(setup.notice.textContent, 'Saved. Applies from the next fresh turn.');
});

test('2082 a Model error takes priority and survives the pending refusal paint', async () => {
  const { setup, saved, paint } = setupForSave();
  const { select, writing } = changeModel(setup, saved);
  assert.equal(setup.prepareToLeave(), false);
  saved.resolve({ status: 'rejected', error: { message: 'Choose another model.' } });
  await writing;
  assert.equal(select.value, 'first');
  assert.equal(setup.notice.textContent, 'Choose another model.');
  paint();
  paint();
  assert.equal(setup.notice.textContent, 'Choose another model.');
});

test('2082 a newer failed write supersedes a queued Model confirmation', async () => {
  const { setup, saved, paint } = setupForSave();
  const { writing } = changeModel(setup, saved);
  assert.equal(setup.prepareToLeave(), false);
  saved.resolve({ status: 'committed' });
  await writing;
  const next = Promise.withResolvers();
  const retry = changeModel(setup, next);
  next.resolve({ status: 'rejected', error: { message: 'Seat unavailable.' } });
  await retry.writing;
  paint();
  paint();
  assert.equal(setup.notice.textContent, 'Seat unavailable.');
});

test('2082 a late retirement preview cannot clear the refusal or move focus away', async () => {
  const { setup, saved, paint } = setupForSave();
  const preview = Promise.withResolvers();
  setup.page.workspace = 'orchard';
  setup.page.read = () => preview.promise;
  const opener = setup.button('Retire…', () => {});
  setup.stage.append(opener);
  setup.stage.firstElementChild = opener;
  const checking = setup.previewRetirement();
  const writing = setup.colorSection().querySelector('button').onclick();
  assert.equal(setup.prepareToLeave(), false);
  preview.resolve({ actor_id: setup.actor, workspace_id: 'orchard', successors: [] });
  await checking;
  paint();
  assert.equal(setup.notice.textContent, warning);
  assert.equal(setup.stage.querySelector('select'), null);
  assert.equal(opener.disabled, false);
  saved.resolve({ status: 'committed' });
  await writing;
  paint();
  assert.equal(setup.notice.textContent, '');
});
