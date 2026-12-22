import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
const route = app.slice(app.indexOf('async function openKnowledgePost('), app.indexOf('function showTopicKnowledge('));

function fixture({ center = true, leave = true } = {}) {
  const calls = [], card = { getClientRects: () => [{}] };
  let valid = true;
  const current = () => valid;
  const open = vm.runInNewContext(route + '\nopenKnowledgePost', {
    topic: { id: 'topic' }, messageEntries: new Map([['new', card]]), cardIn: entry => entry,
    openFeedTab(explicit) { calls.push(['Feed', explicit]); return leave; },
    captureCenterPost(topic, still) {
      assert.equal(still, current);
      return center ? async id => { calls.push(['center', topic, id]); return true; } : undefined;
    },
    lightWaitingCard(target) { assert.equal(target, card); calls.push(['light']); },
    landOnMessage(id, options) {
      assert.equal(options.current, current);
      calls.push(['list', id, options.exact, options.highlight]);
    },
  });
  return { calls, open: id => open(id, current), leave: () => { valid = false; } };
}

test('Discuss lands on the confirmed ID and lights it in either Feed layout', async () => {
  const single = fixture(), list = fixture({ center: false });
  await single.open('new');
  assert.deepEqual(single.calls, [['Feed', true], ['center', 'topic', 'new'], ['light']]);
  await list.open('new');
  assert.deepEqual(list.calls, [['Feed', true], ['list', 'new', true, true]]);
});

test('Discuss leaves newer navigation alone and respects a Knowledge leave veto', async () => {
  const stale = fixture(), blocked = fixture({ leave: false }), pending = fixture();
  await stale.open(null);
  stale.leave();
  await stale.open('new');
  assert.deepEqual(stale.calls, []);
  await blocked.open('new');
  assert.deepEqual(blocked.calls, [['Feed', true]]);
  const opening = pending.open('new');
  pending.leave();
  await opening;
  assert.deepEqual(pending.calls, [['Feed', true], ['center', 'topic', 'new']]);
});
