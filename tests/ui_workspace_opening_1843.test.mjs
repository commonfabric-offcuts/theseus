import test from 'node:test';
import assert from 'node:assert/strict';
import { OutcomeChanges } from '../web/outcome-refresh.mjs';
import { SidebarChanges } from '../web/sidebar-refresh.mjs';

const bootstrap = { instance_id: 'i', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 'e' },
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
const personal = { kind: 'actor', id: 'reader' }, local = { kind: 'workspace', id: 'w' };
function page(scope, position, cursor = null, items = []) {
  return { instance_id: 'i', scope, baseline: !cursor, items, has_more: false, continuation: null,
    checkpoint: { v: 1, kind: 'checkpoint', instance_id: 'i', actor_id: 'reader', ...bootstrap.authority, scope, after_seq: position },
    covered_versions: scope.kind === 'actor' ? {} : { workspace: 3, notebook: 0 } };
}
function snapshot() {
  return { instance_id: 'i', workspace_id: 'w', workspace_changes: page(local, 51), actor_changes: page(personal, 51),
    header: { instance_id: 'i', workspace: { id: 'w', version: 3, title: 'Open' } },
    topics: { instance_id: 'i', relevant_versions: { workspace: 3 }, items: [{ workspace_id: 'w' }] } };
}
function changesWith(view, current = () => true) {
  return new OutcomeChanges({ bootstrap, workspaceId: 'w', api: { view }, current });
}

test('one authorized read seeds independent outcome and outline windows, including replay after a rejected paint', async () => {
  const calls = [], answer = snapshot();
  const view = async (name, args, options) => {
    calls.push([name, args]);
    if (name === 'workspace_opening') {
      assert.deepEqual(args, { workspace_id: 'w' });
      assert.equal(options.readClass, 'foreground');
      return answer;
    }
    const { scope, cursor } = args;
    assert.equal(name, 'changes');
    assert.equal(cursor?.after_seq, 51);
    return page(scope, 54, cursor, [scope.kind === 'workspace'
      ? { resource_kind: 'topic', resource_id: 't', version: 2, seq: 52 }
      : { resource_kind: 'outcome_order', resource_id: 'reader', version: 1, seq: 53 }]);
  };
  const changes = changesWith(view);
  const opening = await changes.opening();
  assert.equal(opening.workspace.title, 'Open');
  assert.deepEqual(opening.topics, answer.topics);
  const sidebar = new SidebarChanges({ bootstrap, read: view, current: () => true,
    actorCheckpoint: opening.actorCheckpoint, workspaceCheckpoint: opening.workspaceCheckpoint,
    context: () => ({ scopes: [local], topics: new Map(), pages: new Map(), starredTopics: new Set() }) });
  (await sidebar.next()).accept();
  assert.equal(calls.length, 1);
  answer.actor_changes.checkpoint.after_seq = 999;
  const first = await changes.next();
  assert.ok(first.dirty.has('topics') && first.dirty.has('outcomes'));
  assert.deepEqual(changes.cursors.map(c => c.after_seq), [51, 51]);
  (await changes.next()).accept();
  assert.deepEqual(changes.cursors.map(c => c.after_seq), [54, 54]);
  const rail = await sidebar.next();
  assert.ok(rail.dirty.has('topics') && rail.dirty.has('outcomes'));
  rail.accept();
  assert.equal(calls.length, 7);
});

test('an absent, oversized, mixed-scope or inconsistent snapshot falls back in full before list reads', async () => {
  for (const mutate of [
    row => { row.error = { code: 'UNKNOWN_VIEW' }; },
    row => { row.error = { code: 'VIEW_TOO_LARGE' }; },
    row => { row.actor_changes.checkpoint.after_seq++; },
    row => { row.workspace_changes.checkpoint.authority_epoch = 'other'; },
    row => { row.actor_changes.checkpoint.actor_id = 'other'; },
    row => { row.workspace_changes.checkpoint.scope = { kind: 'workspace', id: 'other' }; },
    row => { row.header.workspace.id = 'other'; },
    row => { row.header.workspace.version++; },
    row => { row.topics.instance_id = 'other'; },
    row => { row.topics.items[0].workspace_id = 'other'; },
  ]) {
    const bad = snapshot(); mutate(bad);
    const calls = [], changes = changesWith(async (name, args) => {
      calls.push(name);
      return name === 'changes' ? page(args.scope, 75) : bad;
    });
    assert.equal(await changes.opening(), null, String(mutate));
    assert.deepEqual(calls, ['workspace_opening', 'changes', 'changes']);
    assert.deepEqual(changes.cursors.map(c => c.after_seq), [75, 75]);
  }
});

test('refusal and retired runs cannot install a checkpoint or start fallback reads', async () => {
  const refused = changesWith(async name => {
    assert.equal(name, 'workspace_opening');
    return { instance_id: 'i', error: { code: 'FORBIDDEN' } };
  });
  await assert.rejects(refused.opening(), /FORBIDDEN/);
  assert.equal(refused.cursors, null);
  let active = true;
  const stale = changesWith(async () => { active = false; return snapshot(); }, () => active);
  assert.equal(await stale.opening(), null);
  assert.equal(stale.cursors, null);
});

test('RESYNC after opening discards the start position and obtains ordinary fresh baselines', async () => {
  const names = [], changes = changesWith(async (name, args) => {
    names.push(name);
    if (name === 'workspace_opening') return snapshot();
    if (args.cursor) return { instance_id: 'i', error: { code: 'RESYNC_REQUIRED' } };
    return page(args.scope, 80);
  });
  await changes.opening();
  await assert.rejects(changes.next(), /RESYNC_REQUIRED/);
  assert.equal(changes.cursors, null);
  const full = await changes.next();
  assert.ok(full.dirty.has('workspace') && full.dirty.has('topics'));
  assert.deepEqual(changes.cursors.map(c => c.after_seq), [80, 80]);
  assert.deepEqual(names, ['workspace_opening', 'changes', 'changes', 'changes']);
});
