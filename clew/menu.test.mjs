import test from 'node:test';
import assert from 'node:assert/strict';
import { menuActions } from './src/menu-actions.mjs';
import { filingRoot } from './src/menus.mjs';

const root = { id: 'root', seq: 4, topic_id: 'garden', acts: { starred: false, star_revision: 8 },
  stack_position: { root_id: 'root', aside_revision: 10 } };
const child = { id: 'child', seq: 7, topic_id: 'garden', stack_position: { root_id: 'root' } };
const authority = { authority_id: 'east', authority_epoch: 2 };
const saved = ({ instance_id, operation_id, kind }) =>
  ({ instance_id, operation_id, kind, status: 'committed', recorded: true, result: {}, affected: [] });
function setup() {
  const sent = [], hints = [];
  const state = { live: true, view: {}, receipt: saved, lists: 0, refreshes: 0 };
  const bootstrap = { instance_id: 'local', actor: crypto.randomUUID(), authority };
  const api = {
    view: async () => ({ instance_id: 'local', ...await state.view }),
    command(request) { sent.push(request); return state.receipt(request); },
  };
  const actions = menuActions({ bootstrap, api }, new AbortController().signal, () => state.live,
    hint => hints.push(hint), () => state.refreshes++, () => state.lists++, undo => { state.undo = undo; });
  return { ...actions, sent, hints, state, viewer: bootstrap.actor };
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

test('a recorded Star rejection refreshes the card and the next press uses a new operation and revision', async () => {
  const { message, sent, hints, state } = setup();
  state.receipt = request => ({ ...saved(request), status: 'rejected', result: null,
    error: { code: 'REVISION_CONFLICT', message: 'Star changed', retryable: false } });
  await message({ ...root, acts: { starred: false, star_revision: 1 } }, 'star');
  state.receipt = saved;
  await message({ ...root, acts: { starred: false, star_revision: 3 } }, 'star');
  assert.deepEqual(sent.map(r => r.expected.star_revision), [1, 3]);
  assert.notEqual(sent[0].operation_id, sent[1].operation_id);
  assert.match(hints[0], /Couldn’t save/);
  assert.equal(hints[1], 'Saved');
  assert.equal(state.refreshes, 2);
});

test('only Done and Archive fence the last seen member, Close never writes', async () => {
  const { message, sent } = setup();
  const rows = new Map([[root.id, root], [child.id, child], ['other', { ...child, seq: 18, topic_id: 'trail' }],
    ['next', { ...child, seq: 19, stack_position: { root_id: 'sibling' } }]]);
  for (const key of ['mark-done', 'aside', 'close-thread', 'keep-dossier']) {
    await message(child, key, rows);
    await message(root, key, rows);
  }
  assert.deepEqual(sent.map(r => r.args), [{ through: 7, clear_new: true, done: true },
    { through: 7, clear_new: true }]);
  for (const r of sent) {
    assert.deepEqual(r.target, { message_id: root.id });
    assert.deepEqual(r.expected, { authority, aside_revision: 10 });
  }
});

test('a mismatched filing receipt retries the same operation and Undo uses its own exact receipt fence', async () => {
  const { message, sent, state, hints, undoThread } = setup();
  const rows = new Map([[root.id, root], [child.id, child]]);
  const receipt = request => ({ ...saved(request), result: { ...request.target, topic_id: root.topic_id,
    through: request.args.through, changed: true, aside_revision: request.expected.aside_revision + 1,
    ...(request.args.done && { done: { operation_id: request.operation_id } }) } });
  for (const wrong of [{ topic_id: 'elsewhere' }, { message_id: 'sibling' }, { through: 4 },
    { aside_revision: 12 }, { done: { operation_id: 'another' } }, { changed: false }]) {
    state.receipt = request => ({ ...saved(request), result: { ...receipt(request).result, ...wrong } });
    assert.equal(await message(root, 'mark-done', rows), undefined);
    assert.match(hints.at(-1), /Unconfirmed/);
  }
  state.receipt = receipt;
  const result = await message(root, 'mark-done', rows);
  assert(sent.every(request => request.operation_id === result.done.operation_id));
  assert.equal((await undoThread(result)).through, null);
  assert.deepEqual(sent.at(-1).args, { through: null, undo_done: result.done.operation_id });
  assert.equal(sent.at(-1).expected.aside_revision, result.aside_revision);
  assert.notEqual(sent.at(-1).operation_id, result.done.operation_id);
});

test('Done and Archive retry the same operation only until the observed revision changes', async () => {
  for (const key of ['mark-done', 'aside']) {
    const { message, sent, state } = setup();
    const item = revision => ({ ...root, stack_position: { ...root.stack_position, aside_revision: revision } });
    state.receipt = () => null;
    for (const revision of [10, 10, 12]) await message(item(revision), key, new Map());
    assert.equal(sent[0], sent[1]);
    assert.notEqual(sent[2].operation_id, sent[0].operation_id);
    assert.equal(sent[2].expected.aside_revision, 12);
    state.receipt = request => ({ ...saved(request), result: { ...request.target, topic_id: root.topic_id,
      through: request.args.through, changed: true, aside_revision: 13,
      ...(request.args.done && { done: { operation_id: request.operation_id } }) } });
    assert.equal((await message(item(12), key, new Map())).aside_revision, 13);
    assert.equal(sent[3], sent[2]);
  }
});

test('Archive Undo restores the original position even after an uncertain retry', async () => {
  const { message, sent, state, undoThread } = setup();
  const at = order_key => ({ ...root, stack_position: { ...root.stack_position, order_key } });
  const rows = new Map([[root.id, root]]);
  state.receipt = () => null;
  assert.equal(await message(at(31), 'aside', rows), undefined);
  state.receipt = request => ({ ...saved(request), result: { ...request.target, topic_id: root.topic_id,
    ...request.args, changed: true, aside_revision: request.expected.aside_revision + 1 } });
  const result = await message(at(-1), 'aside', rows);
  assert.equal(sent[0], sent[1]);
  assert.equal((await undoThread(result)).key, 31);
  assert.deepEqual(sent.at(-1).args, { through: null, key: 31 });
});

test('explicit Reopen preserves the confirmed rank and fences both revisions', async () => {
  const { message, sent, state } = setup();
  const done = { ...root, stack_position: { ...root.stack_position, below: true,
    aside_done: { manual: true }, order_key: -5, place_revision: 7 } };
  state.receipt = request => ({ ...saved(request), result: { ...request.target, topic_id: root.topic_id,
    ...request.args, changed: true, aside_revision: request.expected.aside_revision + 1 } });
  const result = await message(done, 'reopen', new Map());
  assert.equal(result.key, -5);
  assert.deepEqual(sent.at(-1).expected, { authority, aside_revision: 10, place_revision: 7 });
  assert.deepEqual(sent.at(-1).args, { through: null, key: -5 });
});

test('only a confirmed archive offers Undo with the reverse field fence on the same topic', async () => {
  const { topic, sent, state, hints } = setup();
  state.receipt = request => ({ ...saved(request), status: 'rejected', result: null });
  await topic({ id: 'orchard' }, 'archive');
  assert.match(hints[0], /Unconfirmed/);
  assert.equal(state.undo, undefined);
  state.receipt = saved;
  await topic({ id: 'orchard' }, 'archive');
  assert.equal(sent[1], sent[0]);
  await state.undo();
  assert.deepEqual(sent.map(r => r.expected.topic_fields.archived), [false, false, true]);
  assert.deepEqual(sent.map(r => r.args.archived), [true, true, false]);
  assert(sent.every(r => r.target.topic_id === 'orchard'));
  assert.equal(state.lists, 2);
});

const toolbarReceipt = r => ({ ...saved(r), result: { ...r.target, ...r.args, topic_id: 'garden' } });

test('the same message owns a renewed thumb and each canonical emoji revision', async () => {
  const { react, viewer, state, sent } = setup();
  state.receipt = toolbarReceipt;
  const item = { ...root, revision: 3, edited_ms: 200, reactions: { version: 4, thumbs: [{ actor_id: viewer, at_ms: 50 }],
    answers: [], thumb_revision: 1, answer_revision: 0, emoji_revisions: { '❤️': 3 } } };
  await react({ ...item, author_id: viewer }, '👍', true);
  await react({ ...item, withdrawal: {} }, '❤️', true);
  assert.equal(sent.length, 0);
  await react(item, '👍', true);
  await react(item, '❤', false);
  assert.deepEqual(sent.map(r => r.target), [{ message_id: 'root' }, { message_id: 'root' }]);
  assert.deepEqual(sent.map(r => r.expected), [{ authority, thumb_revision: 1, message_revision: 3 },
    { authority, emoji_revision: 3 }]);
  assert.deepEqual(sent[1].args, { emoji: '❤️', reacted: false });
});

test('a mismatched pin receipt cannot confirm another card or a whole dossier', async () => {
  const { pin, hints, state, sent } = setup();
  for (const change of [{ message_id: 'child' }, { topic_id: 'trail' }, { kind: 'dossier' }, { pinned: false }]) {
    state.receipt = r => ({ ...saved(r), result: { ...toolbarReceipt(r).result, ...change } });
    assert.equal(await pin(root, true), undefined);
    assert.match(hints.at(-1), /Unconfirmed/);
  }
  state.receipt = toolbarReceipt;
  await pin(root, true);
  assert.equal(state.refreshes, 1);
  assert(sent.every(r => r === sent[0]));
  assert.deepEqual(sent[0].args, { kind: 'message', pinned: true });
});

test('Trash and Undo require matching commits, revisions and the exact observed thread', async () => {
  const { message, sent, state, hints, undoThread } = setup();
  const item = { ...root, acts: { ...root.acts, trash_revision: 4 } };
  const rows = new Map([[item.id, item], [child.id, child]]);
  const receipt = request => ({ ...saved(request), result: { ...request.target, topic_id: root.topic_id,
    ...request.args, changed: true, trash_revision: request.expected.trash_revision + 1 } });
  await message({ ...root, acts: { trash_revision: -1 } }, 'trash', rows);
  assert.equal(sent.length, 0);
  state.receipt = receipt;
  await message(root, 'trash', rows);
  assert.equal(sent.shift().expected.trash_revision, 0);
  for (const wrong of [{ topic_id: 'elsewhere' }, { message_id: 'sibling' }, { through: 3 },
    { trash_revision: 4 }, { trashed: false }, { changed: false }]) {
    state.receipt = request => ({ ...saved(request), result: { ...receipt(request).result, ...wrong } });
    assert.equal(await message(item, 'trash', rows), undefined);
    assert.match(hints.at(-1), /Unconfirmed/);
  }
  state.receipt = receipt;
  const result = await message(item, 'trash', rows);
  assert(sent.every(request => request === sent[0]));
  assert.equal(sent[0].kind, 'stack.trash');
  assert.deepEqual(sent[0].args, { through: 7, trashed: true });
  assert.equal((await undoThread(result)).trashed, false);
  assert.deepEqual(sent.at(-1).args, { trashed: false });
  assert.deepEqual(sent.at(-1).expected, { authority, trash_revision: 5 });
});
