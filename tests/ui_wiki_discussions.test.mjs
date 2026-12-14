import assert from 'node:assert/strict';
import test from 'node:test';
import { WikiDiscussions } from '../web/wiki-discussions.mjs';

test('fold keeps the discussion if sending starts while the draft is being saved', async () => {
  const discussion = new WikiDiscussions({}, {});
  let allowKeep;
  const registry = { hasInFlightSend: false, hasUnprotectedWriting: false };
  const active = {
    status: {},
    writer: { registry, keep: () => new Promise(resolve => { allowKeep = resolve; }) },
  };
  let closed = false;
  discussion.active = active;
  discussion.close = () => { closed = true; };
  const folded = discussion.fold(false);
  registry.hasInFlightSend = registry.hasUnprotectedWriting = true;
  allowKeep();
  assert.equal(await folded, false);
  assert.equal(closed, false);
  assert.equal(discussion.active, active);
  assert.match(active.status.textContent, /until your writing/);
});
