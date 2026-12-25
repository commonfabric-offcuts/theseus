import assert from 'node:assert/strict';
import test from 'node:test';
import { joinFixture } from './fixtures/join1269.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';

function dockFixture(t) {
  const f = joinFixture();
  t.after(f.close);
  const { feed } = f;
  const rows = ['old', 'other'].map((root_id, n) => ({
    root_id, title: root_id + ' dossier', kept: n === 1,
    placement: { order_key: 10 + n, aside_revision: 4, place_revision: 5 },
  }));
  const answer = { instance_id: feed.instanceId, topic_id: 'topic', items: rows.map(row => ({
    message_id: row.root_id, stack_position: { root_id: row.root_id, below: row.kept, ...row.placement,
      name: { text: row.title }, name_revision: 1, join_revision: 7 },
  })).reverse() };
  feed.archiveTopic = answer.topic_id;
  f.source = { id: 'old', topic_id: 'topic', acts: { join_revision: 7, joined: null } };
  feed.readNamed = async (name, args) => {
    if (name === 'topic_messages') {
      assert.deepEqual(args, { topic_id: 'topic', message_ids: ['old'] });
      return { instance_id: feed.instanceId, items: [f.source] };
    }
    assert.equal(name, 'stack_positions');
    assert.deepEqual(args, { topic_id: 'topic', message_ids: ['old', 'other'] });
    return answer;
  };
  feed.commandOf = async envelope => {
    f.calls.push(envelope);
    return { status: 'committed', result: { changed: true, into: envelope.args.into, join_revision: 10 + f.calls.length } };
  };
  return { ...f, rows, answer };
}

test('1231 joins two named roots absent from the Feed and undoes with the receipt revision', async t => {
  const { feed, calls, rows } = dockFixture(t);
  assert.ok(rows.every(row => !feed.messages().has(row.root_id)));
  const join = await feed.prepareRailJoin(rows, () => true);
  const undo = await join();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'stack.join');
  assert.equal(calls[0].target.message_id, 'old');
  assert.equal(calls[0].args.into, 'other');
  assert.equal(calls[0].expected.join_revision, 7);
  assert.equal(undo(), true);
  assert.equal(undo(), false);
  await feed.chain;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.into, null);
  assert.equal(calls[1].expected.join_revision, 11);
  assert.notEqual(calls[1].operation_id, calls[0].operation_id);
});

test('1231 a stale or ambiguous Dock pair cannot write a join', async t => {
  for (const change of [
    f => { f.answer.topic_id = 'elsewhere'; },
    f => { f.answer.items.pop(); },
    f => { f.source.acts.joined = { into: 'unseen-root' }; },
    f => { f.source.acts.join_revision++; },
    f => { f.source.withheld = true; },
    f => { f.answer.items[0].stack_position.trashed = true; },
    f => { f.answer.items[0].stack_position.name = { text: 'Renamed target' }; },
    f => { f.answer.items[1].stack_position.name = { text: 'Renamed source' }; },
    f => { f.answer.items[0].stack_position.root_id = 'already-joined'; },
    f => { f.answer.items[1].stack_position.root_id = 'already-joined'; },
    f => { f.answer.items[1].stack_position.join_revision = null; },
    f => { f.answer.items[1].stack_position.aside_revision++; },
    f => { f.answer.items[0].stack_position.below = false; },
    f => { f.answer.items[1].stack_position.place_revision++; },
    f => { f.feed.pending.set('other', [{}]); },
    f => { f.feed.doubts.set('pending', { kind: 'stack.join', item: { id: 'old' } }); },
    f => { f.authority.authority_epoch = 'new'; },
    f => { f.feed.gone = true; },
    f => { f.closed = true; },
  ]) {
    const f = dockFixture(t);
    const join = await f.feed.prepareRailJoin(f.rows, () => !f.closed);
    const joining = join();
    change(f);
    await assert.rejects(joining, /Dossiers list changed/, String(change));
    assert.deepEqual(f.calls, []);
    assert.equal(f.feed.undos.length, 0);
  }
});

test('1231 plain Command moves, Shift-Command joins one visible Dock neighbor, repeats do neither', () => {
  const dock = Object.create(OpenDossiers.prototype), calls = [];
  const rows = ['one', 'two', 'three'].map(id => ({ id, closest: () => ({ querySelectorAll: () => rows }) }));
  Object.assign(dock, {
    editorsOwnInput: () => false,
    moveDossier: (row, way) => calls.push(['move', row.id, way]),
    proposeJoin: (row, into) => calls.push(['join', row.id, into.id]),
    moveNotice: () => calls.push(['notice']),
  });
  const press = (extras, selected) => dock.moveShortcut({ metaKey: true, key: 'ArrowUp',
    stopPropagation() {}, preventDefault() {}, ...extras }, rows[1], selected);
  press({});
  press({ shiftKey: true });
  press({ shiftKey: true, key: 'ArrowDown' });
  press({ shiftKey: true }, true);
  press({ shiftKey: true, repeat: true });
  for (const extra of [{ altKey: true }, { ctrlKey: true }, { isComposing: true }, { defaultPrevented: true },
    { key: 'ArrowRight' }, { metaKey: false }]) assert.equal(press({ shiftKey: true, ...extra }), false);
  assert.deepEqual(calls, [['move', 'two', 'up'], ['join', 'two', 'one'], ['join', 'two', 'three'], ['notice']]);
});

test('1231 a delayed join holds its undo place from confirmation, including while resolving roots', async t => {
  const { feed, rows, calls } = dockFixture(t);
  const taken = [];
  feed.remember(() => taken.push('previous'), { kind: 'dock-move' });
  const release = Promise.withResolvers(), sent = Promise.withResolvers();
  const send = feed.commandOf;
  feed.commandOf = async request => { sent.resolve(); await release.promise; return send(request); };
  const join = await feed.prepareRailJoin(rows, () => true);
  const joining = join();
  assert.equal(feed.undoBatch('dock-move'), false);
  await sent.promise;
  assert.equal(feed.undoRailDossier(), false);
  feed.remember(() => taken.push('later'));
  release.resolve();
  await joining;
  assert.equal(feed.undo(), true);
  assert.deepEqual(taken, ['later']);
  assert.equal(feed.undoBatch('dock-move'), true);
  await feed.chain;
  assert.deepEqual(calls.map(c => c.args.into), ['other', null]);
  assert.equal(feed.undo(), true);
  assert.deepEqual(taken, ['later', 'previous']);
});

test('1231 a refused move cannot reorder the pair under a pending Join', async () => {
  const row = { isConnected: true }, list = { contains: el => el === row }, notices = [];
  const view = { list, orderDeferred: true, joinOpen: true };
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc: { activeElement: null, getSelection: () => null }, popup: { contains: () => true }, popList: view,
    readCurrent: () => true, mayMove: () => true,
    moveNotice: (_, notice) => notices.push(notice),
    holdScroll: () => assert.fail('should not move held rows'),
  });
  assert.ok(dock.holdsRowOrder(view));
  view.joinOpen = false;
  dock.joining = row;
  await dock.moveDossier(row, 'up');
  assert.deepEqual(notices, ['A join is still saving']);
  assert.ok(dock.holdsRowOrder(view));
  dock.joining = null;
  assert.equal(dock.holdsRowOrder(view), false);
});

// Leave the Dock visibly unchanged while a second reader changes Core.
function questionFixture(t) {
  const f = dockFixture(t), { doc, rows, feed, answer, source } = f;
  const page = { items: new Map(rows.map(row => [row.root_id, row])) };
  const controls = rows.map(row => {
    const button = doc.createElement('button');
    button.dataset.openDossier = row.root_id;
    doc.body.append(button);
    return button;
  });
  doc.getSelection = () => null;
  let refreshes = 0;
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, readCurrent: () => true, mayMove: () => true, pageFor: () => page,
    popup: { contains: () => true }, popList: { applyOrder() {} },
    placements: new Map(), archiveFolds: new Map(), moveNotice: (_, words) => f.notices.push(words),
    invalidate: () => refreshes++, showUndo: () => ({}), dismissUndo() {},
    prepareJoin: (...args) => feed.prepareRailJoin(...args),
    read: async () => ({ items: f.fresh }),
  });
  const initial = answer.items[1].stack_position;
  source.acts.join_revision = initial.join_revision = 0;
  f.fresh = rows.map(row => ({ ...row }));
  t.after(() => dock.activeMenu?.close(false));
  return { ...f, dock, initial, refreshes: () => refreshes,
    open: () => dock.proposeJoin(...controls),
    confirm: () => f.click(dock.activeMenu.root.querySelectorAll('button')[1]) };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

for (const side of [0, 1]) test('1231 clearing the ' + (side ? 'destination' : 'source') + ' short name requires a fresh Join', async t => {
  const f = questionFixture(t);
  f.open();
  await settled();
  const position = f.answer.items[1 - side].stack_position;
  position.name = null;
  position.name_revision++;
  f.fresh[side].title = 'A different opening line';
  f.confirm();
  await settled();
  assert.deepEqual(f.calls, []);
  assert.equal(f.feed.undos.length, 0);
  assert.ok(f.refreshes());
  assert.match(f.notices.at(-1), /Open Join again/);
});

test('1231 a join and split behind an unchanged Dock invalidates the old question, then a fresh Join works', async t => {
  const f = questionFixture(t);
  f.open();
  await settled();
  f.initial.join_revision = f.source.acts.join_revision = 2;
  f.confirm();
  await settled();
  assert.deepEqual(f.calls, []);
  assert.equal(f.feed.undos.length, 0);
  assert.ok(f.refreshes());
  f.open();
  await settled();
  f.confirm();
  await settled();
  assert.deepEqual(f.calls.map(call => call.expected.join_revision), [2]);
});

test('1231 unchanged unnamed dossiers can join, but an edited opening line cannot take the old confirmation', async t => {
  const f = questionFixture(t);
  for (const { stack_position } of f.answer.items) stack_position.name = null;
  f.open();
  await settled();
  f.fresh[1].title = 'New first line';
  f.confirm();
  await settled();
  assert.deepEqual(f.calls, []);
  f.rows[1].title = f.fresh[1].title;
  f.open();
  await settled();
  f.confirm();
  await settled();
  assert.deepEqual(f.calls.map(call => call.expected.join_revision), [0]);
});

test('1231 confirmation stays unavailable until checked and Cancel wins over a late read', async t => {
  const f = questionFixture(t);
  const release = Promise.withResolvers(), read = f.feed.readNamed;
  f.feed.readNamed = async (...args) => { await release.promise; return read(...args); };
  f.open();
  const [cancel, join] = f.dock.activeMenu.root.querySelectorAll('button');
  assert.equal(f.doc.activeElement, cancel);
  f.confirm();
  assert.ok(cancel.isConnected);
  f.click(cancel);
  release.resolve();
  await settled();
  f.click(join);
  assert.deepEqual(f.calls, []);
  assert.equal(f.refreshes(), 0);
  assert.equal(f.dock.popList.joinOpen, false);
});

test('1231 an older queued act cannot delay sending past the final Join check', async t => {
  const f = questionFixture(t), gate = Promise.withResolvers();
  await f.open();
  f.feed.chain = gate.promise;
  f.confirm();
  await settled();
  const target = f.answer.items[0].stack_position;
  target.name = { text: 'Changed while waiting' };
  target.name_revision++;
  gate.resolve();
  await settled();
  assert.deepEqual(f.calls, []);
  assert.equal(f.feed.undos.length, 0);
  assert.ok(f.refreshes());
});

test('1231 a pointer press begun before the revision arrives cannot activate Join on release', async t => {
  const f = questionFixture(t);
  const ready = f.open(), menu = f.dock.activeMenu.root;
  const join = menu.querySelectorAll('button')[1];
  assert.equal(join.getAttribute('aria-disabled'), 'true');
  menu.listeners.pointerdown({ target: join });
  await ready;
  assert.equal(join.getAttribute('aria-disabled'), null);
  join.onclick({ detail: 1, stopPropagation() {} });
  await settled();
  assert.deepEqual(f.calls, []);
  assert.ok(menu.isConnected);
  menu.listeners.pointerdown({ target: join });
  join.onclick({ detail: 1, stopPropagation() {} });
  await settled();
  assert.equal(f.calls.length, 1);
});

test('1231 after Undo, a name cleared during the split check is caught before writing', async t => {
  const f = questionFixture(t);
  f.initial.join_revision = f.source.acts.join_revision = 2;
  await f.open();
  const read = f.feed.readNamed;
  f.feed.readNamed = async (name, ...args) => {
    if (name === 'topic_messages') {
      f.initial.name = null;
      f.initial.name_revision++;
      f.source.stack_position = f.initial;
      f.fresh[0].title = 'Back to the first line';
    }
    return read(name, ...args);
  };
  f.confirm();
  await settled();
  assert.deepEqual(f.calls, []);
  assert.equal(f.feed.undos.length, 0);
  assert.ok(f.refreshes());
});

test('1231 a restored row can open Join while the Undo receipt is still arriving', async t => {
  const f = questionFixture(t), receipt = Promise.withResolvers(), send = f.feed.commandOf;
  f.feed.commandOf = async envelope => {
    if (envelope.args.into !== null) return send(envelope);
    await receipt.promise;
    return { status: 'committed', result: { changed: true, into: null, join_revision: 2 } };
  };
  const undo = f.feed.confirmedAct('stack.join', { id: 'old', topic_id: 'topic', acts: { join_revision: 1 } }, { into: null });
  f.initial.join_revision = f.source.acts.join_revision = 2;
  const ready = f.open();
  await settled();
  const menu = f.dock.activeMenu.root, button = menu.querySelectorAll('button')[1];
  assert.ok(menu.isConnected);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  receipt.resolve();
  await undo;
  await ready;
  assert.equal(button.getAttribute('aria-disabled'), null);
  f.confirm();
  await settled();
  assert.deepEqual(f.calls.map(call => call.expected.join_revision), [2]);
});
