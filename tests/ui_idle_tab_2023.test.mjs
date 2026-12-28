import test from 'node:test';
import assert from 'node:assert/strict';
import { changeWindows } from '../web/freshness.mjs';
import { WakeLights } from '../web/wake-lights.mjs';
import { watchVisibility } from '../web/live.mjs';
import { recordedActionRefresh, recordedInvalidation } from '../web/recorded-refresh.mjs';
import { sidebarInvalidation, mergeSidebarDirty } from '../web/sidebar-refresh.mjs';
import { Attention } from '../web/attention.mjs';

const authority = { authority_id: 'a', authority_epoch: 'e' };
const boot = { instance_id: 'i', actor: 'me', authority };
const actor = { kind: 'actor', id: 'me' }, topic = { kind: 'topic', id: 'open' }, workspace = { kind: 'workspace', id: 'w' };
const at = (scope, after_seq = 3) => ({ v: 1, kind: 'checkpoint', instance_id: 'i', actor_id: 'me', ...authority, scope, after_seq });
const ask = scope => ({ scope, cursor: at(scope) });
function response({ windows }) {
  return { instance_id: 'i', windows: windows.map(({ scope }) => ({
    instance_id: 'i', scope, baseline: false, has_more: false, continuation: null, items: [],
    covered_versions: scope.kind === 'actor' ? {} : { [scope.kind]: 2, notebook: 0 }, checkpoint: at(scope, 7),
  })) };
}
function fixture(read = response) {
  const live = { connected: true, seq: 8, opened: 1 }, queue = [], calls = [];
  const changes = changeWindows(live, boot, args => { calls.push(args); return read(args); }, fn => queue.push(fn));
  return { live, changes, calls, flush: () => queue.shift()() };
}

test('seven listeners’ windows form one snapshot, with Knowledge and distinct checkpoints', async () => {
  const { changes, calls, flush } = fixture();
  const sidebar = changes([ask(actor), ask(workspace)]);
  const recorded = changes([ask(workspace), ask(topic), ask(actor)]);
  const freshness = changes([{ ...ask(topic), topic_knowledge: true }, ask(actor)]);
  assert.equal(calls.length, 0);
  flush();
  const page = await sidebar;
  assert.equal(await recorded, page);
  assert.equal(await freshness, page);
  assert.deepEqual(calls, [{ limit: 50, windows: [{ ...ask(actor), delivery_topics: true }, ask(workspace),
    { ...ask(topic), topic_knowledge: true }] }]);
  for (const scope of [workspace, topic, actor]) assert.deepEqual(page(at(scope)).checkpoint, at(scope, 7));
  assert.equal(page(at(actor, 2)), undefined);
  assert.equal(page({ ...at(actor), kind: 'continuation' }), undefined);
});

test('overlapping events and a second read during transport never borrow an older response', async () => {
  const { changes, calls, live, flush } = fixture();
  const one = changes([ask(actor)]);
  live.seq++;
  const two = changes([ask(actor)]);
  flush(); flush();
  const three = changes([ask(actor)]);
  flush();
  assert.equal(calls.length, 3);
  assert.notEqual(await one, await two);
  assert.notEqual(await two, await three);
  const next = changes([ask(actor)]);
  flush(); live.opened++;
  assert.equal(await next, null);
  live.connected = false;
  assert.equal(changes([ask(actor)]), null);
});

test('denied scopes fall back independently and bad identities cannot deliver a page', async () => {
  for (const code of ['FORBIDDEN', 'INVALID_ARGUMENT', 'RESYNC_REQUIRED', 'VIEW_TOO_LARGE']) {
    const f = fixture(() => ({ error: { code } }));
    const pending = f.changes([ask(actor), ask(topic)]); f.flush();
    assert.equal(await pending, null);
  }
  const f = fixture(args => {
    const result = response(args);
    result.windows[1].checkpoint.actor_id = 'other';
    return result;
  });
  const pending = f.changes([ask(actor), ask(topic)]); f.flush();
  await assert.rejects(pending, { code: 'INVALID_FRESHNESS_VIEW' });
});

const context = { topics: new Map([['other', 'w']]), starredTopics: new Set(), pages: new Map() };
function post() {
  return [{ scope: workspace, items: [{ resource_kind: 'topic', resource_id: 'other' }] },
    { scope: actor, items: [{ resource_kind: 'acts', resource_id: 'other', new_post_act: true },
      { resource_kind: 'delivery', resource_id: 'd', topic_id: 'other', plain_agent_post: true }] },
    { scope: topic, items: [] }];
}
test('a sibling post refreshes the rail but not the open record, and mixed signals stay broad', () => {
  const windows = post();
  assert.deepEqual([...recordedInvalidation(windows)], ['topics', 'wakes']);
  const dirty = sidebarInvalidation(windows, context);
  assert.deepEqual([...dirty].sort(), ['counts', 'topics']);
  assert.equal(dirty.agentPostsOnly, true);
  const pending = mergeSidebarDirty(new Set(), dirty);
  assert.equal(pending.agentPostsOnly, true);
  delete windows[1].items[0].new_post_act;
  const act = sidebarInvalidation(windows, context);
  assert.ok(act.has('stars'));
  assert.equal(mergeSidebarDirty(pending, act).agentPostsOnly, false);
  for (const target of ['open', undefined]) {
    windows[1].items[1].topic_id = target;
    assert.ok(recordedInvalidation(windows).has('unread'));
  }
  windows[2].items.push({ resource_kind: 'topic', resource_id: 'open' });
  assert.ok(recordedInvalidation(windows).has('wakes'));
});

test('hidden title work has a single deadline, visibility consumes it and system notifications stay live', async () => {
  let reads = 0;
  const timers = new Map(), doc = { hidden: true, title: 'Inbox' }, notifications = { permission: 'default' };
  const attention = new Attention({ doc, instanceId: 'i', notifications, clock: { timers: {
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  } }, api: { async view() {
    reads++;
    return { instance_id: 'i', unread: 2, addressed: 0, latest_addressed: [] };
  } } });
  const event = seq => ({ kind: 'commit', seq, attention: { unread: seq, addressed: 0, after: 0,
    waiting_on_me: 0, waiting_outcomes: 0, waiting_marker: 'a', addressed_marker: 'b' } });
  attention.heard(event(1)); attention.heard(event(2));
  assert.equal(reads, 0); assert.deepEqual([...timers.values()], [5000]);
  doc.hidden = false;
  await attention.refresh('visibility');
  assert.equal(reads, 1); assert.equal(timers.size, 0); assert.equal(doc.title, '(2) Inbox');
  doc.hidden = true; notifications.permission = 'granted';
  await attention.heard(event(3));
  assert.equal(reads, 2);
});

for (const first of ['focus', 'visibilitychange']) test(first + ' first resumes each owner once even with its read blocked', async () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false, title: 'Inbox' });
  const win = new EventTarget(), visibility = [], gate = Promise.withResolvers();
  let reads = 0;
  const attention = new Attention({ doc, instanceId: 'i', notifications: null, after: 1,
    api: { view() { reads++; return gate.promise; } } });
  watchVisibility(doc, win, value => visibility.push(value));
  watchVisibility(doc, win, value => { if (value) attention.refresh('visibility'); });
  doc.hidden = true; doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  attention.heard({ kind: 'commit', seq: 9, attention: { unread: 5, addressed: 0, after: 10,
    waiting_on_me: 0, waiting_outcomes: 0, waiting_marker: 'a', addressed_marker: 'b' } });
  doc.hidden = false; doc.visibilityState = 'visible';
  if (first === 'focus') win.dispatchEvent(new Event('focus'));
  doc.dispatchEvent(new Event('visibilitychange'));
  if (first !== 'focus') win.dispatchEvent(new Event('focus'));
  assert.deepEqual(visibility, [false, true]);
  assert.equal(doc.title, '(5) Inbox');
  assert.equal(attention.after, 1);
  assert.equal(attention.last, null);
  gate.resolve({ instance_id: 'i', commit_seq: 10, unread: 6, addressed: 0, latest_addressed: [] });
  await attention.running;
  assert.equal(reads, 1);
  assert.equal(doc.title, '(6) Inbox');
  await attention.heard({ kind: 'commit', seq: 11, contentChanged: true });
  assert.equal(reads, 2);
});

test('a first sibling delivery can raise a paused-runner notice, and mismatched snapshots require a fresh read', async () => {
  const wakes = { instance_id: 'i', runner: { live: false, state: 'paused' }, notice: { waiting_agents: 1 },
    quiet: [{ actor_id: 'a', waiting: 1, why: 'wakes_paused' }] };
  const bootstrap = { ...boot, transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 }, background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
  for (const mismatch of [false, true]) {
    let separate = 0;
    const lights = new WakeLights({ read: () => { separate++; return wakes; } });
    const live = { connected: true, seq: 7, opened: 1 };
    live.changePages = changeWindows(live, bootstrap, args => {
      const answer = response(args);
      assert.equal(args.windows.find(w => w.scope.kind === 'actor').include_wakes, true);
      answer.windows.find(w => w.scope.kind === 'actor').wakes = wakes;
      answer.windows.find(w => w.scope.kind === 'workspace').items.push({
        resource_kind: 'topic', resource_id: 'other', version: 1, seq: 6,
      });
      return answer;
    });
    let refresh;
    recordedActionRefresh({
      live, bootstrap, workspaceId: workspace.id, topicId: topic.id, current: () => true,
      read: (_, args) => response({ windows: [args] }).windows[0],
      owners: { sections: () => true, wakes: projection => lights.load(projection) },
      checkpoints: { workspace: at(workspace), topic: at(topic), actor: at(actor) },
      follow(load, changes, before) {
        refresh = async () => {
          await before;
          if (mismatch) void live.changePages([{ scope: topic, cursor: at(topic, 2) }]);
          const batch = await changes.next();
          await load(batch.dirty, false, 'commit', batch.windows);
          batch.accept();
        };
      },
    });
    assert.equal(lights.notice(), null);
    await refresh();
    assert.match(lights.notice(), /1 agent has work waiting/);
    assert.equal(lights.words('a'), 'wakes paused · 1 waiting');
    assert.equal(separate, Number(mismatch));
  }
});

test('a busy hidden title advances on each deadline even when a newer count overtakes the read', async () => {
  const doc = { hidden: true, title: 'Inbox' }, pending = [];
  let now = 0, deadline;
  const attention = new Attention({ doc, instanceId: 'i', notifications: null, after: 4,
    clock: { now: () => now, timers: {
      setTimeout(fn, ms) { assert.equal(ms, 5000); deadline = fn; return fn; }, clearTimeout() {},
    } },
    api: { view() { const gate = Promise.withResolvers(); pending.push(gate); return gate.promise; } } });
  const commit = seq => attention.heard({ kind: 'commit', seq, attention: { unread: seq, addressed: 0,
    waiting_on_me: 0, waiting_outcomes: 0, after: 20 + seq, waiting_marker: 'a', addressed_marker: 'b' } });
  commit(1);
  for (const seq of [1, 2]) {
    now += 5000;
    deadline();
    assert.equal(doc.title, '(' + seq + ') Inbox');
    assert.equal(attention.after, 4);
    commit(seq + 1);
    pending.shift().resolve({ instance_id: 'i', commit_seq: seq, unread: seq - 1, addressed: 0, latest_addressed: [] });
    await attention.running;
    assert.equal(doc.title, '(' + seq + ') Inbox');
  }
  assert.equal(attention.after, 4);
});
