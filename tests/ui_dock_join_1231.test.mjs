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
    message_id: row.root_id, stack_position: { root_id: row.root_id, below: row.kept, ...row.placement, join_revision: 7 },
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
  const undo = await feed.joinFromRail(rows, () => true);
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
    const joining = f.feed.joinFromRail(f.rows, () => !f.closed);
    change(f);
    await assert.rejects(joining, /Dock changed/, String(change));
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
  const joining = feed.joinFromRail(rows, () => true);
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
  const row = {}, list = { contains: el => el === row }, notices = [];
  const view = { list, orderDeferred: true, joinOpen: true };
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc: { activeElement: null }, popup: { contains: () => true }, popList: view,
    moveChoice: () => ({ reason: 'A join is still saving' }),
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
