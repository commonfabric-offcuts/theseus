import test from 'node:test';
import { hasDismissOnlyChat, isDismissOnlyMessage, questionOf } from '../web/question-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderer799 } from './fixtures/renderer799.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { mayStartFrom } from '../web/whisper-choice.mjs';
import { configureCoverRefresh, firstCoverMenuItem } from '../web/cover-refresh.mjs';
import { openLinksWith } from '../web/links.mjs';
import { withdrawalItem } from '../web/question-withdrawal.mjs';
import { removalItem } from '../web/message-removal.mjs';
import { ARCHIVE_KEYS, COVER_REQUEST_KEY, FILE_TO_WIKI_KEYS, dossierReplyMenuItem, stackMenuItems } from '../web/stack-menu-items.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const menuCode = app.slice(app.indexOf('function messageMenuItems(item,'), app.indexOf('function moveDossier(id,'));
const readerCode = app.slice(app.indexOf('function readerMessageMenuItems(p)'), app.indexOf('// Who may edit which message here'));
const labels = items => items.map(item => item.label);
const later = () => { let resolve; const promise = new Promise(done => resolve = done); return { promise, resolve }; };
function fixture({ phone = false, below = false, starred = false, folded = false, unavailable = false } = {}) {
  const r = renderer799(), calls = [], doc = r.list.ownerDocument;
  const position = { root_id: 'm-first', can_move: true, below, through: below ? 2 : null, aside_revision: 1, at: { acts: 1, messages: 2 } };
  const state = r.add([{ id: 'm-first', seq: 1, topic_id: 't-fixture', author_id: 'fixture-agent', author_kind: 'agent', stack_position: position },
    { id: 'm-reply', seq: 2, topic_id: 't-fixture', author_id: 'fixture-agent', author_kind: 'agent', reply_to: 'm-first', stack_position: position }]);
  for (const n of r.list.descendants()) n.getClientRects = () => [{}];
  const item = r.messages.get('m-first'), anchor = doc.createElement('button');
  const feed = { list: r.list, state, undos: [], dossierName: () => 'Trail notes', actsOf: () => ({ starred, folded }),
    entryFor: id => [...r.list.descendants()].find(node => node.dataset.id === id),
    star: item => calls.push(['star', item.id]), setFold: (item, value, options) => calls.push(['fold', item.id, value, options.focus]),
    setAside: (stack, value, options) => calls.push(['aside', stack.id, value, options.focus]),
    startRename: stack => calls.push(['rename', stack.id]), move: () => {}, join: () => {}, fold: () => {}, arrange: () => {}, focusOn: () => {},
    menuItems(item, options) { return StackFeed.prototype.menuItems.call(this, item, options); } };
  const p = { source: { ...item, source_ref: { kind: 'message', id: item.id }, author: item.author_id, body: 'Full source', dossier: { can_move: true } },
    sourceUnavailable: unavailable, editors: { reply: {} } };
  const registry = { current: p, generation: 1, inline: { surface: 'inline' },
    isCurrent: q => q === registry.current || q === registry.inline && !registry.current,
    isSourceCurrent: q => q === registry.current,
    close: async q => { calls.push(['close']); if (q !== registry.current) return false; registry.current = null; ++registry.generation; return true; },
    startDossier: async (q, options) => { calls.push(['dossier', q.source.source_ref.id, options]); registry.current = null; return true; } };
  const reader = { presentation: p, source: p.source, quotable: true, layoutShape: 'stacked', layoutChoice: phone ? null : 'Wide layout',
    quote: () => calls.push(['quote']), toggleLayout: () => calls.push(['layout']), names: () => ['fixture-agent'], notice: error => calls.push(['notice', error.message]) };
  let menu;
  const steps = ['↑', '↓'].map(textContent => Object.assign(doc.createElement('button'), { textContent }));
  const env = { hasDismissOnlyChat, isDismissOnlyMessage, questionOf, personPage: null, ARCHIVE_KEYS, COVER_REQUEST_KEY, FILE_TO_WIKI_KEYS, feedMessages: () => r.messages, views: null, messageWindows: null, dossierDestinations: () => [], location: { href: 'http://fixture/' },
    window: { matchMedia: () => ({ matches: phone }) }, document: doc, stackFeed: feed, stackMenuItems, dossierReplyMenuItem, topicUnavailable: false, outcomeReached: false,
    topic: { id: 't-fixture' }, topicState:null, retired: false, registry, reader, messageEdit: null, pipelineRow: { on: true }, pipelineAddFor: null,
    bootstrap: { actor: 'fixture-human' }, messageEntries: new Map(), cardScroll: { clipped: () => true, showFull: () => calls.push(['full']) },
    cardIn: () => ({}), cardMenuActs: (_item, items) => items, run: fn => fn(),
    marks: { state: () => ({ marked: false }) }, mayEdit: () => true, editRights: () => ({}), editOpener: () => anchor,
    updateMenuItem: () => ({ label: 'Ask for update', glyph: 'refresh', state: () => ({}), act: () => calls.push(['update']) }), updateContext: () => ({}),
    withdrawalItem, withdrawals: { withdraw: item => calls.push(['withdraw', item.id]) },
    removalItem, removals: { remove: item => calls.push(['remove', item.id]) },
    copyLink: (...args) => calls.push(['copy', ...args.slice(0, 2)]), editMessage: id => calls.push(['edit', id]),
    markFromMenu: (id, marked) => calls.push(['mark', id, marked]), moveDossier: id => calls.push(['move', id]), mayStartFrom,
    textDisplayMenuItems: () => [{ label: 'Text display', glyph: 'text', act: () => {} }],
    openStartLine: () => calls.push(['topic', registry.current.source.source_ref.id]),
    openPipelineAdd: () => calls.push(['pipeline', registry.current.source.source_ref.id]), closePipelineAdd: () => {},
    openSource: async () => p, messageLink: (topic, id) => 'fixture/' + topic + '/' + id,
    whisperPeople: () => ({ kindOf: () => 'agent' }), inline: { show: () => calls.push(['show']), pop: () => calls.push(['pop']) },
    status: error => calls.push(['status', error.message]),
    $: id => id === 'reader-stepping' ? { children: steps } : anchor, readerFeedItem: () => item, openMessageMenu: options => { menu = options; },
  };
  const make = overrides => new Function(...Object.keys({ ...env, ...overrides }), menuCode + '\n' + readerCode + '\nreturn { messageMenuItems, sharedMessageMenuItems, openReaderMenu, withMenuSource: typeof withMenuSource === "function" ? withMenuSource : null };')(...Object.values({ ...env, ...overrides }));
  return { ...r, p, reader, registry, feed, item, anchor, calls, make, menu: () => menu, methods: make({}) };
}

test('feed and Reader consume the same actions; arrangement, full message, quote and layout remain on their own surface', () => {
  for (const phone of [false, true]) {
    const f = fixture({ phone }), feed = f.methods.messageMenuItems(f.item, f.anchor);
    f.methods.openReaderMenu(); const reader = f.menu().items;
    const common = ['Star for me', 'Fold', 'Copy Link', 'Edit', 'Ask for update', 'Mark unread',
      'Start a topic from this', 'Start a new dossier'];
    for (const items of [feed, reader]) {
      for (const label of common) assert.ok(labels(items).includes(label), label);
      assert.equal(items.find(item => item.label === 'Start a new dossier').glyph, 'new-dossier');
      assert.equal(items.find(item => item.label === 'Edit').glyph, 'pencil');
    }
    for (const label of ['Rename', 'Archive dossier', 'Move to topic…', 'Add to pipeline', 'Move to Trash', 'Mark done']) {
      assert.ok(labels(feed).includes(label), label);
      assert.ok(!labels(reader).includes(label), label);
    }
    assert.equal(labels(feed).includes('Text display'),false,'1091 Paragraphs moved atomically to the rail foot');
    assert.equal(labels(reader).includes('Text display'),false);
    assert.equal(labels(reader).some(label => /stack|latest|Show all|Show full|Move or join/.test(label)), false);
    assert.ok(labels(feed).includes('Show full message')); assert.ok(labels(reader).includes('Quote selection')); assert.equal(labels(reader).includes('Wide layout'), !phone);
    assert.equal(labels(feed).includes('Quote selection'), false); assert.equal(labels(feed).includes('Wide layout'), false);
  }
});

test('1307 Reader keeps Quote and paired Layout while the topic header owns completion and archive',()=>{
  const f=fixture(),current={id:'t-fixture',state:'active',archived:false},calls=[];
  const methods=f.make({topicState:{topic:current,says:true,controls:{managed:true}},runTopicMenuAction:(topic,key)=>calls.push([topic,key])});
  methods.openReaderMenu();const items=f.menu().items;
  assert.equal(f.menu().reader, true);
  assert.deepEqual(items.filter(i => i.key?.startsWith('layout-')).map(i => [i.label, i.checked]),
    [['Wide layout', false], ['Stacked layout', true]]);
  assert.ok(items.some(i => i.label === 'Quote selection'));
  assert.equal(items.some(i => ['Mark topic done', 'Archive topic'].includes(i.label)), false);
  items.find(i => i.key === 'layout-stacked').act();
  items.find(i => i.key === 'layout-wide').act();
  assert.deepEqual(f.calls, [['layout']]);
  assert.deepEqual(calls, []);
});

test('863 rail uses the actual page descriptor list; an unloaded topic constructs choices without calling owners', t => {
  configureCoverRefresh(() => ({ bootstrap: { instance_id: 'fixture863', actor: 'fixture-human' }, api: { command() { assert.fail('a menu open sends nothing'); } } }));
  t.after(() => configureCoverRefresh(null));
  for (const phone of [false, true]) {
    const f = fixture({ phone }), chosen = [];
    const start = app.indexOf('function railDossierMenu('), end = app.indexOf('let railMarks', start);
    const env = { topic: { id: 't-fixture' }, views: { messages: f.messages }, topicUnavailable: false,
      messageMenuItems: f.methods.messageMenuItems, sharedMessageMenuItems: f.methods.sharedMessageMenuItems,
      document: f.list.ownerDocument, firstCoverMenuItem, window: { matchMedia: () => ({ matches: phone }) } };
    const rail = new Function(...Object.keys(env), app.slice(start, end) + ';return railDossierMenu;')(...Object.values(env));
    const page = f.methods.messageMenuItems(f.item, null, f.anchor);
    const loaded = rail(f.item, f.anchor, (...args) => chosen.push(args));
    assert.deepEqual(loaded.map(x => [x.key, x.label, x.checked]), page.map(x => [x.key, x.label, x.checked]));
    loaded.find(x => x.key === 'rename').act(); assert.deepEqual(chosen, [['rename', 'Rename']]); assert.deepEqual(f.calls, []);
    const remote = rail({ ...f.item, id: 'm-remote', topic_id: 't-remote' }, f.anchor, (...args) => chosen.push(args));
    for (const key of ['rename', 'aside', 'star', 'cover-refresh', 'Copy Link', 'Move to topic…', 'Mark read', 'Mark unread']) assert.ok(remote.some(x => x.key === key), key);
    remote.find(x => x.key === 'rename').act(); assert.equal(chosen.length, 2); assert.deepEqual(f.calls, []);
  }
});

test('366 card, dossier and Reader use one shared withdrawal action with the exact source', () => {
  for (const phone of [false, true]) {
    const f = fixture({ phone });
    Object.assign(f.item, { author_id: 'fixture-human', intent: 'ask' });
    Object.assign(f.p.source, { author: 'fixture-human', author_id: 'fixture-human', intent: 'ask' });
    const methods = f.make({ editRights: () => ({ actor: 'fixture-human' }) });
    const card = methods.messageMenuItems(f.item, f.anchor);
    const dossier = methods.messageMenuItems(f.item, null, f.anchor, [
      { label: 'Reply', glyph: 'reply', act() {} },
      { label: 'Withdraw question', glyph: 'undo', act() { throw Error('duplicate withdrawal owner'); } },
    ]);
    methods.openReaderMenu();
    for (const items of [card, dossier, f.menu().items]) {
      const offered = items.filter(item => item.label === 'Withdraw question');
      assert.equal(offered.length, 1);
      offered[0].act();
    }
    assert.deepEqual(f.calls, [['withdraw', 'm-first'], ['withdraw', 'm-first'], ['withdraw', 'm-first']]);
    f.item.withdrawal = f.p.source.withdrawal = { by: 'fixture-human', at_ms: 42 };
    assert.equal(labels(methods.messageMenuItems(f.item, f.anchor)).includes('Withdraw question'), false);
    methods.openReaderMenu(); assert.equal(labels(f.menu().items).includes('Withdraw question'), false);
  }
});

// Keep the original case names for release comparisons (1347).
// Reader star and fold use the loaded message owners without moving focus into the feed.
test('Reader star, fold and archive use the loaded message owners without moving focus into the feed', () => {
  for (const [starred, folded, below] of [[false, false, false], [true, true, true]]) {
    const f = fixture({ starred, folded, below }); f.methods.openReaderMenu(); const items = f.menu().items;
    items.find(x => x.label === (starred ? 'Unstar' : 'Star for me')).act();
    items.find(x => x.label === (folded ? 'Unfold' : 'Fold')).act();
    assert.ok(!items.some(x => x.key === 'aside'));
    assert.deepEqual(f.calls, [['star', 'm-first'], ['fold', 'm-first', !folded, false]]);
  }
  const f = fixture({ starred: true }); f.methods.openReaderMenu();
  const fold = f.menu().items.find(item => item.key === 'fold');
  assert.equal(fold.disabled, false); assert.equal(fold.label, 'Fold — Starred messages stay in view; unstar it to fold.');
  fold.act();
  assert.deepEqual(f.calls, [['fold', 'm-first', true, false]]);
});

// 1347 — Reader never offers Rename on an opening or reply, and the feed keeps it.
test('Reader Rename retains and closes the Reader before opening the existing dossier title field; a reply has no Rename', () => {
  const f = fixture();
  for (const item of f.messages.values())
    assert.equal(labels(f.feed.menuItems(item, { reader: true }).first).includes('Rename'), false);
  f.methods.messageMenuItems(f.item, f.anchor).find(x => x.label === 'Rename').act();
  assert.deepEqual(f.calls, [['rename', 'm-first']]);
});

test('phone title extras retain Reply and use only the shared Archive owner', async () => {
  const f = fixture({ phone: true });
  const entry = { isConnected: true };
  const methods = f.make({ messageEntries: new Map([[f.item.id, entry]]),
    coverWritingAvailable: () => true, replyInCard: id => f.calls.push(['reply', id]) });
  const items = methods.messageMenuItems(f.item, null, f.anchor, [
    { label: 'Reply', glyph: 'reply', act: () => { throw Error('duplicate owner'); } },
    { label: 'Archive dossier', glyph: 'archive', act: () => { throw Error('duplicate owner'); } },
  ]);
  assert.equal(labels(items).filter(label => label === 'Archive dossier').length, 1);
  assert.equal(items[0].label, 'Reply');
  await items[0].act(); items.find(item => item.label === 'Archive dossier').act();
  assert.deepEqual(f.calls, [['reply', 'm-first'], ['aside', 'm-first', true, true]]);
});

test('Reply on a nested whisper keeps that message as the reply source', async () => {
  const f = fixture(), whisper = { ...f.messages.get('m-reply'), whisper: true };
  const methods = f.make({ messageEntries: new Map([[whisper.id, { isConnected: true }]]),
    coverWritingAvailable: () => true, replyInCard: id => f.calls.push(['reply', id]) });
  await methods.messageMenuItems(whisper, f.anchor).find(choice => choice.key === 'reply').act();
  assert.deepEqual(f.calls, [['reply', whisper.id]]);
});

// 1347 — No Rename action can request a Reader close.
test('Rename stays put when keeping the Reader fails or another source wins the close', () => {
  const f = fixture();
  f.registry.close = () => assert.fail('A Reader action tried to close the source for Rename');
  f.methods.openReaderMenu();
  const retained = f.menu().items;
  assert.equal(retained.some(item => item.key === 'rename'), false);
  assert.equal(f.registry.current, f.p);
  assert.deepEqual(f.calls, []);
});

test('1347 Reader shares the message card’s filing label, public root check and exact destination', () => {
  const f = fixture(), filed = [];
  const reply = f.messages.get('m-reply');
  const methods = f.make({ bootstrap: { actor_kind: 'human', actor: 'fixture-human' },
    openWikiFilingFrom: args => filed.push(args), dossierPreview: () => 'Trail notes' });
  for (const item of [f.item, reply]) {
    const filing = () => methods.sharedMessageMenuItems(item, { anchor: f.anchor, presentation: f.p, messageOnly: true })
      .find(choice => choice.key === 'File to wiki…');
    const action = filing();
    assert.equal(action.label, item === reply ? 'File its dossier to wiki…' : 'File to wiki…');
    assert.equal(action.keys, '⌥K');
    action.act();
    assert.deepEqual(filed.pop(), { root: f.item.id, anchor: f.anchor, title: 'Trail notes' });
    item.whisper = true;
    assert.equal(filing(), undefined);
    item.whisper = false;
  }
  f.item.withheld = true;
  assert.ok(!methods.sharedMessageMenuItems(reply, { anchor: f.anchor, presentation: f.p, messageOnly: true })
    .some(choice => choice.key === 'File to wiki…'));
});

test('feed Start topic and Add pipeline open the exact source; a superseded or failed open performs no action', async () => {
  for (const label of ['Start a topic from this', 'Add to pipeline', 'Start a new dossier']) {
    const f = fixture(), wait = later(); let opened = 0;
    const methods = f.make({ openSource: async ref => { assert.equal(ref.id, 'm-first'); ++opened; await wait.promise; return f.p; } });
    const action = methods.messageMenuItems(f.item, f.anchor).find(x => x.label === label).act();
    f.registry.current = { ...f.p }; wait.resolve(); await action;
    assert.equal(opened, 1); assert.deepEqual(f.calls, []);
    const failed = f.make({ openSource: async () => null });
    await failed.messageMenuItems(f.item, f.anchor).find(x => x.label === label).act(); assert.deepEqual(f.calls, []);
  }
  for (const [label, expected] of [['Start a topic from this', 'topic'], ['Add to pipeline', 'pipeline']]) {
    const f = fixture(); await f.methods.messageMenuItems(f.item, f.anchor).find(x => x.label === label).act();
    assert.deepEqual(f.calls, [[expected, 'm-first']]);
  }
});

test('new dossier from Reader moves its reply, feed leaves it, and both open the existing New message composer', async () => {
  for (const inReader of [false, true]) {
    const f = fixture(); let items;
    if (inReader) { f.methods.openReaderMenu(); items = f.menu().items; } else items = f.methods.messageMenuItems(f.item, f.anchor);
    await items.find(x => x.label === 'Start a new dossier').act();
    assert.equal(f.calls[0][0], 'dossier'); assert.equal(f.calls[0][2].moveReply, inReader);
    assert.equal(f.calls[0][2].link, 'fixture/t-fixture/m-first');
    assert.deepEqual(f.calls.slice(1), [['show'], ['pop']]);
  }
});

test('an agent whisper offers no topic/pipeline extraction, and an unavailable Reader offers no message actions', () => {
  const f = fixture(); f.item.whisper = true; f.p.source.whisper = true;
  const feed = f.methods.messageMenuItems(f.item, f.anchor); f.methods.openReaderMenu();
  for (const items of [feed, f.menu().items]) for (const label of ['Start a topic from this', 'Add to pipeline']) assert.equal(labels(items).includes(label), false);
  const unavailable = fixture({ unavailable: true }); unavailable.reader.quotable = false; unavailable.methods.openReaderMenu();
  assert.deepEqual(unavailable.menu().items.map(i => i.key), ['layout-wide', 'layout-stacked', 'reader-above', 'reader-below', 'reader-close']);
});

test('the actual app source-open returns only the confirmed current presentation, never a cancelled or superseded source', async () => {
  const openCode = app.slice(app.indexOf('async function openSource('), app.indexOf('// Synchronous repaint owners retain writing'));
  for (const outcome of ['current', 'cancelled', 'superseded', 'unavailable', 'recovering']) {
    const source = { instance_id: 'i-fixture', source_ref: { kind: 'message', id: 'm-first' } }, p = { source, token: 1 };
    const registry = { interactive: {}, generation: 1, isCurrent: q => q === p };
    const reader = { dialog: { open: true }, presentation: p, source, paintOffer() {}, notice() {} };
    if (outcome === 'superseded') reader.presentation = {};
    if (outcome === 'unavailable') p.sourceUnavailable = true;
    const env = { singleDossier: null, clearVisitNew() {}, opening: 0, registry, topic: { id: 't-fixture' }, views: { retain() {} }, listAccessEpoch: 1,
      holdCardReplyRestores: outcome === 'recovering',
      status() {}, marks: { open: async () => {
        assert.notEqual(outcome, 'recovering', 'Reader loading waits for draft recovery');
        return outcome === 'cancelled' ? null : p;
      } }, retired: false, shell: { peopleFenced: false }, api: {},
      bootstrap: { instance_id: 'i-fixture' }, reader, releaseTopArrivals() {}, landOn() {} };
    const open = new Function(...Object.keys(env), openCode + '\nreturn openSource;')(...Object.values(env));
    const result = await open({ kind: 'message', id: 'm-first' });
    assert.equal(result === p, outcome === 'current', outcome);
  }
});

// 1347 — The feed keeps the cover request and pending link outside Reader.
test('feed and Reader keep 840’s one cover request and pending-link owner', async t => {
  const f = fixture(), doc = f.list.ownerDocument, storage = new Map(), sent = [], opened = [];
  doc.querySelectorAll = selector => f.list.querySelectorAll(selector);
  doc.defaultView = { localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } };
  const make = doc.createElement;
  doc.createElement = tag => {
    const node = make(tag); node.click = () => node.listeners.click?.({ button: 0, stopPropagation() {}, preventDefault() {} }); return node;
  };
  openLinksWith((route, title, node) => opened.push([route.message, node.href]));
  configureCoverRefresh(() => ({ bootstrap: { instance_id: 'menus861-' + f.item.id, actor: 'fixture-human', authority: { authority_id: 'a-fixture', authority_epoch: 'e-fixture' } },
    api: { command: async envelope => { sent.push(envelope); return { ...envelope, status: 'committed', recorded: true,
      result: { refresh_revision: 1, refresh: { state: 'pending', recipient: 'fixture-writer', request_message_id: 'm-request' } } }; } }, changed() {} }));
  t.after(() => { configureCoverRefresh(null); openLinksWith(null); });
  f.methods.openReaderMenu(); assert.ok(!f.menu().items.some(x => x.key === COVER_REQUEST_KEY));
  await f.methods.messageMenuItems(f.item, f.anchor).find(x => x.label === 'Ask for a cover').act();
  assert.equal(sent.length, 1); assert.equal(sent[0].kind, 'stack.cover_refresh'); assert.equal(sent[0].target.message_id, 'm-first');
  f.methods.openReaderMenu(); assert.ok(!f.menu().items.some(x => x.key === COVER_REQUEST_KEY));
  await f.methods.messageMenuItems(f.item, f.anchor).find(x => x.label === 'Open the cover request').act();
  assert.equal(sent.length, 1); assert.equal(opened.length, 1); assert.equal(opened[0][0], 'm-request');
  assert.equal(f.feed.menuItems(f.messages.get('m-reply'), { reader: true }).first.some(x => /cover/.test(x.label)), false);
});


// 1347 — Only the feed and dossier menus offer Move to topic.
test('move-to-topic uses the chosen dossier glyph on feed, dossier and Reader menus', () => {
  for (const phone of [false, true]) {
    const f = fixture({ phone });
    const menus = [f.methods.messageMenuItems(f.item, f.anchor),
      f.methods.messageMenuItems(f.item, null, f.anchor, [{ label: 'Reply', glyph: 'reply', act() {} }])];
    f.methods.openReaderMenu();
    assert.ok(!f.menu().items.some(item => item.glyph === 'movetopic'));
    for (const items of menus) {
      const moves = items.filter(item => item.label === 'Move to topic…');
      assert.equal(moves.length, 1, 'one existing move action on each surface');
      assert.equal(moves[0].glyph, 'movetopic', 'moving a dossier uses the chosen folder-and-arrow glyph');
      assert.equal(items.find(item => item.label === 'Start a topic from this').glyph, 'topic', 'starting a topic keeps its own glyph');
      moves[0].act();
    }
    assert.deepEqual(f.calls, [['move', 'm-first'], ['move', 'm-first']], 'all surfaces retain the exact existing move owner');
  }
});

test('1167 the shared menu exposes lift only on a public, movable dossier', () => {
  const f = fixture();
  const hasLift = (item, methods = f.methods) => labels(methods.sharedMessageMenuItems(item, { anchor: f.anchor }))
    .includes('Move dossier to a new topic');
  assert.equal(hasLift(f.item), true);
  assert.equal(hasLift({ ...f.item, whisper: true }), false);
  assert.equal(hasLift({ ...f.item, stack_position: { ...f.item.stack_position, can_move: false } }), false);
  assert.equal(hasLift(f.item, f.make({ topic: { id: 't-fixture', archived: true } })), false);
  assert.equal(hasLift(f.item, f.make({ outcomeReached: true })), false);
  assert.equal(hasLift(f.item, f.make({ topicUnavailable: true })), false);
});

test('1307 Reader shortcuts are exact and leave writing, composition and already handled events alone', async () => {
  const { readerMessageKey } = await import('../web/pane-keys.mjs');
  const file = { code: 'KeyK', altKey: true };
  assert.equal(readerMessageKey(file), 'File to wiki…');
  assert.equal(readerMessageKey({ key: 'x' }), 'fold');
  const reply = { key: 'Enter', metaKey: true };
  assert.equal(readerMessageKey(reply), null);
  assert.equal(readerMessageKey(reply, { menu: true }), 'reply');
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { shiftKey: true },
    { target: { closest: selector => selector.includes('textarea') } }, { ctrlKey: true }, { metaKey: true }])
    assert.equal(readerMessageKey({ ...file, ...extra }), null);
  for (const event of [{ key: 'ArrowRight', metaKey: true }, { key: 'ArrowRight', metaKey: true, shiftKey: true },
    { key: 'ArrowRight', metaKey: true, ctrlKey: true }, { key: 'Backspace', metaKey: true }, { code: 'KeyT', altKey: true }])
    for (const menu of [false, true]) assert.equal(readerMessageKey(event, { menu }), null);
});

// This partial provider offers no message pin for the opening. The Reader must
// never substitute a dossier or cover action for the unavailable message.
test('1347 Reader omits the opening pin row and keeps the exact reply pin action', () => {
  const f = fixture(), reply = f.messages.get('m-reply');
  f.feed.pinItems = item => item.id === f.item.id
    ? [{ key: 'pin-dossier' }, { key: 'pin-cover' }]
    : [{ key: 'pin-message', glyph: 'pin', act: () => f.calls.push(['pin', item.id]) }];
  const pins = items => items.filter(item => item.key?.startsWith('pin-'));
  f.methods.openReaderMenu();
  assert.deepEqual(pins(f.menu().items), []);
  assert.deepEqual(pins(f.methods.messageMenuItems(f.item, f.anchor)).map(i => i.key), ['pin-dossier', 'pin-cover']);
  f.p.source = { ...f.p.source, ...reply, source_ref: { kind: 'message', id: reply.id } };
  f.make({ readerFeedItem: () => reply }).openReaderMenu();
  const [pin] = pins(f.menu().items);
  assert.equal(pin.label, 'This message');
  pin.act();
  assert.deepEqual(f.calls, [['pin', reply.id]]);
});

test('1307 a Conversation reply still opens the Reader palette without a topic pin provider', () => {
  const f = fixture();
  const reply = f.messages.get('m-reply');
  f.p.source = { ...f.p.source, ...reply, source_ref: { kind: 'message', id: reply.id } };
  const methods = f.make({ readerFeedItem: () => reply, feedMessages: () => f.messages,
    topic: { id: reply.topic_id, kind: 'conversation' } });
  methods.openReaderMenu();
  const keys = f.menu().items.map(i => i.key);
  assert.ok(keys.includes('reply') && !keys.includes('trash'));
  assert.ok(!keys.some(key => key?.startsWith('pin-')));
});

// 1347 — A dossier already below the feed has no lifecycle controls in the single-dossier Reader.
test('1307 a dossier already below the feed still has Close in the single-dossier Reader', () => {
  const f = fixture({ below: true });
  f.feed.singleDossierRoot = f.item.id;
  f.feed.dockShortcuts = true;
  const first = f.feed.menuItems(f.messages.get('m-reply'), { reader: true }).first;
  assert.deepEqual(first.map(item => item.key), ['star', 'fold']);
});

test('1307 an obsolete load or superseded Reader close cannot open a floating window', async () => {
  const source = app.slice(app.indexOf('async function closeReaderForMenu('), app.indexOf('function readerPaletteControls('));
  for (const scenario of ['superseded load', 'superseded close', 'refused close', 'window limit', 'success']) {
    const f = fixture(), { p, registry, reader, item } = f;
    const loaded = new Map(), calls = [];
    const windows = { current: () => true, isPoppedOut: () => false, canOpen: () => scenario !== 'window limit',
      canPop: row => row === item, open: id => calls.push(id) };
    reader.dialog = { open: true, getBoundingClientRect() {} };
    reader.close = async () => {
      calls.push('close');
      if (scenario === 'refused close') return;
      registry.current = null;
      registry.generation += scenario === 'superseded close' ? 3 : 2;
      reader.dialog.open = false;
    };
    const env = { reader, registry, messageWindows: windows, feedMessages: () => loaded,
      messageEntries: new Map([[item.id, { isConnected: true }]]),
      loadDossierMembers: async () => {
        loaded.set(item.id, item);
        if (scenario === 'superseded load') ++registry.generation;
      } };
    const float = new Function(...Object.keys(env), source + ';return floatReaderMessage;')(...Object.values(env));
    await float(p, windows, item.id, item.id);
    assert.deepEqual(calls, scenario === 'success' ? ['close', item.id] :
      ['superseded load', 'window limit'].includes(scenario) ? [] : ['close'], scenario);
  }
});

test('1307 a standalone Reader requests only the opening and displayed reply, and cancels a late menu', async () => {
  const source = app.slice(app.indexOf('async function loadReaderMenu('), app.indexOf('function showReaderMenu('));
  for (const action of ['open', 'Escape', 'outside', 'new source', 'refused']) {
    const { p, registry, reader } = fixture(), document = new EventTarget(), calls = [];
    const env = { document, registry, reader, topicUnavailable: false,
      loadDossierMembers: async (root, cursor, id, current, options) => {
        assert.deepEqual([root, cursor, id, options], ['m-first', null, 'm-reply', { pin: 'm-reply' }]);
        if (action === 'new source') ++registry.generation;
        if (action === 'Escape') document.dispatchEvent(new Event('keydown'));
        if (action === 'outside') document.dispatchEvent(new Event('pointerdown'));
        if (action === 'refused') throw Error('Read unavailable');
        assert.equal(current(), action === 'open');
      } };
    const load = new Function(...Object.keys(env), source + ';return loadReaderMenu;')(...Object.values(env));
    await load(p, 'm-first', 'm-reply', () => calls.push('shown'));
    assert.equal(calls.length, Number(['open', 'refused'].includes(action)));
  }
});

test('1307 a direct Reader shortcut loads a missing opening and refuses a changed dossier', async () => {
  const code = app.slice(app.indexOf('function withReaderMenu('), app.indexOf('function showReaderMenu('));
  for (const actual of ['m-first', 'other', null, 'mismatch', 'refused']) {
    const f = fixture(), calls = [], loaded = new Map();
    loaded.set('m-reply', { stack_position: { root_id: 'm-first' } });
    const source = { ...f.p.source, source_ref: { kind: 'message', id: 'm-reply' }, dossier: { root_id: 'm-first' } };
    f.p.source = source;
    const env = { topic: { id: source.topic_id }, reader: f.reader, registry: f.registry, document: new EventTarget(),
      views: { dossierPaging: {} }, topicUnavailable: false, feedMessages: () => loaded, run: fn => fn(),
      loadDossierMembers: async (root, cursor, id) => {
        calls.push([root, id]);
        if (actual === 'mismatch') return false;
        if (actual === 'refused') throw Error('Read refused');
        if (actual) loaded.set(id, { stack_position: { root_id: actual } });
        else loaded.delete(id);
        return true;
      },
      readerMessageMenuItems: () => [{ key: 'File to wiki…', act: () => calls.push('file') }] };
    const shortcut = new Function(...Object.keys(env), code + ';return fileFromReader;')(...Object.values(env));
    await shortcut(f.p);
    assert.deepEqual(calls, [['m-first', 'm-reply'], ...(actual === 'm-first' ? ['file'] : [])]);
  }
});

test('1495 the feed opening gets all pin actions while Reader keeps only This message', () => {
  const f = fixture();
  const keys = ['pin-dossier', 'pin-cover', 'pin-message'];
  const pins = items => items.filter(item => item.key?.startsWith('pin-'));
  for (const pinned of [false, true]) {
    f.feed.pinItems = () => keys.map(key => ({ key, glyph: pinned ? 'unpin' : 'pin',
      act: () => f.calls.push(key) }));
    const choices = f.methods.sharedMessageMenuItems(f.item, { anchor: f.anchor, messageOnly: true });
    assert.deepEqual(pins(choices).map(choice => choice.key), keys);
    f.methods.openReaderMenu();
    const reader = pins(f.menu().items);
    assert.deepEqual(reader.map(choice => choice.label), [pinned ? 'Unpin this message' : 'This message']);
    reader[0].act();
  }
  assert.deepEqual(f.calls, ['pin-message', 'pin-message']);
});

test('1810 Record and Reader menus keep Reply on ordinary Asks and real group choices', () => {
  const f = fixture();
  for (const [group_chat, options, allowed] of [[true, ['Dismiss'], false], [false, ['Dismiss'], true],
    [true, ['Read this chat', 'Not now'], true]]) {
    f.item.question = { state: 'waiting', choice_rows: [{ group_chat, options, actor_id: 'fixture-human' }] };
    const feed = f.methods.messageMenuItems(f.item, f.anchor);
    f.methods.openReaderMenu();
    for (const items of [feed, f.menu().items]) assert.equal(labels(items).includes('Reply'), allowed);
  }
});
