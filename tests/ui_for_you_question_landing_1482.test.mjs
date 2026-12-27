import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openingTopic } from '../web/topic-opening.mjs';
import { firstActiveQuestionOf } from '../web/topic-navigation.mjs';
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
  return { calls, settle, move, document, jump: (foldCover = false) => land('ask', { source, exact: true, question: true, foldCover }) };
}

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
    const queries = [];
    const load = run(read + '\nreturn loadDossierMembers;', {
      views: { dossierPaging: { topicId: 'topic', replies }, messages: new Map([['root', {}]]), messagesPage: () => true },
      registry: { cleanup: { foreground: () => ({ release() {}, read: fn => fn() }) } },
      listAccessEpoch: 1, openDossierPage: () => true, windowTargets: new Set(), bootstrap: {},
      pressHold: { over() {} }, paintViews() {}, checkedView: value => value,
      api: { view: (name, args) => {
        queries.push(args);
        return { items: [{ topic_id: 'topic', stack_position: { root_id: 'root' } }], next_cursor: 30 };
      } },
    });
    assert.ok(await load('root', null, null, () => true, { keepEarlier: true }));
    assert.equal(replies.get('root'), expected);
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

for (const land of ['question', 'dossier']) test('1482 ' + land + ' owns the initial reading and yields to a newer move', async () => {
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
      route: { kind: 'topic', message: land === 'question' ? 'ask' : 'root', land },
      anchoredSource: { dossier: { root_id: 'root' } }, views: { messages: new Map() },
      singleDossier: view, singleDossierStarted: false, canReadOpenDossiers: () => true,
      openDossiers: { openBeforeRail: fn => fn() }, document: { visibilityState: 'visible' },
      place: { single: true, root: 'root', offset: -800 }, hasSavedPlace: true,
      startSingleDossier: () => calls.push('saved position'), opening: null, messageAnswer: { commit_seq: 7 },
      latestContentCommit: () => 7, bootstrap: {}, atLatest: false, atUnread: false, atWaiting: false,
      arrivalNavigation: 9, landingSerial: 9, readingGesture: 0, listAccessEpoch: 1, still: () => current,
      loadMarks: () => reading, laidOut: false, noteRead() {}, menuArrival: null, retired: false,
      topicUnavailable: false, notebookReturning: () => false, run: fn => { const p = fn(); tasks.push(p); return p; },
      landOnMessage: (id, options) => { calls.push([id, options.serial, options.current(), options.dossier, options.question]); return true; },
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
      [[env.route.message, 9, true, land === 'dossier', land === 'question'], 'finished']);
  }
});

test('1869 a confirmed position cannot revive a withdrawn Ask on the cover or substitute another card', async () => {
  for (const resident of [true, false]) for (const cover of [true, false]) {
    const f = fixture({ resident, withdrawn: true });
    assert.equal(await f.jump(cover), !cover);
    assert.deepEqual(f.calls.filter(call => call[0] !== 'page'), cover ? [] : [['reader', 'ask']]);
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
async function openLanding(land, { prepared = false, code, checking = false, newer = false, replaced = false, seq = 16 } = {}) {
  const bootstrap = { instance_id: 'instance', actor: 'reader', transport: { live: { seq } } };
  const header = (checking, replacement = false) => {
    const asks = [{ actor_id: bootstrap.actor, message_id: message, checking, since_ms: 1 }];
    if (replacement) asks.push({ actor_id: bootstrap.actor, message_id: 'replacement', since_ms: 2 });
    return { topic: { id, asks } };
  };
  const route = { kind: 'topic', id, message, land }, calls = [], landed = [], tasks = [];
  const landing = { instance_id: bootstrap.instance_id, topic_id: id, source_ref: { kind: 'message', id: message },
    dossier: { root_id: 'original' }, seq: 9 };
  const api = { view: async (name, args) => {
    calls.push([name, args]);
    if (name === 'source') return landing;
    assert.equal(name, 'topic_dossier_counts');
    return { instance_id: bootstrap.instance_id, waiting_by_author: {
      agent: { first_message_id: 'replacement', first_is_question: true } } };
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
    firstReading: Promise.resolve(), arrivalNavigation: 1, landingSerial: 1, still: () => true,
    run: fn => tasks.push(fn()), finishDossierArrival() {},
    topic: null, live: { seq: newer ? 17 : seq },
    firstTopicRead: async (name, args) => {
      calls.push([name, args]);
      assert.equal(name, 'topic');
      return header(checking || seq > 16, seq > 16);
    },
    listAccessEpoch: 0, topicUnavailable: false, authorityReviewPending: () => false, reader: null,
    registry: { cleanup: { list: fn => fn({}) } }, views: {}, showLine() {}, $() {},
    validDossierCounts: answer => answer, firstActiveQuestionOf,
    dossierRootForMessage: async key => { calls.push(['lookup', key]); return 'original'; },
    singleDossier: { enabled: true }, prepareSingleDossier: async () => true, releaseTopArrivals() {},
    feedMessages: () => new Map(), pendingPayload: () => true,
    coverOf: () => ({ owner: 'reader', payload: { message_id: 'other' } }),
    messageWindows: { landCoverWait: (root, key) => replaced ? null : ({ focus() { landed.push({ root, key }); } }),
      restoreForLanding() {} }, lightWaitingCard() {},
    landOnMessage: (key, options) => { landed.push({ key, ...options }); return true; },
    stayedWhy: error => { throw error.cause ?? error; },
  };
  if (replaced) env.views.dossierPaging = {};
  const opening = await run('return (async () => {\n' + wait + admission + freshness +
    installHeader + arrival + '\nreturn opening; })()', env);
  await Promise.all(tasks);
  return { calls, landed, opening, landing, topic: env.views.topic };
}

for (const land of ['waiting', 'preview', 'question', 'cover']) {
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
      assert.deepEqual(calls.map(([name]) => name), ['question', 'cover'].includes(land)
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

test('1869 a new wait uses its own position after Checking and a stale preview resolves its source again', async () => {
  const { calls, landed } = await openLanding('waiting', { checking: true });
  assert.deepEqual(calls.map(([name]) => name), ['topic_opening', 'topic_dossier_counts']);
  assert.equal(landed[0].key, 'replacement');
  assert.equal(landed[0].source, null);
  const preview = await openLanding('preview', { newer: true });
  assert.deepEqual(preview.calls.at(-1), ['lookup', message]);
  await assert.rejects(openLanding('preview', { replaced: true }), /preview is no longer waiting/);
});
