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

function batchFixture({ refuse = false, open = false } = {}) {
  const outcome = { id: 'w', folders: { rows: new Map() } };
  const entries = ['a', 'b', 'c'].map(id => entry(id));
  const selection = {
    outcome, ids: new Set(entries.map(({ topic }) => topic.id)), folderIds: new Set(), marked: new Set(),
    get size() { return this.ids.size + this.folderIds.size; },
    clear() { this.ids.clear(); this.outcome = null; },
    ready() { return true; },
    paint() {},
  };
  const receipt = id => ({ status: refuse && id === 'b' ? 'rejected' : 'committed', result: { topic_id: id, state: 'done' } });
  const handles = {
    bootstrap: { instance_id: 'i', actor: 'me', authority: { authority_id: 'a', authority_epoch: 1 } },
    route: { kind: 'topic', id: open ? 'c' : 'other' },
    view: async (_, { topic_id }) => ({ instance_id: 'i', topic: entries.find(({ topic }) => topic.id === topic_id).topic }),
    closeTopic: async ({ id }) => receipt(id),
  };
  const choices = new Map();
  const menus = Object.assign(Object.create(OutlineMenus.prototype), {
    outline: { handles, run: 1, folderSelection: selection, doc: {}, outcomes: new Map([['w', outcome]]), reload() {} },
    commands: {
      retained() { return null; },
      async send(_, { target }) { return receipt(target.topic_id); },
    },
    aliasAction() {},
    showFolderMenu(_, __, items, label) { choices.set(label, items); this.menu = { close() {} }; },
  });
  return { menus, handles, selection, outcome, choices };
}

for (const receiptFirst of [true, false]) {
  test(`1306 preserves the refused topic and counts when ${receiptFirst ? 'the receipt' : 'the destination'} arrives first`, async () => {
    const { menus, handles, selection, outcome, choices } = batchFixture({ refuse: true, open: true });
    const results = [];
    const showResult = menus.showTopicBatchResult.bind(menus);
    menus.showTopicBatchResult = (now, result, departed) => {
      results.push([result.saved, ...result.failed]);
      showResult(now, result, departed);
    };
    const arrive = () => {
      selection.clear();
      ++menus.outline.run;
      menus.outline.handles = { ...handles, route: { kind: 'workspace', id: outcome.id } };
      menus.resumeTopicBatch(menus.outline.handles);
    };
    const closeTopic = handles.closeTopic;
    handles.closeTopic = async topic => {
      if (!receiptFirst) arrive();
      return closeTopic(topic);
    };
    menus.selectionMenu({}, null, outcome, () => true);
    await choices.get('Selected topics').find(choice => choice.key === 'topic-actions').act();
    await choices.get('Topic actions').find(choice => choice.key === 'done').act();
    if (receiptFirst) arrive();
    assert.deepEqual(results, receiptFirst ? [[2, 'b'], [2, 'b']] : [[2, 'b']]);
    assert.deepEqual([...selection.ids], ['b']);
  });
}

for (const { refuse, changeSelection, expected } of [
  { refuse: false, changeSelection: false, expected: [] },
  { refuse: true, changeSelection: false, expected: ['b'] },
  { refuse: true, changeSelection: true, expected: ['a'] },
]) {
  test(`1306 a reopened menu ${changeSelection ? 'keeps a new selection' : refuse ? 'keeps only the refusal' : 'clears the completed selection'}`, async () => {
    const { menus, selection, outcome, choices } = batchFixture({ refuse });
    let release, started;
    const firstWrite = new Promise(resolve => { started = resolve; });
    const pending = new Promise(resolve => { release = resolve; });
    const send = menus.commands.send;
    menus.commands.send = async (owner, request) => {
      if (request.target.topic_id === 'a') { started(); await pending; }
      return send(owner, request);
    };
    let originalMenu = true;
    menus.selectionMenu({}, null, outcome, () => originalMenu);
    await choices.get('Selected topics').find(choice => choice.key === 'topic-actions').act();
    const batch = choices.get('Topic actions').find(choice => choice.key === 'done').act();
    await firstWrite;
    originalMenu = false;
    menus.selectionMenu({}, null, outcome, () => true);
    if (changeSelection) selection.ids = new Set(['a']);
    release();
    await batch;
    assert.deepEqual([...selection.ids], expected);
  });
}
