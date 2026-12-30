import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { rememberEarlier } from '../web/dossier-fill.mjs';
import { stackState } from '../web/reply-stacks.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { firstActiveQuestionOf, parseRoute, questionOf as topicQuestionOf, routeHref, topicTarget } from '../web/topic-navigation.mjs';
import { openingTopic } from '../web/topic-opening.mjs';
import { activeAskFor } from '../web/topic-state.mjs';
import { typingField } from '../web/writing-input.mjs';
import { checkedView } from '../web/freshness.mjs';
import { ownWithdrawnQuestion } from '../web/question-withdrawal.mjs';

// Exercise the app's real handlers. Native tests cover focus and geometry.
const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
function between(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return app.slice(from, to);
}
function run(code, env) {
  return new Function(...Object.keys(env), code)(...Object.values(env));
}
const handlers = between('function landOn(id,', '// The header New act');
function fixture({ row = true, visible = true, height = 330, projected = 'ask', resident = true, withdrawn = false } = {}) {
  const calls = [];
  const target = (name, shown) => ({
    dataset: { id: projected }, getClientRects: () => shown ? [{}] : [],
    getBoundingClientRect: () => ({ top: 570, bottom: 570 + height, height: shown ? height : 0 }),
    focus: () => calls.push('focus ' + name), classList: { add: () => calls.push('light ' + name) },
    name,
  });
  const cover = target('cover', row), card = target('card', visible);
  const document = { activeElement: cover };
  const section = { querySelector: selector => selector === '[data-question-source="ask"]' ? cover : null };
  card.closest = selector => selector === '.reply-stack' ? section : null;
  const messages = new Map([['root', { id: 'root' }]]);
  const ask = { id: 'ask', stack_position: { root_id: 'root' } };
  if (withdrawn) Object.assign(ask, { intent: 'ask', author_id: 'reader', withdrawal: { note: 'Question withdrawn' } });
  if (resident) messages.set('ask', ask);
  const env = {
    windowReadSerial: 0, listAccessEpoch: 1, windowTargets: new Set(), document, retired: false,
    topicUnavailable: false, topic: { id: 'topic' }, singleDossier: null, shell: {}, messageWindows: null,
    registry: { generation: 1, cleanup: { foreground: () => ({ release() {}, read: fn => fn() }) } },
    views: { messages, dossierPaging: {}, messagesPage: () => true }, feedMessages: () => messages,
    bootstrap: { actor: 'reader' }, ownWithdrawnQuestion, CSS: { escape: id => id },
    checkedView: value => value, api: { view: (name, args) => { calls.push([name, args]); return {}; } },
    loadDossierMembers: async (root, cursor, wanted, current, options) => {
      assert.ok(current());
      calls.push(['page', root, cursor, wanted, options?.keepEarlier]);
      if (wanted === 'ask') messages.set(wanted, ask);
      return true;
    },
    dossierSection: root => root === 'root' ? section : null,
    stackFeed: { landingEntry: () => card, foldForCover: id => calls.push(['fold', id]) },
    dossierHandle: node => node === section ? target('header', true) : null,
    roomy: null, $: id => id,
    landDossierAnchor: (list, node, top, saved) => calls.push([list, node.name, top, saved]),
    releaseTopArrivals() {}, anchorHold: null,
    opened: node => node, reveal: (node, options) => { calls.push(['open', options]); return node; },
    revealLanding: node => calls.push('reveal ' + node.name),
    rememberListAnchor: landing => calls.push(['anchor', landing]),
    feedViewportTop: () => 48, window: {}, innerHeight: 850,
    openSource: source => { calls.push(['reader', source.id]); return true; },
    matchMedia: () => ({ matches: false }), setTimeout() {},
  };
  const [land, settle, move] = run(handlers + `
    return [landOnMessage, () => settleFeedAddress(), () => windowReadSerial++];`, env);
  const source = { topic_id: 'topic', seq: 4, source_ref: { kind: 'message', id: 'ask' }, dossier: { root_id: 'root' } };
  return { calls, settle, move, document, env, card, jump: (foldCover = false, askCard = false) =>
    land('ask', { source, exact: true, question: true, foldCover, askCard }) };
}

test('2041 a Wheelhouse link round trips separately from a saved cover link', () => {
  for (const land of ['ask', 'cover']) {
    const route = { ...topicTarget('topic +&', 'reply #1'), land };
    assert.deepEqual(parseRoute(new URL(routeHref(route), 'https://example.test/')), route);
  }
  assert.throws(() => routeHref({ ...topicTarget('topic'), land: 'ask' }));
});

test('2041 two visits focus the exact older reply even with a visible cover question', async () => {
  const f = fixture({ resident: false });
  const landing = [['open', { full: true, landing: true, record: true, loadCoverHistory: false }],
    'focus card', 'reveal card', ['anchor', true], 'light card'];
  assert.equal(await f.jump(false, true), true);
  assert.deepEqual(f.calls.splice(0), [['page', 'root', null, null, true], ['page', 'root', null, 'ask', undefined], ...landing]);
  assert.equal(await f.jump(false, true), true);
  assert.deepEqual(f.calls, landing);
});

test('2041 neither the cover nor a projected neighbor can substitute for the Ask', async () => {
  const f = fixture({ projected: 'other' });
  assert.equal(await f.jump(false, true), true);
  assert.deepEqual(f.calls, [['reader', 'ask']]);
});

test('1719 a folded visit targets the cover, an uncovered visible Ask, or the header for a missing Ask', async () => {
  for (const [options, name] of [[{}, 'cover'], [{ row: false }, 'card'],
    [{ row: false, height: 0 }, 'header'],
    [{ row: false, visible: false }, 'header'], [{ row: false, projected: 'other' }, 'header']]) {
    const f = fixture(options);
    assert.equal(await f.jump(true), true);
    const reveal = name === 'header' ? ['messages', 'header', 64, false] : 'reveal ' + name;
    assert.deepEqual(f.calls, [['fold', 'ask'], 'focus ' + name, reveal, ['anchor', true], 'light ' + name]);
  }
});

test('1482 a visible cover question receives the only reveal and the final anchor, twice', async () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) {
    assert.equal(await f.jump(), true);
    assert.deepEqual(f.calls.splice(0), ['focus cover', 'reveal cover', ['anchor', true], 'light cover']);
  }
});

test('1482 late layout preserves the question until another gesture or focus change', async () => {
  for (const release of [f => f.move(), f => { f.document.activeElement = null; }]) {
    const f = fixture();
    await f.jump();
    f.calls.length = 0;
    f.settle();
    assert.deepEqual(f.calls.splice(0), ['reveal cover', ['anchor', true]]);
    f.document.activeElement.getBoundingClientRect = () => ({ top: 100, bottom: 300 });
    f.settle();
    assert.deepEqual(f.calls, []);
    f.document.activeElement.getBoundingClientRect = () => ({ top: 570, bottom: 900 });
    release(f);
    f.settle();
    assert.deepEqual(f.calls, []);
  }
});

test('1482 an older member of a resident dossier gets its layout page and exact reply before Record opens', async () => {
  const f = fixture({ row: false, resident: false });
  assert.equal(await f.jump(), true);
  assert.deepEqual(f.calls, [['page', 'root', null, null, true], ['page', 'root', null, 'ask', undefined],
    ['open', { full: true, landing: true, record: true }], 'focus card', 'reveal card', ['anchor', true], 'light card']);
});

test('1482 refreshing layout preserves the next Earlier cursor, even after reaching the first reply', async () => {
  const read = between('async function loadDossierMembers(', 'async function dossierRootForMessage(');
  for (const [prior, expected] of [[10, 10], [null, null], [45, 30], [undefined, 30]]) {
    const replies = new Map(prior === undefined ? [] : [['root', prior]]);
    const earlierCounts = new Map(prior ? [['root', prior - 1]] : []);
    const list = miniDocument().createElement('section'), queries = [];
    const load = run(read + '\nreturn loadDossierMembers;', {
      rememberEarlier, stackState, $: () => list,
      views: { dossierPaging: { topicId: 'topic', replies, earlierCounts }, messages: new Map([['root', {}]]), messagesPage: () => true },
      registry: { cleanup: { foreground: () => ({ release() {}, read: fn => fn() }) } },
      listAccessEpoch: 1, openDossierPage: () => true, windowTargets: new Set(), bootstrap: {},
      pressHold: { over() {} }, paintViews() {}, checkedView: value => value,
      api: { view: (name, args) => {
        queries.push(args);
        return { items: [{ topic_id: 'topic', stack_position: { root_id: 'root' } }], next_cursor: 30, earlier_count: 29 };
      } },
    });
    assert.ok(await load('root', null, null, () => true, { keepEarlier: true }));
    assert.equal(replies.get('root'), expected);
    assert.equal(earlierCounts.get('root'), expected === null ? undefined : expected - 1);
    if (expected !== null) {
      await load('root', replies.get('root'));
      assert.equal(queries[1].cursor, expected);
    }
  }
});

test('1482 a hidden card or substitute projected message cannot receive the question jump', async () => {
  for (const options of [{ visible: false }, { projected: 'other' }]) {
    const f = fixture({ row: false, ...options });
    assert.equal(await f.jump(), true);
    assert.deepEqual(f.calls.filter(call => call[0] !== 'open'), [['reader', 'ask']]);
  }
});

for (const land of ['question', 'dossier', 'ask']) test('1482 ' + land + ' owns the initial reading and yields to a newer move', async () => {
  const addresses = between("  const anchored = route.kind === 'topic'", '  const menuArrival =');
  const opening = between('  const initialLanding = async () =>', '  let openingNotebook =');
  const arrival = between('    if (anchored && anchoredLand) {', '    } else if (anchored) {');
  for (const cancel of [null, 'navigation', 'gesture']) {
    const calls = [], tasks = [];
    let release, current = true;
    const reading = new Promise(resolve => { release = resolve; });
    const view = { enabled: true, openingRoot: () => 'root', open: (root, options) => {
      calls.push([root, options.restore, options.focus]); view.root = root;
    } };
    const env = {
      route: { kind: 'topic', message: land === 'dossier' ? 'root' : 'ask', land },
      anchoredSource: { dossier: { root_id: 'root' } }, views: { messages: new Map() },
      singleDossier: view, singleDossierStarted: false, canReadOpenDossiers: () => true,
      openDossiers: { openBeforeRail: fn => fn() }, document: { visibilityState: 'visible' },
      place: { single: true, root: 'root', offset: -800 }, hasSavedPlace: true,
      startSingleDossier: () => calls.push('saved position'), opening: null, messageAnswer: { commit_seq: 7 },
      latestContentCommit: () => 7, bootstrap: {}, atLatest: false, atUnread: false, atWaiting: false,
      arrivalNavigation: 9, landingSerial: 9, readingGesture: 0, listAccessEpoch: 1, still: () => current,
      loadMarks: () => reading, laidOut: false, noteRead() {}, menuArrival: null, retired: false,
      topicUnavailable: false, notebookReturning: () => false, run: fn => { const p = fn(); tasks.push(p); return p; },
      landOnMessage: (id, options) => {
        calls.push([id, options.serial, options.current(), options.dossier, options.question, !!options.askCard]);
        return true;
      },
      finishDossierArrival: () => calls.push('finished'),
    };
    const gesture = run(addresses + opening + arrival + '}\nreturn () => readingGesture++;', env);
    assert.equal(view.arriving?.(), true);
    assert.deepEqual(calls, [['root', false, false]]);
    if (cancel === 'navigation') current = false;
    if (cancel === 'gesture') gesture();
    release();
    await Promise.all(tasks);
    assert.deepEqual(calls.slice(1), cancel ? ['finished'] :
      [[env.route.message, 9, true, land === 'dossier', land !== 'dossier', land === 'ask'], 'finished']);
  }
});

test('1869 a confirmed position cannot revive a withdrawn Ask on the cover or substitute another card', async () => {
  for (const resident of [true, false]) for (const cover of [true, false]) {
    const f = fixture({ resident, withdrawn: true });
    assert.equal(await f.jump(cover), !cover);
    assert.deepEqual(f.calls.filter(call => call[0] !== 'page'), cover ? [] : [['reader', 'ask']]);
  }
});

// Use the real landing, highlight, feed settlement and short-page room code.
// Model a whole-pixel scroll port with fractional card positions.
async function railPlace({ waiting = true, height = 720, landing = 'rail', directoryRead = null, shared = false } = {}) {
  const { env, card, calls } = fixture({ row: false, visible: landing !== 'folded' });
  const scrolls = [], properties = new Map(), classes = new Set();
  const style = { getPropertyValue: key => properties.get(key) ?? '', getPropertyPriority: () => '',
    setProperty: (key, value) => properties.set(key, value), removeProperty: key => properties.delete(key) };
  const list = { isConnected: true, contains: node => node === card || node === title || node === state.line, style,
    setAttribute() {}, removeAttribute() {} };
  const state = { growth: 0, typing: false, stale: false, links: {} };
  const padding = side => parseFloat(style.getPropertyValue('padding-' + side)) || 0;
  const documentElement = { get scrollHeight() {
    return Math.max(960, Math.round(height + state.growth + padding('top') + padding('bottom')));
  } };
  const window = { scrollY: 0, setTimeout: fn => { state.check = fn; }, scrollBy({ top, behavior }) {
    assert.equal(behavior, 'instant');
    scrolls.push(top);
    this.scrollY = Math.max(0, Math.min(documentElement.scrollHeight - 960, this.scrollY + top));
  } };
  const top = () => 438.453125 + state.growth + padding('top') - window.scrollY;
  card.getBoundingClientRect = () => ({ top: top(), height: 251.84375 });
  card.classList = { add: name => classes.add(name), contains: name => classes.has(name), remove: name => classes.delete(name) };
  const watch = { panelReads: new Set(), interaction: { rebase() {} }, observe() {}, mutations: { takeRecords() {} } };
  delete env.rememberListAnchor;
  const anchors = between('function rememberListAnchor(', 'function releaseTopArrivals(');
  const room = between('function holdRoom(', 'function inView(');
  const header = between('async function landAtDossierHeader(', 'function feedViewportTop(');
  const title = { ...card, getClientRects: () => [{}] };
  if (landing === 'folded') card.getBoundingClientRect = () => ({ height: 0 });
  const section = env.dossierSection('root');
  const waitLine = (textContent = 'Wait A') => ({
    ...card, textContent, scrollIntoView() { window.scrollY = 100; },
    getBoundingClientRect: () => ({ top: top() + 580, height: 44 }),
  });
  if (landing === 'wait') {
    state.line = waitLine();
    state.other = shared ? waitLine('Wait B') : null;
    section.querySelectorAll = selector => selector === ':scope > .dossier-cover [data-cover-wait-source="ask"]'
      ? [state.line, state.other].filter(Boolean) : [];
    const cover = { querySelector: selector => selector === '[data-cover-wait-source="ask"]' ? state.line : null };
    section.querySelector = selector => selector === ':scope > .dossier-cover' ? cover :
      selector.startsWith(':scope > .dossier-cover ') ? cover.querySelector(selector.slice(':scope > .dossier-cover '.length)) : null;
    env.views.dossierPaging.agentAttention = { waiting_by_author: { author: { first: 'root', first_message_id: 'ask' } } };
  }
  const recovery = between('  const recoverTopicWriting =', '  let messageAnswer, memoryAnswer, workspace;');
  const api = run(handlers + anchors + room + header + `
    return { landOnMessage, landAtDossierHeader, landOnTopicWait, trackFeedPanel, settle: rememberListAnchor,
      settleWaitingLanding,
      gesture: () => windowReadSerial++,
      navigate: () => landingSerial++, revoke: () => listAccessEpoch++, endDirectory: () => { directoryRead = null; } };`, {
    ...env, anchorWatch: watch, listEndHold: null, paintNewAbove() {}, window, innerHeight: 960,
    directoryRead, topicSharedLinks: state.links, attention: null, afterPaint: (_, read) => read()?.(),
    dossierHandle: () => title, reader: null, showLine() {}, revealCoverDetails() {}, stayedWhy(error) { throw error; },
    document: { documentElement }, $: () => list, getComputedStyle: () => style,
    typingField: () => state.typing, authorityReviewPending: () => state.stale,
    setTimeout: fn => { state.expire = fn; },
  });
  if (landing === 'rail') {
    assert.equal(await api.landOnMessage('ask', { exact: true, waiting }), true);
    assert.equal(calls.filter(call => call === 'reveal card').length, 1);
    if (waiting) assert.ok(!calls.includes('focus card') && classes.has('waiting-landing'));
  } else if (landing === 'folded') {
    assert.equal(await api.landOnMessage('ask', { exact: true, question: true, foldCover: true }), true);
  } else if (landing === 'wait') assert.equal(await api.landOnTopicWait('ask'), true);
  else assert.equal(await api.landAtDossierHeader('root'), true);
  const check = () => {
    const pending = state.check;
    state.check = null;
    pending();
  };
  const recover = (pending, addRows) => {
    const node = {};
    const start = run(recovery + 'return recoverTopicWriting;', {
      writingRecovery: null, journal: {}, registry: { inline: {} }, holdCardReplyRestores: true,
      retired: false, topicUnavailable: false, shell: {}, recoveryAccess: 1, listAccessEpoch: 1,
      authorityReviewPending: () => false, openingMessageLink: false, $: id => id === 'messages' ? list : node, document: {},
      retryTopicWriting() {}, initializeInlineComposer: () => pending, finishCoverRecovery() {},
      coverAsks: { useJournal: addRows }, syncCardReplies() {}, finishWritingArrival: null,
      trackFeedPanel: api.trackFeedPanel, anchorWatch: watch, settleWaitingLanding: api.settleWaitingLanding,
      noteRead() { state.firstSight = top(); },
    });
    return start();
  };
  return { ...api, state, top, list, window, scrolls, padding, check, watch, waitLine, recover };
}

test('1871 slow writing recovery adjusts before the first sighting, without waiting for observers', async () => {
  const f = await railPlace({ landing: 'header', height: 1900 }), first = f.top();
  const composer = Promise.withResolvers();
  const pending = f.recover(composer.promise, () => { f.state.growth = 7 * 28; });
  f.state.check?.();
  composer.resolve();
  await pending;
  assert.equal(f.state.firstSight, first);
  f.settle();
  assert.deepEqual(f.scrolls, [196]);
  assert.equal(f.watch.panelReads.size, 0);
});

test('1871 late Reply rows hold both an unread header and a folded Ask fallback through recipient reads', async () => {
  for (const landing of ['header', 'folded']) for (const row of [28, 44]) {
    const directory = Promise.withResolvers();
    const f = await railPlace({ landing, height: 1900, directoryRead: directory.promise });
    const first = f.top();
    f.state.check?.();
    f.settle();
    assert.deepEqual(f.scrolls, [], 'no row, no adjustment');
    f.state.growth = row * 7;
    f.settle();
    f.settle();
    assert.equal(f.top(), first);
    assert.deepEqual(f.scrolls, [row * 7]);
    // The regular feed paint already absorbed all of this change.
    f.state.growth -= row;
    f.window.scrollY -= row;
    f.settle();
    assert.equal(f.top(), first);
    assert.equal(f.scrolls.length, 1);
    f.endDirectory();
    directory.resolve();
    await new Promise(resolve => setImmediate(resolve));
    f.check();
    assert.equal(f.watch.waitingLanding, null);
  }
});

test('1871 a focused wait takes over after its own scroll and follows only the same source', async () => {
  const f = await railPlace({ landing: 'wait', height: 1900 });
  const top = () => f.state.line.getBoundingClientRect().top, first = top();
  assert.equal(f.window.scrollY, 100);
  for (let i = 0; i < 2; i++) {
    f.state.line = f.waitLine();
    f.state.growth += 44;
    f.settle();
    assert.equal(top(), first);
    assert.equal(f.watch.waitingLanding.card, f.state.line);
  }
  f.state.line = null;
  f.state.growth += 44;
  f.settle();
  assert.equal(f.watch.waitingLanding, null);
  assert.deepEqual(f.scrolls, [44, 44]);
});

test('1871 replacing one manual wait cannot transfer the hold to another from the same message', async () => {
  for (const scenario of ['shared initially', 'shared later', 'changed words']) {
    const f = await railPlace({ landing: 'wait', height: 1900, shared: scenario === 'shared initially' });
    assert.equal(f.watch.waitingLanding.card, f.state.line);
    if (scenario === 'shared initially') {
      f.state.line = f.state.other;
      f.state.other = null;
    } else {
      f.state.line = f.waitLine(scenario === 'changed words' ? 'Wait B' : 'Wait A');
      if (scenario === 'shared later') f.state.other = f.waitLine('Wait B');
    }
    f.state.growth += 44;
    f.settle();
    assert.equal(f.watch.waitingLanding, null, scenario);
    assert.deepEqual(f.scrolls, [], scenario);
  }
});

test('1871 scrolling during a pending correction releases the header even if the reader scrolls back', async () => {
  const f = await railPlace({ landing: 'header', height: 1900 });
  const composer = Promise.withResolvers();
  f.trackFeedPanel(composer.promise);
  assert.ok(f.watch.waitingLanding, 'a correction is pending when the reader scrolls');
  f.check();
  f.state.growth = 196;
  f.window.scrollY = 80;
  f.settle();
  f.window.scrollY = 0;
  composer.resolve();
  await new Promise(resolve => setImmediate(resolve));
  f.settle();
  assert.equal(f.watch.waitingLanding, null);
  assert.deepEqual(f.scrolls, []);
});

test('1869 a late panel above a rail Ask holds its first position on short and scrollable pages', async () => {
  for (const height of [720, 1900]) {
    const f = await railPlace({ height }), first = f.top();
    f.settle();
    assert.deepEqual(f.scrolls, []);
    f.state.growth = 158.765625;
    f.settle();
    assert.deepEqual(f.scrolls, [159]);
    assert.ok(Math.abs(f.top() - first) <= 1);
    assert.equal(f.padding('bottom') > 0, height === 720);
    f.state.growth += 27.75;
    f.settle();
    f.settle();
    assert.ok(Math.abs(f.top() - first) <= 1);
    assert.equal(f.scrolls.length, 2, 'one adjustment per change, even when the short page rounded down');
  }
});

test('1869 a restored panel can outlast both the highlight and the first pin read', async () => {
  const f = await railPlace(), first = f.top();
  const summary = Promise.withResolvers(), expanded = Promise.withResolvers();
  assert.equal(f.trackFeedPanel(summary.promise), summary.promise);
  f.check();
  f.state.expire();
  f.trackFeedPanel(expanded.promise);
  summary.resolve();
  await new Promise(resolve => setImmediate(resolve));
  f.check();
  f.state.growth = 158.765625;
  f.settle();
  assert.ok(Math.abs(f.top() - first) <= 1);
  expanded.reject(Error('panel unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.watch.panelReads.size, 0);
  f.state.growth += 32;
  f.check();
  assert.ok(Math.abs(f.top() - first) <= 1);
  assert.equal(f.watch.waitingLanding, null);
  f.state.growth += 80;
  f.settle();
  assert.equal(f.scrolls.length, 2, 'later updates do not reclaim the landing');
});

test('1869 quiet can precede the fade, and a prior cover read cannot release another landing', async () => {
  const f = await railPlace(), cover = Promise.withResolvers();
  f.state.links.pending = cover.promise;
  f.check();
  f.settle(true, f.watch.waitingLanding.card);
  const next = f.watch.waitingLanding, check = f.state.check;
  f.state.links.pending = null;
  cover.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.check, check);
  assert.equal(f.watch.waitingLanding, next);
  f.check();
  assert.equal(f.watch.waitingLanding, null);
  assert.ok(next.card.classList.contains('waiting-landing'));
});

test('1869 rail compensation yields to a new action, scroll or revoked access', async () => {
  for (const release of [f => f.gesture(), f => f.navigate(), f => f.revoke(),
    f => { f.window.scrollY = 45; }, f => { f.state.stale = true; }, f => { f.state.typing = true; },
    f => { f.list.hidden = true; }, f => { f.list.contains = () => false; }, f => f.settle(true), null]) {
    const f = await railPlace({ waiting: Boolean(release), height: 1900 });
    release?.(f);
    f.state.growth = 159;
    f.settle();
    f.list.hidden = f.state.typing = f.state.stale = false;
    f.settle();
    assert.deepEqual(f.scrolls, [], String(release));
  }
});

// Run the page's opening and arrival branches together. A route-only test would
// miss a snapshot that was admitted by the shell but discarded by the page.
const id = 't-' + '8'.repeat(32);
const admission = between("  const anchored = route.kind === 'topic'", '  if (!opening && openingBackground)');
const freshness = between('  const latestContentCommit =', '  let noteThrough =');
const installHeader = between('  const result = opening?.header', '  const partner = privatePartner');
const arrival = between('    if (anchored && anchoredLand) {', '    } else if (anchored) {') + '}';
const wait = between('async function landOnTopicWait(', '// The header New act');
const message = 'm-' + '8'.repeat(32);
async function openLanding(land, { prepared = false, code, checking = false, newer = false, replaced = false, seq = 16,
  interruptAt, action, remaining = true, conversation = null, during } = {}) {
  const bootstrap = { instance_id: 'instance', actor: 'reader', transport: { live: { seq } } };
  const header = (checking, replacement = false) => {
    const asks = [{ actor_id: bootstrap.actor, message_id: message, checking, since_ms: 1 }];
    if (replacement) asks.push({ actor_id: bootstrap.actor, message_id: 'replacement', since_ms: 2 });
    return { topic: { id, kind: conversation ? 'conversation' : 'topic', asks: conversation?.before ?? asks } };
  };
  const route = { kind: 'topic', id, message, land }, calls = [], landed = [], tasks = [];
  const document = { activeElement: null }, moves = {};
  const live = { seq: newer ? 17 : seq };
  const pause = async step => {
    if (during) return during(step, { live, moves, document });
    if (interruptAt !== step) return;
    await Promise.resolve();
    if (action === 'gesture') moves.bump();
    else document.activeElement = { tagName: 'TEXTAREA' };
  };
  const landing = { instance_id: bootstrap.instance_id, topic_id: id, source_ref: { kind: 'message', id: message },
    dossier: { root_id: 'original' }, seq: 9 };
  const api = { view: async (name, args) => {
    calls.push([name, args]);
    if (name === 'source') return landing;
    assert.equal(name, 'topic_dossier_counts');
    const reply = await pause('counts');
    const waits = !remaining ? {} : { agent: { first_message_id: 'replacement', first_is_question: true } };
    return { instance_id: bootstrap.instance_id, topic_id: id, commit_seq: reply?.commit_seq ?? live.browserVersions?.content ?? live.seq,
      counts: { open: 1, archived: 0, waiting_by_author: reply?.waiting_by_author ?? waits } };
  } };
  // The view's binding checks and error classification are covered in ui_topic_opening.
  const readTopicOpening = async (_api, _bootstrap, topic_id, _options, _dismissals, message_id) => {
    calls.push(['topic_opening', { topic_id, message_id }]);
    if (['FORBIDDEN', 'NOT_FOUND'].includes(code)) throw Object.assign(Error(code), { code });
    return code ? null : { commit: 16, landing, header: header(checking) };
  };
  const snapshot = prepared ? await readTopicOpening(api, bootstrap, id, undefined, null, message) : undefined;
  const env = {
    route, bootstrap, api, readTopicOpening, checkedView, openingId: openingTopic(route), topicId: id,
    preparedOpening: prepared ? { snapshot: () => snapshot } : undefined, supersededOpening: () => false,
    notebookReturning: () => false, shell: { rename() {} }, location: {}, readingGesture: 0, retired: false,
    document, moves, typingField, activeAskFor, conversation,
    firstReading: { then(resolve, reject) { pause('reading').then(resolve, reject); } },
    arrivalNavigation: 1, landingSerial: 1, still: () => true,
    run: fn => tasks.push(fn()), finishDossierArrival() {},
    topic: null, live,
    readTopic: async () => {
      calls.push(['topic', { topic_id: id }]);
      const reply = await pause('header');
      if (reply) return { topic: reply.topic };
      if (conversation) return { topic: { id, kind: 'conversation', asks: conversation.after } };
      return header(true, remaining);
    },
    firstTopicRead: async (name, args) => {
      calls.push([name, args]);
      assert.equal(name, 'topic');
      return header(checking || seq > 16, seq > 16);
    },
    listAccessEpoch: 0, topicUnavailable: false, authorityReviewPending: () => false, reader: null,
    registry: { cleanup: { list: fn => fn({}) } }, views: {}, showLine() {}, $() {},
    validDossierCounts: run(between('function validDossierCounts(', 'function paintDossierCounts(') +
      'return validDossierCounts;', {}), firstActiveQuestionOf, topicQuestionOf,
    dossierRootForMessage: async key => { calls.push(['lookup', key]); return await pause('lookup') ?? 'original'; },
    singleDossier: { enabled: true }, prepareSingleDossier: async () => true, releaseTopArrivals() {},
    feedMessages: () => new Map(), pendingPayload: () => true,
    coverOf: () => ({ owner: 'reader', payload: { message_id: 'other' } }),
    messageWindows: { landCoverWait: (root, key) => replaced ? null : ({ focus() { landed.push({ root, key }); } }),
      restoreForLanding() {} }, lightWaitingCard() {},
    landOnMessage: async (key, options) => {
      if (during) await pause('position');
      if (!options.current()) return false;
      landed.push({ key, ...options });
      return true;
    },
    stayedWhy: error => { throw error.cause ?? error; },
  };
  if (replaced) env.views.dossierPaging = {};
  if (newer) env.views.dossierPaging = { agentAttention: { waiting_by_author: {
    agent: { first_message_id: message, first_is_question: true } } } };
  const opening = await run('return (async () => {\n' + wait + admission + freshness +
    installHeader + '\nmoves.bump = () => readingGesture++;\n' +
    'moves.revoke = () => listAccessEpoch++; moves.leave = () => landingSerial++;\n' +
    'if (conversation?.repaint) topic = views.topic = { ...topic, asks: conversation.after };\n' +
    arrival + '\nreturn opening; })()', env);
  await Promise.all(tasks);
  return { calls, landed, opening, landing, topic: env.views.topic, document };
}

for (const land of ['waiting', 'preview', 'question', 'cover', 'ask']) {
  test('1869 ' + land + ' consumes one authorized position on a cold and a prepared move', async () => {
    const route = { kind: 'topic', id, message, land };
    assert.equal(openingTopic(route), id);
    for (const extra of [{ message: '' }, { id: 'label' }, { page: 'p', revision: '1' }, { act: 'rename' }, { at: 'waiting' }])
      assert.equal(openingTopic({ ...route, ...extra }), null);
    for (const prepared of [false, true]) {
      const { opening, landing, landed, calls } = await openLanding(land, { prepared });
      assert.deepEqual(calls, [['topic_opening', { topic_id: id, message_id: message }]]);
      assert.equal(opening.landing, landing);
      assert.equal(landed.length, 1);
      const [target] = landed;
      assert.equal(target.key, message);
      if (land === 'preview') assert.equal(target.root, 'original');
      else {
        assert.equal(target.source, landing);
        assert.equal(target.exact, true);
        assert.equal(target.question, land !== 'waiting');
        assert.equal(Boolean(target.foldCover), land === 'cover');
        assert.equal(Boolean(target.askCard), land === 'ask');
      }
    }
  });

  test('1869 ' + land + ' keeps refusal and fallback distinct', async () => {
    for (const code of ['FORBIDDEN', 'NOT_FOUND'])
      await assert.rejects(openLanding(land, { code }), error => error.code === code);
    for (const code of ['DATABASE_BUSY', 'VIEW_TOO_LARGE']) for (const prepared of [false, true]) {
      const { opening, calls, landed } = await openLanding(land, { prepared, code });
      assert.equal(opening, null);
      assert.deepEqual(landed.map(target => target.key), [message]);
      assert.deepEqual(calls.map(([name]) => name), ['question', 'cover', 'ask'].includes(land)
        ? ['topic_opening', 'source', 'topic'] : land === 'preview' ? ['topic_opening', 'topic', 'lookup'] : ['topic_opening', 'topic']);
    }
  });
}

test('1869 a newer bootstrap rejects the old wait header before it can focus the previous Ask', async () => {
  // The parallel opening saw the named Ask at 16. At 17 it is Checking.
  // No changes have arrived to repair an incorrectly installed header.
  for (const prepared of [true, false]) {
    const wait = await openLanding('waiting', { prepared, seq: 17 });
    assert.deepEqual(wait.landed.map(target => target.key), ['replacement']);
    assert.equal(wait.landed[0].source, null);
    assert.equal(wait.opening, null);
    assert.equal(wait.topic.asks[0].checking, true);
    assert.deepEqual(wait.calls.map(([name]) => name), ['topic_opening', 'topic']);
    const preview = await openLanding('preview', { prepared, seq: 17 });
    assert.equal(preview.opening, null);
    assert.deepEqual(preview.calls.map(([name]) => name), ['topic_opening', 'topic', 'lookup']);
    assert.deepEqual(preview.landed.map(target => target.key), [message]);
  }
});

test('1869 a live change before header repaint rechecks the Ask and ignores cached waits and positions', async () => {
  for (const prepared of [false, true]) {
    const { calls, landed, topic } = await openLanding('waiting', { prepared, newer: true });
    assert.equal(topic.asks[0].checking, false, 'the page still displays the original header');
    assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic']);
    assert.deepEqual(landed.map(target => target.key), ['replacement']);
    assert.equal(landed[0].source, null);
    await assert.rejects(openLanding('waiting', { prepared, newer: true, remaining: false }), /no longer available/);
  }
});

test('1869 an unrelated update already covered by counts keeps the new Ask without another read', async () => {
  for (const prepared of [false, true]) {
    const { calls, landed } = await openLanding('waiting', { prepared, checking: true, during(at, { live }) {
      if (at === 'counts') return { commit_seq: ++live.seq };
    } });
    assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic_dossier_counts']);
    assert.deepEqual(landed.map(target => [target.key, target.source]), [['replacement', null]]);
  }
});

test('1869 newer empty counts recheck the header even before the live cursor catches up', async () => {
  for (const prepared of [false, true]) for (const caughtUp of [false, true]) {
    const visit = remaining => openLanding('waiting', { prepared, checking: true, remaining, during(at, { live }) {
      if (at !== 'counts') return;
      if (caughtUp) live.seq = 17;
      return { commit_seq: 17, waiting_by_author: {} };
    } });
    const { calls, landed } = await visit(true);
    assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic_dossier_counts', 'topic']);
    assert.deepEqual(landed.map(target => [target.key, target.source]), [['replacement', null]]);
    await assert.rejects(visit(false), /no longer available/);
  }
});

test('1869 an overtaken wait read discards both the previous choice and its position', async () => {
  for (const prepared of [false, true]) for (const step of ['header', 'counts', 'position']) {
    const visit = remaining => {
      let changed = false;
      return openLanding('waiting', { prepared, remaining, checking: step === 'counts', newer: step === 'header',
        during(at, { live }) {
          if (at !== step || changed) return;
          changed = true;
          live.browserVersions = { content: live.seq + 1 };
          if (step === 'header') return { topic: { id, asks: [
            { actor_id: 'reader', message_id: 'stale', since_ms: 1 }] } };
          if (step === 'counts') return { commit_seq: live.seq, waiting_by_author: {
            agent: { first_message_id: 'stale', first_is_question: true } } };
        } });
    };
    const { calls, landed } = await visit(true);
    const firstRead = step === 'position' ? [] : [step === 'header' ? 'topic' : 'topic_dossier_counts'];
    assert.deepEqual(calls.map(([name]) => name), ['topic_opening', ...firstRead, 'topic']);
    assert.deepEqual(landed.map(target => [target.key, target.source]), [['replacement', null]]);
    await assert.rejects(visit(false), /no longer available/);
  }
});

test('1869 an overtaken preview lookup resolves only its own source and checks for replacement', async () => {
  for (const prepared of [false, true]) {
    const visit = replaced => openLanding('preview', { prepared, newer: true, replaced, during(at, { live }) {
      if (at === 'lookup' && live.seq === 17) { live.seq++; return 'stale'; }
    } });
    const { calls, landed } = await visit(false);
    assert.deepEqual(calls.slice(1), [['lookup', message], ['lookup', message]]);
    assert.deepEqual(landed, [{ root: 'original', key: message }]);
    await assert.rejects(visit(true), /preview is no longer waiting/);
  }
});

test('1869 an update cannot revive a cancelled jump or replay a refused read', async () => {
  for (const prepared of [false, true]) {
    for (const action of ['bump', 'typing', 'leave', 'revoke']) {
      const { calls, landed } = await openLanding('waiting', { prepared, checking: true, during(at, { live, moves, document }) {
        if (at !== 'counts') return;
        live.seq++;
        if (action === 'typing') document.activeElement = { tagName: 'TEXTAREA' };
        else moves[action]();
      } });
      assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic_dossier_counts']);
      assert.deepEqual(landed, []);
    }
    let reads = 0;
    await assert.rejects(openLanding('waiting', { prepared, newer: true, during(at, { live }) {
      if (at === 'header') { reads++; live.seq++; throw Error('FORBIDDEN'); }
    } }), /FORBIDDEN/);
    assert.equal(reads, 1);
  }
});

test('1869 continual updates during resolution end with a visible retry and bounded reads', async () => {
  let reads = 0;
  await assert.rejects(openLanding('preview', { newer: true, during(at, { live }) {
    if (at === 'lookup') { assert.ok(++reads <= 3); live.seq++; }
  } }), /Try the question badge again/);
  assert.equal(reads, 3);
});

test('1869 a stale Conversation link inspects only the exact confirmed Ask for another reader', async () => {
  const other = { actor_id: 'other', message_id: message, since_ms: 1 };
  const mine = { ...other, actor_id: 'reader' };
  for (const prepared of [false, true]) {
    const inspect = (before, after) => openLanding('waiting', { prepared, newer: true, remaining: false,
      conversation: { before: [before], after: [after] } });
    const { calls, landed } = await inspect(other, other);
    assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic']);
    assert.deepEqual(landed.map(target => [target.key, target.source, target.question]), [[message, null, true]]);
    for (const changed of [{ checking: true }, { withheld: true }, { message_id: 'elsewhere' }, { actor_id: 'new' }])
      await assert.rejects(inspect(other, { ...other, ...changed }), /no longer available/);
    await assert.rejects(inspect(mine, other), /no longer available/);
    await assert.rejects(inspect(mine, { ...other, message_id: 'elsewhere' }), /no longer available/);
  }
});

test('1869 a shared Conversation Ask preserves any original observer target and never converts a personal wait', async () => {
  const ask = actor_id => ({ actor_id, message_id: message, since_ms: 1 });
  const alice = ask('alice'), bob = ask('bob'), mine = ask('reader');
  for (const prepared of [false, true]) for (const repaint of [false, true]) {
    const inspect = (before, after) => openLanding('waiting', { prepared, newer: true, remaining: false,
      conversation: { before, after, repaint } });
    for (const after of [[bob], [{ ...alice, checking: true }, bob]]) {
      const { landed } = await inspect([alice, bob], after);
      assert.deepEqual(landed.map(target => [target.key, target.source, target.question]), [[message, null, true]]);
    }
    for (const after of [[bob], [{ ...mine, checking: true }, bob]])
      await assert.rejects(inspect([bob, mine], after), /no longer available/);
  }
});

test('1869 a gesture or typing before the first reveal cancels waiting and preview arrivals', async () => {
  for (const [land, interruptAt, options, lastRead] of [
    ['waiting', 'reading', {}, 'topic_opening'], ['preview', 'reading', {}, 'topic_opening'],
    ['waiting', 'counts', { checking: true }, 'topic_dossier_counts'],
    ['waiting', 'header', { newer: true }, 'topic'], ['preview', 'lookup', { newer: true }, 'lookup'],
  ]) for (const action of ['gesture', 'typing']) {
    const { calls, landed, document } = await openLanding(land, { ...options, interruptAt, action });
    assert.equal(calls.at(-1)[0], lastRead);
    assert.deepEqual(landed, [], [land, interruptAt, action].join(' '));
    if (action === 'typing') assert.equal(document.activeElement.tagName, 'TEXTAREA');
  }
});

test('1869 a new wait uses its own position after Checking and a stale preview resolves its source again', async () => {
  const { calls, landed } = await openLanding('waiting', { checking: true });
  assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic_dossier_counts']);
  assert.equal(landed[0].key, 'replacement');
  assert.equal(landed[0].source, null);
  const preview = await openLanding('preview', { newer: true });
  assert.deepEqual(preview.calls.at(-1), ['lookup', message]);
  await assert.rejects(openLanding('preview', { replaced: true }), /preview is no longer waiting/);
});
