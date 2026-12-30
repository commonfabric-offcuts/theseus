import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settled } from 'node:timers/promises';
import { Api, observeProblems } from '../web/api.mjs';
import { FolderSelection } from '../web/folder-selection.mjs';
import { FolderMoveRecovery } from '../web/folder-move-recovery.mjs';
import { book, levelScope } from '../web/outline-order.mjs';

const authority = { authority_id: 'host', authority_epoch: 4 };
const unknown = operation_id => ({ instance_id: 'i', operation_id, recorded: false, status: 'unknown' });
const committed = envelope => ({ ...unknown(envelope.operation_id), status: 'committed',
  kind: envelope.kind, recorded: true, result: { changes: [] } });
const move = (id = 'op', topics = ['one'], folders = []) => ({
  outcome: { id: 'w' }, mode: 'move', name: 'Research',
  envelope: { v: 1, operation_id: id, instance_id: 'i', kind: 'folder.place', target: { workspace_id: 'w' },
    args: { mode: 'move', dest: 'dest', topic_ids: topics, folder_ids: folders, before: 'topic:a' },
    expected: { authority, order_revision: 7 } },
});
const moveFolder = () => ({
  outcome: { id: 'w' }, mode: 'move-folder', name: 'Research',
  envelope: { v: 1, operation_id: 'folder-op', instance_id: 'i', kind: 'folder.move',
    target: { workspace_id: 'w', folder_id: 'folder' }, args: { parent_id: 'dest', before_id: 'neighbour' },
    expected: { authority, folder_revision: 8 } },
});

function scenario(t, saved = null) {
  const trace = [], writes = [], finished = [], offered = new Set();
  let listen;
  const handles = {
    bootstrap: { actor: 'a', instance_id: 'i', authority },
    live: { listen(fn) { listen = fn; return () => { listen = null; }; } },
    api: { async command(envelope, options) {
      assert.equal(options.journaledSend, true);
      assert.equal(options.whileBusy(), true);
      trace.push('write ' + envelope.operation_id);
      writes.push(JSON.stringify(envelope));
      if (writes.length === 1) throw Error('lost response');
      return committed(envelope);
    } },
    async view(name, { operation_id }, priority) {
      assert.equal(name, 'operation');
      assert.equal(priority, 'foreground');
      trace.push('check ' + operation_id);
      return unknown(operation_id);
    },
  };
  const outline = { handles, sessionFenced: () => false, outcomes: new Map(), tabStorage: {
    setItem(_, value) { saved = JSON.parse(value); },
    getItem() { return JSON.stringify(saved); },
    removeItem() { saved = null; },
  } };
  const selection = Object.assign(Object.create(FolderSelection.prototype), {
    outline, identity: JSON.stringify(['i', 'a', authority.authority_id, authority.authority_epoch]),
    deferredRenames: [], ids: new Set(), folderIds: new Set(), sessionRetries: new Map(),
    bar: {}, paint() {}, say() {}, mountCurrent() {}, presentUndo() {},
    finish(action, answer, sameRun) { finished.push([action.mode, answer.status, sameRun && !action.recovered]); },
  });
  const moves = selection.moves = new FolderMoveRecovery(selection);
  moves.offer = entry => {
    offered.add(entry);
    entry.toast = { dismiss: () => offered.delete(entry) };
  };
  selection.restore();
  moves.bind(handles);
  t.after(() => moves.reset());
  return { moves, selection, handles, trace, writes, finished, offered, saved: () => saved,
    reconnect: () => listen({ kind: 'state', state: 'live' }) };
}

test('the green light races the timer and sends the exact snapshot only once after unknown', async t => {
  const { selection, saved, writes, trace, finished, reconnect, offered } = scenario(t);
  const action = move('op', ['one', 'two'], ['f']);
  const original = JSON.stringify(action.envelope);
  await selection.submit(action);
  action.envelope.args.topic_ids.pop();
  assert.equal(JSON.stringify(saved().moves[0].envelope), original);
  assert.equal(selection.ready(selection.outline.handles), true);
  reconnect();
  reconnect();
  await settled();
  assert.deepEqual(trace, ['write op', 'check op', 'write op']);
  assert.deepEqual(writes, [original, original]);
  assert.deepEqual(finished, [['move', 'committed', false]]);
  assert.equal(offered.size, 0);
  assert.equal(saved(), null);
});

test('a recorded move, including a recorded refusal, never goes back over the wire', async t => {
  for (const status of ['committed', 'rejected']) {
    const { moves, handles, writes, finished, reconnect } = scenario(t);
    const action = moveFolder();
    handles.view = async () => {
      const details = { ...committed(action.envelope), status };
      if (status === 'rejected') throw Object.assign(Error('refused'), { details });
      return details;
    };
    await moves.start(action);
    reconnect();
    await settled();
    assert.equal(writes.length, 1);
    assert.deepEqual(finished, [['move-folder', status, false]]);
    assert.equal(moves.locked.size, 0);
  }
});

test('a failed automatic attempt waits for a deliberate retry, even across another reconnect', async t => {
  const { moves, handles, trace, writes, reconnect, offered } = scenario(t);
  const send = handles.api.command;
  handles.api.command = async (...args) => { await send(...args); throw Error('lost'); };
  await moves.start(moveFolder());
  reconnect();
  await settled();
  reconnect();
  assert.equal(offered.size, 1);
  assert.deepEqual(trace, ['write folder-op', 'check folder-op', 'write folder-op']);
  handles.api.command = send;
  const [entry] = offered;
  await Promise.all([moves.run(entry, true), moves.run(entry, true)]);
  assert.equal(offered.size, 0);
  assert.deepEqual(trace.slice(3), ['check folder-op', 'write folder-op']);
  assert.equal(new Set(writes).size, 1);
});

test('reload restores mixed and single folder moves manually, including the old single slot', async t => {
  const before = scenario(t);
  await before.moves.start(move('op', ['one'], ['f']));
  const snapshot = before.saved();
  const folder = moveFolder();
  const after = scenario(t, { pending: snapshot.moves[0], moves: [{ ...folder, workspaceId: 'w' }] });
  assert.equal(after.selection.pending, null);
  after.selection.recover();
  after.reconnect();
  after.moves.resume();
  assert.deepEqual(after.trace, []);
  assert.equal(after.offered.size, 2);
  const [entry] = after.offered;
  await after.moves.run(entry, true);
  assert.deepEqual(after.trace, ['check op', 'write op']);
  assert.equal(after.writes[0], before.writes[0]);
  assert.equal(after.offered.size, 2);
  await after.moves.run(entry, true);
  assert.equal(after.offered.size, 1);
  assert.equal(after.saved().moves[0].mode, 'move-folder');
});

test('a pending selection blocks overlapping sources but leaves unrelated moves independent', async t => {
  const { moves, trace, saved, finished } = scenario(t);
  await moves.start(move('a', ['one', 'two'], ['folder']));
  await moves.start(move('b', ['two']));
  await moves.start(moveFolder());
  await moves.start(move('c', ['three']));
  assert.deepEqual(trace, ['write a', 'write c']);
  assert.deepEqual(finished, [['move', 'committed', true]]);
  assert.deepEqual(saved().moves.map(each => each.envelope.operation_id), ['a']);
  assert.equal(moves.locked.get('w').size, 3);
});

test('inconclusive or unrelated receipts never authorize resend', async t => {
  for (const receipt of [null, unknown('other'), { ...unknown('op'), instance_id: 'other' },
    { ...unknown('op'), recorded: true }, { ...unknown('op'), status: 'retryable' },
    { ...committed(move().envelope), kind: 'folder.create' }]) {
    const { moves, handles, reconnect, writes, offered } = scenario(t);
    handles.view = async () => receipt;
    await moves.start(move());
    reconnect();
    await settled();
    assert.equal(writes.length, 1);
    assert.equal(offered.size, 1);
  }
});

test('an authority change or a stale receipt from the previous page cannot revive a move', async t => {
  const { selection, handles, moves, reconnect, writes, saved } = scenario(t);
  let release;
  handles.view = () => new Promise(resolve => { release = resolve; });
  await moves.start(move());
  const snapshot = saved();
  reconnect();
  moves.reset();
  release(unknown('op'));
  await settled();
  assert.equal(writes.length, 1);
  assert.equal(moves.entries.size, 0);
  handles.bootstrap.authority = { ...authority, authority_epoch: 5 };
  selection.restore();
  assert.equal(moves.entries.size, 0);
  assert.equal(snapshot.moves.length, 1);
});

test('each receipt arriving between page runs finishes once when the same identity can read again', async t => {
  const { selection, handles, moves, finished, saved } = scenario(t);
  const replies = [];
  handles.api.command = envelope => new Promise(resolve =>
    replies.push(status => resolve({ ...committed(envelope), status })));
  const first = moves.start(move()), second = moves.start(moveFolder());
  selection.begin();
  selection.outline.handles = null;
  replies[0]('rejected');
  replies[1]('committed');
  await Promise.all([first, second]);
  assert.deepEqual(finished, []);
  const next = selection.outline.handles = { ...handles, readable: () => false };
  selection.bind(next);
  assert.deepEqual(finished, []);
  next.readable = () => true;
  selection.resumeCompleted();
  selection.resumeCompleted();
  assert.deepEqual(finished, [['move', 'rejected', false], ['move-folder', 'committed', false]]);
  assert.equal(moves.entries.size, 0);
  assert.equal(saved(), null);
});

test('a deferred refusal never appears for a different identity', async t => {
  const { selection, handles, moves, finished } = scenario(t);
  handles.api.command = async envelope => ({ ...committed(envelope), status: 'rejected' });
  const pending = moves.start(move());
  selection.outline.handles = null;
  await pending;
  const next = selection.outline.handles = { ...handles, bootstrap: { ...handles.bootstrap, actor: 'someone-else' } };
  selection.outline.tabStorage = null;
  selection.bind(next);
  assert.deepEqual(finished, []);
  assert.equal(moves.entries.size, 0);
});

test('a recovered Rename keeps its name when navigation interrupts the fresh root read', async t => {
  const { selection, handles, writes, saved } = scenario(t, { pending: {
    workspaceId: 'w', mode: 'rename',
    envelope: { v: 1, instance_id: 'i', operation_id: 'rename', kind: 'folder.rename',
      target: { workspace_id: 'w', folder_id: 'alder' }, args: { name: 'Alder' },
      expected: { authority, folder_revision: 1 } },
  } });
  delete selection.finish;
  selection.folderAdds = [];
  const folder = { id: 'alder', parent_id: null, revision: 1 };
  const row = { folder };
  const outcome = { id: 'w', folders: { rows: new Map([['alder', row]]) } };
  selection.outline.outcomes.set('w', outcome);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let reads = 0, checks = 0;
  const shown = [];
  handles.view = async (_, { operation_id }) => {
    checks++;
    return { ...unknown(operation_id), kind: 'folder.rename', recorded: true, status: 'rejected',
      error: { code: 'REVISION_CONFLICT', message: 'Changed elsewhere' } };
  };
  selection.outline.folderCreationRail = opened => ({
    async load() {
      assert.equal(opened, outcome);
      reads++;
      if (reads === 1) {
        entered.resolve();
        await release.promise;
      } else folder.revision = 2;
      return true;
    },
  });
  selection.makeFolderDraft = (opened, parent, target) => {
    assert.equal(opened, outcome);
    assert.equal(parent, undefined);
    assert.equal(target, row);
    return { input: {}, row: target };
  };
  selection.failFolderDraft = (draft, answer) =>
    shown.push([draft.input.value, draft.row.folder.revision, answer.error.message]);

  selection.recover();
  await entered.promise;
  selection.begin();
  selection.outline.handles = null;
  release.resolve();
  await settled();
  assert.equal(saved()?.pending?.envelope.args.name, 'Alder');
  assert.deepEqual(shown, []);

  const next = selection.outline.handles = { ...handles, workspaceId: 'other' };
  selection.bind(next);
  await settled();
  selection.bind(next);
  await settled();
  assert.deepEqual(shown, [['Alder', 2, 'Changed elsewhere']]);
  assert.equal(reads, 2);
  assert.equal(checks, 1);
  assert.deepEqual(writes, []);
  assert.equal(saved(), null);
});

test('a created folder keeps its placement when a route switch interrupts refresh', async t => {
  const { selection, handles } = scenario(t);
  const order = ['a', 'b', 'c'];
  const folder = { id: 'c', revision: 1, name: 'New folder' };
  const outcome = { id: 'w', item: { title: 'Original workspace' },
    folders: { rows: new Map(), identify(row, item) { row.folder = item; } } };
  const draft = { outcome, parentId: null, after: [], status: {}, check: {},
    row: { button: { setAttribute() {} } } };
  Object.assign(selection, { activeSubmissions: 0, folderAdds: [], folderDrafts: new Set([draft]) });
  selection.outline.outcomes.set(outcome.id, outcome);
  selection.outline.folderCreationActions = () => {};
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let reads = 0, placements = 0;
  selection.refresh = async opened => {
    assert.equal(opened, outcome);
    if (++reads !== 1) return;
    entered.resolve();
    await release.promise;
  };
  selection.outline.placeBeside = async (opened, parent, kind, id, { after, current, force }) => {
    assert.equal(opened, outcome);
    assert.equal(parent, null);
    assert.equal(kind, 'folder');
    assert.equal(id, folder.id);
    assert.deepEqual(after, []);
    assert.equal(current(), true);
    assert.equal(force, true);
    placements++;
    order.splice(order.indexOf(id), 1);
    order.unshift(id);
  };
  selection.finishFolderDraft = () => {};

  const created = selection.finishFolderAdd(draft, { status: 'committed',
    result: { folder, undo: { operation_id: 'create-c' } } });
  await entered.promise;
  selection.begin();
  selection.outline.handles = null;
  release.resolve();
  await created;
  assert.deepEqual(order, ['a', 'b', 'c']);
  assert.ok(!draft.placed, 'the interrupted refresh did not save placement');

  const next = selection.outline.handles = { ...handles, workspaceId: 'other' };
  selection.bind(next);
  await settled();
  selection.bind(next);
  await settled();
  assert.deepEqual(order, ['c', 'a', 'b']);
  assert.equal(placements, 1);
  assert.equal(draft.placed, true);
});

test('outcome cards skip a pending topic in ranges and direct selection only in its own workspace', async t => {
  const { selection, moves, writes } = scenario(t);
  const cards = ['a', 'b', 'c'].map(topicId => ({
    dataset: { topicId }, matches: () => false, hasAttribute: () => false, getClientRects: () => [{}],
  }));
  const surface = { stops: () => cards, items: new Map(cards.map(({ dataset: { topicId: id } }) =>
    [id, { id, home: null, aliases: [] }])) };
  Object.assign(selection, { mac: true, mount(host) { this.surface = host; } });
  selection.outline.bootstrap = { limits: { folder_topic_ids: 3 } };
  selection.outline.tree = { say() {} };
  const outcome = { id: 'w' };
  const select = (index, gesture, workspace = outcome) => selection.click(workspace,
    surface.items.get(cards[index].dataset.topicId), cards[index], { button: 0, preventDefault() {}, ...gesture }, { surface });
  await moves.start(move('waiting', ['b']));
  select(0, { metaKey: true });
  select(2, { shiftKey: true });
  assert.deepEqual([...selection.ids], ['a', 'c']);
  select(1, { metaKey: true });
  assert.deepEqual([...selection.ids], ['a', 'c']);
  selection.place('move', 'dest', 'Research');
  await settled();
  assert.deepEqual(writes.map(bytes => JSON.parse(bytes).args.topic_ids), [['b'], ['a', 'c']]);
  select(1, { metaKey: true }, { id: 'another' });
  assert.deepEqual([...selection.ids], ['b']);
});


function folderTransport(t, kind, reply = () => [200, null]) {
  const writes = [], pauses = [], warnings = [], reads = [];
  const rows = new Map([['current', { folder: { parent_id: null } }], ['dest', { folder: { parent_id: null } }]]);
  const api = new Api('reader-token', async (url, options) => {
    assert.equal(url, '/api/command');
    const command = JSON.parse(options.body);
    writes.push(command);
    const [status, body] = reply(writes.length);
    return new Response(JSON.stringify(body ?? committed(command)), {
      status, headers: { 'Content-Type': 'application/json' },
    });
  }, async delay => pauses.push(delay));
  const handles = { bootstrap: { actor: 'a', instance_id: 'i', authority }, api,
    view: async name => { reads.push(name); return null; } };
  const outline = { handles, outcomes: new Map([['w', { folders: { rows } }]]), sessionFenced: () => false };
  const selection = Object.assign(Object.create(FolderSelection.prototype), { outline });
  const envelope = { v: 1, instance_id: 'i', kind, operation_id: 'op', expected: { authority },
    target: { workspace_id: 'w', ...(kind === 'folder.create' ? {} : { folder_id: 'current' }) },
    args: { name: 'Typed folder', parent_id: 'dest' } };
  let observing = false;
  t.after(observeProblems(row => { if (observing) warnings.push(row.reason); }));
  observing = true;
  return { envelope, handles, api, rows, writes, pauses, warnings, reads,
    run: () => selection.receipt(handles, envelope) };
}

for (const kind of ['folder.create', 'folder.move', 'folder.rename']) {
  test(`${kind} waits through a local people check with its exact payload`, async t => {
    const fixture = folderTransport(t, kind);
    fixture.api.peopleChecking = true;
    const receipt = fixture.run();
    await settled();
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(fixture.warnings, []);
    fixture.api.peopleChecking = false;
    assert.deepEqual(await receipt, committed(fixture.envelope));
    assert.deepEqual(fixture.writes, [fixture.envelope]);
    assert.deepEqual(fixture.reads, []);
    assert.deepEqual(fixture.warnings, []);
  });
}

for (const changed of ['actor', 'instance', 'authority', 'confirmed authority', 'destination', 'sign-out']) {
  test(`folder Add never dispatches automatically after ${changed} changes during the hold`, async t => {
    const fixture = folderTransport(t, 'folder.create');
    fixture.api.peopleChecking = true;
    const receipt = fixture.run();
    await settled();
    if (changed === 'actor') fixture.handles.bootstrap.actor = 'different';
    if (changed === 'instance') fixture.handles.bootstrap.instance_id = 'different';
    if (changed === 'authority') fixture.handles.bootstrap.authority = { ...authority, authority_epoch: 5 };
    if (changed === 'confirmed authority') fixture.api.peopleCheck.confirmedAuthority = { ...authority, authority_epoch: 5 };
    if (changed === 'destination') fixture.rows.get('dest').folder.parent_id = 'another-folder';
    if (changed === 'sign-out') fixture.api.signedOut = true;
    fixture.api.peopleChecking = false;
    const answer = await receipt;
    assert.equal(answer.error.code, changed === 'sign-out' ? 'PERSON_SESSION_REQUIRED' : 'FOLDER_DESTINATION_CHANGED');
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(fixture.reads, []);
    assert.deepEqual(fixture.warnings, []);
  });
}

for (const [status, code] of [[401, 'PERSON_SESSION_REQUIRED'], [409, 'OPERATION_PAYLOAD_MISMATCH']]) {
  test(`folder Rename treats server ${code} as terminal`, async t => {
    const refusal = { recorded: false, error: { code } };
    const fixture = folderTransport(t, 'folder.rename', () => [status, refusal]);
    assert.deepEqual(await fixture.run(), refusal);
    assert.deepEqual(fixture.writes, [fixture.envelope]);
    assert.deepEqual(fixture.pauses, []);
    assert.deepEqual(fixture.reads, []);
  });
}

for (const exhausted of [false, true]) {
  test(`folder Move retries busy quietly with the same operation, exhaustion=${exhausted}`, async t => {
    const busy = { recorded: false, error: { code: 'DATABASE_BUSY' } };
    const fixture = folderTransport(t, 'folder.move', count => count < (exhausted ? 6 : 3) ? [503, busy] : [200, null]);
    assert.deepEqual(await fixture.run(), exhausted ? busy : committed(fixture.envelope));
    assert.deepEqual(fixture.pauses, exhausted ? [250, 750, 1500] : [250, 750]);
    assert.deepEqual(fixture.writes, Array(exhausted ? 4 : 3).fill(fixture.envelope));
    assert.deepEqual(fixture.warnings, []);
    assert.deepEqual(fixture.reads, []);
  });
}

test('a reader check during the busy backoff cannot restart its retry budget', async t => {
  const busy = { recorded: false, error: { code: 'DATABASE_BUSY' } };
  const fixture = folderTransport(t, 'folder.move', count => count < 6 ? [503, busy] : [200, null]);
  const entered = Promise.withResolvers();
  fixture.api.pause = async delay => {
    fixture.pauses.push(delay);
    if (fixture.pauses.length === 1) {
      fixture.api.peopleChecking = true;
      entered.resolve();
    }
  };
  const result = fixture.run();
  await entered.promise;
  await settled();
  assert.equal(fixture.writes.length, 1);
  fixture.api.peopleChecking = false;
  assert.deepEqual(await result, busy);
  assert.deepEqual(fixture.pauses, [250, 750, 1500]);
  assert.deepEqual(fixture.writes, Array(4).fill(fixture.envelope));
  assert.deepEqual(fixture.warnings, []);
});

test('an unrecorded busy response cannot redirect a delayed folder write', async t => {
  const fixture = folderTransport(t, 'folder.move', count =>
    count === 1 ? [200, { recorded: false, error: { code: 'SERVER_BUSY' } }] : [200, null]);
  fixture.api.pause = async () => fixture.rows.delete('dest');
  assert.equal((await fixture.run()).error.code, 'FOLDER_DESTINATION_CHANGED');
  assert.deepEqual(fixture.writes, [fixture.envelope]);
  assert.deepEqual(fixture.reads, []);
});

test('server refusal racing a new reader check stays terminal even before the check finishes', async t => {
  const terminal = { recorded: false, error: { code: 'PERSON_SESSION_REQUIRED' } };
  const fixture = folderTransport(t, 'folder.rename', () => {
    fixture.api.peopleChecking = true;
    return [401, terminal];
  });
  const result = fixture.run();
  await settled();
  fixture.api.peopleChecking = false;
  assert.deepEqual(await result, terminal);
  assert.deepEqual(fixture.writes, [fixture.envelope]);
  assert.deepEqual(fixture.reads, []);
});

test('recorded busy refusal stays terminal', async t => {
  const refusal = { ...committed({ kind: 'folder.rename', operation_id: 'op' }),
    status: 'rejected', error: { code: 'AUTHORITY_BUSY' } };
  const fixture = folderTransport(t, 'folder.rename', () => [200, refusal]);
  assert.deepEqual(await fixture.run(), refusal);
  assert.deepEqual(fixture.writes, [fixture.envelope]);
  assert.deepEqual(fixture.pauses, []);
});

function retryScenario(t, saved) {
  const scene = scenario(t, saved);
  const { selection, handles, moves, writes } = scene;
  const rows = new Map(['folder', 'dest', 'other'].map(id => [id, { folder: { id, parent_id: null, revision: 8 } }]));
  const outcome = { id: 'w', folders: { rows } };
  selection.outline.outcomes.set('w', outcome);
  handles.api = new Api('local', async (_, options) => {
    const command = JSON.parse(options.body);
    writes.push(command);
    return Response.json(committed(command));
  });
  selection.outline.sessionFenced = () => handles.api.signedOut;
  moves.rows = () => [];
  moves.feedback = () => {};
  selection.restoreSessionRetries(outcome);
  return { ...scene, outcome, api: handles.api };
}

for (const intact of [true, false]) {
  test('a positioned retry after a reorder ' + (intact ? 'keeps the neighbour' : 'requests a new drop if the neighbour is gone'), async t => {
    const { api, moves, selection, outcome, writes } = retryScenario(t);
    const scope = levelScope('w', 'dest');
    t.after(() => book.scopes.delete(scope));
    book.learn(scope, { ids: ['topic:a'], revision: 7 });
    api.peopleChecking = true;
    const pending = selection.submit({ ...move(), outcome, orderScope: scope });
    await settled();
    book.learn(scope, { ids: intact ? ['topic:b', 'topic:a'] : ['topic:b'], revision: 8 });
    api.peopleChecking = false;
    await pending;
    const [entry] = moves.refused;
    assert.equal(entry.answer.error.code, 'FOLDER_DESTINATION_CHANGED');
    assert.equal(writes.length, 0);
    await moves.retry(entry);
    await moves.retry(entry);
    assert.equal(writes.length, intact ? 1 : 0);
    if (!intact) return assert.match(entry.reposition, /Drop the row again/);
    assert.equal(writes[0].args.before, 'topic:a');
    assert.equal(writes[0].expected.order_revision, 8);
    assert.notEqual(writes[0].operation_id, entry.action.envelope.operation_id);
    assert.equal(entry.action.envelope.expected.order_revision, 7);
    assert.equal(moves.refused.size, 0);
  });
}

test('moving a signed-out source elsewhere retires its old retry across reload', async t => {
  const first = retryScenario(t);
  const action = moveFolder();
  delete action.envelope.args.before_id;
  first.api.peopleChecking = true;
  const pending = first.selection.submit({ ...action, outcome: first.outcome });
  await settled();
  first.api.peopleSignOutReason = 'signed-out';
  first.api.signedOut = true;
  first.api.peopleChecking = false;
  await pending;
  assert.equal(first.writes.length, 0);
  const next = retryScenario(t, first.saved());
  assert.equal(next.moves.refused.size, 1);
  const replacement = moveFolder();
  replacement.envelope.operation_id = 'replacement';
  replacement.envelope.args = { parent_id: 'other' };
  await next.selection.submit({ ...replacement, outcome: next.outcome });
  assert.deepEqual(next.writes, [replacement.envelope]);
  assert.equal(next.moves.refused.size, 0);
  assert.equal(retryScenario(t, next.saved()).moves.refused.size, 0);
});

for (const placement of ['before_id', 'before', 'after', 'topic']) {
  test('a moved neighbour requires a fresh drop at revision zero for ' + placement, async t => {
    const { api, moves, selection, outcome, writes } = retryScenario(t);
    const scope = levelScope('w', 'dest');
    t.after(() => book.scopes.delete(scope));
    const rows = outcome.folders.rows;
    rows.set('neighbour', { folder: { id: 'neighbour', parent_id: 'dest' } });
    const links = new Map([['a', {}]]);
    rows.get('dest').rail = { links };
    const action = placement === 'before_id' ? moveFolder() : move();
    if (placement !== 'before_id') {
      action.envelope.expected.order_revision = 0;
      if (placement !== 'topic') {
        delete action.envelope.args.before;
        action.envelope.args[placement] = 'folder:neighbour';
      }
    }
    api.peopleChecking = true;
    const held = selection.submit({ ...action, outcome });
    await settled();
    if (placement === 'topic') links.delete('a');
    else rows.get('neighbour').folder.parent_id = null;
    api.peopleChecking = false;
    await held;
    assert.equal(writes.length, 0);
    const [entry] = moves.refused;
    assert.equal(entry.answer.error.code, 'FOLDER_DESTINATION_CHANGED');
    await moves.retry(entry);
    await moves.retry(entry);
    assert.equal(writes.length, 0);
    assert.match(entry.reposition, /Drop the row again/);
  });
}

test('retry can still use a current folder neighbour absent from the personal order', async t => {
  const { moves, outcome, writes } = retryScenario(t);
  const scope = levelScope('w', 'dest');
  t.after(() => book.scopes.delete(scope));
  outcome.folders.rows.set('neighbour', { folder: { id: 'neighbour', parent_id: 'dest' } });
  const action = move();
  action.envelope.expected.order_revision = 0;
  action.envelope.args.before = 'folder:neighbour';
  moves.restoreRefusal({ ...action, outcome }, { error: { code: 'DATABASE_BUSY' } });
  const [entry] = moves.refused;
  await moves.retry(entry);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].args, action.envelope.args);
});

for (const makeMove of [moveFolder, move]) {
  const kind = makeMove().envelope.kind;
  test(kind + ' with no neighbour cannot retry into a folder deleted during the reader check', async t => {
    const { api, moves, selection, outcome, writes } = retryScenario(t);
    const action = makeMove();
    delete action.envelope.args.before_id;
    delete action.envelope.args.before;
    delete action.envelope.expected.order_revision;
    api.peopleChecking = true;
    const held = selection.submit({ ...action, outcome });
    await settled();
    outcome.folders.rows.delete('dest');
    api.peopleChecking = false;
    await held;
    const [entry] = moves.refused;
    assert.equal(entry.answer.error.code, 'FOLDER_DESTINATION_CHANGED');
    assert.deepEqual(writes, []);
    await moves.retry(entry);
    await moves.retry(entry);
    assert.deepEqual(writes, []);
    assert.equal(entry.reposition, '“Research” was removed. Drop the row somewhere else.');
  });

  test(kind + ' without a neighbour still retries at the top level', async t => {
    const { moves, outcome, writes } = retryScenario(t);
    const action = makeMove();
    action.envelope.args = kind === 'folder.move' ? { parent_id: null } : { mode: 'move', dest: null, topic_ids: ['one'] };
    delete action.envelope.expected.order_revision;
    moves.restoreRefusal({ ...action, outcome }, { error: { code: 'SERVER_BUSY' } });
    const [entry] = moves.refused;
    await moves.retry(entry);
    await moves.retry(entry);
    assert.deepEqual(writes.map(command => command.args), [action.envelope.args]);
  });
}
