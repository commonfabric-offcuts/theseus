import assert from 'node:assert/strict';
import test from 'node:test';
import { outcomeMenuItems } from '../web/outcome-menu-items.mjs';
import { RailTopicRename } from '../web/rail-rename.mjs';
import { topicMenuItems, topicBatchItems } from '../web/topic-menu-items.mjs';
import { managesTopic } from '../web/topic-state.mjs';

const actor = 'invitee';
const item = { id: 'w', owner_id: 'owner', coordinator_id: 'lead', conversation_id: 'conversation' };
const row = { id: 'topic', creator_id: 'author' };
const rail = new RailTopicRename({ handles: { bootstrap: { actor } }, folderSelection: { admits: () => true } });
const keys = entries => entries.map(entry => entry.key);

test('the open topic, unopened rail, batch and outcome menus use the appropriate permission', () => {
  for (const allowed of [true, false]) {
    const topic = { ...row, reader_manages: allowed };
    const menu = keys(topicMenuItems(topic, { actor, readingMode: true }));
    for (const key of ['rename', 'archive', 'wiki-reading']) assert.equal(menu.includes(key), allowed);
    assert.equal(keys(topicBatchItems([{ topic }], actor)).includes('archive'), allowed);
    assert.equal(rail.allows({ item }, topic), allowed);
    assert.equal(managesTopic({ ...item, ...topic }, actor), allowed);
    assert.equal(keys(outcomeMenuItems({ ...item, reader_manages: allowed }, { actor })).includes('rename'), false);
  }
  assert.equal(rail.allows({ item }, { id: 'conversation', reader_manages: true }), false);
  assert.deepEqual(topicMenuItems({ kind: 'conversation', reader_manages: true }, { actor }), []);
});

test('a fresh refusal wins over stale roles and legacy rows retain the original fallback', () => {
  for (const key of ['owner_id', 'coordinator_id', 'creator_id']) {
    const legacy = { ...row, [key]: actor };
    assert.equal(managesTopic(legacy, actor), true);
    assert.equal(managesTopic({ ...legacy, reader_manages: false }, actor), false);
  }
  const outcome = { item: { ...item, owner_id: actor } };
  assert.equal(rail.allows(outcome, row), true);
  assert.equal(rail.allows(outcome, { ...row, reader_manages: false }), false);
  assert.equal(managesTopic(row, actor), false);
  assert.equal(managesTopic(row, null), false);
});
