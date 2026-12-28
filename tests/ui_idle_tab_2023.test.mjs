import test from 'node:test';
import assert from 'node:assert/strict';
import { changeWindows } from '../web/freshness.mjs';
import { recordedInvalidation } from '../web/recorded-refresh.mjs';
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
    covered_versions: scope === actor ? {} : { [scope.kind]: 2, notebook: 0 }, checkpoint: at(scope, 7),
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
  assert.deepEqual([...recordedInvalidation(windows)], ['topics']);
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
