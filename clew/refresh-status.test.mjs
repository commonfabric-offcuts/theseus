import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshState, elapsed, pinRequest } from './src/refresh-status.mjs';

const min = 60_000, hour = min * 60;
const asked = { state: 'pending', phase: 'asked', recipient: 'robin', at_ms: 100,
  request_id: 'r1', observed_revision: 2, quiet_at_ms: 100 + 20 * min };
const state = (request, age, actor = 'reader', revision = 2) =>
  refreshState(request, revision, actor, asked.at_ms + age);

test('only the hosted turn counts as updating, and turn end restarts the quiet deadline', () => {
  assert.equal(state(asked, 0).phase, 'asked');
  assert.equal(state({ ...asked, acknowledged: true }, min).phase, 'asked');
  const live = { ...asked, phase: 'updating', quiet_at_ms: null };
  assert.equal(state(live, hour).phase, 'updating');
  assert.equal(state(live, hour).retry, false);
  const ended = { ...asked, last_turn_ms: 100 + hour, quiet_at_ms: 100 + hour + 20 * min };
  assert.equal(state(ended, 80 * min - 1).phase, 'asked');
  assert.equal(state(ended, 80 * min).phase, 'quiet');
  assert.equal(state(ended, 80 * min).at, 100);
});

test('quiet is visible to the recipient, but only another reader can ask again', () => {
  assert.equal(state(asked, 20 * min).retry, true);
  assert.equal(state(asked, 20 * min, 'robin').retry, false);
  assert.equal(state({ ...asked, phase: 'quiet' }, min).phase, 'quiet');
  assert.equal(state(asked, 20 * min, 'reader', 3), null);
  assert.equal(state({ ...asked, state: 'completed' }, min), null);
});

test('no-change confirmation runs from completion until expiry or a new revision', () => {
  const checked = Object.freeze({ ...asked, state: 'completed', completion: 'unchanged',
    phase: 'up_to_date', completed_ms: 100 + hour, expires_ms: 100 + 25 * hour });
  assert.deepEqual(state(checked, 25 * hour - 1), { phase: 'up_to_date', at: checked.completed_ms, retry: false });
  assert.equal(state(checked, 25 * hour), null);
  assert.equal(state(checked, hour, 'reader', 3), null);
  assert.equal(state(null, hour), null);
  assert.deepEqual([-1, 59999, 60000, 24 * min, hour, 3 * 24 * hour].map(elapsed),
    ['just now', 'just now', '1 min', '24 min', '1 hr', '3 days']);
});

test('side and gallery pins use one admitted target, including an image carrier and a joined dossier', () => {
  const pin = { id: 'reply', root_id: 'root', refresh: asked };
  assert.deepEqual(pinRequest({ ...pin, kind: 'message' }), ['reply', 'update', asked]);
  for (const kind of ['cover', 'dossier']) assert.deepEqual(pinRequest({ ...pin, kind }), ['root', 'cover', asked]);
  assert.deepEqual(pinRequest({ kind: 'picture', update_message: { id: 'carrier', acts: { message_refresh: asked } } }),
    ['carrier', 'update', asked]);
  assert.equal(pinRequest({ ...pin, kind: 'message', moved: true }), null);
});
