import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderer799 } from './fixtures/renderer799.mjs';
import { entryOf } from '../web/reply-stacks.mjs';
import { cardIn } from '../web/fold.mjs';
import { OnboardingPrompt } from '../web/onboarding.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { messageMenuAtPress } from '../web/menu-door.mjs';
import { OutlineMenus, menuDoor } from '../web/outline-menus.mjs';
import { RailDimming } from '../web/rail-dimming.mjs';
import { outcomeMenuItems } from '../web/outcome-menu-items.mjs';
import { GLYPH_NAMES } from '../web/glyphs.mjs';
import { RailMenuCommands } from '../web/rail-menu-commands.mjs';
import { DossierSetMenu } from '../web/dossier-set-menu.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { DossierSelection } from '../web/dossier-selection.mjs';
import { KeyTree } from '../web/key-tree.mjs';
import { routeKey, routeHref, parseRoute, TopicNavigation } from '../web/topic-navigation.mjs';
import { consumeMenuRoute, dossierMenuRoute } from '../web/menu-route.mjs';
import { OutlineDossiers } from '../web/outline-dossiers.mjs';
import { unstarDossier } from '../web/dossier-unstar.mjs';
import { stackMenuItems } from '../web/stack-menu-items.mjs';
import { shareLinksFrom } from '../web/links.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
test('2109 the highlighted starred menu choice cannot undo a view change after opening', () => {
  const item = { id: 'root', topic_id: 'here' }, saves = [];
  let view = 'cards';
  const env = { topic: { id: item.topic_id }, views: { messages: new Map([[item.id, item]]) },
    retired: false, topicUnavailable: false,
    messageMenuItems: () => stackMenuItems({ head: true, view }, (key, value) => saves.push([key, value])).first };
  const code = app.slice(app.indexOf('function railDossierMenu('), app.indexOf('let railMarks')) +
    app.slice(app.indexOf('function runDossierMenuChoice('), app.indexOf('function openDossierMenuRoute('));
  const open = new Function(...Object.keys(env), code +
    ';return item => railDossierMenu(item, null, (key, label) => runDossierMenuChoice(item.id, key, label, null));')(...Object.values(env));
  for (const selected of ['cards', 'chat']) {
    view = selected;
    const shown = open(item).find(choice => choice.dossierView === selected);
    assert.equal(shown.checked, true);
    view = selected === 'cards' ? 'chat' : 'cards';
    shown.act();
    assert.deepEqual(saves, [], 'a refresh must not turn the highlighted choice into a write');
    open(item).find(choice => choice.dossierView === selected).act();
    assert.deepEqual(saves.splice(0), [['dossier-view', selected]], 'a fresh menu can switch back');
  }
});

test('863 an unloaded rail row never presents an unchecked archived count', () => {
  const body = app.match(/function railDossierMenu\(item, anchor, choose, notice\) \{([\s\S]*?)\n\}/)[1];
  const menu = new Function('item', 'topic', 'views', 'document', 'window', 'firstCoverMenuItem', 'sharedMessageMenuItems',
    'anchor', 'choose', 'notice', body);
  const item = { id: 'root', topic_id: 'elsewhere', stack_position: { below: true, member_count: 3 } };
  const choices = menu(item, { id: 'here' }, { messages: new Map() }, {}, {}, () => null,
    (_item, { remote }) => stackMenuItems(remote.stack, remote.choose).first, null, () => {});
  assert.equal(choices.find(choice => choice.key === 'aside').label, 'Bring back dossier');
});
const contextCode = app.slice(app.indexOf('function messageContextMenu('), app.indexOf('// The link names the message'));
function headerFixture() {
  const r = renderer799();
  r.add([{ id: 'm-root', topic_id: 't-one', author_id: 'agent', author_kind: 'agent', seq: 1 }]);
  for (const node of r.list.descendants()) node.nodeType = 1;
  const menus = [], choices = [{ label: 'the existing menu', act() {} }];
  const env = { $: () => r.list, entryOf, cardIn, views: { messages: r.messages },
    window: { getSelection: () => ({ isCollapsed: true }) }, menu: null, retired: false,
    openTopicDossierMenu: (item, anchor, first, at) => menus.push({ item, anchor, first, at }),
    messageMenuItems: item => { assert.equal(item.id, 'm-root'); return choices; },
    openMessageMenu: options => menus.push(options) };
  const make = overrides => new Function(...Object.keys({ ...env, ...overrides }), contextCode + ';return messageContextMenu;')(...Object.values({ ...env, ...overrides }));
  const event = target => ({ target, clientX: 73, clientY: 91, prevented: false, preventDefault() { this.prevented = true; } });
  return { ...r, menus, choices, make, event };
}

for (const selector of ['.stack-head', '.stack-name', '.reply-stack']) {
  test('863 dossier header context menu uses its root and existing list: ' + selector, () => {
    const f = headerFixture(), target = f.list.querySelector(selector);
    assert.ok(target, 'actual renderer supplies the target');
    const e = f.event(target); f.make()(e);
    assert.equal(e.prevented, true);
    assert.equal(f.menus.length, 1);
    assert.equal(f.menus[0].item.id, 'm-root');
    assert.deepEqual(f.menus[0].at, { x: 73, y: 91 });
  });
}

test('863 header menu leaves links, selected text and writing to their own controls', () => {
  for (const tag of ['a', 'input', 'textarea']) {
    const f = headerFixture(), target = f.list.ownerDocument.createElement(tag);
    f.list.querySelector('.stack-head').append(target); target.nodeType = 1;
    const e = f.event(target); f.make()(e);
    assert.equal(e.prevented, false); assert.equal(f.menus.length, 0);
  }
  const f = headerFixture(), e = f.event(f.list.querySelector('.stack-head'));
  f.make({ window: { getSelection: () => ({ isCollapsed: false }) } })(e);
  assert.equal(e.prevented, false); assert.equal(f.menus.length, 0);
});

test('863 actual header doors open once when a phone hold is followed by contextmenu', () => {
  const f = headerFixture(), handlers = new Map(); let tick;
  f.list.addEventListener = (name, fn) => handlers.set(name, [...handlers.get(name) ?? [], fn]);
  const at = app.indexOf("  const cancelDossierHold = menuDoor($('messages')"), end = app.indexOf("  $('start-from-message').setAttribute", at);
  const env = { $: () => f.list, window: { addEventListener() {} }, messageContextMenu: f.make(), messageMenuAtPress,
    menuDoor: (root, locate, open) => menuDoor(root, locate, open, { clock: { setTimeout(fn) { tick = fn; return 1; }, clearTimeout() {} } }) };
  new Function(...Object.keys(env), app.slice(at, end))(...Object.values(env));
  const target = f.list.querySelector('.stack-head');
  const event = { target, pointerType: 'touch', clientX: 2, clientY: 3, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  for (const fn of handlers.get('pointerdown')) fn(event); tick();
  assert.equal(f.menus.length, 1);
  for (const fn of handlers.get('contextmenu')) fn(event);
  assert.equal(f.menus.length, 1, 'the browser contextmenu cannot open a second menu after the hold');
});

function mouseMenu() {
  const f = headerFixture(), target = f.list.querySelector('.stack-head'), handlers = new Map();
  f.list.addEventListener = (type, fn) => handlers.set(type, fn);
  const doc = f.list.ownerDocument;
  handlers.set('contextmenu', messageMenuAtPress(f.list, f.make({ window: doc })));
  let selection;
  const text = { nodeType: 3, length: 8 };
  const select = (...ranges) => {
    selection = { isCollapsed: !ranges.length, rangeCount: ranges.length,
      getRangeAt: i => ({ intersectsNode: node => node === target || node === text,
        startContainer: text, endContainer: text, startOffset: 0, endOffset: text.length, getClientRects: () => ranges[i] }),
      removeAllRanges: () => select() };
  };
  select();
  doc.getSelection = () => selection;
  const fire = (type, overrides) => {
    const event = { type, target, pointerType: 'mouse', button: 2, pointerId: 1, clientX: 73, clientY: 91,
      preventDefault() { this.defaultPrevented = true; }, ...overrides };
    handlers.get(type)?.(event);
    return !!event.defaultPrevented;
  };
  return { fire, select, menus: f.menus, selection: () => selection, doc };
}

const inside = { left: 60, right: 90, top: 80, bottom: 98 };
const elsewhere = { ...inside, left: 100, right: 140 };

test('2001 WebKit selecting a word during the press still opens the menu twice in succession', () => {
  const f = mouseMenu();
  for (let i = 0; i < 2; ++i) {
    f.fire('pointerdown');
    f.select([inside]);
    assert.equal(f.fire('contextmenu', { pointerId: undefined }), true);
    assert.ok(f.selection().isCollapsed, 'the automatic word cannot steal the next right-click');
  }
  assert.equal(f.menus.length, 2);
});

test('2001 preserve a prior selection at the press, including a second range that later collapses', () => {
  const f = mouseMenu();
  f.select([elsewhere], [inside]);
  f.fire('pointerdown');
  f.select();
  assert.equal(f.fire('contextmenu'), false);
  assert.equal(f.menus.length, 0);
});

test('2001 an unrelated selection or the gap between lines leaves the byline menu available', () => {
  const f = mouseMenu();
  f.select([elsewhere, { ...inside, top: 100, bottom: 110 }]);
  const original = f.selection();
  f.fire('pointerdown');
  f.fire('pointerup');
  assert.equal(f.fire('contextmenu'), true);
  assert.equal(f.selection(), original);
  assert.equal(f.fire('contextmenu'), false, 'the snapshot belongs to one press');
});

test('2001 blank space in a fully selected paragraph is outside the highlighted text', () => {
  const f = mouseMenu();
  f.select([inside]);
  const range = f.selection().getRangeAt(0);
  range.startContainer = { length: 6 };
  range.endContainer = { length: 7 };
  f.selection().getRangeAt = () => range;
  f.doc.createTreeWalker = () => {
    const nodes = [range.startContainer, { length: 8 }, range.endContainer];
    return { nextNode: () => nodes.shift() };
  };
  range.startOffset = 3;
  range.endOffset = 5;
  range.intersectsNode = () => true;
  f.doc.createRange = () => ({
    setStart(node, offset) { assert.equal(offset, node === range.startContainer ? 3 : 0); },
    setEnd(node, offset) { assert.equal(offset, node === range.endContainer ? 5 : node.length); },
    getClientRects: () => [elsewhere],
  });
  f.fire('pointerdown');
  assert.equal(f.fire('contextmenu'), true, 'ignore the full-width paragraph box');
  assert.equal(f.selection().isCollapsed, false);
  f.fire('pointerdown', { clientX: 117 });
  assert.equal(f.fire('contextmenu', { clientX: 117 }), false, 'keep the selected middle word');
});

test('2001 cancelled, keyboard, touch and unrelated mouse events keep the current selection guard', () => {
  for (const reset of ['pointercancel', 'keydown', 'scroll', 'touch', 'other pointer', 'movement']) {
    const f = mouseMenu();
    f.fire('pointerdown');
    f.select([inside]);
    f.fire(reset);
    const next = reset === 'touch' ? { pointerType: 'touch' } : reset === 'other pointer' ? { pointerId: 2 }
      : reset === 'movement' ? { clientX: 50 } : {};
    assert.equal(f.fire('contextmenu', next), false, reset);
  }
});

test('863 the outcome overflow is available to a readable non-owner; onboarding stays owner-only', () => {
  const r = renderer799(), doc = r.list.ownerDocument;
  globalThis.document = doc; doc.body = doc.createElement('body');
  const button = doc.createElement('button');
  const prompt = new OnboardingPrompt({ button, reader: 'member', read: () => assert.fail('opening the menu must not read a prompt'),
    menuItems: () => [{ label: 'Copy Link', glyph: 'link', act() {} }] });
  prompt.paint({ id: 'w-one', owner_id: 'owner' });
  assert.equal(button.hidden, false, 'shared outcome actions are not owner-only');
  prompt.open(); assert.notEqual(prompt.dialog.open, true, 'the onboarding dialog remains owner-only');
  prompt.paint(null); assert.equal(button.hidden, true, 'no menu after access is lost');
});

test('863 Rename includes a one-message dossier and reaches its existing title editor', () => {
  const f = headerFixture(), renamed = [];
  const feed = { list: f.list, state: f.add([]), undos: [], actsOf: () => ({}),
    entryFor: id => [...f.list.descendants()].find(n => n.dataset.id === id),
    acted() {}, arrange: () => f.add([]),
    startRename: stack => { renamed.push(stack.id); StackFeed.prototype.startRename.call(feed, stack); } };
  const items = StackFeed.prototype.menuItems.call(feed, f.messages.get('m-root')).first;
  const rename = items.find(item => item.label === 'Rename');
  assert.ok(rename, 'a dossier can be named before it has replies'); rename.act();
  assert.deepEqual(renamed, ['m-root']);
  assert.ok(f.list.querySelector('.stack-rename-input'));
  assert.equal(f.list.ownerDocument.activeElement, f.list.querySelector('.stack-rename-input'));
});

test('863 a dossier starred only through a reply offers Unstar on its head and disappears from the actual rail renderer', async () => {
  const f = headerFixture(), doc = f.list.ownerDocument, requests = [];
  const position = { root_id: 'm-root', starred: ['m-reply'], below: false, through: null, at: { messages: 0, acts: 2 } };
  Object.assign(f.messages.get('m-root'), { stack_position: position, acts: { starred: false } });
  const state = f.add([{ id: 'm-reply', seq: 2, topic_id: 't-one', author_id: 'agent', reply_to: 'm-root', stack_position: position, acts: { starred: true, star_revision: 8 } }]);
  const railState = { links: new Map(), stars: [{ message_id: 'm-reply', dossier: { id: 'm-root', name: 'Only a reply starred' } }],
    id: 't-one', next: null, loaded: true, box: doc.createElement('div'), parent: doc.createElement('a') };
  const rail = { outline: { doc } }; OutlineDossiers.prototype.paint.call(rail, railState);
  assert.equal(railState.box.children.length, 1);
  const feed = { list: f.list, state, undos: [], instanceId: 'instance', actsOf: id => f.messages.get(id).acts,
    entryFor: id => [...f.list.descendants()].find(n => n.dataset.id === id),
    unstarDossier: (...args) => StackFeed.prototype.unstarDossier.call(feed, ...args),
    readNamed: async (name, args) => { assert.equal(name, 'topic_messages'); assert.deepEqual(args, { topic_id: 't-one', message_ids: ['m-reply'] });
      return { instance_id: 'instance', items: [f.messages.get('m-reply')] }; },
    act: async (kind, item, args) => { requests.push([kind, item.id, item.acts.star_revision, args]); item.acts.starred = false; position.starred = []; },
    reread: () => { railState.stars = f.messages.get('m-reply').acts.starred ? railState.stars : []; OutlineDossiers.prototype.paint.call(rail, railState); },
    say() {}, status: error => assert.fail(error.message) };
  const root = StackFeed.prototype.menuItems.call(feed, f.messages.get('m-root')).first;
  assert.equal(root[0].label, 'Unstar'); await root[0].act();
  assert.deepEqual(requests, [['message.star', 'm-reply', 8, { starred: false }]]);
  assert.equal(railState.box.children.length, 0);
  const reply = StackFeed.prototype.menuItems.call(feed, f.messages.get('m-reply')).first;
  assert.equal(reply[0].label, 'Star for me');
});

const deferred = () => { let resolve; const promise = new Promise(done => resolve = done); return { promise, resolve }; };
function railFixture() {
  const f = headerFixture(), doc = f.list.ownerDocument, events = {}, shown = [], calls = [];
  doc.addEventListener = (kind, fn) => { events[kind] = fn; };
  doc.defaultView = { location: { href: 'https://fixture.invalid/?topic=t-before' } };
  const row = doc.createElement('a'); row.className = 'ol-dossier'; row.dataset.dossierId = 'm-target';
  row.pageTarget = { kind: 'topic', id: 't-target', message: 'm-target', land: true }; f.list.append(row);
  const bootstrap = { instance_id: 'instance', actor: 'reader', authority: { authority_id: 'authority', authority_epoch: 'epoch' } };
  const item = { id: 'm-target', topic_id: 't-target', seq: 12, acts: { starred: true, star_revision: 3, aside_revision: 4 }, stack_position: { root_id: 'm-target', below: false, starred: ['m-target'] } };
  const source = { instance_id: 'instance', topic_id: 't-target', items: [item] };
  const handles = { bootstrap, route: { kind: 'topic', id: 't-before' }, readable: () => true,
    view: async (...args) => { calls.push(['read', ...args]); return source; },
    dossierMenu: (_source, _row, choose) => [{ key: 'rename', label: 'Rename', act: () => choose('rename', 'Rename') }] };
  const outline = { list: f.list, doc, handles, outcomes: new Map(), message: doc.createElement('p'),
    open: () => assert.fail('opening a menu must not navigate') };
  const menus = new OutlineMenus(outline, { show: options => { shown.push(options); return { close() {} }; } });
  return { ...f, doc, row, source, item, handles, outline, menus, shown, calls, events };
}

test('863 unopened dossier menu reads exactly its source and leaves the page and URL unchanged', async () => {
  const f = railFixture(), href = f.doc.defaultView.location.href;
  await f.menus.open(f.row, { x: 4, y: 9 });
  assert.deepEqual(f.calls, [['read', 'topic_messages', { topic_id: 't-target', message_ids: ['m-target'] }, 'foreground']]);
  assert.equal(f.outline.handles, f.handles); assert.equal(f.doc.defaultView.location.href, href);
  assert.deepEqual(f.shown[0].at, { x: 4, y: 9 }); assert.equal(f.shown[0].items[0].label, 'Rename');
});

test('863 menu read cannot repaint after navigation, row reuse, dismissal or a newer menu', async () => {
  for (const change of ['navigation', 'row', 'dismissal', 'escape', 'access', 'menu']) {
    const f = railFixture(), wait = deferred(); f.handles.view = () => wait.promise;
    const opening = f.menus.open(f.row);
    if (change === 'navigation') { f.menus.reset(); f.outline.handles = { ...f.handles }; }
    if (change === 'row') f.row.pageTarget = { ...f.row.pageTarget, id: 't-other' };
    if (change === 'dismissal') f.events.pointerdown({ target: f.list });
    if (change === 'escape') f.events.keydown({ key: 'Escape' });
    if (change === 'access') f.handles.readable = () => false;
    if (change === 'menu') { f.handles.view = async () => f.source; await f.menus.open(f.row); }
    wait.resolve(f.source); await opening;
    assert.equal(f.shown.length, change === 'menu' ? 1 : 0, change);
  }
});

test('863 mismatched source identities show a refusal and expose no actions', async () => {
  for (const wrong of ['instance', 'topic', 'message', 'root']) {
    const f = railFixture(), source = structuredClone(f.source);
    if (wrong === 'instance') source.instance_id = 'wrong';
    if (wrong === 'topic') source.items[0].topic_id = 'wrong';
    if (wrong === 'message') source.items[0].id = 'wrong';
    if (wrong === 'root') source.items[0].stack_position.root_id = 'wrong';
    f.handles.view = async () => source;
    await f.menus.open(f.row); assert.equal(f.shown.length, 0);
    assert.match(f.outline.message.textContent, /dossier could not be confirmed/); assert.equal(f.outline.message.hidden, false);
  }
});

test('863 id commands stay in place, fence the named record and keep one request after an unknown result', async () => {
  const f = railFixture(), requests = [], commands = new RailMenuCommands();
  const lost = Error('connection lost');
  f.handles.api = { command: async request => { requests.push(structuredClone(request)); if (requests.length === 1) throw lost; return { status: 'committed', result: {} }; } };
  const href = f.doc.defaultView.location.href;
  await assert.rejects(commands.message(f.handles, f.item, 'star', 'Unstar'), error => {
    assert.match(error.message, /unknown/);
    assert.equal(error.cause, lost);
    return true;
  });
  f.item.acts.star_revision = 99;
  await commands.message(f.handles, f.item, 'star', 'Unstar');
  assert.deepEqual(requests[1], requests[0], 'an uncertain retry is the same operation and revision');
  assert.equal(requests[0].kind, 'message.star'); assert.deepEqual(requests[0].target, { message_id: 'm-target' });
  assert.equal(requests[0].expected.star_revision, 3); assert.equal(requests[0].args.starred, false);
  assert.equal(f.doc.defaultView.location.href, href);
  assert.equal(await commands.message(f.handles, f.item, 'aside', 'Archive'), false, 'archive belongs to the feed');
  await commands.end(f.handles, { id: 'w-target', version: 7 }, 'archived');
  assert.equal(requests[2].kind, 'outcome.end_set'); assert.deepEqual(requests[2].target, { workspace_id: 'w-target' });
  assert.equal(requests[2].expected.workspace_revision, 7);
  assert.equal(f.doc.defaultView.location.href, href);
});

for (const action of ['Archive', 'Bring back']) {
  test('863 a stale unstarred rail row hands ' + action + ' to the focused feed menu without sending', async () => {
    const label = action + ' dossier';
    const f = railFixture(), requests = [], destinations = [], arrivals = [];
    // The row was listed while starred, but another device removed its star.
    f.item.acts.starred = false; f.item.stack_position.starred = [];
    f.item.stack_position.below = action === 'Bring back';
    f.handles.api = { command: async request => { requests.push(request); return { status: 'committed' }; } };
    f.outline.dossiers = { refresh() {} };
    f.handles.dossierMenu = (item, _row, choose) => stackMenuItems({ position: true, below: item.stack_position.below },
      key => choose(key, label)).first;
    f.outline.open = target => destinations.push(target);
    await f.menus.open(f.row); await f.shown[0].items.find(choice => choice.label === label).act();
    assert.deepEqual(requests, [], 'a root-only read cannot supply the archive boundary');
    assert.deepEqual(destinations, [{ kind: 'topic', id: 't-target', message: 'm-target', land: true, act: 'menu', choice: 'aside' }]);
    const url = new URL(routeHref(destinations[0]), 'https://fixture.invalid/'), route = parseRoute(url);
    assert.equal(consumeMenuRoute(route, { location: url, history: { replaceState(_state, _title, href) { url.href = href; } } }), true);
    const anchor = f.list.querySelector('[data-id]');
    const choices = [{ key: 'aside', label, act: () => requests.push('fresh press') }];
    const at = app.indexOf('function openDossierMenuRoute('), end = app.indexOf('// A right-click on a message', at);
    const env = { views: { messages: new Map([[f.item.id, f.item]]) }, messageEntries: new Map([[f.item.id, anchor]]), cardIn,
      retired: false, topicUnavailable: false, topic: { id: f.item.topic_id }, status: assert.fail,
      messageMenuItems: () => choices, openMessageMenu: options => arrivals.push(options) };
    const open = new Function(...Object.keys(env), app.slice(at, end) + '; return openDossierMenuRoute;')(...Object.values(env));
    open(f.item.id, route);
    assert.equal(arrivals[0].focusKey, 'aside'); assert.equal(arrivals[0].items[0].label, label);
    assert.deepEqual(requests, [], 'arrival focuses the choice without executing it');
    arrivals[0].items[0].act(); assert.deepEqual(requests, ['fresh press']);
  });
}

for (const [key, label, expected] of [
  ['star', 'Star for me', [['message.star', { starred: true }]]],
  ['fold', 'Fold', [['message.fold', { folded: true }]]],
  ['aside', 'Archive', [['stack.aside', { through: 23, clear_new: true }]]],
]) {
  test('863 loaded-topic ' + label + ' uses the feed owner, including its local state', async () => {
    const f = railFixture(), root = f.messages.get('m-root'), acts = [], undos = [], arranged = [], bypassed = [];
    const position = { root_id: root.id, starred: [], below: false, through: null, at: { messages: 0, acts: 0 } };
    Object.assign(root, { acts: { starred: false, folded: false }, stack_position: position });
    const state = f.add([{ id: 'm-reply', seq: 23, topic_id: root.topic_id, reply_to: root.id, stack_position: position }]);
    state.peeked.add(root.id);
    const feed = Object.assign(Object.create(StackFeed.prototype), { list: f.list, undos,
      messages: () => f.messages, actsOf: id => f.messages.get(id).acts ?? {},
      act: (kind, _item, args) => acts.push([kind, args]), cardAct: (_id, act) => act(),
      arrange: () => arranged.push(true), remember: undo => undos.push(undo), say() {}, focusOn() {} });
    f.handles.route = { kind: 'topic', id: root.topic_id };
    f.handles.api = { command: async request => { bypassed.push(request); return { status: 'committed' }; } };
    f.outline.dossiers = { refresh() {} };
    const at = app.indexOf('function runDossierMenuChoice('), end = app.indexOf('function openDossierMenuRoute(', at);
    const env = { retired: false, topicUnavailable: false, views: { messages: f.messages }, topic: { id: root.topic_id },
      messageMenuItems: (item, _more, anchor) => feed.menuItems(item, { at: anchor }).first };
    f.handles.dossierMenuChoice = new Function(...Object.keys(env), app.slice(at, end) + '; return runDossierMenuChoice;')(...Object.values(env));
    await f.menus.dossierAction(root, key, label, f.row, f.handles);
    assert.deepEqual(bypassed, [], 'loaded actions must not bypass the feed');
    assert.deepEqual(acts, expected); assert.equal(arranged.length, 1);
    if (key !== 'star') { assert.equal(undos.length, 1); assert.equal(state.peeked.has(root.id), false); }
  });
}

test('863 a stale page cannot send an id command and a recorded refusal is visible', async () => {
  const f = railFixture(); let sent = 0;
  f.handles.api = { command: async () => { ++sent; return { status: 'refused', recorded: true, error: { message: 'The outcome changed.' } }; } };
  await f.menus.perform(f.handles, () => f.menus.commands.end(f.handles, { id: 'w-target', version: 1 }, 'completed'));
  assert.equal(sent, 1); assert.match(f.outline.message.textContent, /The outcome changed/);
  f.outline.handles = { ...f.handles };
  await f.menus.perform(f.handles, () => assert.fail('stale command'));
  assert.match(f.outline.message.textContent, /page changed/);
});

test('863 a rail star unfolds the first message with its own revision and retains an uncertain unfold', async () => {
  const f = railFixture(), commands = new RailMenuCommands(), requests = [];
  f.item.acts = { starred: false, star_revision: 4, folded: true, fold_revision: 7 };
  f.item.stack_position.starred = [];
  f.handles.api = { command: async request => {
    requests.push(structuredClone(request));
    if (requests.length === 2) throw Error('lost unfold answer');
    return { status: 'committed' };
  } };
  await assert.rejects(commands.message(f.handles, f.item, 'star', 'Star for me'), /unknown/);
  assert.deepEqual(requests.map(r => r.kind), ['message.star', 'message.fold']);
  assert.equal(requests[1].expected.fold_revision, 7); assert.equal(requests[1].args.folded, false);
  f.item.acts.fold_revision = 9;
  await commands.message(f.handles, f.item, 'fold', 'Unfold');
  assert.deepEqual(requests[2], requests[1]);
});

test('863 copying a link cannot report into a page that replaced its source', async () => {
  for (const kind of ['dossier', 'outcome']) {
    const f = railFixture(), wait = deferred(); f.menus.copy = () => wait.promise;
    f.outline.message.textContent = 'new page notice';
    const copying = kind === 'dossier' ? f.menus.dossierAction(f.item, 'Copy Link', 'Copy Link', f.row, f.handles)
      : f.menus.outcomeAction({ id: 'w-one' }, 'copy', f.row, f.handles);
    f.outline.handles = { ...f.handles }; wait.resolve(true); await copying;
    assert.equal(f.outline.message.textContent, 'new page notice');
  }
});

test('863 Unstar refuses a member moved to another dossier and an authority run retired during the read', async () => {
  for (const changed of ['dossier', 'run']) {
    let sent = 0;
    const root = { id: 'm-root', topic_id: 't-one', stack_position: { starred: ['m-reply'] } };
    await assert.rejects(unstarDossier(root, { instanceId: 'instance', current: () => changed !== 'run', send: () => ++sent,
      read: async () => ({ instance_id: 'instance', items: [{ id: 'm-reply', topic_id: 't-one', acts: { starred: true, star_revision: 4 }, stack_position: { root_id: changed === 'dossier' ? 'm-other' : 'm-root' } }] }) }), /changed/);
    assert.equal(sent, 0);
  }
});

test('863 Rename from an outcome home uses its guarded exact address and consumes the act once', async () => {
  const f = railFixture(), destinations = [];
  f.handles.route = { kind: 'workspace', id: 'w-before' };
  const navigation = new TopicNavigation({ current: f.handles.route, beforeLeave: async () => destinations.push('guard'), navigateTarget: target => destinations.push(routeHref(target)) });
  f.outline.open = (target, title) => navigation.openTarget(target, title);
  await f.menus.open(f.row); await f.shown[0].items[0].act();
  assert.equal(destinations[0], 'guard');
  const arrival = new URL(destinations[1], 'https://fixture.invalid/'), route = parseRoute(arrival);
  assert.deepEqual(route, { kind: 'topic', id: 't-target', message: 'm-target', land: true, act: 'rename' });
  const history = { state: { original: true }, replaceState(state, _, href) { assert.equal(state, this.state); arrival.href = href; } };
  const win = { location: arrival, history };
  assert.equal(consumeMenuRoute(route, win), true); assert.equal(arrival.hash, '');
  assert.equal(consumeMenuRoute(route, win), false, 'reload cannot replay the UI act');
  assert.equal(parseRoute(arrival).act, undefined);
});

test('863 incoming command-like acts are rejected; a move handoff opens only the exact current menu', () => {
  for (const act of ['star', 'aside', 'completed', 'join-up']) assert.throws(() => parseRoute(new URL('?topic=t&message=m&land=only#act=' + act, 'https://fixture.invalid/')));
  const f = headerFixture(), calls = [], choices = [{ key: 'rename', label: 'Rename', act: () => calls.push('rename') },
    { key: 'move-up', label: 'Move its stack up', act: () => calls.push('move') }];
  const start = app.indexOf('function openDossierMenuRoute('), end = app.indexOf('// A right-click on a message', start);
  const env = { views: { messages: f.messages }, messageEntries: new Map([['m-root', f.list.querySelector('[data-id]')]]), cardIn,
    retired: false, topicUnavailable: false, topic: { id: 't-one' }, status: words => calls.push(words),
    messageMenuItems: () => choices, openMessageMenu: options => calls.push(options) };
  const open = new Function(...Object.keys(env), app.slice(start, end) + '; return openDossierMenuRoute;')(...Object.values(env));
  open('m-root', dossierMenuRoute('move-up'));
  assert.equal(calls.length, 1); assert.equal(calls[0].focusKey, 'move-up'); assert.equal(calls[0].items, choices);
  choices[1].act(); assert.equal(calls[1], 'move', 'the explicit press owns the change');
  open('m-root', { act: 'rename' }); assert.equal(calls[2], 'rename');
  open('m-missing', { act: 'rename' }); assert.match(calls[3], /no longer available/);
});

test('863 actual startup consumes Rename before landing and cannot open it after a cancelled landing or reload', async () => {
  const at = app.indexOf("  const anchored = route.kind === 'topic'"), stop = app.indexOf("  if (route.kind === 'conversation')", at);
  const arrival = app.indexOf('    if (anchored && anchoredLand) {'), end = app.indexOf('    if (pageAnchor?.revision) run', arrival);
  assert.ok(arrival > stop && end > arrival);
  for (const lands of [true, false]) {
    const url = new URL('https://fixture.invalid/?topic=t-one&message=m-one&land=only#act=rename'), calls = [], queued = [];
    const win = { location: url, history: { replaceState(_state, _title, href) { url.href = href; calls.push('consume'); } } };
    const env = { openingId: null, supersededOpening: () => false,
      topicId: 't-one', route: parseRoute(url), bootstrap: { instance_id: 'instance' }, location: url,
      checkedView: value => value, api: { view: async () => ({ instance_id: 'instance', topic_id: 't-one' }) },
      shell: { rename() {} }, run: job => { const p = job(); queued.push(p); return p; }, retired: false, topicUnavailable: false,
      consumeMenuRoute: route => consumeMenuRoute(route, win), landOnMessage: async () => { assert.equal(url.hash, ''); calls.push('land'); return lands; },
      openDossierMenuRoute: (id, route) => calls.push([id, route.act]), notebookReturning: () => false };
    const start = new Function(...Object.keys(env), 'return (async()=>{' + app.slice(at, stop) + app.slice(arrival, end) + '})();');
    await start(...Object.values(env)); await Promise.all(queued);
    assert.deepEqual(calls, lands ? ['consume', 'land', ['m-one', 'rename']] : ['consume', 'land']);
    assert.equal(parseRoute(url).act, undefined);
  }
});

test('198 a delayed outcome cannot consume the next outcome’s Rename arrival', () => {
  const origin = 'https://fixture.invalid/';
  const first = parseRoute(new URL('?workspace=w-first#act=outcome-rename', origin));
  const second = parseRoute(new URL('?workspace=w-second#act=outcome-rename', origin));
  const url = new URL('?workspace=w-second#act=outcome-rename', origin), calls = [];
  const win = { location: url, history: { replaceState(_state, _title, href) { url.href = href; calls.push('consume'); } } };
  const start = app.indexOf("    if (route.act === 'outcome-rename'");
  const end = app.indexOf("    if (route.act === 'onboarding'", start);
  const arrive = new Function('route', 'current', 'shell', 'routeKey', 'consumeMenuRoute', 'permitted', 'outcomeTitle', 'status', app.slice(start, end));
  const run = (route, active) => arrive(route, () => active, { route: () => parseRoute(url) }, routeKey,
    value => consumeMenuRoute(value, win), true, { edit() { calls.push(route.id); return true; } }, words => calls.push(words));

  run(first, false);
  run(first, true);
  run(second, false);
  assert.deepEqual(calls, [], 'a retired run or mismatched destination leaves the next arrival in place');
  assert.equal(url.hash, '#act=outcome-rename');
  run(second, true);
  run(second, true);
  assert.deepEqual(calls, ['consume', 'w-second']);
  assert.equal(url.hash, '');
});

test('863 actual outcome arrival consumes its address before rechecking onboarding ownership', () => {
  const at = app.indexOf("    if (route.act === 'onboarding' && consumeMenuRoute(route))"), end = app.indexOf('    if(shown)', at);
  for (const allowed of [true, false]) {
    const url = new URL('https://fixture.invalid/?workspace=w-one#act=onboarding'), calls = [];
    const win = { location: url, history: { replaceState(_state, _title, href) { url.href = href; calls.push('consume'); } } };
    const env = { route: parseRoute(url), consumeMenuRoute: route => consumeMenuRoute(route, win), permitted: allowed,
      bootstrap: { actor: 'reader' }, onboarding: { workspace: { owner_id: allowed ? 'reader' : 'other' }, open() { assert.equal(url.hash, ''); calls.push('open'); } }, status: () => calls.push('refused') };
    const arrive = new Function(...Object.keys(env), app.slice(at, end));
    arrive(...Object.values(env)); arrive(...Object.values(env));
    assert.deepEqual(calls, ['consume', allowed ? 'open' : 'refused']);
  }
});

test('863 outcome title and rail list use existing owners, ownership eligibility and valid glyphs', async () => {
  const f = railFixture(), workspace = { id: 'w-fixture', title: 'Fixture', owner_id: 'reader' };
  f.row.className = 'ol-name'; f.row.dataset.workspaceId = workspace.id;
  f.handles.view = async () => ({ instance_id: 'instance', workspace });
  await f.menus.open(f.row);
  const page = outcomeMenuItems(workspace, { actor: 'reader', act() {} });
  assert.deepEqual(f.shown[0].items.map(x => [x.key, x.label]), page.map(x => [x.key, x.label]));
  assert.deepEqual(page.map(x => x.label), ['New topic', 'New folder', 'Rename…', 'Copy Link', 'Move up', 'Move down', 'Complete…', 'Archive…', 'Onboarding prompt…']);
  for (const choice of page) assert.ok(GLYPH_NAMES.includes(choice.glyph), choice.glyph);
  assert.deepEqual(outcomeMenuItems(workspace, { actor: 'member', act() {} }).map(x => x.key), ['new-topic', 'new-folder', 'copy', 'up', 'down']);
  const coordinator = { ...workspace, coordinator_id: 'helper' };
  assert.deepEqual(outcomeMenuItems(coordinator, { actor: 'helper', act() {} }).map(x => x.key), ['new-topic', 'new-folder', 'rename', 'copy', 'up', 'down']);
  assert.deepEqual(outcomeMenuItems({ ...workspace, end: { state: 'archived' } }, { actor: 'reader', act() {} }).map(x => x.key), ['rename', 'copy', 'open', 'onboarding']);
});

test('863 keyboard and phone hold doors preserve taps, scrolling, selection and ordinary keys', () => {
  const f = railFixture(), root = f.list, called = []; let tick = null;
  const reset = menuDoor(root, target => target === f.row ? f.row : null, (row, at) => called.push([row, at]),
    { clock: { setTimeout(fn) { tick = fn; return 1; }, clearTimeout() { tick = null; } } });
  const press = (kind, data = {}) => { const event = { target: f.row, clientX: 9, clientY: 13, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...data }; root.listeners[kind](event); return event; };
  for (const keys of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) assert.equal(press('keydown', keys).prevented, true);
  assert.equal(called.length, 2); assert.equal(called[0][1], null);
  assert.notEqual(press('keydown', { key: 'Enter' }).prevented, true);
  press('pointerdown', { pointerType: 'touch' }); press('pointerup'); assert.equal(tick, null);
  press('pointerdown', { pointerType: 'touch' }); press('pointermove', { clientX: 30 }); assert.equal(tick, null);
  press('pointerdown', { pointerType: 'touch' }); press('scroll'); assert.equal(tick, null);
  f.doc.getSelection = () => ({ isCollapsed: false }); press('contextmenu'); assert.equal(called.length, 2);
  f.doc.getSelection = () => ({ isCollapsed: true }); press('pointerdown', { pointerType: 'touch' }); tick();
  assert.equal(called.length, 3); assert.deepEqual(called[2][1], { x: 9, y: 13 });
  assert.equal(press('contextmenu').prevented, true); assert.equal(called.length, 3, 'one hold does not open twice');
  assert.equal(press('click').prevented, true); assert.notEqual(press('click').prevented, true);
  press('pointerdown', { pointerType: 'touch' }); tick(); reset();
  assert.notEqual(press('click').prevented, true, 'retiring the menu cancels its old synthetic-click suppression');
});

test('168 a rail menu clears a selection made by the secondary click and preserves an existing selection', () => {
  const { list, row, doc } = railFixture();
  const opened = [];
  const selection = { isCollapsed: true, removeAllRanges() { this.isCollapsed = true; } };
  doc.getSelection = () => selection;
  menuDoor(list, target => target === row ? row : null, (target, at) => opened.push([target, at]),
    { clearSecondarySelection: true });
  const press = (name, details = {}) => {
    const event = { target: row, clientX: 9, clientY: 13, preventDefault() { this.prevented = true; },
      stopPropagation() {}, ...details };
    list.listeners[name](event);
    return event;
  };
  for (const gesture of [{ button: 2 }, { button: 0, ctrlKey: true }]) {
    press('pointerdown', { pointerType: 'mouse', ...gesture });
    selection.isCollapsed = false;
    assert.equal(press('contextmenu').prevented, true);
    assert.equal(selection.isCollapsed, true);
  }
  assert.equal(opened.length, 2);
  selection.isCollapsed = false;
  press('pointerdown', { pointerType: 'mouse', button: 2 });
  assert.equal(press('contextmenu').prevented, undefined);
  assert.equal(selection.isCollapsed, false);
  assert.equal(opened.length, 2);
});

test('1575 topic secondary press distinguishes existing row text from Feed text and WebKit selection', () => {
  const { doc, list, menus, row: dossier } = railFixture();
  const row = doc.createElement('a'), title = doc.createElement('span');
  row.dataset.topicId = 'target';
  row.append(title);
  list.append(row);
  const opened = [];
  menus.open = (target, at) => opened.push([target, at]);
  let selected;
  doc.getSelection = () => ({
    isCollapsed: !selected,
    rangeCount: selected ? 1 : 0,
    getRangeAt(index) {
      assert.equal(index, 0);
      return { intersectsNode: node => node.contains(selected) };
    },
    removeAllRanges() { selected = null; },
  });
  const press = (type, target, options = {}) => {
    const e = { type, target, pointerType: 'mouse', button: 2, pointerId: 1, clientX: 9, clientY: 13,
      preventDefault() { this.prevented = true; }, stopPropagation() {}, ...options };
    list.listeners[type](e);
    return e.prevented;
  };
  const feed = doc.createElement('p');
  for (const transient of [false, true]) {
    selected = feed;
    press('pointerdown', title);
    if (transient) selected = title;
    assert.equal(press('contextmenu', title), true);
    assert.equal(selected, transient ? null : feed, 'only the transient link selection is cleared');
  }
  assert.deepEqual(opened, [[row, { x: 9, y: 13 }], [row, { x: 9, y: 13 }]]);

  for (const target of [title, dossier]) {
    selected = target === title ? title : feed;
    press('pointerdown', target);
    assert.equal(press('contextmenu', target), undefined);
    assert.equal(selected, target === title ? title : feed);
  }
  selected = title;
  press('pointerdown', title);
  selected = null;
  assert.equal(press('contextmenu', title), undefined, 'the press began in a deliberate selection');
  for (const tag of ['input', 'textarea', 'div']) {
    const field = doc.createElement(tag);
    if (tag === 'div') field.setAttribute('contenteditable', 'true');
    row.append(field);
    selected = field;
    press('pointerdown', field);
    assert.equal(press('contextmenu', field), undefined);
    assert.equal(selected, field);
  }
  selected = feed;
  press('pointerdown', title);
  assert.equal(press('contextmenu', title, { clientX: 30 }), undefined);
  assert.equal(press('contextmenu', title, { pointerId: 2 }), undefined);
  assert.equal(opened.length, 2);
  press('pointerdown', title, { button: 0, ctrlKey: true });
  assert.equal(press('contextmenu', title), true);
  assert.equal(press('click', title, { button: 0, detail: 1 }), true);
  assert.equal(press('click', title, { button: 0, detail: 1 }), undefined);
  assert.equal(opened.length, 3);
});

test('218 a secondary press consumes its trailing click without blocking the next activation', () => {
  const { list, row } = railFixture();
  const other = row.ownerDocument.createElement('a');
  let openings = 0;
  menuDoor(list, target => target === row || target === other ? target : null, () => openings++);
  const fire = (kind, attrs = {}) => {
    const event = { target: row, pointerId: 1, pointerType: 'mouse', button: 0, detail: 1,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...attrs };
    list.listeners[kind](event);
    return event;
  };
  const contextPress = () => {
    fire('pointerdown', { ctrlKey: true });
    fire('contextmenu');
    fire('pointerup');
  };
  contextPress();
  fire('contextmenu');
  const consumed = fire('click');
  assert.equal(openings, 1);
  assert.equal(consumed.prevented, true);
  assert.equal(consumed.stopped, true);
  contextPress();
  fire('pointerdown', { metaKey: true });
  assert.equal(fire('click', { metaKey: true }).prevented, undefined);
  contextPress();
  assert.equal(fire('click', { detail: 0 }).prevented, undefined);
  contextPress();
  assert.equal(fire('click', { target: other }).prevented, undefined);
  contextPress();
  assert.equal(fire('click', { pointerId: 2 }).prevented, undefined);
  contextPress();
  fire('pointercancel');
  assert.equal(fire('click').prevented, undefined);
});

test('a retained topic opens ordered actions immediately and confirms the same menu', async () => {
  const { doc, handles, outline, menus, events } = railFixture();
  const target = doc.createElement('a');
  target.dataset.topicId = 't-other';
  outline.list.append(target);
  outline.loadedTopic = row => row === target ? { id: 't-other', title: 'Other topic' } : null;
  const confirmation = deferred(), shown = [], confirmed = [], copied = [];
  handles.view = (name, args, priority) => {
    assert.deepEqual([name, args, priority], ['topic', { topic_id: 't-other' }, 'foreground']);
    return confirmation.promise;
  };
  menus.show = ({ items, status }) => {
    shown.push({ items, status });
    return { close() {}, settle(items) { confirmed.push(items); } };
  };
  menus.copy = async href => { copied.push(href); return true; };
  const opening = menus.open(target, { x: 20, y: 40 });
  const [{ items, status }] = shown;
  assert.equal(status, 'Checking…');
  assert.deepEqual(items.map(item => item.key), ['state', 'archive', 'read', 'rename', 'settings', 'copy', 'up', 'down']);
  assert.deepEqual(items.filter(item => !item.awaiting).map(item => item.key), ['settings', 'copy']);
  events.pointerdown({ target: doc.createElement('button') });
  await items.find(item => item.key === 'copy').act();
  assert.deepEqual(copied, ['https://fixture.invalid/?topic=t-other']);

  confirmation.resolve({ instance_id: 'instance', topic: {
    id: 't-other', title: 'Other topic', creator_id: 'reader', state: 'active', reader_may_say: true,
  } });
  await opening;
  assert.equal(shown.length, 1);
  assert.deepEqual(confirmed[0].map(item => item.key), items.map(item => item.key));
});

test('a failed topic check reports why inside the menu and keeps unconfirmed actions muted', async () => {
  for (const [code, actions, words] of [
    ['SERVER_BUSY', null, 'Topic is busy. Reopen to retry.'],
    ['FORBIDDEN', [], 'Topic access changed.'],
  ]) {
    const { doc, handles, outline, menus } = railFixture();
    const row = doc.createElement('a');
    row.dataset.topicId = 't-other';
    outline.list.append(row);
    outline.loadedTopic = () => ({ id: 't-other', title: 'Other topic' });
    handles.view = async () => { throw Object.assign(Error(code), { code }); };
    const settled = [];
    menus.show = () => ({ close() { assert.fail('the menu stays open'); }, settle(...args) { settled.push(args); } });
    await menus.open(row);
    assert.deepEqual(settled, [[actions, words]]);
  }
});

function setMenuFixture(size = 2) {
  const calls = [], listeners = new Set(), shown = [], notices = [];
  const ids = Array.from({ length: size }, (_, index) => 'm-dossier-' + index);
  const selection = { ids: new Set(ids), version: 1, limit: 100 };
  const answer = { instance_id: 'instance', topic_id: 't-topic', items: ids.map(message_id => ({ message_id })), unavailable: [] };
  const handles = { bootstrap: { instance_id: 'instance', actor: 'reader', authority: {
    authority_id: 'authority', authority_epoch: 'epoch',
  } }, topic: { id: 't-topic' }, view: async (...args) => { calls.push(args); return answer; }, menuChanged() {} };
  const ownerDocument = {
    addEventListener: (_kind, listener) => listeners.add(listener),
    removeEventListener: (_kind, listener) => listeners.delete(listener),
  };
  const row = { isConnected: true, ownerDocument, getAttribute: () => 'true' };
  const setMenu = new DossierSetMenu({ selection, handles: () => handles });
  setMenu.menu = (session, state) => shown.push({ session, state });
  setMenu.message = (words, button) => notices.push({ words, button });
  return { setMenu, handles, row, shown, calls, answer, selection, ids, notices, listeners };
}

test('249 the selected Links menu uses visible rows and retries an incomplete removal receipt', async () => {
  const f = setMenuFixture(), requests = [], remembered = [];
  const urls = ['https://example.test/a', 'https://example.test/b'];
  f.selection.section = 'previews';
  f.selection.ids = new Set(urls);
  const records = new Map(urls.map((url, revision) => [url, { linkRecord: { url, revision } }]));
  f.selection.rowFor = id => records.get(id);
  f.handles.workspaceId = 'workspace';
  f.setMenu.linksMayWrite = () => true;
  f.setMenu.show = (session, items, label) => f.shown.push({ session, items, label });
  f.handles.rememberDossierUndo = (undo, options) => { remembered.push({ undo, options }); return undo; };
  f.handles.api = { command: async request => {
    requests.push(request);
    const rows = requests.length === 1 ? request.args.targets.slice(0, 1) : request.args.targets;
    return { instance_id: 'instance', operation_id: request.operation_id, kind: request.kind, status: 'committed',
      recorded: true, result: { workspace_id: 'workspace', changed: true, unchanged: [],
        changes: rows.map(({ url, revision }) => ({ url, revision: revision + 1 })) } };
  } };
  await f.setMenu.open(f.row, null);
  assert.deepEqual(f.calls, []);
  assert.equal(f.shown[0].label, '2 links selected');
  assert.deepEqual(f.shown[0].items.map(item => item.label), ['Copy links', 'Remove 2 from Links (for everyone)']);
  await f.shown[0].items[1].act();
  assert.equal(f.notices.at(-1).button.label, 'Retry');
  assert.deepEqual(remembered, []);
  await f.notices.at(-1).button.act();
  assert.equal(requests[1], requests[0]);
  assert.deepEqual(requests[0].args.targets, urls.map((url, revision) => ({ url, revision })));
  assert.equal(f.notices.at(-1).button.label, 'Undo');
  assert.equal(remembered[0].options.kind, 'workspace.link_batch_remove');
  f.setMenu.linksMayWrite = () => false;
  await f.setMenu.open(f.row, null);
  assert.deepEqual(f.shown.at(-1).items.map(item => item.label), ['Copy links']);
});

test('863 a set menu reads one bound selection and drops the answer when membership changes', async () => {
  const f = setMenuFixture(), wait = deferred();
  const view = f.handles.view;
  f.handles.view = async (...args) => { await view(...args); return wait.promise; };
  const opening = f.setMenu.open(f.row, null);
  assert.equal(f.listeners.size, 1);
  f.selection.ids.delete(f.ids[0]);
  f.selection.version++;
  wait.resolve(f.answer);
  await opening;
  assert.deepEqual(f.calls, [['dossier_selection', { topic_id: 't-topic', message_ids: f.ids }, 'foreground']]);
  assert.equal(f.shown.length, 0, 'the old answer opens no menu');
  assert.equal(f.listeners.size, 0);
});

test('863 the set menu admits 100 distinct targets and refuses 101 before a read or send', async () => {
  for (const size of [100, 101]) {
    const f = setMenuFixture(size), requests = [];
    f.handles.api = { command: async envelope => {
      requests.push(envelope);
      return { instance_id: 'instance', operation_id: envelope.operation_id, kind: envelope.kind, status: 'committed',
        recorded: true, result: { changed: false, changes: [] } };
    } };
    await f.setMenu.open(f.row, null);
    assert.equal(f.calls.length, size === 100 ? 1 : 0);
    const session = f.shown[0]?.session ?? { handles: f.handles, current: () => true };
    await f.setMenu.batch(session, 'stack.trash', { trashed: true }, f.answer.items, 'trash');
    assert.equal(requests.length, size === 100 ? 1 : 0);
    if (size === 100) assert.deepEqual(requests[0].args.targets, f.answer.items);
  }
});

test('863 loss of a batch response retains the exact request and one Undo uses its receipt', async () => {
  const f = setMenuFixture(), requests = [];
  const feed = Object.assign(Object.create(StackFeed.prototype), { undos: [], say() {} });
  f.handles.rememberDossierUndo = (...args) => feed.remember(...args);
  f.handles.api = { command: async envelope => {
    requests.push(structuredClone(envelope));
    if (requests.length === 1) throw Error('connection lost');
    return { instance_id: 'instance', operation_id: envelope.operation_id, kind: envelope.kind, status: 'committed',
      recorded: true, result: { changed: true, changes: f.answer.items } };
  } };
  await f.setMenu.open(f.row, null);
  await f.setMenu.batch(f.shown[0].session, 'stack.trash', { trashed: true }, f.answer.items, 'trash');
  assert.equal(f.notices.at(-1).button.label, 'Retry');
  await f.notices.at(-1).button.act();
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(f.notices.at(-1).button.label, 'Undo');
  const undo = f.notices.at(-1).button.act;
  assert.equal(undo(), true);
  assert.equal(undo(), false);
  assert.equal(requests[2].kind, 'stack.batch_undo');
  assert.equal(requests[2].target.operation_id, requests[0].operation_id);
});

test('420 rail Keep uses the confirmed positions after a star changes', async () => {
  for (const unstarredAfterMenu of [false, true]) {
    const f = setMenuFixture(), requests = [], remembered = [];
    f.handles.topic.kind = 'topic';
    f.handles.rememberDossierUndo = (undo, options) => { remembered.push({ undo, options }); return undo; };
    const initial = f.ids.map(message_id => ({ message_id, starred: true, through: 10, aside_revision: 0 }));
    f.handles.view = async (name, args, priority) => {
      f.calls.push([name, args, priority]);
      return { ...f.answer, items: name === 'dossier_selection' ? initial :
        f.ids.map((message_id, index) => ({ message_id, stack_position: {
          root_id: message_id, aside_revision: index + 1, below: true, trashed: false,
          starred: unstarredAfterMenu && index === 0 ? [] : [message_id],
        } })) };
    };
    f.handles.api = { command: async request => {
      requests.push(request);
      return { instance_id: 'instance', operation_id: request.operation_id, kind: request.kind, status: 'committed',
        recorded: true, result: { changed: true, changes: f.ids.map((message_id, index) => ({
          message_id, acts: [{ after_revision: index + 1 }],
        })) } };
    } };
    await f.setMenu.open(f.row, null);
    const [{ session }] = f.shown;
    await f.setMenu.changeDossiers(session, initial, 'aside');
    assert.equal(remembered.length, 1, 'quiet Keep still has keyboard Undo');
    assert.deepEqual(f.calls, [
      ['dossier_selection', { topic_id: 't-topic', message_ids: f.ids }, 'foreground'],
      ['stack_positions', { topic_id: 't-topic', message_ids: f.ids }, 'foreground'],
    ]);
    if (unstarredAfterMenu) {
      assert.equal(f.notices.at(-1).words, 'Archived 1 dossier');
      await f.notices.at(-1).button.act();
      assert.equal(requests[1].target.operation_id, requests[0].operation_id);
    } else assert.deepEqual(f.notices, []);
  }
});

for (const confirmation of ['refused', 'removed', 'later placement']) {
  test(`420 rail Archive uses the batch placement when confirmation is ${confirmation}`, async () => {
    const f = setMenuFixture(1), commands = [];
    const feed = Object.assign(Object.create(StackFeed.prototype), { undos: [], say() {} });
    const [message_id] = f.ids;
    const initial = { message_id, through: 10, starred: false, aside_revision: 0 };
    let starred = false;
    f.row.querySelector = () => null;
    f.handles.topic.kind = 'topic';
    f.handles.rememberDossierUndo = (...args) => feed.remember(...args);
    f.handles.view = async (name, args, priority) => {
      f.calls.push([name, args, priority]);
      if (name === 'dossier_selection') return { ...f.answer, items: [initial] };
      if (confirmation === 'refused') throw new Error('Placement read refused');
      return { ...f.answer, items: [{ message_id, stack_position: {
        root_id: message_id, aside_revision: confirmation === 'later placement' ? 2 : 1,
        below: true, trashed: false, starred: starred ? [message_id] : [],
      } }] };
    };
    f.handles.api = { command: async request => {
      commands.push(request);
      const committed = { instance_id: 'instance', operation_id: request.operation_id, kind: request.kind,
        recorded: true, status: 'committed' };
      if (request.kind === 'stack.batch_undo') return { ...committed, result: { changed: true } };
      assert.equal(request.args.targets[0].revision, 0, 'Archive fences placement independently of the star');
      assert.equal(starred, confirmation === 'refused');
      return { ...committed, result: { changed: true, changes: [{ message_id, acts: [{ after_revision: 1 }] }] } };
    } };

    await f.setMenu.open(f.row, null);
    const [{ session, state }] = f.shown;
    assert.equal(state.items[0].starred, false);
    // A star in another tab leaves the open menu's selection unchanged.
    starred = confirmation === 'refused';
    await f.setMenu.changeDossiers(session, state.items, 'aside');

    assert.deepEqual(f.calls, [
      ['dossier_selection', { topic_id: 't-topic', message_ids: [message_id] }, 'foreground'],
      ['stack_positions', { topic_id: 't-topic', message_ids: [message_id] }, 'foreground'],
    ]);
    if (confirmation === 'removed') {
      assert.equal(f.notices.length, 1);
      assert.equal(f.notices[0].words, 'Archived 1 dossier');
      assert.equal(f.notices[0].button.label, 'Undo');
      assert.equal(f.notices[0].button.act(), true);
    } else {
      assert.deepEqual(f.notices, [], 'an unconfirmed removal stays quiet');
      assert.equal(feed.undoRailDossier(() => {}), true, 'the committed batch still has keyboard Undo');
    }
    assert.equal(commands.length, 2);
    assert.equal(commands[1].kind, 'stack.batch_undo');
    assert.equal(commands[1].target.operation_id, commands[0].operation_id);
  });
}

for (const key of ['aside', 'trash']) test(`328 a late rail ${key} receipt keeps the earlier Undo slot`, async () => {
  const f = setMenuFixture(), requests = [], seen = deferred(), answer = deferred();
  const feed = Object.assign(Object.create(StackFeed.prototype), { undos: [], say() {} });
  const later = [];
  f.row.querySelector = () => null;
  f.handles.rememberDossierUndo = (...args) => feed.remember(...args);
  f.handles.api = { async command(request) {
    requests.push(request);
    if (request.kind === 'stack.batch') { seen.resolve(); await answer.promise; }
    return { instance_id: 'instance', operation_id: request.operation_id, kind: request.kind, status: 'committed',
      recorded: true, result: { changed: true, changes: f.answer.items } };
  } };
  const earlier = f.setMenu.shortcut(f.row, f.ids, key);
  await seen.promise;
  feed.remember(() => later.push('newer feed Archive'));
  answer.resolve();
  await earlier;
  assert.equal(feed.undoRailDossier(() => {}), true);
  assert.deepEqual(later, ['newer feed Archive']);
  assert.equal(requests.length, 1);
  assert.equal(feed.undoRailDossier(() => {}), true);
  assert.equal(requests[1].target.operation_id, requests[0].operation_id);
});

test('328 a refusal discards the rail shortcut’s reserved Undo', async () => {
  const f = setMenuFixture(), answer = deferred(), seen = deferred();
  const feed = Object.assign(Object.create(StackFeed.prototype), { undos: [], say() {} });
  f.row.querySelector = () => null;
  f.handles.rememberDossierUndo = (...args) => feed.remember(...args);
  f.handles.api = { async command(request) {
    seen.resolve();
    await answer.promise;
    return { instance_id: 'instance', operation_id: request.operation_id, kind: request.kind, status: 'rejected',
      recorded: true, error: { code: 'REVISION_CONFLICT', message: 'The dossier changed.' } };
  } };
  const shortcut = f.setMenu.shortcut(f.row, f.ids, 'trash');
  await seen.promise;
  const reserved = feed.undos.length;
  answer.resolve();
  await shortcut;
  assert.equal(reserved, 1);
  assert.equal(feed.undos.length, 0);
});

function dossierUndoFixture() {
  const f = setMenuFixture(), actions = [], item = { id: 'm-ordinary' };
  let folded = false;
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    undos: [], list: { ownerDocument: {} },
    hold: paint => paint(),
    actsOf: () => ({ folded }), entryFor: () => null, arrange() {}, focusOn() {}, say() {},
    act: (kind, item, args) => { folded = args.folded; actions.push({ kind, target: item.id, ...args }); },
  });
  Object.defineProperty(feed, 'state', { value: { peeked: new Set() } });
  f.handles.rememberDossierUndo = (...args) => feed.remember(...args);
  f.handles.undoFeed = () => feed.undo();
  f.handles.undoRailDossier = report => feed.undoRailDossier(report);
  f.handles.undoNotebookBatch = () => feed.undoBatch('memory.batch');
  f.handles.undoFileBatch = () => feed.undoBatch('file.archive');
  f.handles.api = { command: async request => {
    actions.push(request);
    return { instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
      status: 'committed', recorded: true, result: { changed: true, changes: f.answer.items } };
  } };
  const selection = new DossierSelection({}, () => null, {});
  selection.section = 'open';
  selection.ids = new Set(f.ids);
  const dossierRow = { dataset: { openDossier: f.ids[0] }, matches: selector => selector === 'button[data-open-dossier]' };
  const rail = { handles: f.handles, dossierSelection: selection };
  return { ...f, actions, feed, selection, fold: () => feed.setFold(item, true, { focus: false }),
    star: async () => {
      await f.setMenu.open(f.row, null);
      await f.setMenu.batch(f.shown.at(-1).session, 'message.star', { starred: true }, f.answer.items, 'star');
    },
    railUndo(el = dossierRow) {
      const row = { el };
      const event = { target: el, key: 'z', metaKey: true, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; } };
      KeyTree.prototype.key.call({ list: () => [row], rowOf: () => row,
        act: (...args) => ThingsRail.prototype.act.call(rail, ...args) }, event);
      return event;
    },
  };
}

test('863 a dossier-set Undo button consumes its entry before the feed undoes an earlier fold', async () => {
  const f = dossierUndoFixture();
  f.fold();
  await f.star();
  const undo = f.notices.at(-1).button.act;
  undo();
  f.feed.undo();
  assert.deepEqual(f.actions.map(action => action.kind), ['message.fold', 'stack.batch', 'stack.batch_undo', 'message.fold']);
  assert.equal(f.actions[2].target.operation_id, f.actions[1].operation_id);
  assert.equal(f.actions.at(-1).folded, false);
  undo();
  assert.equal(f.actions.length, 4);
});

test('863 a rail keyboard Undo takes a newer ordinary fold before an older dossier set', async () => {
  const f = dossierUndoFixture();
  await f.star();
  f.fold();
  f.railUndo();
  assert.deepEqual(f.actions.map(action => action.kind), ['stack.batch', 'message.fold', 'message.fold']);
  assert.equal(f.actions.at(-1).folded, false);
  f.railUndo();
  assert.equal(f.actions.at(-1).kind, 'stack.batch_undo');
  assert.equal(f.actions.at(-1).target.operation_id, f.actions[0].operation_id);
});


const notebookUndoRow = { dataset: { pageId: 'n-surviving-page' }, matches: selector => selector === 'a[data-page-id]' };

test('863 a Notebook row keeps keyboard Undo available with an older feed fold', () => {
  for (const section of [null, 'open', 'notebook']) {
    const f = dossierUndoFixture();
    if (!section) f.selection.ids.clear();
    if (section === 'notebook') {
      f.selection.section = section;
      f.selection.ids = new Set([notebookUndoRow.dataset.pageId]);
    }
    f.fold();
    const event = f.railUndo(notebookUndoRow);
    assert.equal(event.defaultPrevented, false, `Notebook Undo receives the event with selection in ${section ?? 'no section'}`);
    assert.deepEqual(f.actions.map(action => action.folded), [true], 'the feed fold is still in place');
    assert.equal(f.feed.undos.length, 1, 'the earlier feed action is still available');
  }
});

test('245 a page set counts and sends exactly the permitted Delete targets', async () => {
  const f = setMenuFixture(3), requests = [];
  f.selection.section = 'notebook';
  const rows = f.ids.map((item_id, index) => ({ item_id, revision: index + 1,
    reader_may_delete: index !== 1, starred: true, star_revision: index + 4 }));
  f.answer.items = rows;
  f.handles.api = { command: async envelope => {
    requests.push(envelope);
    return { instance_id: 'instance', operation_id: envelope.operation_id, kind: envelope.kind, status: 'committed',
      recorded: true, result: { changed: false, changes: [] } };
  } };
  f.setMenu.show = (session, items, label) => f.shown.push({ session, items, label });
  await f.setMenu.open(f.row, null);
  assert.deepEqual(f.calls, [['memory_selection', { topic_id: 't-topic', item_ids: f.ids }, 'foreground']]);
  const { items, label } = f.shown[0];
  assert.equal(label, '3 pages selected');
  assert.deepEqual(items.map(item => item.label), ['Unstar 3', 'Copy links', 'Delete 2 of 3']);
  await items[2].act();
  assert.equal(requests[0].kind, 'memory.batch');
  assert.deepEqual(requests[0].args, { act: 'memory.delete', value: true,
    targets: [{ item_id: f.ids[0], revision: 1 }, { item_id: f.ids[2], revision: 3 }] });
  f.selection.version++;
  await items[0].act();
  assert.equal(requests.length, 1, 'a changed selection cannot send a stale choice');
});

test('245 a selected Notebook row and the explicit Undo button use feed history once', async () => {
  for (const keyboard of [true, false]) {
    const f = dossierUndoFixture();
    f.selection.section = 'notebook';
    f.selection.ids = new Set([notebookUndoRow.dataset.pageId]);
    f.fold();
    await f.setMenu.send(f.handles, { kind: 'memory.batch', target: { topic_id: 't-topic' }, args: {} });
    const button = f.notices.at(-1).button;
    if (keyboard) assert.equal(f.railUndo(notebookUndoRow).defaultPrevented, true);
    else assert.equal(button.act(), true);
    assert.equal(button.act(), false);
    f.feed.undo();
    assert.deepEqual(f.actions.map(action => action.kind), ['message.fold', 'memory.batch', 'memory.batch_undo', 'message.fold']);
    assert.equal(f.actions[2].target.operation_id, f.actions[1].operation_id);
    assert.equal(f.actions.at(-1).folded, false);
  }
});

test('246 the selected-files menu confirms three attachments and archives their two dossier roots at the observed boundary', async t => {
  shareLinksFrom('http://127.0.0.1:5193');
  t.after(() => shareLinksFrom(null));
  const f = setMenuFixture(3), captured = [], finished = [], requests = [];
  const rows = f.ids.map((id, index) => {
    const file = { attachment: { id }, topic_id: 't-topic', source_ref: { kind: 'message', id: `m-source-${index}` } };
    return index === 0 ? { railImage: file } : { railFile: file };
  });
  f.selection.section = 'images';
  f.selection.rowFor = id => rows[f.ids.indexOf(id)];
  f.handles.view = async (name, args, readClass) => {
    f.calls.push([name, args, readClass]);
    if (!args.message_ids) return { instance_id: 'instance', items: [{ topic_id: 't-topic', seq: 15 }] };
    return { instance_id: 'instance', next_cursor: null, items: args.message_ids.map((id, index) => ({
      id, topic_id: 't-topic', seq: index + 1, attachments: [{ id: f.ids[index] }],
      stack_position: { root_id: index < 2 ? 'm-root' : 'm-other', aside_revision: index < 2 ? 1 : 2 },
    })) };
  };
  f.handles.captureArchiveReading = (root, through) => {
    captured.push([root, through]);
    return () => finished.push(root);
  };
  f.handles.api = { command: async envelope => {
    requests.push(structuredClone(envelope));
    const cleared_new = envelope.args.targets.map(({ message_id, through }) => ({ message_id, through, deliveries: 0, marks: 0 }));
    if (requests.length === 1) cleared_new[0].through++;
    return { instance_id: 'instance', operation_id: envelope.operation_id, kind: 'stack.batch', status: 'committed', recorded: true,
      result: { act: 'stack.aside', topic_id: 't-topic', changed: true, changes: envelope.args.targets, cleared_new } };
  } };
  f.setMenu.show = (session, items, label) => f.shown.push({ items, label });
  f.setMenu.copy = (session, links) => f.copied = links;
  await f.setMenu.open(f.row, null);
  assert.equal(f.shown[0].label, '3 files selected');
  assert.deepEqual(f.shown[0].items.map(item => item.label), ['Copy links', 'Archive 2 dossiers']);
  f.shown[0].items[0].act();
  assert.deepEqual(f.copied.map(url => [...new URL(url).searchParams]), [
    [['image', f.ids[0]], ['message', 'm-source-0']],
    [['topic', 't-topic'], ['message', 'm-source-1']],
    [['topic', 't-topic'], ['message', 'm-source-2']],
  ]);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1][1], { topic_id: 't-topic', audience: 'all', direction: 'before', limit: 1 });
  await f.shown[0].items[1].act();
  assert.deepEqual(finished, [], 'an unconfirmed boundary leaves local reading alone');
  await f.notices.at(-1).button.act();
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(captured, [['m-root', 15], ['m-other', 15]]);
  assert.deepEqual(finished, ['m-root', 'm-other']);
});

test('246 a file set accepts 100 distinct targets and refuses 101 before reading or sending', async () => {
  for (const size of [100, 101]) {
    const f = setMenuFixture(size), sent = [];
    f.selection.section = 'images';
    const targets = f.ids.map(message_id => ({ message_id, revision: 0, through: 100 }));
    f.setMenu.readFiles = async () => {
      f.calls.push('read');
      return { unavailable: [], targets, links: [] };
    };
    f.setMenu.show = (session, items) => f.shown.push({ session, items });
    f.setMenu.send = async (_handles, operation) => sent.push(operation.args.targets);
    await f.setMenu.open(f.row, null);
    if (size === 100) {
      assert.equal(f.calls.length, 1);
      await f.shown[0].items.find(item => item.key === 'archive').act();
      assert.deepEqual(sent, [targets]);
    } else {
      assert.deepEqual([f.calls.length, f.shown.length, f.listeners.size], [0, 0, 0]);
      await f.setMenu.batch({ handles: f.handles, current: () => true }, 'stack.aside', { clear_new: true }, targets, 'archive');
      assert.deepEqual(sent, []);
    }
  }
});

test('246 splits an oversized file source read and confirms every source before taking one archive boundary', async t => {
  shareLinksFrom('http://127.0.0.1:5193');
  t.after(() => shareLinksFrom(null));
  for (const retire of [false, true]) {
    const f = setMenuFixture(5), sources = f.ids.map(id => 'source-' + id);
    f.selection.section = 'images';
    f.selection.rowFor = id => ({ railImage: { attachment: { id }, topic_id: 't-topic',
      source_ref: { kind: 'message', id: sources[f.ids.indexOf(id)] } } });
    f.handles.view = async (_name, { message_ids }) => {
      f.calls.push(message_ids ?? 'archive boundary');
      if (message_ids?.length === 5) throw Object.assign(Error('The named messages cannot fit in one bounded response'), {
        details: { error: { code: 'VIEW_TOO_LARGE' } },
      });
      if (!message_ids) return { instance_id: 'instance', items: [{ topic_id: 't-topic', seq: 20 }] };
      if (retire) f.selection.version++;
      return { instance_id: 'instance', next_cursor: null, items: message_ids.map(id => ({
        id, topic_id: 't-topic', seq: sources.indexOf(id) + 1, attachments: [{ id: f.ids[sources.indexOf(id)] }],
        stack_position: { root_id: 'm-shared', aside_revision: 3, cover: { stands: 'a'.repeat(28319) } },
      })) };
    };
    f.setMenu.show = (session, items, label) => f.shown.push({ session, items, label });
    f.setMenu.copy = (_session, links) => f.copied = links;
    f.setMenu.send = (_handles, op) => f.sent = op.args.targets;
    await f.setMenu.open(f.row, null);
    const reads = [sources, sources.slice(0, 2)];
    if (retire) {
      assert.deepEqual(f.calls, reads);
      assert.deepEqual(f.shown, []);
      continue;
    }
    assert.deepEqual(f.calls, [...reads, sources.slice(2), 'archive boundary']);
    const { items, label } = f.shown[0];
    assert.equal(label, '5 files selected');
    assert.deepEqual(items.map(item => item.label), ['Copy links', 'Archive 1 dossier']);
    items[0].act();
    assert.deepEqual(f.copied.map(url => new URL(url).searchParams.get('message')), sources);
    items[1].act();
    assert.deepEqual(f.sent, [{ message_id: 'm-shared', revision: 3, through: 20 }]);
  }
});

test('406 the shortcut cannot place a row beyond a paged rail boundary', () => {
  const page = { items: new Map(['a', 'b', 'c'].map(root_id => [root_id, { root_id }])), cursor: [9, 9] };
  const row = { isConnected: true, dataset: { openDossier: 'b' } };
  const calls = [];
  const dock = {
    readCurrent: () => true, mayMove: () => true, doc: { getSelection: () => null },
    popup: { contains: () => false },
    pageFor: () => page, placements: new Map(), archiveFolds: new Map(), projectPlacement: item => item,
    planMove: (rows, way) => { calls.push([rows.map(row => row.root_id), way]); return { changes: [] }; },
  };
  const choose = (way, options) => OpenDossiers.prototype.moveChoice.call(dock, row, way, options);
  assert.equal(choose('down').reason, 'Show more dossiers to move down');
  assert.deepEqual(calls, []);
  page.cursor = null;
  dock.rail = { list: {
    orderDeferred: true,
    list: { querySelectorAll: () => ['a', 'c', 'b'].map(openDossier => ({ dataset: { openDossier } })) },
  } };
  assert.equal(choose('down').reason, 'The Dossiers order changed. Choose the move again.');
  assert.deepEqual(calls, []);
  dock.rail.list.orderDeferred = false;
  const plan = choose('down');
  assert.equal(plan.reason, undefined);
  assert.deepEqual(calls, [[['b', 'c'], 'down']]);
  assert.equal(plan.current(), true);
  dock.archiveFolds.set('c', {});
  assert.equal(plan.current(), false);
  assert.equal(choose('down').reason, 'A dossier change is still saving');
  dock.archiveFolds.clear();
  page.items = new Map([...page.items].map(([id, item]) => [id, { ...item }]));
  assert.equal(plan.current(), true, 'a refresh of the same positions keeps the move current');
  const refreshed = page.items.get('c');
  page.items.set('c', { ...refreshed, placement: { place_revision: 1 } });
  assert.equal(plan.current(), false, 'a refreshed placement revision invalidates the move');
  page.items.set('c', refreshed);
  assert.equal(plan.current(), true);
  page.items.set('d', { root_id: 'd' });
  assert.equal(plan.current(), false, 'a different bounding row invalidates the move');
  page.items.delete('d');
  assert.equal(plan.current(), true);
  page.items.set('c', { root_id: 'c', kept: true });
  assert.equal(plan.current(), false, 'a newly closed neighbor invalidates the move');
  assert.equal(calls.length, 1);
  assert.equal(choose('up', { selected: true }).reason, 'Move one dossier at a time');
  assert.equal(choose('up', { selectedText: true }).reason, 'Clear the text selection');
  dock.moving = true;
  assert.equal(choose('up').reason, 'A move is still saving');
  dock.moving = false;
  dock.mayMove = () => false;
  assert.equal(choose('up').reason, 'This topic is read-only');
});

test('406 a refused first swap write leaves the neighbor alone and discards Undo', async () => {
  const sent = [];
  let discarded = false;
  const feed = {
    remember: () => ({ discard: () => { discarded = true; } }),
    async confirmedAct(kind, item, args) {
      sent.push([kind, item.id, args.key]);
      throw Error('Refused');
    },
    status() {},
  };
  await StackFeed.prototype.placeFromRail.call(feed, [{ key: 4 }, { key: 7 }],
    [{ id: 'picked', acts: { place_revision: 0 } }, { id: 'neighbor', acts: { place_revision: 0 } }], [7, 4], 'down');
  assert.deepEqual(sent, [['stack.place', 'picked', 4]]);
  assert.equal(discarded, true);
});

test('1510 only the held touch is cancelled when a sheet covers the finger on release', () => {
  const { list, row } = railFixture();
  let tick, opens = 0;
  menuDoor(list, target => target === row ? row : null, () => opens++, {
    guardSheetRelease: true, clock: { setTimeout(fn) { tick = fn; return 1; }, clearTimeout() { tick = null; } },
  });
  const press = kind => {
    const event = { type: kind, target: row, preventDefault() { this.prevented = true; }, stopPropagation() {},
      ...(kind === 'click' ? { detail: 0, button: 0 } : { pointerType: 'touch' }) };
    list.listeners[kind](event);
    return Boolean(event.prevented);
  };
  press('pointerdown');
  tick();
  press('pointerup');
  assert.equal(press('touchend'), true);
  assert.equal(press('click'), false, 'a cancelled release leaves the next keyboard activation alone');
  press('pointerdown');
  tick();
  press('touchcancel');
  assert.equal(press('click'), false, 'an interrupted hold cannot swallow keyboard activation either');
  press('pointerdown');
  press('pointerup');
  assert.equal(press('touchend'), false);
  press('pointerdown');
  press('pointercancel');
  assert.equal(press('touchend'), false);
  assert.equal(opens, 2);
});

for (const finish of ['touchend', 'touchcancel']) {
  test('1716 holding outcome row padding leaves the first Return alone after ' + finish, () => {
    const { list, doc, menus } = railFixture();
    const padding = doc.createElement('div'), name = doc.createElement('a');
    padding.className = 'ol-row'; name.className = 'ol-name';
    padding.matches = selector => padding.closest(selector) === padding;
    padding.append(name); list.append(padding);
    let tick, opened;
    menuDoor(list, target => menus.row(target), anchor => { opened = anchor; }, {
      guardSheetRelease: true, clock: { setTimeout(fn) { tick = fn; return 1; }, clearTimeout() { tick = null; } },
    });
    const press = (type, target) => {
      const event = { type, target, pointerType: 'touch', preventDefault() { this.prevented = true; }, stopPropagation() {} };
      list.listeners[type](event);
      return Boolean(event.prevented);
    };
    press('pointerdown', padding);
    tick();
    assert.equal(opened, name);
    press(finish === 'touchend' ? 'pointerup' : 'pointercancel', padding);
    assert.equal(press(finish, list), false, 'unrelated release');
    assert.equal(press(finish, padding), finish === 'touchend', 'only a completed hold can trigger a compatibility click');
    assert.equal(press('click', name), false, 'Return on the name must work on the first try');
  });
}

test('1716 a changed selection, removed row or switched page cannot reverse an old rail choice', async () => {
  for (const stale of ['disabled', 'opposite', 'detached', 'departed', 'current']) {
    const f = railFixture(), workspace = { id: 'w', title: 'Garden' };
    f.row.dataset.workspaceId = workspace.id;
    f.row.dataset.href = '?workspace=w';
    f.handles.view = async () => ({ instance_id: 'instance', workspace });
    let shown = true, disabled = false, calls = 0;
    f.outline.outcomeVisibility = () => ({ key: shown ? 'hide-rail' : 'show-rail', label: 'Hide from rail',
      glyph: 'layout', disabled, act: () => calls++ });
    await f.menus.open(f.row);
    const { items } = f.shown[0];
    assert.deepEqual(items.slice(0, 4).map(x => x.key), ['open-link-tab', 'hide-rail', 'new-topic', 'new-folder']);
    assert.equal(items[1].separator, false, 'visibility stays grouped with Open in new tab');
    assert.ok(items[2].separator);
    if (stale === 'disabled') disabled = true;
    if (stale === 'opposite') shown = false;
    if (stale === 'detached') f.row.remove();
    if (stale === 'departed') f.outline.handles = null;
    items[1].act();
    assert.equal(calls, Number(stale === 'current'), stale);
  }
});

test('1716 Home respects disabled dimming when opening and when acting', async () => {
  const f = railFixture(), workspace = { id: 'garden', title: 'Garden' };
  f.handles.current = () => true;
  f.handles.bootstrap.actor_kind = 'human';
  f.handles.view = async name => name === 'workspace' ? { instance_id: 'instance', workspace } :
    { instance_id: 'instance', outcomes: [], unfollow_revision: 3 };
  f.row.dataset.workspaceId = workspace.id;
  f.row.dataset.href = '?workspace=garden';
  let enabled = false, paints = 0, toggles = 0;
  f.outline.dimming = { enabled: () => enabled, paint: () => paints++, bind() {},
    dimmedOutcome: RailDimming.prototype.dimmedOutcome, toggleOutcome: RailDimming.prototype.toggleOutcome,
    choices: { key: 'reader', dimmed: () => false, toggle: () => ++toggles } };
  const open = async () => {
    await f.menus.open(f.row, null, { home: { handles: f.handles } });
    return f.shown.at(-1).items.find(item => item.key === 'dim');
  };
  assert.equal(await open(), undefined);
  enabled = true;
  const choice = await open();
  enabled = false;
  await choice.act();
  assert.deepEqual([toggles, paints], [0, 0]);
  enabled = true;
  await (await open()).act();
  assert.deepEqual([toggles, paints], [1, 1]);
  f.handles.bootstrap.actor_kind = 'agent';
  assert.equal(await open(), undefined);
});

test('1716 a tile whose outcome vanished during the read cannot open a menu', async () => {
  const f = railFixture(), workspace = { id: 'garden', title: 'Garden' };
  f.row.dataset.workspaceId = workspace.id;
  f.row.matches = selector => selector === 'button.ol-tile';
  f.outline.outcomes.set(workspace.id, { name: f.row });
  f.handles.view = async () => {
    f.outline.outcomes.delete(workspace.id);
    return { instance_id: 'instance', workspace };
  };
  await f.menus.open(f.row);
  assert.equal(f.shown.length, 0);
  assert.equal(f.outline.message.textContent, '');
});
