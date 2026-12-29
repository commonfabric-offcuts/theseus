import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { rememberEarlier } from '../web/dossier-fill.mjs';
import { stackState } from '../web/reply-stacks.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { parseRoute, routeHref, topicTarget } from '../web/topic-navigation.mjs';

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
function fixture({ row = true, visible = true, height = 330, projected = 'ask', resident = true } = {}) {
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
  if (resident) messages.set('ask', ask);
  const env = {
    windowReadSerial: 0, listAccessEpoch: 1, windowTargets: new Set(), document, retired: false,
    topicUnavailable: false, topic: { id: 'topic' }, singleDossier: null, shell: {}, messageWindows: null,
    registry: { generation: 1, cleanup: { foreground: () => ({ release() {}, read: fn => fn() }) } },
    views: { messages, dossierPaging: {}, messagesPage: () => true }, feedMessages: () => messages,
    bootstrap: { actor: 'reader' }, ownWithdrawnQuestion: () => false, CSS: { escape: id => id },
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
  return { calls, settle, move, document, jump: (foldCover = false, askCard = false) =>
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
