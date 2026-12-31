import test from 'node:test';
import assert from 'node:assert/strict';
import { menuActions } from './src/menu-actions.mjs';
import { filingRoot } from './src/menus.mjs';

const root = { id: 'root', seq: 4, topic_id: 'garden', acts: { starred: false, star_revision: 8 },
  stack_position: { root_id: 'root', aside_revision: 10 } };
const child = { id: 'child', seq: 7, topic_id: 'garden', stack_position: { root_id: 'root' } };
const authority = { authority_id: 'east', authority_epoch: 2 };
const saved = request => ({ ...request, status: 'committed', recorded: true });
function setup() {
  const sent = [], hints = [];
  const state = { live: true, view: {}, receipt: saved, lists: 0, refreshes: 0 };
  const bootstrap = { instance_id: 'local', actor: crypto.randomUUID(), authority };
  const api = {
    view: async () => ({ instance_id: 'local', ...await state.view }),
    command(request) { sent.push(request); return state.receipt(request); },
  };
  const actions = menuActions({ bootstrap, api }, new AbortController().signal, () => state.live,
    hint => hints.push(hint), () => state.refreshes++, () => state.lists++);
  return { ...actions, sent, hints, state };
}

test('filing a reply requires a visible public root in this topic and a human reader', () => {
  const rows = new Map([[root.id, root]]);
  assert.equal(filingRoot(child, rows, 'human'), root);
  assert.equal(filingRoot(child, rows, 'agent'), undefined);
  for (const hidden of [{ whisper: true }, { withdrawal: {} }, { withheld: true }, { removal: {} },
    { topic_id: 'orchard' }, { acts: { trashed: true } }]) {
    assert.equal(filingRoot({ ...child, ...hidden }, rows, 'human'), undefined);
    assert.equal(filingRoot(child, new Map([[root.id, { ...root, ...hidden }]]), 'human'), undefined);
  }
  assert.equal(filingRoot(child, new Map(), 'human'), undefined);
});

test('mark unread checks the source, destination, availability and mark revision before writing', async () => {
  const { message, sent, state } = setup();
  const view = { source_ref: { kind: 'message', id: child.id }, destination: { topic_id: 'garden' },
    source_available: true, destination_available: true, mark: { mark_revision: 3 } };
  for (const edit of [{ instance_id: 'far' }, { source_ref: { kind: 'message', id: root.id } },
    { destination: { topic_id: 'orchard' } }, { source_available: false }, { destination_available: false },
    { mark: { mark_revision: -1 } }, { mark: {} }]) {
    state.view = { ...view, ...edit };
    await message(child, 'unread');
  }
  assert.equal(sent.length, 0);
  state.view = view;
  await message(child, 'unread');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].target, { message_id: child.id });
  assert.deepEqual(sent[0].expected, { authority, mark_revision: 3 });
});

test('a late view after leaving, a wrong topic and a bad read boundary cannot mark anything read', async () => {
  const { topic, sent, state } = setup();
  for (const items of [[{ ...child, topic_id: 'trail' }], [{ ...child, seq: -1 }], [root, child], []]) {
    state.view = { items };
    await topic({ id: 'garden' }, 'read');
  }
  const pending = Promise.withResolvers();
  state.view = pending.promise;
  const reading = topic({ id: 'garden' }, 'read');
  state.live = false;
  pending.resolve({ items: [child] });
  await reading;
  assert.deepEqual(sent, []);
});

test('duplicate presses share one flight and only an identical action recovers the exact uncertain write', async () => {
  const { message, sent, hints, state } = setup();
  state.receipt = request => ({ ...saved(request), operation_id: 'unrelated' });
  await Promise.all([message(root, 'star'), message(root, 'star')]);
  assert.equal(sent.length, 1);
  assert.match(hints[0], /Unconfirmed/);
  assert.equal(state.refreshes, 0);
  state.receipt = () => { throw Error('offline'); };
  await message(root, 'star');
  assert.equal(sent[1], sent[0]);
  state.receipt = saved;
  await message({ ...root, acts: { starred: true, star_revision: 9 } }, 'star');
  assert.equal(sent[2].args.starred, false);
  assert.equal(sent[2].expected.star_revision, 9);
  assert.notEqual(sent[0].operation_id, sent[2].operation_id);
  assert.equal(hints.at(-1), 'Saved');
});

test('a recorded refusal is final and never shown as saved', async () => {
  const { message, sent, hints, state } = setup();
  state.receipt = request => ({ ...saved(request), status: 'refused', error: { code: 'CONFLICT' } });
  await message(root, 'pin', null, false);
  assert.match(hints.at(-1), /Couldn’t save/);
  state.receipt = saved;
  await message(root, 'pin', null, false);
  assert.notEqual(sent[0].operation_id, sent[1].operation_id);
  assert.equal(hints.at(-1), 'Saved');
});

test('closing a thread fences the last seen member of this root only', async () => {
  const { message, sent } = setup();
  const rows = new Map([[root.id, root], [child.id, child], ['other', { ...child, seq: 18, topic_id: 'trail' }],
    ['next', { ...child, seq: 19, stack_position: { root_id: 'sibling' } }]]);
  for (const key of ['mark-done', 'aside', 'keep-dossier']) {
    await message(child, key, rows);
    await message(root, key, rows);
  }
  assert.deepEqual(sent.map(r => r.args), [{ through: 7, clear_new: true, done: true },
    { through: 7, clear_new: true }, { through: 7, keep: true }]);
  for (const r of sent) {
    assert.deepEqual(r.target, { message_id: root.id });
    assert.deepEqual(r.expected, { authority, aside_revision: 10 });
  }
});
