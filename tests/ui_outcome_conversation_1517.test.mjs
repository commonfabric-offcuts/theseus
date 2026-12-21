import test from 'node:test';
import assert from 'node:assert/strict';
import { renderer799 } from './fixtures/renderer799.mjs';
import { consumeMenuRoute } from '../web/menu-route.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { OutlineMenus } from '../web/outline-menus.mjs';
import * as navigation from '../web/topic-navigation.mjs';

const { parseRoute, routeKey, routeHref, isBareOutcome, outcomeConversationId } = navigation;
const parse = search => parseRoute(new URL(search, 'https://example.invalid/'));

test('only the bare outcome route selects a standing Conversation', () => {
  const bare = { kind: 'workspace', id: 'harbor' };
  const legacy = { ...bare, legacy: '1' };
  assert.deepEqual(parse('?workspace=harbor'), bare);
  assert.deepEqual(parse('?workspace=harbor&legacy=1'), legacy);
  assert.equal(routeHref(legacy), '?workspace=harbor&legacy=1');
  assert.notEqual(routeKey(bare), routeKey(legacy));
  assert.equal(isBareOutcome(bare), true);
  for (const search of ['?workspace=harbor&legacy=1', '?workspace=harbor&person=a', '?workspace=harbor&page=notes',
    '?workspace=harbor&page=notes&revision=3', '?workspace=harbor&tool=help',
    '?workspace=harbor&opening=sample&opening_topic=pier', '?workspace=harbor#act=onboarding',
    '?workspace=harbor#act=outcome-rename', '?conversation=harbor', '?topic=harbor']) {
    const route = parse(search);
    assert.equal(isBareOutcome(route), false, search);
    assert.deepEqual(parse(routeHref(route)), route);
  }
});

test('the legacy switch accepts just one value and cannot mask other destinations', () => {
  for (const suffix of ['0', '', 'yes', '1&legacy=1', '1&page=p', '1&person=x', '1&tool=y', '1#act=onboarding'])
    assert.throws(() => parse('?workspace=harbor&legacy=' + suffix), suffix);
  for (const extra of [{ person: 'x' }, { page: 'notes' }, { act: 'outcome-rename' }, { legacy: 1 }, { legacy: '2' }])
    assert.throws(() => routeKey({ kind: 'workspace', id: 'harbor', legacy: '1', ...extra }));
});

test('only a confirmed active outcome with a Conversation resolves to a topic', () => {
  const workspace = { id: 'w', conversation_id: 't', end: null };
  assert.equal(outcomeConversationId(workspace, 'w'), 't');
  for (const state of ['completed', 'archived'])
    assert.equal(outcomeConversationId({ ...workspace, end: { state } }, 'w'), null);
  assert.equal(outcomeConversationId({ ...workspace, conversation_id: null }, 'w'), null);
  assert.throws(() => outcomeConversationId(workspace, 'other'));
  assert.throws(() => outcomeConversationId({ ...workspace, conversation_id: [] }, 'w'));
});

test('the header alone offers the legacy page last, and a stale menu cannot navigate', async () => {
  const { list } = renderer799(), doc = list.ownerDocument, opened = [];
  doc.addEventListener = () => {};
  const workspace = { id: 'w', title: 'Harbor', owner_id: 'reader' };
  const handles = { bootstrap: { actor: 'reader', instance_id: 'i' },
    view: async () => ({ instance_id: 'i', workspace }) };
  const outline = { doc, list, handles, outcomes: new Map(), open: (...args) => opened.push(args) };
  let menu;
  const menus = new OutlineMenus(outline, { show: options => { menu = options; return { close() {} }; } });
  const row = doc.createElement('button');
  row.dataset.workspaceId = 'w';
  list.append(row);
  await menus.open(row);
  assert.ok(menu.items.some(item => item.key === 'copy'));
  assert.ok(!menu.items.some(item => item.key === 'legacy-outcome'));
  row.id = 'outcome-menu';
  await menus.open(row);
  assert.equal(menu.sheet, true);
  const { act, ...last } = menu.items.at(-1);
  assert.deepEqual(last, { key: 'legacy-outcome', label: 'Legacy outcome page ›', separator: true, glyph: 'openpage' });
  act();
  assert.deepEqual(opened, [[{ kind: 'workspace', id: 'w', legacy: '1' }, 'Harbor']]);
  outline.handles = null;
  act();
  assert.equal(opened.length, 1);
});

function outcomeActions(phone) {
  const { list } = renderer799(), doc = list.ownerDocument, steps = [];
  doc.addEventListener = () => {};
  const workspace = { id: 'w', title: 'Harbor', owner_id: 'reader' };
  const handles = { bootstrap: { actor: 'reader', instance_id: 'i' }, openRailDrawer: () => steps.push('drawer'),
    view: async () => ({ instance_id: 'i', workspace }) };
  let menu, dimmed = false;
  const row = doc.createElement('button');
  row.id = 'outcome-menu'; row.dataset.workspaceId = 'w'; list.append(row);
  const outline = { doc, list, handles, phone,
    outcomes: new Map([['w', { newTopic: { click: () => steps.push('topic') } }]]),
    createFolder: id => steps.push('folder ' + id),
    dimming: { dimmedOutcome: id => id === 'w' ? dimmed : null,
      toggleOutcome: id => { steps.push('dim ' + id); dimmed = !dimmed; return true; },
      dimmed: target => target.id === 'outcome-menu' ? null : false,
      toggle: target => steps.push('rail ' + target.id) } };
  const menus = new OutlineMenus(outline, { show: options => { menu = options; return { close() {} }; } });
  const action = async key => {
    await menus.open(row);
    const item = menu.items.find(option => option.key === key);
    assert.ok(item, key);
    await item.act();
    return item.label;
  };
  return { row, action, steps };
}

test('the Conversation header dims and undims the outcome by id while rail choices use the row', async () => {
  const { row, action, steps } = outcomeActions(false);
  assert.equal(await action('dim'), 'Dim');
  assert.equal(await action('dim'), 'Undim');
  row.id = 'rail-link';
  await action('dim');
  assert.deepEqual(steps, ['dim w', 'dim w', 'rail rail-link']);
});

test('only phone header creation opens the drawer before the topic or folder editor', async () => {
  for (const phone of [true, false]) {
    const { row, action, steps } = outcomeActions(phone);
    await action('new-topic');
    await action('new-folder');
    assert.deepEqual(steps, phone ? ['drawer', 'topic', 'drawer', 'folder w'] : ['topic', 'folder w']);
    row.id = 'rail-link';
    steps.length = 0;
    await action('new-topic');
    await action('new-folder');
    assert.deepEqual(steps, ['topic', 'folder w']);
  }
});

test('consuming an outcome action preserves its host for Back and cannot consume a newer destination', () => {
  for (const act of ['outcome-rename', 'onboarding']) {
    const url = new URL('?workspace=harbor#act=' + act, 'https://example.invalid/');
    const state = { index: 3 };
    const win = { location: url, history: { state, replaceState(kept, title, address) {
      assert.equal(kept, state);
      url.href = address;
    } } };
    const route = parseRoute(url);
    assert.equal(consumeMenuRoute({ ...route, id: 'another' }, win), false);
    assert.equal(consumeMenuRoute(route, win), true);
    assert.equal(url.search + url.hash, '?workspace=harbor&legacy=1');
    assert.equal(consumeMenuRoute(route, win), false);
  }
});

test('outcome subpages navigate to Conversation while a fallback or Conversation itself can still fold', () => {
  const rail = Object.create(OutlineRail.prototype);
  rail.currentTopicIn = () => null;
  const outcome = { id: 'harbor', item: { conversation_id: 'standing' } };
  for (const suffix of ['&legacy=1', '&person=agent', '&page=notes', '&page=notes&revision=2', '#act=onboarding', '#act=outcome-rename']) {
    rail.handles = { route: parse('?workspace=harbor' + suffix) };
    assert.equal(rail.onOutcomePage(outcome), false, suffix);
    for (const end of ['archived', 'completed'])
      assert.equal(rail.onOutcomePage({ ...outcome, item: { ...outcome.item, end: { state: end } } }), true);
    assert.equal(rail.onOutcomePage({ ...outcome, item: { conversation_id: null } }), true);
  }
  rail.handles = { route: parse('?topic=standing') };
  assert.equal(rail.onOutcomePage(outcome), true);
});
