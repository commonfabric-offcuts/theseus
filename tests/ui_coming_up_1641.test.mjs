import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedView } from '../web/freshness.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';
import { paintSnoozed } from '../web/for-you-snoozed.mjs';
import { upcomingCommands, upcomingTarget, noticeTarget, upcomingTime } from '../web/coming-up.mjs';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';

const now = new Date(2026, 11, 22, 6).getTime();
const tomorrow = new Date(2026, 11, 23, 7).getTime();
const target = { root_id: 'root', action_id: 'forecast', cover_revision: 3 };
const action = { kind: 'action', topic_id: 't', workspace_id: 'w', topic_title: 'Harbor forecast',
  workspace_title: 'Harbor crews', what: 'Update the forecast', target, next_ms: tomorrow,
  can_run: true, can_skip: true, can_pause: true, waiting: false };
const waiting = { ...action, waiting: true, next_ms: now, ask_id: 'ask' };
const wiki = { ...action, kind: 'wiki', what: 'Harbor routes', target: { wiki_id: 'wiki-id' }, can_skip: false };
const research = { ...wiki, kind: 'research', what: 'Compost suppliers', target: { wiki_id: 'wiki-research' } };
const notice = { workspace_id: 'w', topic_id: 't', root_id: 'root', action_id: 'forecast', reply_id: 'reply', text: action.what, outcome: 'done', owner: 'neon' };

function setup() {
  const doc = escapeDocument(), host = doc.createElement('section'), actions = [];
  doc.body.append(host);
  const choices = { learn() {}, state() {}, staleState() {}, choose(row, index) { actions.push([row.ask_id, row.revision, index]); } };
  const options = { reader: 'reader', choices, now: () => now, act: async (op, item) => actions.push([op, item]), open: async () => {} };
  const paint = (...items) => paintSnoozed(host, { total: 57, items }, id => id, 'saved', () => true, options);
  return { paint, host, actions, doc };
}

test('reader fold keeps its count, in-place menu, exact labels and permission gates', async () => {
  const { paint, host, actions } = setup();
  paint(action, wiki, research);
  assert.equal(host.querySelector('.for-you-group button').textContent, 'Coming up · 57');
  const [row, records, learns] = host.querySelectorAll('.snoozed-row');
  assert.equal(row.querySelector('time').textContent, 'Wed 7:00 AM');
  assert.equal(upcomingTime(now, now), '6:00 AM');
  const menu = row.querySelector('.upcoming-more');
  menu.onclick();
  assert.equal(menu.getAttribute('aria-expanded'), 'true');
  assert.equal(row.querySelector('.upcoming-skip').textContent, 'Skip Wed 7:00 AM');
  paint(research, action, wiki);
  assert.ok(host.querySelectorAll('.snoozed-row')[1] === row);
  assert.equal(menu.getAttribute('aria-expanded'), 'true');
  assert.ok(!records.querySelector('.upcoming-run'));
  assert.ok(learns.querySelector('.upcoming-run'));
  assert.equal(learns.querySelector('.upcoming-skip'), null);
  // Scrolling an opened menu into view may put a choice under the
  // user's previous tap. Ignore the second click of a double-tap.
  await row.querySelector('.upcoming-skip').onclick({ detail: 2 });
  assert.deepEqual(actions, []);
  await row.querySelector('.upcoming-skip').onclick({ detail: 1 });
  assert.deepEqual(actions, [['skip', action]]);
  paint({ ...action, can_run: false, can_skip: false, can_pause: false });
  assert.equal(host.querySelector('.snoozed-row button'), null);
  await row.querySelector('.upcoming-run').onclick();
  assert.equal(actions.length, 1);
});

test('a waiting row has only the linked Ask choices and preserves them across a time refresh', async () => {
  const { paint, host, actions } = setup();
  paint(waiting);
  const row = host.querySelector('.snoozed-row');
  assert.equal(row.querySelector('.upcoming-wait').textContent, 'waiting on you');
  const buttons = row.querySelectorAll('button[data-option]');
  assert.equal(row.querySelector('.ask-choice-other'), null);
  assert.deepEqual(buttons.map(b => b.dataset.option), ['Run', 'Skip']);
  paint({ ...waiting, next_ms: now + 1000 });
  assert.ok(host.querySelector('.snoozed-row') === row);
  await buttons[1].onclick({ stopPropagation() {} });
  assert.deepEqual(actions, [['ask', 1, 1]]);
  paint({ ...waiting, ask_id: 'replacement' });
  await buttons[0].onclick({ stopPropagation() {} });
  assert.equal(actions.length, 1);
});

test('row and notice destinations survive a round trip and name the exact dossier, Ask, Wiki or failure', () => {
  for (const route of [upcomingTarget(action), upcomingTarget(wiki), upcomingTarget(waiting),
      upcomingTarget({ ...action, kind: 'snooze', target: { message_id: 'wake', snooze_kind: 'ask' } }),
      noticeTarget(notice), noticeTarget({ ...notice, outcome: 'failed' })]) {
    assert.deepEqual(parseRoute(new URL(routeHref(route), 'https://example.invalid')), route);
  }
  assert.equal(upcomingTarget(waiting).message, 'ask');
  assert.equal(upcomingTarget(wiki).wiki, 'wiki-id');
  assert.deepEqual(noticeTarget(notice), { kind: 'topic', id: 't', message: 'reply' });
  assert.deepEqual(upcomingTarget({ kind: 'snooze', topic_id: 't', target: { message_id: 'payload', snooze_kind: 'preview' } }),
    { kind: 'topic', id: 't', message: 'payload' });
  assert.equal(noticeTarget({ ...notice, outcome: 'failed' }).choice, 'reply');
});

function service() {
  const requests = [], reads = [];
  const state = { instance_id: 'i', authority: { authority_id: 'a', authority_epoch: 2 } };
  const config = { binding: () => state, read: async (kind, args) => {
    reads.push([kind, args]);
    if (kind === 'knowledge_wiki') return { topic_revision: 9, can_update: true, wiki: { id: args.wiki_id, topic_id: 't',
      keeper_id: 'neon', purpose: 'learns', next_due_ms: tomorrow, cadence: 'daily', ...config.wiki } };
    return { root_id: 'root', topic_id: 't', cover_revision: 3,
      cover: { actions: [{ id: 'forecast', text: action.what, ...config.action }] } };
  }, command: async (request, settle) => {
    config.check = settle;
    requests.push(structuredClone(request));
    const result = { ...target, reply_id: 'reply', changed: true, run_message_id: 'run', message_id: 'ask',
      wiki_id: 'wiki-research', topic_revision: 10, keeper_tell: { keeper_id: 'neon', message_id: 'told' } };
    return { ...request, result, status: 'committed', recorded: true, ...config.override };
  } };
  const act = upcomingCommands(config);
  return { config, state, requests, reads, send: (op, item, current = () => true) => act(op, item, current) };
}

test('run and schedule commands pin the visible root, action, revision and skipped slot', async () => {
  const { send, requests, config } = service();
  for (const op of ['run', 'skip', 'pause']) await send(op, action);
  assert.deepEqual(requests.map(r => r.kind), ['action.run', 'action.schedule', 'action.schedule']);
  assert.deepEqual(requests.map(r => r.args.schedule), [undefined, { skip_next_ms: tomorrow }, { paused: true }]);
  for (const request of requests) {
    assert.equal(request.expected.cover_revision, 3);
    assert.equal(request.target.message_id, 'root');
    assert.equal(request.args.action_id, 'forecast');
  }
  config.action = { risky: 'Check before launch' };
  assert.equal((await send('run', action)).act, 'cover-confirm');
  await send('run', action, () => false);
  assert.equal(requests.length, 3);
});

test('opening a notice only clears the selected result', async () => {
  const { send, requests } = service();
  await assert.doesNotReject(send('seen', notice));
  assert.deepEqual(requests.map(r => [r.kind, r.target.message_id, r.expected.message_revision, r.args]), [
    ['action.notice_seen', 'root', undefined, { action_id: 'forecast', reply_id: 'reply' }]]);
});

test('an uncertain run retries the same operation and a wrong receipt cannot confirm a different result', async () => {
  const { send, config, requests, state } = service();
  config.override = { operation_id: 'other' };
  await assert.rejects(send('run', action));
  config.override = { result: { action_id: 'other' } };
  await assert.rejects(send('run', action));
  config.override = {};
  await send('run', action);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[0], requests[2]);
  await send('run', action);
  assert.notEqual(requests[3].operation_id, requests[0].operation_id);
  config.override = { recorded: false };
  await assert.rejects(send('skip', action));
  state.authority.authority_epoch++;
  await assert.rejects(send('skip', action));
  assert.equal(requests.length, 5);
});

test('Research uses its current keeper and Wiki pause checks the current topic version and time', async () => {
  const { send, config, requests } = service();
  await send('run', research);
  await send('pause', research);
  assert.deepEqual(requests.map(r => [r.kind, r.args, r.expected.topic_revision]), [
    ['wiki.tell_keeper', { keeper_id: 'neon', ask_again: true }, undefined],
    ['wiki.update', { cadence: 'paused' }, 9]]);
  config.wiki = { cadence: 'weekly', schedule_explicit: false };
  await assert.rejects(send('run', research));
  config.wiki = { next_due_ms: tomorrow + 1 };
  await assert.rejects(send('pause', research));
  assert.equal(requests.length, 2);
});

test('Records Run needs its own capability and both kinds send only ask_again on capable Core', async () => {
  const { paint, host } = setup(), { config, send, reads, requests } = service();
  const records = { ...wiki, can_ask_again: true };
  paint(wiki);
  assert.equal(host.querySelector('.upcoming-run'), null);
  await assert.rejects(send('run', wiki));
  paint(records);
  assert.ok(host.querySelector('.upcoming-run'));
  config.override = { result: { wiki_id: 'wiki-id', changed: false, keeper_tell: { keeper_id: 'k', message_id: 'm' } } };
  await send('run', records);
  config.override = {};
  await send('run', { ...research, can_ask_again: true });
  assert.deepEqual(reads, []);
  assert.deepEqual(requests.map(r => [r.kind, r.target, r.args]), [
    ['wiki.tell_keeper', records.target, { ask_again: true }],
    ['wiki.tell_keeper', research.target, { ask_again: true }]]);
  paint({ ...records, can_run: false });
  assert.equal(host.querySelector('.upcoming-run'), null);
  await assert.rejects(send('run', { ...records, can_run: false }));
});

test('a mounted replacement cannot race or change an uncertain schedule update', async () => {
  const { send, requests, config } = service();
  config.override = { status: 'rejected', recorded: false, error: { retryable: false, code: 'REQUEST_UNCONFIRMED' } };
  const inFlight = assert.rejects(send('skip', action), /unconfirmed/);
  await assert.rejects(send('pause', action), /progress/);
  await inFlight;
  await assert.rejects(send('pause', action), /previous choice/);
  config.override = {};
  await send('skip', { ...action });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('a stale preflight or a changed cover cannot run and an explicit warning opens only the cover', async () => {
  const { send, requests, config, reads } = service();
  assert.equal((await send('run', { ...action, risky: true })).act, 'cover-confirm');
  assert.equal(reads.length, 0);
  let current = true;
  const pending = send('run', action, () => current);
  current = false;
  await pending;
  config.action = { text: 'Different' };
  await assert.rejects(send('run', action), /changed/);
  assert.deepEqual(requests, []);
});

function windowFixture() {
  const doc = escapeDocument(), reads = [], arrivals = [], timers = new Map();
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, reader: 'reader', workspace: 'w', topic: { id: 't' }, scope: { everywhere: false }, phone: { matches: false },
    desktop: { matches: true },
    win: { setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); } },
    now: () => now, rows: new Map(), readRows: new Map(), thumbAnswers: new Map(), listeners: new AbortController(),
    dismissed: new Map(), serial: 0, pages: 1, actionEpoch: 0, nameOf: id => id, available: () => true,
    paint() {}, arrivals: { reset() {}, observe(items) { arrivals.push(items); } },
    read: async () => ({ count: 0, items: [], action_notices: [notice, { ...notice, reply_id: 'error', outcome: 'failed' }],
      next_cursor: null }),
    upcoming: { read: async (view, args) => { reads.push([view, args]); return { total: 57, items: [action] }; } },
  });
  return { panel, reads, arrivals, timers };
}

test('one reader page after first paint, notices are separate from waits, arrivals and pagination', async () => {
  const { panel, reads, arrivals, timers } = windowFixture();
  await panel.load();
  assert.deepEqual(reads, [['coming_up', { scope: 'reader', limit: 50 }]]);
  assert.deepEqual(arrivals, [[]]);
  assert.equal(panel.snoozed.total, 57);
  assert.equal(panel.count, 0);
  const rows = [...panel.rows.values()];
  assert.deepEqual(rows.map(r => r.element.querySelector('a').textContent),
    ['Update the forecast is done · neon', 'Update the forecast failed · Show why']);
  assert.deepEqual(panel.scopeCounts(rows), { here: '0', elsewhere: '0' });
  assert.equal(panel.hasActionNotices, true);
  assert.equal(timers.size, 1);
  await panel.load([10, 0, 1]);
  assert.equal(panel.rows.size, 2);
  assert.equal(reads.length, 1);
  panel.upcoming.read = async () => ({ total: 0, items: [] });
  await panel.load();
  assert.equal(panel.hasSnoozed, false);
  assert.equal(panel.hasActionNotices, true);
  assert.equal(timers.size, 0);
  panel.read = async () => ({ count: 0, items: [], next_cursor: null });
  await panel.load();
  assert.equal(panel.hasActionNotices, false);
});

test('live results update the window independently of waits while Coming up stays populated', async () => {
  const { panel } = windowFixture();
  panel.workspaceIds = ['other', 'w'];
  const elsewhere = { ...notice, reply_id: 'elsewhere', workspace_id: 'other' };
  let results = [elsewhere];
  panel.read = async () => ({ count: 0, items: [], action_notices: results, next_cursor: null });
  await panel.load();
  assert.equal(panel.hasActionNotices, true);
  assert.equal(panel.hasSnoozed, true);
  assert.equal(panel.rows.size, 1);
  for (const outcome of ['done', 'failed']) {
    results = [elsewhere, { ...notice, outcome }];
    await panel.load();
    await panel.load([10, 0, 1]);
    assert.equal(panel.rows.size, 2);
    assert.equal(panel.count, 0);
    results = [elsewhere];
    await panel.load();
    assert.equal(panel.rows.size, 1);
    assert.equal(panel.hasSnoozed, true);
  }
});

test('Checking and deadlines elsewhere remain separate from waits beside future entries', async () => {
  const { panel } = windowFixture();
  for (const counts of [{ checking_count: 1 }, { elsewhere_deadlines: 1 }]) {
    const empty = { count: 0, items: [], checking: [], checking_count: 0, next_cursor: null };
    panel.read = async () => ({ ...empty, ...counts });
    await panel.load();
    assert.equal(panel.hasChecking, Boolean(counts.checking_count));
    assert.equal(panel.elsewhereDeadlines, counts.elsewhere_deadlines ?? 0);
    assert.equal(panel.count, 0);
    panel.read = async () => empty;
    await panel.load();
    assert.equal(panel.hasSnoozed, true);
    assert.equal(panel.hasChecking, false);
    assert.equal(panel.elsewhereDeadlines, 0);
  }
});

test('a delayed notice acknowledgement respects a dismissed phone sheet and can outlive its own row', async () => {
  for (const dismissed of [true, false]) {
    const { panel } = windowFixture();
    await panel.load();
    panel.phone.matches = true;
    panel.sheet = { open: true };
    const [row] = panel.rows.values();
    panel.doc.body.append(row.element);
    const destinations = [];
    let finish;
    panel.sendUpcoming = () => new Promise(resolve => { finish = resolve; });
    panel.followLink = async target => { destinations.push(target); };
    panel.refresh = () => {};
    const opening = row.element.querySelector('a').onclick({ preventDefault() {} });
    panel.rows.clear();
    row.element.remove();
    if (dismissed) panel.sheet.open = false;
    finish();
    await opening;
    assert.deepEqual(destinations, dismissed ? [] : [noticeTarget(notice)]);
  }
});

test('a late reader page cannot replace a newer result, and lost access cannot resurrect timers', async () => {
  const { panel } = windowFixture();
  let finish;
  panel.upcoming.read = () => new Promise(resolve => { finish = resolve; });
  const stale = panel.readUpcoming();
  panel.upcoming.read = async () => ({ total: 1, items: [action] });
  await panel.readUpcoming();
  finish({ total: 1, items: [waiting] });
  await stale;
  assert.deepEqual(panel.snoozed.items, [action]);
  const fallback = { count: 1, items: [{ message_id: 'wake', asked_by: 'Lee', line: 'Later?', until_ms: tomorrow }] };
  panel.upcoming.read = async () => { throw Error('Temporarily unavailable'); };
  await panel.readUpcoming(fallback);
  assert.equal(panel.snoozed.items[0].target.message_id, 'wake');
  panel.fence = () => { panel.fenced = true; panel.snoozed = null; };
  panel.upcoming.read = async () => { throw Object.assign(Error('Lost access'), { code: 'FORBIDDEN' }); };
  await panel.readUpcoming(fallback);
  assert.ok(panel.fenced);
  assert.equal(panel.snoozed, null);
});

test('a missing or foreign instance never paints a schedule or displaces the local timer', async () => {
  const { panel } = windowFixture();
  const fallback = { count: 1, items: [{ message_id: 'wake', asked_by: 'Lee', line: 'Later?', until_ms: tomorrow }] };
  for (const instance_id of [undefined, 'other', 'here']) {
    panel.upcoming.read = async () => checkedView({ instance_id, items: [action], total: 1 }, 'here');
    await panel.readUpcoming(fallback);
    assert.deepEqual(panel.snoozed.items.map(item => item.kind), [instance_id === 'here' ? 'action' : 'snooze']);
  }
});

test('Check again retires only the verified operation and cannot drop its replacement', async () => {
  const { send, requests, config } = service();
  config.override = { status: 'unknown', recorded: false };
  await assert.rejects(send('run', action), /unconfirmed/);
  const check = config.check;
  const saved = { ...requests[0], status: 'committed', recorded: true,
    result: { ...target, run_message_id: 'run' } };
  assert.equal(check({ ...saved, operation_id: 'wrong' }), false);
  await assert.rejects(send('pause', action), /previous choice/);
  assert.equal(check(saved), true);
  await assert.rejects(send('pause', action), /unconfirmed/);
  check(saved);
  config.override = {};
  await send('pause', { ...action, target: { cover_revision: 3, action_id: 'forecast', root_id: 'root' } });
  assert.deepEqual(requests[1], requests[2]);
  assert.notEqual(requests[0].operation_id, requests[1].operation_id);
});

test('a projected risk flag saves the cover read and a changed flag retires the old button', async () => {
  const { send, reads, requests } = service();
  const safe = { ...action, risky: false }, warned = { ...action, risky: true };
  await send('run', safe);
  assert.equal((await send('run', warned)).act, 'cover-confirm');
  assert.deepEqual(reads, []);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].expected.cover_revision, target.cover_revision);
  const { paint, host, actions } = setup();
  paint(safe);
  const old = host.querySelector('.upcoming-run');
  paint(warned);
  await old.onclick();
  assert.deepEqual(actions, []);
  await host.querySelector('.upcoming-run').onclick();
  assert.deepEqual(actions, [['run', warned]]);
});

test('menu choices cannot skip a later occurrence or pause a newly read schedule', async () => {
  const { paint, host, actions } = setup();
  paint(action);
  host.querySelector('.upcoming-more').onclick();
  const skip = host.querySelector('.upcoming-skip'), pause = host.querySelector('.upcoming-pause');
  paint({ ...action, next_ms: tomorrow + 60000 });
  await skip.onclick();
  await pause.onclick();
  assert.deepEqual(actions, []);
  assert.equal(host.querySelector('.upcoming-more').getAttribute('aria-expanded'), 'false');
});

test('a slow result notice cannot navigate a reopened sheet', async () => {
  const { panel } = windowFixture();
  await panel.load();
  panel.phone.matches = true;
  panel.sheet = { open: true };
  panel.sheetSession = {};
  const [row] = panel.rows.values();
  panel.doc.body.append(row.element);
  let finish;
  panel.sendUpcoming = () => new Promise(resolve => { finish = resolve; });
  const destinations = [];
  panel.followLink = async target => { destinations.push(target); };
  panel.refresh = () => {};
  const opening = row.element.querySelector('a').onclick({ preventDefault() {} });
  panel.sheetSession = {};
  finish();
  await opening;
  assert.deepEqual(destinations, []);
});

test('a failed notice opens the matching history line even after another failure', async () => {
  const { drawCoverActions, focusCoverAction } = await import('../web/cover-actions.mjs');
  const { miniDocument } = await import('./fixtures/mini_dom.mjs');
  const doc = miniDocument(), section = doc.byId('section'), host = doc.createElement('div');
  host.className = 'cover-actions';
  section.append(host);
  const reads = [];
  const runs = ['latest', 'reply'].map((id, i) => ({
    outcome: 'failed', at_ms: now - i, run_message_id: 'run-' + id,
    reply_message_id: id, reply_source: { kind: 'message', id },
  }));
  drawCoverActions(doc, host, { revision: 3, actions: [{ id: 'forecast', text: action.what, owner: 'neon', runs }] },
    { viewer: 'reader', topicId: 't', rootId: 'root', nameOf: id => id },
    { canRun: () => false, readReply: async ref => {
      reads.push(ref.id);
      return { source_ref: ref, topic_id: 't', body: 'Buoy is offline.\nRepair booked.' };
    } });
  const row = host.querySelector('.cover-action');
  row.getClientRects = () => [{}];
  const route = noticeTarget({ ...notice, outcome: 'failed' });
  assert.equal(focusCoverAction(section, 'root', { ...route, choice: 'gone' }), false);
  assert.equal(row.querySelector('.cover-history'), null);
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { scrollIntoView() {} });
  assert.equal(focusCoverAction(section, 'root', route), true);
  assert.equal(focusCoverAction(section, 'root', route), true);
  await Promise.resolve();
  const lines = row.querySelectorAll('.cover-history-line');
  assert.equal(lines[0].querySelector('.cover-action-detail'), null);
  assert.match(lines[1].text, /Repair booked/);
  assert.deepEqual(reads, ['reply']);
});
