import assert from 'node:assert/strict';
import test from 'node:test';
import { teamCardReader } from '../web/window-agent-card.mjs';

const cards = 'workspace_team_cards';
const outputs = 'workspace_team_card_outputs';
const args = (actor_ids, workspace_id = 'workspace') => ({ workspace_id, actor_ids, allow_missing: true });

test('a roster-grid batch can supply a later single-card read in the same live scope', async () => {
  let version = 'topic:1', sends = 0;
  const read = teamCardReader(async (name, { actor_ids }) => {
    sends += 1;
    return { items: actor_ids.map(actor_id => ({ actor_id, name, version })) };
  }, () => version);
  const first = await read(cards, args(['a', 'b']));
  assert.deepEqual(await read(cards, args(['b']), { preferCached: true }), { items: [first.items[1]] });
  assert.equal(sends, 1);
  await read(outputs, args(['b']), { preferCached: true });
  await read(cards, args(['b'], 'elsewhere'), { preferCached: true });
  await read(cards, args(['b']));
  assert.equal(sends, 4);

  version = 'topic:2';
  assert.equal((await read(cards, args(['b']), { preferCached: true })).items[0].version, version);
  assert.equal(sends, 5);
});

test('a read settling after the live scope changes cannot paint or warm that scope', async () => {
  let version = 'before', finish;
  const read = teamCardReader(async (name, { actor_ids }) => {
    if (version === 'before') return new Promise(resolve => { finish = resolve; });
    return { items: actor_ids.map(actor_id => ({ actor_id, version })) };
  }, () => version);
  const pending = read(cards, args(['a']), { preferCached: true });
  version = 'after';
  finish({ items: [{ actor_id: 'a', version: 'before' }] });
  assert.equal(await pending, null);
  assert.deepEqual(await read(cards, args(['a']), { preferCached: true }), { items: [{ actor_id: 'a', version: 'after' }] });
});

test('a disconnected scope reads the current entry and a reconnect has its own cache', async () => {
  let version = 'connection:1', sends = 0;
  const read = teamCardReader(async (name, { actor_ids }) => {
    sends += 1;
    return { items: actor_ids.map(actor_id => ({ actor_id, sends })) };
  }, () => version);
  await read(outputs, args(['a']));
  version = null;
  assert.equal((await read(outputs, args(['a']), { preferCached: true })).items[0].sends, 2);
  version = 'connection:2';
  assert.equal((await read(outputs, args(['a']), { preferCached: true })).items[0].sends, 3);
});
