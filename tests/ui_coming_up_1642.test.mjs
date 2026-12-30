import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { clockLines, comingWhen } from '../web/coming-up-clock.mjs';
import { comingDestination, readComingUp } from '../web/wheelhouse-coming-up.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';
import { parseRoute, routeHref, TopicPages } from '../web/topic-navigation.mjs';
import { drawCoverActions, focusCoverAction } from '../web/cover-actions.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const now = new Date(2026, 11, 22, 16).getTime();
const ask = { kind: 'snooze', topic_id: 't', topic_title: 'Harbor forecast', workspace_id: 'w',
  next_ms: now + 40 * 60000, what: 'Avery: Check the tide?', target: { message_id: 'm-ask', snooze_kind: 'ask' } };
const action = { ...ask, kind: 'action', next_ms: new Date(2026, 11, 23, 7).getTime(),
  what: 'Update the forecast', target: { root_id: 'm-root', action_id: 'tide' } };
const wiki = { ...ask, kind: 'wiki', what: 'Harbor routes', next_ms: action.next_ms + 900000, target: { wiki_id: 'wiki-id' } };
const topic = { id: 't', title: 'Harbor forecast', workspace_id: 'w', list_position: 1, home: null, state: 'active', archived: false };

test('1642 the rail uses local calendar days, preserves input order and takes the first three by due time', () => {
  const items = [wiki, action, { ...wiki, next_ms: wiki.next_ms + 1 }, ask];
  assert.deepEqual(clockLines(items, now).map(({ what, when }) => what + ' · ' + when), ['Snoozed ask · 4:40 PM', 'Update the forecast · Wed 7:00 AM', 'Harbor routes wiki · Wed 7:15 AM']);
  assert.equal(items[0], wiki);
  assert.equal(comingWhen(action, action.next_ms), '7:00 AM');
  assert.equal(clockLines([]), null);
  assert.equal(clockLines(undefined), null);
});

test('1642 only the rail names kinds and never mistakes a waiting action for a snooze', () => {
  const waiting = { ...action, waiting: true, ask_id: 'm-confirm' };
  const research = { ...wiki, kind: 'research', what: 'Wind forecasts' };
  const items = [{ ...ask, snooze_kind: 'ask' }, waiting, research];
  const f = foldFixture({ workspaceId: 'w', rows: [] });
  try {
    f.rail.outline = true;
    const mark = f.rail.row({ ...topic, coming_up: items }).querySelector('.topic-rail-clock');
    const labels = mark.title.split('\n');
    assert.equal(labels.length, 3);
    assert.ok(labels[0].startsWith('Snoozed ask · '));
    assert.equal(labels[1], 'Update the forecast · waiting on you');
    assert.ok(labels[2].startsWith('Wind forecasts research · '));
    assert.equal(mark.getAttribute('aria-label'), 'Coming up: ' + labels.join('; '));
    assert.deepEqual(mark.querySelector('.topic-clock-tip').children.map(line =>
      line.dataset.what + line.dataset.when), labels);
    assert.equal(ask.what, 'Avery: Check the tide?');
    assert.deepEqual(f.reads, []);
  } finally { f.close(); }
  assert.equal(clockLines([{ ...ask, snooze_kind: 'preview' }], now)[0].what, 'Snoozed preview');
  const labels = clockLines([{ ...ask, kind: undefined }, { ...wiki, what: 'Coastal Wiki' },
    { ...research, what: 'Wind research' }], now).map(row => row.what);
  assert.deepEqual(labels, [ask.what, 'Coastal Wiki', 'Wind research']);
});

test('1642 refresh, removal and reappearance change only the clock on the same rail link with zero reads', t => {
  const row = {
    ...topic, unread: 1, needs_you: 2, wait_counts: { questions: 2, to_accept: 0 },
    coming_up: [ask, action],
  };
  // Set the outline mode before the row first enters the link cache.
  const f = foldFixture({ workspaceId: 'w', rows: [] });
  t.after(f.close);
  f.rail.outline = true;
  const link = f.rail.row(row), mark = () => link.querySelector('.topic-rail-clock');
  const first = mark();
  assert.equal(link.children[0].className, 'topic-rail-title');
  assert.equal(link.children[1], first);
  assert.ok(link.querySelector('.rail-pip'));
  assert.ok(link.querySelector('.rail-need'));
  assert.equal(first.children[0].getAttribute('title'), '');
  assert.equal(first.children[0].children[0].getAttribute('width'), '12');
  assert.equal(first.getAttribute('aria-label'), 'Coming up: ' + first.title.replace('\n', '; '));
  assert.equal(f.rail.row(row), link);
  assert.equal(mark(), first);
  for (let i = 0; i < 2; i++) {
    f.rail.row({ ...row, coming_up: [] });
    assert.equal(mark(), null);
    assert.equal(f.rail.row({ ...row, coming_up: [{ ...action, waiting: true, ask_id: 'm-confirm' }] }), link);
    assert.equal(mark().title, 'Update the forecast · waiting on you');
    assert.equal(mark().getAttribute('aria-label'), 'Coming up: Update the forecast · waiting on you');
  }
  assert.deepEqual(f.reads, []);
});

test('1642 newer attention never shadows the latest clock projection or resurrects a dropped clock', () => {
  const pages = new TopicPages('i', 'w', { ...topic, wait_counts_at: 8, coming_up: [ask] });
  for (const value of [[wiki], [], undefined]) {
    pages.accept({ instance_id: 'i', read_ms: 7, items: [{ ...topic, ...(value && { coming_up: value }) }], next_cursor: null });
    assert.deepEqual(pages.items[0].coming_up, value);
  }
});

test('1642 coming destinations round trip without running commands, including preview and research', () => {
  const destination = row => parseRoute(new URL(routeHref(comingDestination(row)), 'https://example.test'));
  const target = { kind: 'topic', id: 't' };
  assert.deepEqual(destination(ask), { ...target, message: 'm-ask', land: 'question' });
  assert.deepEqual(destination({ ...ask, target: { message_id: 'm-file', snooze_kind: 'preview' } }),
    { ...target, message: 'm-file', land: 'preview' });
  assert.deepEqual(destination(wiki), { ...target, wiki: 'wiki-id' });
  assert.deepEqual(destination({ ...wiki, kind: 'research' }), destination(wiki));
  assert.deepEqual(destination(action), { ...target, message: 'm-root', land: 'dossier', act: 'schedule', choice: 'tide' });
  for (const invalid of [{ land: true }, { choice: '' }, { message: '' }, { act: 'action.run' }])
    assert.throws(() => routeHref({ ...destination(action), ...invalid }));
});

test('1642 wrong-scope responses never populate the Wheelhouse', async () => {
  for (const scope of [{ workspaceId: 'wrong' }, { topicId: 'elsewhere' }])
    assert.equal(await readComingUp({ ...scope, read: async () => ({ items: [action], total: 1 }) }), null);
});

const turn = () => new Promise(resolve => setImmediate(resolve));
function wheelhouseFixture(workspace) {
  const doc = miniDocument(), host = doc.byId('host'), opened = [], calls = [];
  const make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  let resolve;
  const upcoming = () => new Promise(done => { resolve = done; });
  const card = new TopicWheelhouse({
    ...(workspace ? { workspaceId: 'w' } : { topicId: 't' }), viewer: 'reader',
    authority: () => ({ authority_id: 'a', authority_epoch: 1 }), bootstrap: { instance_id: 'i', actor: 'reader', authority: { authority_epoch: 1 } },
    hold: paint => paint(), feedRows: async () => ({ items: [], total: 0 }),
    current: () => true, context: () => ({ title: 'Harbor', readOnly: true, participants: [] }),
    openDestination: target => opened.push(target), openComingUp: button => opened.push(button),
    read: async (view, args) => {
      if (view === 'coming_up') { calls.push(args); return upcoming(); }
      return { ...args, pulse: null, asks: [], heartbeat: { writer_id: null } };
    },
  });
  return { card, doc, host, opened, calls, get finish() { return resolve; } };
}

for (const workspace of [false, true]) test('1642 ' + (workspace ? 'outcome' : 'topic') + ' before first summary, with an independent late read', async () => {
  const fixture = wheelhouseFixture(workspace);
  const { card, host, opened, calls } = fixture;
  card.showFeed(host);
  await turn();
  assert.ok(host.querySelector('.wheelhouse'), 'summary should paint before the schedule arrives');
  assert.deepEqual(calls, [{ scope: workspace ? { kind: 'workspace', id: 'w' } : { kind: 'topic', id: 't' }, limit: 3 }]);
  fixture.finish({ items: [ask, action, wiki], total: 5 });
  await turn();
  const section = host.querySelector('.wh-upcoming');
  assert.equal(section.querySelector('.wh-label').text, workspace ? 'Coming up · 5' : 'Coming up');
  assert.equal(section.parent.children[section.parent.children.indexOf(section) - 1].className, workspace ? 'wh-empty' : 'wh-moving');
  const rows = section.querySelectorAll('.wh-upcoming-row');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.querySelector('.wh-upcoming-where').text), ['snoozed ask', 'cover action', 'wiki run']);
  assert.equal(rows[0].querySelector('.wh-upcoming-what').text, (workspace ? 'Harbor forecast · ' : '') + 'Check the tide?');
  assert.equal(rows[1].querySelector('.wh-upcoming-what').text, (workspace ? 'Harbor forecast · ' : '') + action.what);
  const more = section.querySelector('button.wh-upcoming-more');
  assert.equal(more.text, '2 more in For you ›');
  more.onclick();
  for (const row of rows) {
    row.onclick({ button: 0, metaKey: true });
    row.onclick({ button: 0, preventDefault() {} });
  }
  assert.deepEqual(opened, [more, ...[ask, action, wiki].map(comingDestination)]);
  card.refresh();
  await turn();
  const stale = fixture.finish;
  card.refresh();
  await turn();
  fixture.finish({ items: [], total: 0 });
  await turn();
  stale({ items: [action], total: 1 });
  await turn();
  assert.equal(host.querySelector('.wh-upcoming'), null);
  more.onclick();
  assert.equal(opened.length, 4);
  card.clear();
});

for (const workspace of [false, true]) for (const more of [false, true])
  test('1642 ' + (workspace ? 'outcome' : 'topic') + ' retains ' + (more ? 'More' : 'reminder') + ' focus after a late refresh', async t => {
    const fixture = wheelhouseFixture(workspace);
    const { card, doc, host } = fixture;
    t.after(() => card.clear());
    const page = { items: [ask, action, wiki], total: 5 };
    const target = () => more ? host.querySelector('.wh-upcoming-more') : host.querySelectorAll('.wh-upcoming-row')[1];
    card.showFeed(host);
    fixture.finish(page);
    await turn();
    for (const late of [true, false]) {
      const old = target();
      old.focus();
      card.refresh();
      if (late) await turn();
      fixture.finish(page);
      await turn();
      assert.notEqual(old, target());
      assert.ok(doc.activeElement === target(), 'focus follows the same key on the new card');
    }
    card.refresh();
    await turn();
    const outside = doc.byId('elsewhere');
    outside.focus();
    fixture.finish(page);
    await turn();
    assert.ok(doc.activeElement === outside, 'the reader moved on while the schedule was loading');

    target().focus();
    card.refresh();
    await turn();
    const stale = fixture.finish;
    card.refresh();
    await turn();
    stale(page);
    await turn();
    assert.equal(host.querySelector('.wh-upcoming-row'), null);
    fixture.finish({ items: [wiki, ask, action], total: 4 });
    await turn();
    const match = more ? target() : host.querySelectorAll('.wh-upcoming-row')[2];
    assert.ok(doc.activeElement === match, 'an overlapping refresh preserves the destination even after reordering');

    card.refresh();
    await turn();
    fixture.finish({ items: [wiki], total: 1 });
    await turn();
    assert.ok(!host.contains(doc.activeElement), 'never substitute a different reminder');
    card.refresh();
    await turn();
    fixture.finish(page);
    await turn();
    assert.ok(!host.contains(doc.activeElement), 'a removed target cannot recapture focus later');
  });

test('1642 the exact live chip wins, with the matching row as fallback and no clicks', () => {
  const doc = miniDocument(), sheet = doc.byId('cover'), host = doc.createElement('div');
  host.className = 'cover-actions';
  sheet.append(host);
  const actions = ['tide', 'weather'].map(id => ({ id, owner: 'agent', text: 'Update forecast', open: null, runs: [] }));
  drawCoverActions(doc, host, { revision: 8, actions }, { nameOf: id => id, rootId: 'm-root' });
  const row = host.querySelectorAll('.cover-action')[1];
  const focus = (sheet, choice, root = 'm-root') => focusCoverAction(sheet, root, { act: 'schedule', choice });
  for (const entry of host.querySelectorAll('.cover-action')) entry.getClientRects = () => [{}];
  row.scrollIntoView = () => {};
  assert.equal(focus(sheet, 'weather', 'wrong-root'), false);
  assert.ok(focus(sheet, 'weather'));
  assert.equal(doc.activeElement, row);
  const chip = doc.createElement('button');
  chip.dataset.scheduleAction = 'weather';
  chip.click = () => assert.fail('must not click the chip');
  chip.getClientRects = () => [{}];
  chip.scrollIntoView = () => {};
  row.append(chip);
  assert.ok(focus(sheet, 'weather'));
  assert.equal(doc.activeElement, chip);
  assert.equal(focus(sheet, 'withdrawn'), false);
  assert.equal(focus(null, 'weather'), false);
});

test('1642 opening For you unfolds its reader group once and respects a later focus change', () => {
  const opener = {}, active = {}, doc = { activeElement: active };
  let folded = true, scrolls = 0;
  const rings = [];
  const toggle = { getAttribute: () => String(!folded), click: () => { folded = !folded; },
    focus: options => { doc.activeElement = toggle; rings.push(options.focusVisible); }, scrollIntoView: () => scrolls++ };
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, openOutcome: () => true, scope: { opener }, refresh: () => {}, readWorkspace: () => 'w', loadedWorkspace: 'w',
    snoozedSection: { querySelector: () => toggle }, snoozed: { count: 2, total: 2 },
  });
  panel.openComingUp(opener, false);
  panel.openComingUp(opener, true);
  assert.deepEqual(rings, [false, true]);
  assert.equal(folded, false);
  assert.equal(scrolls, 2);
  panel.snoozed = null;
  panel.openComingUp(opener);
  doc.activeElement = active;
  panel.snoozed = { count: 1, total: 1 };
  panel.focusComingUp(panel.comingFocus);
  assert.equal(doc.activeElement, active);
});

test('1642 a topic named reader and a workspace with the same ID use distinct explicit scopes', async () => {
  const calls = [];
  const row = { ...action, topic_id: 'reader', workspace_id: 'reader' };
  const read = async (view, args) => {
    assert.equal(view, 'coming_up');
    calls.push(args.scope);
    return { items: [row], total: 1 };
  };
  for (const scope of [{ topicId: 'reader' }, { workspaceId: 'reader' }])
    assert.equal((await readComingUp({ read, ...scope })).rows[0].item, row);
  assert.deepEqual(calls, [{ kind: 'topic', id: 'reader' }, { kind: 'workspace', id: 'reader' }]);
});

test('1642 missing targets cannot turn a reminder into a link to a different page', async () => {
  for (const item of [
    ...['action', 'wiki', 'research', 'snooze'].map(kind => ({ ...ask, kind, target: {} })),
    { ...action, target: { root_id: 'm-root' } }, { ...ask, target: { message_id: 'm-ask' } },
  ]) {
    const read = async () => ({ items: [item], total: 1 });
    assert.equal(await readComingUp({ read, topicId: 't' }), null);
  }
});

test('1642 snoozed previews use the named cover even when the badge points elsewhere', async () => {
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = app.slice(app.indexOf('async function landOnTopicWait('), app.indexOf('// The header New act'));
  const visits = [], notices = [];
  const context = vm.createContext({
    topic: { id: 't' }, landingSerial: 0, listAccessEpoch: 1, reader: null, retired: false,
    topicUnavailable: false, authorityReviewPending: () => false, shell: {}, registry: {}, $() {}, showLine() {},
    views: { dossierPaging: { agentAttention: { waiting_by_author: {
      other: { first: 'wrong-dossier', first_message_id: 'wrong-message' },
    } } } },
    dossierRootForMessage: id => id === 'm-file' ? 'm-root' : null,
    messageWindows: { restoreForLanding() {}, landCoverWait(root, source) {
      return { focus() { visits.push([root, source]); } };
    } },
    lightWaitingCard() {},
    stayedWhy(error) { if (error.cause) throw error.cause; notices.push(error.message); },
  });
  vm.runInContext(handler, context);
  for (let i = 0; i < 2; i++) {
    assert.equal(await context.landOnTopicWait('m-file', undefined, { preview: true }), true);
    assert.equal(await context.landOnTopicWait('withdrawn', undefined, { preview: true }), false);
    assert.deepEqual(visits.splice(0), [['m-root', 'm-file']]);
    assert.match(notices.shift(), /no longer available/);
  }
});

test('1642 a cold jump expires after an empty reader page or scope change', async () => {
  const opener = {}, active = {}, doc = { activeElement: active };
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, openOutcome: () => true, scope: { opener, everywhere: true }, refresh() {},
    readWorkspace: () => 'w', loadedWorkspace: 'w', list: { parentElement: {} },
    paint() {}, seekTopicPage() {}, resetEmpty() {},
    snoozedSection: { querySelector: () => ({ focus: () => assert.fail('stale focus') }) },
  });
  panel.openComingUp(opener, true);
  assert.ok(panel.comingFocus);
  panel.snoozed = undefined;
  await turn();
  assert.equal(panel.comingFocus, null);
  panel.openComingUp(opener, true);
  panel.showScope(false);
  panel.snoozed = { count: 1, total: 1 };
  await turn();
  assert.equal(panel.comingFocus, null);
  assert.equal(doc.activeElement, active);
});

test('1642 a settled or replaced preview cannot leave the Wheelhouse for its former dossier', async () => {
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = app.slice(app.indexOf('async function landOnTopicWait('), app.indexOf('// The header New act'));
  for (const payload of [{ message_id: 'm-file', done: true }, { message_id: 'm-other' }]) {
    const notices = [];
    const context = vm.createContext({
      topic: { id: 't' }, landingSerial: 0, listAccessEpoch: 1, reader: null, retired: false,
      topicUnavailable: false, authorityReviewPending: () => false, shell: {}, registry: {}, $() {}, showLine() {},
      views: { dossierPaging: {} }, dossierRootForMessage: () => 'm-root', messageWindows: null,
      releaseTopArrivals() {}, singleDossier: { enabled: true }, prepareSingleDossier: () => true,
      coverOf: () => ({ payload, owner: 'me' }), feedMessages: () => new Map(), bootstrap: { actor: 'me' },
      pendingPayload: p => !p.done, openSingleDossier: () => assert.fail('opened stale preview'),
      stayedWhy(error) { if (error.cause) throw error.cause; notices.push(error.message); },
    });
    vm.runInContext(handler, context);
    assert.equal(await context.landOnTopicWait('m-file', undefined, { preview: true }), false);
    assert.match(notices[0], /preview is no longer waiting/);
  }
});

test('1642 a delayed reader page gets one focus after paint, never on a later refresh', async () => {
  const opener = {}, doc = { activeElement: {} }, sequence = [];
  const toggle = {
    getAttribute: () => 'false', click() { sequence.push('expand'); },
    focus() { sequence.push('focus'); }, scrollIntoView() { sequence.push('scroll'); },
  };
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, openOutcome: () => true, outcomeOpener: opener, refresh() {},
    readWorkspace: () => 'w', loadedWorkspace: 'w',
  });
  panel.openComingUp(opener, true);
  panel.snoozed = { count: 2, total: 2 };
  panel.snoozedSection = { querySelector: () => toggle };
  sequence.push('paint');
  await turn();
  panel.snoozed = { count: 3, total: 3 };
  await turn();
  assert.deepEqual(sequence, ['paint', 'expand', 'focus', 'scroll']);
});
