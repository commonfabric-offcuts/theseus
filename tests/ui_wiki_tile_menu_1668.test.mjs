import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';
import { wikiTileItems } from '../web/wiki-tile-menu.mjs';

const wiki = { id: 'estuary', topic_id: 't1', name: 'Inlet', home_page_id: 'home', fact_count: 0 };
const links = [{ label: 'Copy link to this wiki' }, { label: 'Share…' }];
const names = items => items.map(item => item.label);
const edits = ['Rename…', 'Wiki settings…', 'Archive wiki…'];

function setup() {
  const doc = miniDocument(), host = doc.byId('knowledge');
  host.ownerDocument = doc;
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  doc.defaultView = { matchMedia: () => ({ matches: false }) };
  const panel = new TopicKnowledge({ host, topic: { id: 't1', workspace_id: 'w1' },
    current: () => true, wikiWriting: { bootstrap: { actor: 'p' } } });
  const load = (items, can_create = true) => panel.loadWikis(null,
    () => ({ topic_id: 't1', items, can_create, wiki_count: items.length }));
  return { panel, load };
}

test('the tile keeps opening separate from its menu and restores the exact button after a reorder', async () => {
  const { panel, load } = setup();
  const next = { ...wiki, id: 'other', name: 'Ocean', home_page_id: null };
  panel.wikiSlots = 2;
  await load([wiki, next]);
  const tile = panel.wikiRows.children[0];
  const open = tile.querySelector('.topic-wiki-choice'), more = tile.querySelector('.topic-wiki-menu');
  assert.deepEqual(tile.children, [open, more]);
  assert.equal(more.getAttribute('aria-label'), 'Menu for Inlet');
  assert.equal(more.getAttribute('aria-haspopup'), 'menu');
  let opened;
  panel.openWiki = target => { opened = target; };
  open.onclick();
  assert.deepEqual(opened, wiki);
  more.focus();
  await load([next, wiki, { ...wiki, id: 'third' }]);
  const moved = panel.wikiRows.children[1];
  assert.equal(panel.doc.activeElement, moved.querySelector('.topic-wiki-menu'));
  assert.equal(moved.hidden, false);
  assert.equal(panel.wikiMore.hidden, true);
});

test('the tile resolves its current Home pin on each open and ignores a stale action after a strip change', async () => {
  const { panel } = setup();
  const writes = [];
  let pinned = false;
  panel.wikiWriting.wikiPagePinItems = (id, workspace) => {
    assert.deepEqual([id, workspace], ['home', 'w1']);
    return [{ label: pinned ? 'Unpin' : 'Pin to top', glyph: 'pin', act: () => writes.push(pinned = !pinned) }];
  };
  const menu = () => wikiTileItems(panel, wiki, true, links);
  const first = menu();
  assert.deepEqual(names(first), ['Pin to top', ...names(links), ...edits]);
  assert.equal(first[0].glyph, 'pin');
  await first[0].act();
  assert.deepEqual(names(menu()), ['Unpin', ...names(links), ...edits]);
  await first[0].act();
  await menu()[0].act();
  assert.deepEqual(writes, [true, false]);
});

test('no pin without a topic Home and no editor choices for readers, even when a link is available', () => {
  const { panel } = setup();
  panel.wikiWriting.wikiPagePinItems = () => [];
  assert.deepEqual(names(wikiTileItems(panel, wiki, false, links)), names(links));
  panel.wikiWriting.wikiPagePinItems = () => assert.fail('no eligible Home');
  assert.deepEqual(names(wikiTileItems(panel, { ...wiki, home_page_id: null }, true, links)), [...names(links), ...edits]);
  panel.outcome = {};
  assert.deepEqual(names(wikiTileItems(panel, wiki, false, links)), names(links));
  panel.wikiWriting = null;
  assert.deepEqual(names(wikiTileItems(panel, wiki, true, links)), names(links));
});

test('editor choices use the live Wiki header only while access, identity and pending state still allow it', async () => {
  const { panel } = setup();
  const called = [];
  const header = { trigger: { isConnected: true }, canEdit: true, key: 'k', pending: new Map(),
    rename: () => called.push('rename'), settings: () => called.push('settings'), confirmArchive: () => called.push('archive') };
  const frame = { wiki, active: () => true, headerActions: header, closePhoneContents() {} };
  panel.openWiki = async target => { assert.equal(target, wiki); return frame; };
  const actions = wikiTileItems(panel, wiki, true, []).slice(-3);
  for (const item of actions) await item.act();
  for (const blocked of [{ canEdit: false }, { form: {} }, { page: {} }, { trigger: { isConnected: false } },
    { pending: new Map([['k', {}]]) }]) {
    frame.headerActions = { ...header, ...blocked };
    await actions[2].act();
  }
  frame.headerActions = header;
  for (const changed of [{ wiki: { id: 'other' } }, { pageId: 'page' }, { active: () => false }]) {
    panel.openWiki = async () => ({ ...frame, ...changed });
    await actions[0].act();
  }
  assert.deepEqual(called, ['rename', 'settings', 'archive']);
});

test('an Outcome checks the selected Wiki’s topic and cancels an outstanding permission read on dismissal', async () => {
  const { panel, load } = setup();
  await load([wiki]);
  const button = panel.wikiRows.querySelector('.topic-wiki-menu');
  const listeners = new Map();
  panel.doc.addEventListener = (name, act, options) => {
    listeners.set(name, act);
    options.signal.addEventListener('abort', () => listeners.delete(name));
  };
  panel.outcome = true;
  let answer;
  panel.read = (name, args) => {
    assert.equal(name, 'knowledge_wiki');
    assert.deepEqual(args, { wiki_id: wiki.id });
    return new Promise(resolve => { answer = resolve; });
  };
  const first = button.onclick();
  assert.ok(listeners.has('pointerdown'));
  listeners.get('keydown')();
  answer({ wiki, can_update: true });
  await first;
  assert.equal(listeners.size, 0);
  assert.ok(!panel.wikiTileMenu.menu);
  const second = button.onclick();
  answer({ wiki: { ...wiki, topic_id: 'other' }, can_update: true });
  await second;
  assert.ok(!panel.wikiTileMenu.menu);
  assert.equal(listeners.size, 0);
});

test('a second press on the Outcome menu trigger closes immediately without another access read', async () => {
  const { panel, load } = setup();
  await load([wiki]);
  panel.outcome = true;
  let reads = 0;
  panel.doc.addEventListener = () => {};
  panel.read = () => { reads++; return new Promise(() => {}); };
  const anchor = panel.wikiRows.querySelector('.topic-wiki-menu');
  let restored = false;
  panel.wikiTileMenu.menu = { anchor, root: { isConnected: true }, close: restore => { restored = restore; } };
  const closing = anchor.onclick();
  assert.equal(reads, 0);
  assert.ok(restored);
  await closing;
});

for (const destination of ['file discussion', 'closed Wiki', 'All facts']) {
  test('leaving the shelf for ' + destination + ' dismisses the menu and cancels a late access read', async () => {
    const { panel, load } = setup();
    await load([wiki]);
    let closed = 0;
    panel.wikiTileMenu.menu = { close() { closed++; } };
    const pending = panel.wikiTileMenu.pending = new AbortController();
    if (destination === 'file discussion') {
      panel.discussion = {};
      panel.doc.head = { append: link => link.onload() };
      panel.home.before = host => panel.host.insertBefore(host, panel.home);
      panel.read = async () => ({ topic_id: 't1', kind: 'file', counts: {} });
      await panel.openFileDiscussion({ topicId: 't1', kind: 'file', ref: 'file', label: 'Survey' }, () => true);
      assert.equal(panel.home.hidden, true);
    } else if (destination === 'closed Wiki') {
      await panel.showClosedWikiAddress(() => {}, () => true);
      assert.equal(panel.home.hidden, true);
    } else {
      panel.showFacts(true, false);
      assert.equal(panel.home.dataset.view, 'facts');
    }
    assert.equal(closed, 1);
    assert.equal(pending.signal.aborted, true);
  });
}
