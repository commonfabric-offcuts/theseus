import assert from 'node:assert/strict';
import { activeAskFor } from '../web/topic-state.mjs';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';
import { defer, fixture, test } from './ui_inline_wiring.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';
import { outline1163, press1163, star1163 } from './fixtures/starred_unread_1163.mjs';

test('2047 left topic title, dot, Ask and Return use the painted wait, then unread, then latest', t => {
  const item = { id: 't', workspace_id: 'w', title: 'Planning', list_position: 1, state: 'active',
    unread: 3, asks: [{ message_id: 'checking', actor_id: 'fold-reader', checking: true, since_ms: 1 },
      { message_id: 'snoozed', actor_id: 'fold-reader', since_ms: 1, until_ms: 10000 },
      { message_id: 'mine', actor_id: 'fold-reader', since_ms: 2 }], wait_counts: { questions: 1, to_accept: 0 } };
  const f = foldFixture({ workspaceId: 'w', rows: [item] });
  t.after(f.close);
  f.rail.outline = true;
  const link = f.rail.row(item);
  const press = (selector, detail = 1) => {
    const target = selector ? link.querySelector(selector) : link;
    assert.ok(target);
    link.onclick({ target, button: 0, detail, preventDefault() {} });
    return f.opens.at(-1);
  };
  assert.equal(link.dataset.href, '?topic=t&message=mine&land=waiting');
  const dot = link.querySelector('.rail-pip');
  link.getBoundingClientRect = () => ({ left: 33, right: 380, top: 10, bottom: 54 });
  dot.getBoundingClientRect = () => ({ left: 0, right: 4, top: 28, bottom: 36 });
  const tap = (clientX, clientY, target = dot) => {
    let cancelled = false;
    f.host.dispatch('touchend', { target, changedTouches: [{ clientX, clientY }], preventDefault() { cancelled = true; } });
    return cancelled;
  };
  assert.equal(tap(2, 32), false, 'the dot at the drawer edge keeps its native click');
  assert.equal(tap(15, 32), true, 'a gap tap retargeted to the dot stays blocked');
  assert.equal(tap(2, 37), true, 'below the dot is still a gap');
  assert.equal(tap(2, 32, link), true, 'the row cannot claim a tap outside itself');
  for (const selector of ['.topic-rail-title', '.rail-pip', '.rail-need', null])
    assert.deepEqual(press(selector, selector ? 1 : 0), ['t', 'Planning', 'mine', 'waiting']);
  const clear = { ...item, wait_counts: { questions: 0, to_accept: 0 } };
  assert.equal(f.rail.row(clear), link);
  for (const selector of ['.topic-rail-title', '.rail-pip'])
    assert.deepEqual(press(selector), ['t', 'Planning', null, 'unread']);
  f.rail.row({ ...clear, unread: 0 });
  for (const detail of [1, 0]) assert.deepEqual(press(null, detail), ['t', 'Planning', null, 'latest']);
  assert.equal(link.dataset.href, '?topic=t&at=latest');
  // A retained summary may know the count without carrying the Ask id.
  f.rail.row({ ...item, asks: [], wait_counts: undefined, rail_badges: {
    asks: 1, replies: 0, oldest_reply_id: null, oldest_reply_topic_id: null } });
  assert.equal(link.dataset.href, '?topic=t&at=waiting');
  for (const selector of ['.topic-rail-title', '.rail-pip', '.rail-need'])
    assert.deepEqual(press(selector), ['t', 'Planning', null, 'waiting']);
  assert.deepEqual(f.reads, []);
});

function stars(t) {
  const f = fixture(undefined, { activeAskFor }), row = outline1163(t), reads = [], moves = [];
  Object.assign(f.fresh, { dirty: new Map(), hasUnclassifiedContent: () => false });
  row.state.id = 't1';
  row.subject.outline.loadedTopic = () => ({ wait_counts: { questions: 1, to_accept: 0 } });
  const data = {
    topic_dossier_counts: { topic_id: 't1', counts: { open: 2, archived: 0, first_ask_id: 'foreign',
      waiting_roots: [{ root_id: 'other', answers: { asks: [['foreign', 1]] } },
        { root_id: 'root', answers: { asks: [['mine', 1]] } }] } },
    dossier_oldest_unread: { topic_id: 't1', root_id: 'root', oldest_unread: null },
    topic_messages: { items: ['root', 'latest'].map((id, seq) => ({
      id, seq: seq + 1, topic_id: 't1', stack_position: { root_id: 'root' } })) },
  };
  const api = f.runObservation('api');
  api.view = async (name, args) => {
    reads.push([name, structuredClone(args)]);
    assert.ok(data[name], name);
    return { instance_id: f.bootstrap.instance_id, ...await data[name] };
  };
  const app = f.runObservation(`(() => {
    const log = [];
    landOnMessage = async (id, options) => { log.push([id, options.dossier ? 'dossier' : options.starRoot]); return true; };
    return { openRailDestination, log, cancel: () => ++landingSerial };
  })()`);
  row.subject.outline.open = (target, title) => moves.push(app.openRailDestination(target, title));
  const paint = unread => row.paint([star1163('root', unread, unread ? 'oldest' : null)]);
  const press = (selector, detail = 1) => {
    const link = row.state.links.get('root'), target = selector ? link.querySelector(selector) : link;
    assert.ok(target);
    assert.ok(press1163(link, target, { detail }).defaultPrevented);
    return moves.at(-1);
  };
  return { f, app, paint, press, reads, data, row, actor: f.bootstrap.actor };
}

function residentStar(t) {
  const subject = stars(t), { f, data, app } = subject;
  f.views.messages.set('root', data.topic_messages.items[0]);
  f.views.dossierPaging = { topicId: 't1', replies: new Map([['root', null]]) };
  // The native jumps separately exercise the real painted-root check.
  f.runObservation("drawnStarredRoot = id => id === 'root' && freshness.enabled");
  const target = { kind: 'topic', id: 't1', message: 'root', land: 'dossier', drawnStarredDossier: () => true,
    starredDossier: { root: 'root', checkWait: false, current: () => true } };
  return { ...subject, target, jump: () => app.openRailDestination(target, 'Orchard') };
}

test('2047 complete resident stars use the newest sequence in their dossier twice, after Ask and unread', async t => {
  const { f, target, app, reads, jump } = residentStar(t);
  await jump();
  await jump();
  for (const [id, seq, root_id] of [['recent', 9, 'root'], ['older', 5, 'root'], ['elsewhere', 12, 'other']])
    f.views.messages.set(id, { id, seq, topic_id: 't1', stack_position: { root_id } });
  await jump();
  await jump();
  Object.assign(target, { land: true, message: 'older', starRoot: 'root' });
  await jump();
  assert.deepEqual(reads, []);
  target.starredDossier.checkWait = true;
  await jump();
  assert.deepEqual(reads.map(([name]) => name), ['topic_dossier_counts']);
  assert.deepEqual(structuredClone(app.log), [
    ['root', 'dossier'], ['root', 'dossier'], ['recent', 'root'], ['recent', 'root'], ['older', 'root'], ['mine', 'root'],
  ]);
});

test('2047 a live change revokes a painted zero Ask count and an old unread destination', async t => {
  const { f, row, app, reads, data, press, paint } = stars(t);
  row.subject.outline.loadedTopic = () => ({ wait_counts: { questions: 0 } });
  f.fresh.hasUnclassifiedContent = () => true;
  paint(0);
  await press('.ol-dossier-words');
  paint(1);
  await press('.unread-count');
  assert.deepEqual(reads.splice(0).map(([name]) => name), ['topic_dossier_counts', 'topic_dossier_counts']);
  data.topic_dossier_counts.counts.waiting_roots.pop();
  data.dossier_oldest_unread.oldest_unread = { id: 'new-unread', seq: 3 };
  await press(null, 0);
  assert.deepEqual(reads.splice(0), [
    ['topic_dossier_counts', { topic_id: 't1' }],
    ['dossier_oldest_unread', { topic_id: 't1', root_id: 'root' }],
  ]);
  f.fresh.hasUnclassifiedContent = () => false;
  row.state.stale = true;
  data.dossier_oldest_unread.oldest_unread = null;
  await press('.unread-count');
  data.topic_messages.items.pop();
  await press('.ol-dossier-words');
  assert.deepEqual(structuredClone(app.log), [
    ['mine', 'root'], ['mine', 'root'], ['new-unread', 'root'], ['latest', 'root'], ['root', 'dossier'],
  ]);
});

test('2047 a pending sidebar refresh invalidates Ask and unread even with a settled feed', async t => {
  const { row, app, reads, press, paint } = stars(t);
  row.subject.outline.loadedTopic = () => ({ wait_counts: { questions: 0 } });
  const sidebar = row.subject.outline.sidebarChanges = { pendingChange: { kind: 'commit' } };
  paint(0);
  await press('.ol-dossier-words');
  paint(1);
  await press('.unread-count');
  // A press queued while the topic is changing sees the retained rows
  // before the next run has attached its sidebar listener.
  row.subject.outline.retainedSidebar = { snapshot: {} };
  row.subject.outline.sidebarChanges = null;
  await press('.unread-count');
  row.subject.outline.retainedSidebar = null;
  row.subject.outline.sidebarChanges = sidebar;
  sidebar.pendingChange = null;
  await press('.unread-count');
  assert.deepEqual(reads.map(([name]) => name), Array(3).fill('topic_dossier_counts'));
  assert.deepEqual(structuredClone(app.log), [['mine', 'root'], ['mine', 'root'], ['mine', 'root'], ['oldest', 'root']]);
});

test('2047 incomplete or stale stars confirm the tail and a later gesture cancels that read', async t => {
  const { f, app, target, reads, data, jump } = residentStar(t);
  const paging = f.views.dossierPaging;
  data.topic_dossier_counts.counts.waiting_roots.pop();
  const confirm = async (pending = false) => {
    await jump();
    const expected = [['topic_messages', { topic_id: 't1', dossier_id: 'root', limit: 2 }]];
    if (pending) expected.unshift(['topic_dossier_counts', { topic_id: 't1' }],
      ['dossier_oldest_unread', { topic_id: 't1', root_id: 'root' }]);
    assert.deepEqual(reads.splice(0), expected);
    assert.deepEqual(structuredClone(app.log.splice(0)), [['latest', 'root']]);
  };
  paging.replies.delete('root');
  await confirm();
  paging.replies.set('root', 17);
  await confirm();
  paging.replies.set('root', null);
  paging.hasEvicted = true;
  await confirm();
  paging.hasEvicted = false;
  paging.topicId = 'previous';
  await confirm();
  paging.topicId = 't1';
  f.fresh.enabled = false;
  await confirm();
  f.fresh.enabled = true;
  for (const key of ['topic', 'acts', 'messages', 'dossier_move', 'removal:reply', 'withdrawal:reply', 'whisper:reply']) {
    f.fresh.dirty.set(key, {});
    await confirm(true);
    f.fresh.dirty.clear();
  }
  target.drawnStarredDossier = () => false;
  await confirm();
  const pending = defer(), page = data.topic_messages;
  data.topic_messages = pending.promise;
  const result = jump();
  f.runObservation('++readingGesture');
  pending.resolve(page);
  assert.equal(await result, false);
  assert.deepEqual(structuredClone(app.log), []);
});

test('2047 a starred row never picks a different dossier’s Ask, unread or newest', async t => {
  const { app, paint, press, data, reads, row } = stars(t);
  paint(2);
  for (const selector of ['.ol-dossier-words', '.unread-count', null]) await press(selector, selector ? 1 : 0);
  data.topic_dossier_counts.counts.waiting_roots.pop();
  for (const selector of ['.ol-dossier-words', '.unread-count']) await press(selector);
  row.subject.outline.loadedTopic = () => ({ wait_counts: { questions: 0, to_accept: 0 } });
  await press(null, 0);
  assert.equal(reads.length, 5, 'a confirmed zero and visible unread need no extra read');
  paint(0);
  for (const detail of [1, 0]) await press(null, detail);
  data.topic_messages.items.pop();
  await press(null);
  assert.deepEqual(structuredClone(app.log), [
    ['mine', 'root'], ['mine', 'root'], ['mine', 'root'], ['oldest', 'root'], ['oldest', 'root'], ['oldest', 'root'],
    ['latest', 'root'], ['latest', 'root'], ['root', 'dossier'],
  ]);
  assert.deepEqual(reads.at(-1), ['topic_messages', { topic_id: 't1', dossier_id: 'root', limit: 2 }]);
});

test('2047 mixed cover waits resolve only this reader’s active Ask in the chosen dossier', async t => {
  const { app, actor, data, paint, press, reads } = stars(t);
  paint(2);
  data.topic_dossier_counts.counts.waiting_roots.at(-1).answers = null;
  const ask = (message_id, extra) => ({ message_id, actor_id: actor, ...extra });
  data.topic = { topic: { id: 't1', asks: [ask('other', { actor_id: 'someone' }), ask('checked', { checking: true }),
    ask('hidden', { withheld: true }), ask('later', { until_ms: 100 }), ask('elsewhere'), ask('mixed')] } };
  data.stack_positions = { topic_id: 't1', items: [
    { message_id: 'elsewhere', stack_position: { root_id: 'other' } },
    { message_id: 'mixed', stack_position: { root_id: 'root' } }] };
  await press('.ol-dossier-words');
  assert.deepEqual(reads.at(-1), ['stack_positions', { topic_id: 't1', message_ids: ['elsewhere', 'mixed'] }]);
  assert.deepEqual(structuredClone(app.log), [['mixed', 'root']]);
});

test('2047 an older starred lookup cannot override a second press or navigate after cancellation', async t => {
  const { app, data, paint, press } = stars(t);
  const read = defer(), original = data.topic_dossier_counts;
  data.topic_dossier_counts = read.promise;
  paint(2);
  const pending = press('.ol-dossier-words');
  data.topic_dossier_counts = { ...original, counts: { ...original.counts, waiting_roots: [] } };
  await press('.unread-count');
  read.resolve(original);
  await pending;
  paint(0);
  const latest = press(null);
  app.cancel();
  await latest;
  const late = defer();
  data.topic_dossier_counts = late.promise;
  paint(1);
  const removed = press('.ol-dossier-words');
  paint(0);
  late.resolve({ ...original, counts: { ...original.counts, waiting_roots: [] } });
  await removed;
  assert.deepEqual(structuredClone(app.log), [['oldest', 'root']]);
});

test('2047 a star keeps its root through navigation and refuses ambiguous addresses', () => {
  const target = { kind: 'topic', id: 't', message: 'reply', land: true, starRoot: 'root' };
  const url = new URL(routeHref(structuredClone(target)), 'https://fixture/');
  assert.deepEqual(parseRoute(url), target);
  for (const land of ['waiting', 'dossier', null])
    assert.throws(() => routeHref({ ...target, land }));
  url.searchParams.delete('message');
  assert.throws(() => parseRoute(url));
});
