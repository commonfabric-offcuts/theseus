import test from 'node:test';
import assert from 'node:assert/strict';
import { hasMessageActions } from './src/menu-targets.mjs';
import { starState, watchStars } from './src/message-stars.mjs';
import { menuActions } from './src/menu-actions.mjs';
import { checkedOpener, filingRoot, sameTopic } from './src/menus.mjs';

const root = { id: 'root', seq: 4, topic_id: 'garden', acts: { starred: false, star_revision: 8 },
  stack_position: { root_id: 'root', aside_revision: 10 } };
const child = { id: 'child', seq: 7, topic_id: 'garden', stack_position: { root_id: 'root' } };
const authority = { authority_id: 'east', authority_epoch: 2 };
const saved = ({ instance_id, operation_id, kind, target, args, expected }) =>
  ({ instance_id, operation_id, kind, status: 'committed', recorded: true, affected: [],
    result: kind === 'message.star' ? { ...target, topic_id: 'garden', ...args, star_revision: expected.star_revision + 1 } : {} });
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
  return { ...actions, sent, hints, state, bootstrap, viewer: bootstrap.actor };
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

test('a mismatched pin receipt cannot confirm another card or a whole dossier', async t => {
  const { pin, message, hints, state, sent } = setup();
  const prior = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  });
  const notices = [], orders = [];
  window.addEventListener('clew:pins', ({ detail, pinChange: { pin, pinned, order } }) => {
    orders.push(order);
    notices.push([detail, pin.kind, pin.id, pin.root_id, pinned]);
  });
  for (const change of [{ message_id: 'child' }, { topic_id: 'trail' }, { kind: 'dossier' }, { pinned: false }]) {
    state.receipt = r => ({ ...saved(r), result: { ...toolbarReceipt(r).result, ...change } });
    assert.equal(await pin(root, true), undefined);
    assert.match(hints.at(-1), /Unconfirmed/);
  }
  state.receipt = toolbarReceipt;
  assert.deepEqual(notices, []);
  assert.equal((await pin(root, true)).pinned, true);
  assert.equal(state.refreshes, 1);
  assert(sent.every(r => r === sent[0]));
  assert.deepEqual(sent[0].args, { kind: 'message', pinned: true });
  await pin(child, false);
  await message(root, 'pin', new Map(), false);
  assert(orders[0] < orders[1] && orders[1] < orders[2]);
  assert.deepEqual(notices, [
    ['garden', 'message', 'root', 'root', true],
    ['garden', 'message', 'child', 'root', false],
    ['garden', 'dossier', 'root', 'root', true],
  ]);
});

test('an open topic menu follows badges and aliases but never a different action or permission', () => {
  const a = { id: 'a', workspace_id: 'w', kind: 'topic', state: 'active', reader_may_say: true, creator_id: 'reader' };
  for (const extra of [{ unread: 4 }, { title: 'A', parentFolder: 'notes' },
    { reader_manages: true }, { rail_badges: { asks: 2 } }]) {
    assert(sameTopic(a, { ...a, ...extra }, 'reader'));
  }
  for (const change of [{ id: 'b' }, { workspace_id: 'x' }, { state: 'done' }, { state: 'waiting' },
    { waiting_on: ['writer'] }, { state_message_id: 'm1', state_note: 'Hold' }, { archived: true },
    { reader_manages: false }, { creator_id: 'other' }, { reader_may_say: false }, { kind: 'conversation' }]) {
    assert(!sameTopic(a, { ...a, ...change }, 'reader'));
  }
  assert(!sameTopic(a, undefined, 'reader'));
});

test('withdrawn and trashed messages deliberately have no toolbar', () => {
  assert(hasMessageActions(root));
  for (const change of [{ withdrawal: {} }, { acts: { trashed: true } }, { stack_position: { trashed: true } },
    { removal: {} }, { withheld: true }]) {
    assert(!hasMessageActions({ ...root, ...change }));
  }
});

test('More reads just the advertised opener and files only through the visible boundary', async () => {
  const row = { id: root.id, through: 9 };
  assert.equal(checkedOpener({ items: [root] }, 'garden', row), root);
  const kept = { ...root, stack_position: { ...root.stack_position, below: true, aside_keep: true, aside_revision: 2 } };
  const target = { ...row, kept: true, aside: 2 };
  assert.equal(checkedOpener({ items: [kept] }, 'garden', target), kept);
  for (const change of [{ kept: false }, { blocked: true }, { aside: 1 }]) {
    assert.equal(checkedOpener({ items: [kept] }, 'garden', { ...target, ...change }), undefined);
  }
  for (const items of [[], [child], [root, root], [{ ...root, topic_id: 'other' }],
    [{ ...root, stack_position: { root_id: 'other' } }], [{ ...root, seq: 10 }],
    [{ ...root, stack_position: { ...root.stack_position, below: true } }], [{ ...root, removal: {} }]]) {
    assert.equal(checkedOpener({ items }, 'garden', row), undefined);
  }
  const { message, sent } = setup();
  await message(root, 'aside', new Map([[root.id, root]]), undefined, row.through);
  assert.deepEqual(sent[0].args, { through: 9, clear_new: true });
});

test('both star actions paint before the receipt, then restore the confirmed choice on failure', async () => {
  for (const starred of [true, false]) {
    const { bootstrap, message, sent, hints, state } = setup();
    const item = { ...root, acts: { starred, star_revision: 8 } };
    const updates = [], view = new AbortController();
    watchStars(bootstrap, view.signal, id => {
      assert.equal(id, item.id);
      updates.push(starState(bootstrap, item).starred);
    });
    const save = Promise.withResolvers();
    state.receipt = () => save.promise;
    const waiting = message(item, 'star');
    assert.deepEqual(updates, [!starred]);
    assert.equal(starState(bootstrap, item).pending, true);
    assert.equal(item.acts.starred, starred);
    save.resolve({ ...saved(sent[0]), status: 'rejected', result: null, error: { code: 'REFUSED', message: 'Read only.' } });
    await waiting;
    assert.deepEqual(updates, [!starred, starred]);
    assert.match(hints[0], /Couldn’t save the star.*Read only/);
    view.abort();
    state.receipt = () => { throw Error('offline'); };
    await message(item, 'star');
    assert.equal(starState(bootstrap, item).starred, starred);
    assert.match(hints[1], /Unconfirmed/);
    assert.equal(updates.length, 2);
  }
});

test('stale reads cannot undo a receipt and late receipts cannot undo a newer live choice', async () => {
  const { bootstrap, message, sent, state } = setup();
  await message(root, 'star');
  assert.equal(starState(bootstrap, root).starred, true);
  const save = Promise.withResolvers();
  state.receipt = () => save.promise;
  const waiting = message(root, 'star');
  assert.equal(sent[1].expected.star_revision, 9);
  assert.equal(starState(bootstrap, root).starred, false);
  const live = { ...root, acts: { starred: true, star_revision: 11 } };
  assert.equal(starState(bootstrap, live), live.acts);
  save.resolve(saved(sent[1]));
  await waiting;
  assert.equal(starState(bootstrap, live), live.acts);
});

test('a late Star receipt cannot clear a more recent Unstar refusal after the feed catches up', async () => {
  const { bootstrap, message, sent, state, hints } = setup();
  const first = Promise.withResolvers();
  state.receipt = () => first.promise;
  const waiting = message(root, 'star');
  const live = { ...root, acts: { starred: true, star_revision: 9 } };
  assert.equal(starState(bootstrap, live), live.acts);
  state.receipt = request => ({ ...saved(request), status: 'rejected', result: null,
    error: { code: 'REFUSED', message: 'Read only.' } });
  await message(live, 'star');
  assert.equal(sent[1].args.starred, false);
  assert.equal(starState(bootstrap, live).starred, true);
  first.resolve(saved(sent[0]));
  await waiting;
  assert.deepEqual(hints, ['Couldn’t save the star. Read only.']);
});
