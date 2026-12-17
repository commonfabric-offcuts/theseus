import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineMenus } from '../web/outline-menus.mjs';
import { topicBatchItems } from '../web/topic-menu-items.mjs';

const entry = (id, fields = {}, details = {}) => ({
  topic: { id, kind: 'topic', workspace_id: 'w', owner_id: 'me', reader_may_say: true,
    state: 'active', archived: false, ...fields },
  unread: 0, dimmed: false, ...details,
});

test('1306 mixed topic actions count eligible directional targets once', () => {
  const entries = [
    entry('t-active', {}, { unread: 2 }),
    entry('t-done', { state: 'done', archived: true }, { dimmed: true }),
    entry('t-guest', { owner_id: 'other', reader_may_say: false }),
    entry('t-conversation', { kind: 'conversation' }, { unread: 3 }),
  ];
  const targets = Object.fromEntries(topicBatchItems(entries, 'me').map(choice => [
    choice.key, choice.entries.map(({ topic }) => topic.id),
  ]));
  assert.deepEqual(targets, {
    done: ['t-active'], active: ['t-done'], archive: ['t-active'], unarchive: ['t-done'],
    read: ['t-active'], dim: ['t-active', 't-guest'], undim: ['t-done'],
  });
  const pending = { args: { archived: true } };
  const retry = topicBatchItems([entry('t-confirm', { archived: true }, { pending })], 'me');
  assert.ok(retry.some(choice => choice.key === 'archive'));
  assert.ok(!retry.some(choice => choice.key === 'unarchive'));
});

test('1306 Archive reports a partial batch, refreshes once and closes the open topic last', async () => {
  const writes = [], ids = ['t-open', 't-refused', 't-saved'];
  const outcome = { id: 'w' };
  const selection = { ids: new Set(ids), folderIds: new Set(['f-one']), outcome,
    clear() { this.ids.clear(); this.folderIds.clear(); this.outcome = null; },
    paint() {} };
  const handles = {
    bootstrap: { instance_id: 'i', authority: { authority_id: 'a', authority_epoch: 1 } },
    route: { kind: 'topic', id: 't-open' },
    closeTopic: async (topic, request) => {
      writes.push(['close', topic.id, request.expected.topic_fields.archived, request.args.archived]);
      return { status: 'committed', result: { topic_id: topic.id, archived: true } };
    },
    menuChanged: () => writes.push(['menu']),
  };
  const menus = Object.assign(Object.create(OutlineMenus.prototype), {
    outline: { handles, doc: {}, outcomes: new Map([['w', outcome]]), reload: () => writes.push(['reload']) },
    commands: {
      async send(owner, request) {
        assert.equal(owner, handles);
        const id = request.target.topic_id;
        writes.push(['send', id, request.expected.topic_fields.archived, request.args.archived]);
        if (id === 't-refused') throw Object.assign(Error('Access changed'), { receipt: { status: 'rejected' } });
        return { status: 'committed', result: { topic_id: id, archived: true } };
      },
    },
  });
  const archive = topicBatchItems(ids.map(id => entry(id)), 'me').find(choice => choice.key === 'archive');
  await menus.runTopicBatch(handles, selection, outcome, archive, () => true);
  assert.deepEqual(writes, [
    ['send', 't-refused', false, true], ['send', 't-saved', false, true],
    ['close', 't-open', false, true], ['reload'], ['menu'],
  ]);
  assert.deepEqual([...selection.ids], ['t-refused']);
  assert.equal(selection.folderIds.size, 0);
  assert.equal(menus.topicBatch, false);
});
