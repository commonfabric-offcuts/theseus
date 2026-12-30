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
