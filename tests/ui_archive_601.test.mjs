import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderer799 } from './fixtures/renderer799.mjs';
import { ArchiveShelf } from '../web/archive-shelf.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { arrangeStacks, shownStacks } from '../web/reply-stacks.mjs';
import { glyph } from '../web/glyphs.mjs';
import { ARCHIVE_DOSSIER, bringBackLabel } from '../web/stack-menu-items.mjs';
import { approved, signature } from './menu_glyphs.mjs';

const drawing = node => signature(node.getAttribute('viewBox'), node.children.map(path => [path.tag, Object.entries(path.attributes)]));
function page(below = false) {
  const r = renderer799();
  const position = { root_id: 'a', below, through: below ? 2 : null, aside_revision: 1, at: { acts: 1, messages: 2 } };
  const state = r.add([{ id: 'a', seq: 1, author_id: 'person', stack_position: position },
    { id: 'b', seq: 2, author_id: 'person', reply_to: 'a', stack_position: position }]);
  // Only presence for the notice/menu callback; no geometry or native input is modelled.
  for (const node of r.list.descendants()) node.getClientRects = () => [{}];
  const tools = state.sections.get('a').querySelector('.stack-tools');
  return { ...r, state, tools, doc: r.list.ownerDocument };
}

test('a touch keeps the same dossier header focused until its tool can receive the click', () => {
  const { doc, tools } = page(true);
  let touch = false;
  doc.documentElement = { hasAttribute: name => name === 'data-touch-card-tools' && touch };
  const section = tools.parentElement, header = section.querySelector('.stack-head');
  const archive = tools.querySelector('[data-tool=archive]'), menu = tools.querySelector('[data-tool=menu]');
  const press = (target, button = 0) => {
    let prevented = false;
    tools.listeners.mousedown({ target, button, preventDefault() { prevented = true; } });
    return prevented;
  };
  header.focus();
  assert.equal(press(menu), false, 'mouse follows normal focus rules');
  touch = true;
  assert.equal(press(menu, 2), false, 'a secondary press leaves focus alone');
  assert.equal(press(menu), true);
  assert.equal(press(archive.firstElementChild), true, 'the Bring back glyph is inside the button');
  menu.focus();
  assert.equal(press(archive), true, 'toolbar focus alone also reveals the controls');
  const editor = doc.createElement('textarea');
  section.append(editor);
  editor.focus();
  assert.equal(press(archive), false, 'an ordinary editor can still blur');
  const elsewhere = doc.createElement('span');
  elsewhere.className = 'stack-head';
  elsewhere.focus();
  assert.equal(press(menu), false, 'a different dossier does not hold focus');
});

test('854 the last dossier title tool closes the whole dossier into the Dock', () => {
  for (const below of [false, true]) {
    const f = page(below), actions = [];
    arrangeStacks(f.list, f.messages, { doc: f.doc, on: {
      canKeepDossier: () => !below, keepDossier: stack => actions.push(stack.id),
    } });
    const button = f.tools.children.at(-1);
    assert.equal(button.dataset.tool, 'keep');
    assert.equal(button.hidden, below);
    assert.equal(button.getAttribute('aria-label'), 'Close · stays in Dossiers');
    assert.equal(button.getAttribute('title'), null);
    assert.equal(drawing(button.firstElementChild), approved('close'));
    assert.equal(button.firstElementChild.getAttribute('aria-hidden'), 'true');
    if (!below) {
      button.onclick();
      assert.deepEqual(actions, ['a'], 'the title tool keeps the whole dossier');
    }
  }
});

test('601 desktop and phone menus name Archive or Bring back and retain their actual archive action', () => {
  for (const below of [false, true]) {
    const f = page(below), calls = [], expected = below ? 'Bring back dossier' : 'Archive dossier';
    const feed = { list: f.list, state: f.state, undos: [], actsOf: () => ({}),
      entryFor: id => [...f.list.descendants()].find(node => node.dataset.id === id),
      setAside: (stack, next) => calls.push([stack.id, next]) };
    for (const phone of [false, true]) {
      let moves;
      const menu = StackFeed.prototype.menuItems.call(feed, f.messages.get('a'), { phone, more: items => moves = items });
      if (phone) menu.last[0].act(); else moves = menu.last;
      const action = menu.first.find(item => item.label === expected); assert.ok(action, `${phone ? 'phone' : 'desktop'} ${expected}`);
      assert.equal(moves.some(item => item.label === expected), false, '861: archive belongs to the shared message actions');
      assert.equal(drawing(glyph(action.glyph, f.doc)), approved(below ? 'back' : 'archive'));
      if (!below) assert.equal(drawing(glyph(action.glyph, f.doc)),
        drawing(f.doc.getElementById('reader-aside').querySelector('svg')));
      action.act();
    }
    assert.deepEqual(calls, [['a', !below], ['a', !below]]);
    let titleMenu;
    f.state.on = { menu: (stack, anchor) => titleMenu = { root: stack.id, anchor } };
    const more = f.tools.querySelector('[data-tool=menu]');
    more.onclick();
    assert.deepEqual(titleMenu, { root: 'a', anchor: more });
  }
});

test('601 archived count names dossiers, preserves expansion and disappears when empty', () => {
  const f = page(true);
  assert.equal(f.state.more.textContent, 'Archived (1)');
  assert.equal(f.state.more.getAttribute('aria-expanded'), 'false');
  f.state.more.onclick();
  assert.equal(f.state.more.textContent, 'Archived (1)');
  assert.equal(f.state.more.getAttribute('aria-expanded'), 'true');
  f.add([{ id: 'c', seq: 3, author_id: 'person', stack_position: { root_id: 'c', below: true, through: 3, aside_revision: 1, at: { acts: 1, messages: 3 } } }]);
  assert.equal(f.state.more.textContent, 'Archived (2)', 'two dossiers, despite three messages');
  for (const item of f.messages.values()) item.stack_position = { ...item.stack_position, below: false, through: null, aside_revision: 2 };
  f.state.again(); assert.equal(f.state.more.parentElement, null, 'no archived dossiers leaves no toggle');
});

test('322 a loaded kept dossier stays out of the feed, More and the archive projection', () => {
  const f = page(true);
  f.messages.get('b').acts = { starred: true };
  f.add([{ id: 'c', seq: 3, author_id: 'person', stack_position: {
    root_id: 'c', below: true, through: 3, aside_revision: 1, at: { acts: 1, messages: 3 },
  } }]);
  let archive;
  const options = { doc: f.doc, keepArchivedStarred: true, on: {
    archived: rows => { archive = rows.map(({ stack }) => stack.id); },
  } };
  arrangeStacks(f.list, f.messages, options);
  assert.deepEqual(archive, ['c']);
  assert.equal(f.state.more.textContent, 'Archived (1)');
  f.state.more.onclick();
  assert.deepEqual(shownStacks(f.state).map(stack => stack.id), ['c']);
  assert.equal(f.state.sections.get('a').hidden, true);

  f.messages.get('b').acts.starred = false;
  arrangeStacks(f.list, f.messages, options);
  assert.deepEqual(archive, ['c', 'a']);
  assert.equal(f.state.more.textContent, 'Archived (2)');
  assert.equal(f.state.sections.get('a').hidden, false);

  f.messages.get('a').stack_position.starred = ['removed'];
  arrangeStacks(f.list, f.messages, options);
  assert.deepEqual(archive, ['c']);
  arrangeStacks(f.list, f.messages, { ...options, unsent: id => id === 'removed' });
  assert.deepEqual(archive, ['c', 'a'], 'an unsent star in a held position cannot keep the dossier');
});

test('367 a confirmed Keep reserves its Undo order and a no-op or refusal creates no Undo', () => {
  const sent = [];
  const items = new Map(['kept', 'ordinary'].map((id, index) => [id, { id, seq: index + 1,
    stack_position: { root_id: id } }]));
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }),
    list: {}, keepArchivedStarred: true, undos: [], messages: () => items,
    instanceId: 'fixture', authority: () => ({ authority_id: 'authority', authority_epoch: 1 }),
    archiveShelf: () => null, arrange() {}, say() {}, focusOn() {}, dossierName: id => id,
    rootOf: stack => ({ item: items.get(stack.id), position: { through: null, at: { messages: 2 } } }),
    act: (_kind, item, args, _others, callbacks) => sent.push({ id: item.id, args, callbacks }),
  });
  Object.defineProperty(feed, 'state', { value: { starred: new Set(['kept']), peeked: new Set(), landingPeeks: new Set(), here: new Map() } });
  const keep = () => feed.setAside({ id: 'kept' }, true, { focus: false });
  feed.state.landingPeeks.add('kept').add('ordinary');
  keep();
  assert.deepEqual([...feed.state.landingPeeks], ['ordinary'], 'moving a dossier clears only its own landing');
  assert.equal(feed.undo(), false, 'Undo waits for the Keep receipt');
  feed.setAside({ id: 'ordinary' }, true, { focus: false });
  sent[0].callbacks.recorded({ changed: true, aside_revision: 3 });
  sent[1].callbacks.recorded({ changed: true, aside_revision: 4 });
  assert.equal(feed.undo(), true);
  assert.equal(sent.at(-1).id, 'ordinary', 'the newer Archive is still first');
  assert.equal(feed.undo(), true);
  assert.equal(sent.at(-1).id, 'kept');
  for (const settle of [callbacks => callbacks.recorded({ changed: false }), callbacks => callbacks.refused()]) {
    keep();
    settle(sent.at(-1).callbacks);
    assert.equal(feed.undos.length, 0);
  }
});

for (const stale of [false, true]) test(stale
  ? '367 a feed Keep Undo carries its receipt revision after a newer Archive'
  : '367 a recorded Keep enables keyboard Undo before a failed positions read', async () => {
  const commands = [], reported = [];
  const item = { id: 'kept', topic_id: 'topic', seq: 2, acts: { aside: null, aside_revision: 2 } };
  const readError = Error('Connection failed during the positions read');
  let undoReadyBeforeRead;
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }), viewer: 'reader',
    list: {}, keepArchivedStarred: true, clock: () => 1, messages: () => new Map([[item.id, item]]),
    pending: new Map(), made: new Map(), notices: new Map(), makes: 0, reads: 0, undos: [], chain: Promise.resolve(),
    settled() {}, arrange() {}, say() {}, focusOn() {}, reread() {}, paintNotice() {},
    archiveShelf: () => null, dossierName: () => 'Weather log',
    rootOf: () => ({ item, position: { through: null, at: { messages: 2 } } }),
    status: error => reported.push(error),
    commandOf(envelope) {
      commands.push(envelope);
      const through = envelope.args.through;
      if (stale && commands.length === 2 && envelope.expected.aside_revision !== item.acts.aside_revision) {
        return { status: 'rejected', recorded: true, operation_id: envelope.operation_id,
          error: { code: 'REVISION_CONFLICT', message: 'The dossier position changed.' } };
      }
      return { status: 'committed', recorded: true, operation_id: envelope.operation_id,
        result: { changed: true, message_id: item.id, topic_id: item.topic_id, through,
          aside_revision: 2 + commands.length, cleared_new: { through, deliveries: 0, marks: 0 } } };
    },
    async refreshPositions() {
      if (commands.length !== 1) return;
      undoReadyBeforeRead = feed.undos.at(-1)?.ready();
      throw readError;
    },
  });
  Object.defineProperty(feed, 'state', { value: { starred: new Set([item.id]), peeked: new Set(), landingPeeks: new Set(), here: new Map() } });
  feed.setAside(item, true, { focus: false });
  await feed.chain;
  assert.equal(undoReadyBeforeRead, true);
  assert.deepEqual(reported, [readError]);
  if (stale) Object.assign(item.acts, { aside: 2, aside_revision: 5 });
  assert.equal(feed.undo(), true);
  await feed.chain;
  assert.equal(commands[1].args.through, null);
  assert.equal(commands[1].expected.aside_revision, 3);
  if (stale) assert.deepEqual(item.acts, { aside: 2, aside_revision: 5 });
});

function archiveFocus(before) {
  const { doc, list } = page();
  const title = id => {
    const section = doc.createElement('div'), control = doc.createElement('button');
    section.className = 'reply-stack';
    section.dataset.dossier = id;
    section.append(control);
    list.append(section);
    return control;
  };
  const a = title('first'), b = title('next'), c = title('later');
  const item = { id: 'first', topic_id: 'topic', seq: 2, acts: { aside_revision: 1 } };
  const commands = [], current = [];
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    doc, list, instanceId: 'fixture', authority: () => ({ authority_id: 'authority', authority_epoch: 1 }),
    undos: [], messages: () => new Map([[item.id, item]]), archiveShelf: () => null,
    rootOf: () => ({ item, position: { through: before, at: { messages: 2 } } }),
    focusOpenHeading() {}, currentDossier: id => current.push(id),
    focusAfterDossier: () => () => { b.focus(); feed.currentDossier('next'); },
    focusOn() { a.focus(); }, arrange() {}, say() {}, dossierName: () => 'First dossier',
    act: (_kind, _item, args, _others, callbacks) => commands.push({ args, callbacks }),
  });
  Object.defineProperty(feed, 'state', { value: { starred: new Set(), peeked: new Set(), landingPeeks: new Set(), here: new Map() } });
  return { doc, feed, commands, current, a, b, c, item };
}

test('Undo of Bring back re-archives the original dossier and keeps a surviving title focused', () => {
  const { doc, feed, commands, current, c, item } = archiveFocus(2);
  feed.setAside(item, false);
  commands[0].callbacks.recorded({ changed: true, aside_revision: 2 });
  c.focus();
  assert.equal(feed.undo(), true);
  assert.equal(commands[1].args.through, 2);
  assert.equal(doc.activeElement, c);
  assert.deepEqual(current, []);
});

test('a refused feed Archive restores both the original focus and current row while it owns them', () => {
  const { doc, feed, commands, current, a, b, c, item } = archiveFocus(null);
  a.focus();
  feed.setAside(item, true);
  assert.equal(doc.activeElement, b);
  commands[0].callbacks.refused();
  assert.equal(doc.activeElement, a);
  assert.deepEqual(current, ['next', 'first']);
  assert.equal(feed.undos.length, 0);

  feed.setAside(item, true);
  c.focus();
  commands[1].callbacks.refused();
  assert.equal(doc.activeElement, c);
  assert.deepEqual(current, ['next', 'first', 'next']);
});

test('601 actual Reader paint names Archive and Bring back with the exact message count', async () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const body = app.match(/function paintReaderAside\(\) \{([\s\S]*?)\n\}/)[1];
  for (const [below, count, expected] of [
    [false, 1, 'Archive dossier'],
    [false, null, 'Archive dossier'],
    [true, 2, 'Bring back: 2 messages'],
    [true, null, 'Bring back dossier'],
  ]) {
    const f = page(below), button = f.doc.createElement('button'), number = f.doc.createElement('span'); number.className = 'aside-count'; button.append(number);
    const label = f.doc.createElement('small'), get = id => id === 'reader-closed' ? label : button;
    const item = () => offer && ({ stack_position: { root_id: 'root' } });
    const view = { enabled: true, placement: root => root === 'root' && below ? 'closed' : 'open' };
    let held = false, release, offer = { below, count };
    const over = new Promise(resolve => { release = resolve; });
    const pressHold = { within: () => held, over: () => over };
    const paint = new Function('$', 'readerAside', 'readerFeedItem', 'singleDossier', 'ARCHIVE_DOSSIER', 'bringBackLabel', 'pressHold',
      `let readerAsideDeferred = false, retired = null; return function paintReaderAside() { ${body} }`)(
      get, () => offer, item, view, ARCHIVE_DOSSIER, bringBackLabel, pressHold);
    paint();
    assert.equal(label.hidden, !below);
    assert.equal(button.getAttribute('aria-label'), expected);
    assert.equal(number.textContent, below && count !== null ? String(count) : '');
    assert.equal(button.getAttribute('aria-pressed'), String(below));
    assert.equal(number.hidden, !below || count === null);
    if (below && count) {
      held = true;
      offer = { below, count: null };
      paint();
      held = false;
      paint();
      assert.deepEqual([number.hidden, number.textContent], [false, '2'], 'preserve the badge through pointerup');
      release();
      await over;
      assert.deepEqual([number.hidden, number.textContent], [true, ''], 'clear the unproved number after click');
    }
    offer = null;
    paint();
    assert.equal(button.hidden, true);
    assert.equal(label.hidden, true);
  }
});

test('1966 a mounted reply can disprove a smaller total but cannot supply one', () => {
  const f = page(true);
  let total;
  const feed = { list: f.list, state: f.state, undos: [], actsOf: () => ({}),
    messages: () => f.messages, dossierCount: () => total,
    entryFor: id => [...f.list.descendants()].find(node => node.dataset.id === id) };
  for (const [given, expected] of [[null, null], [1, null], [2, 2], [30, 30]]) {
    total = given;
    const offer = StackFeed.prototype.asideOffer.call(feed, 'b');
    assert.equal(offer.below, true);
    assert.equal(offer.count, expected);
    const menu = StackFeed.prototype.menuItems.call(feed, f.messages.get('a'));
    assert.equal(menu.first.find(item => item.key === 'aside').label, bringBackLabel(expected));
  }
});

test('601 only Bring back can show a count and the control drops an unproved count', () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const functions = app.match(/function dossierContentPending\(\)[\s\S]*?function currentDossierActionCount\(position\)[\s\S]*?\n\}/)[0];
  const getCount = new Function('position', 'authorityReviewPending', 'freshness', 'views',
    functions + '\nreturn currentDossierActionCount(position);');
  const views = { confirmedArchiveCount: position => position.member_count ?? null };
  const freshness = { dirty: new Map(), hasUnclassifiedContent: () => false };
  const position = { root_id: 'a', at: { acts: 2 } };
  const count = (current = position) => getCount(current, () => false, freshness, views);
  assert.equal(count({ ...position, member_count: 19 }), null);
  assert.equal(count({ ...position, below: true, member_count: 19 }), 19);
  assert.equal(count({ ...position, below: true }), null);
  freshness.dirty.set('removal:reply', 5);
  assert.equal(count(), null);
  assert.equal(count({ ...position, below: true, member_count: 19 }), null);
});

function archivedRootPage(count, latest, acts = 1, commit = 1) {
  return { instance_id: 'i', commit_seq: commit, relevant_versions: { topic: 1 }, next_cursor: null,
    items: [{ id: 'root', topic_id: 't', seq: 1, body: 'Original', author_id: 'other',
      stack_position: { root_id: 'root', below: true, member_count: count, at: { acts, messages: latest } } }] };
}

for (const latest of [2, 3]) {
  test('601 a newer snapshot can retire a count before the removal notification, clock ' + latest, async () => {
    const views = new TopicViews({ instanceId: 'i', topicId: 't' });
    const admit = (page, windowReadStart = views.windowKnowledge) => views.messagesPage(page, {
      anchored: true, cursor: 5, windowReadStart,
    });
    const count = () => views.confirmedArchiveCount(views.messages.get('root').stack_position);
    assert.equal(admit(archivedRootPage(3, 3, 1, 10)), true);
    assert.equal(count(), 3);
    let release;
    const stale = archivedRootPage(3, 3, 1, 10);
    const reading = views.readPositions(() => new Promise(resolve => { release = resolve; }));
    const start = views.windowKnowledge;
    assert.equal(admit(archivedRootPage(2, latest, 1, 11), start), true);
    assert.equal(count(), latest === 3 ? 2 : null, 'ordering can retain a position without retaining its count');
    assert.equal(admit(stale, start), true);
    assert.notEqual(count(), 3, 'the delayed older snapshot cannot certify three');
    release({ instance_id: 'i', topic_id: 't', items: [{ message_id: 'root', stack_position: archivedRootPage(3, 3).items[0].stack_position }] });
    await reading;
    assert.notEqual(count(), 3, 'the delayed positions answer cannot certify three either');
    assert.equal(admit(archivedRootPage(2, latest, 2, 12)), true);
    assert.equal(count(), 2);
  });
}

test('601 a sparse reply page can retire the count on its already loaded root', () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't' });
  const admit = page => views.messagesPage(page, {
    anchored: true, sparse: true, cursor: 5, windowReadStart: views.windowKnowledge,
  });
  assert.equal(admit(archivedRootPage(3, 3, 1, 10)), true);
  const rootCount = () => views.confirmedArchiveCount(views.messages.get('root').stack_position);
  assert.equal(rootCount(), 3);
  const replyPage = archivedRootPage(2, 2, 1, 11);
  Object.assign(replyPage.items[0], { id: 'reply', seq: 2, reply_to: 'root', body: 'Remaining reply' });
  assert.equal(admit(replyPage), true);
  assert.equal(views.messages.get('root').stack_position.at.messages, 3, 'the root keeps its ordering clock');
  assert.equal(rootCount(), null);
  assert.equal(views.confirmedArchiveCount(views.messages.get('reply').stack_position), 2);
});

for (const source of ['message page', 'positions read']) {
  test('601 a delayed ' + source + ' can retire a count after an unrelated page lands', async () => {
    const views = new TopicViews({ instanceId: 'i', topicId: 't' });
    const admit = (page, start = views.windowKnowledge) => views.messagesPage(page, {
      anchored: true, sparse: true, cursor: 5, windowReadStart: start,
    });
    const rootPosition = () => views.messages.get('root').stack_position;
    const rootCount = () => views.confirmedArchiveCount(rootPosition());
    assert.equal(admit(archivedRootPage(3, 3, 1, 10)), true);
    assert.equal(admit(archivedRootPage(2, 2, 1, 9)), true);
    assert.equal(rootCount(), 3, 'a snapshot older than the root proof cannot contradict it');
    const start = views.windowKnowledge;
    let release;
    const reading = source === 'positions read' && views.readPositions(() => new Promise(resolve => { release = resolve; }));
    const unrelated = archivedRootPage(1, 4, 1, 12);
    Object.assign(unrelated.items[0], { id: 'unrelated', seq: 4, stack_position: { ...unrelated.items[0].stack_position, root_id: 'unrelated' } });
    assert.equal(admit(unrelated), true);
    assert.equal(rootCount(), 3);
    const changed = archivedRootPage(2, 2, 1, 11);
    if (reading) {
      release({ instance_id: 'i', topic_id: 't', items: [{ message_id: 'root', stack_position: changed.items[0].stack_position }] });
      await reading;
    } else {
      Object.assign(changed.items[0], { id: 'reply', seq: 2, reply_to: 'root', body: 'Remaining reply' });
      assert.equal(admit(changed, start), true);
      assert.equal(views.confirmedArchiveCount(views.messages.get('reply').stack_position), null);
    }
    assert.equal(rootPosition().at.messages, 3, 'the ordering clock stays put');
    assert.equal(rootCount(), null, 'the count is unknown before an unsend notice or another read');
    assert.equal(admit(archivedRootPage(2, 2, 2, 13)), true);
    assert.equal(rootCount(), 2);
  });
}

test('601 older pages on equal clocks leave the current count available', () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't' });
  const admit = page => views.messagesPage(page, {
    anchored: true, sparse: true, cursor: 5, windowReadStart: views.windowKnowledge,
  });
  const count = id => views.confirmedArchiveCount(views.messages.get(id).stack_position);
  assert.equal(admit(archivedRootPage(2, 3, 1, 10)), true);
  assert.equal(count('root'), 2);
  assert.equal(admit(archivedRootPage(3, 3, 1, 9)), true);
  assert.equal(count('root'), 2, 'the root keeps its proof when an older page wins a display tie');
  const replyPage = archivedRootPage(3, 3, 1, 9);
  Object.assign(replyPage.items[0], { id: 'reply', seq: 3, reply_to: 'root', body: 'Latest reply' });
  assert.equal(admit(replyPage), true);
  assert.equal(count('root'), 2);
  assert.equal(count('reply'), 2, 'the same proof can accompany another member of this dossier');
  views.learnRemoval('off-page', { kind: 'unsent' });
  assert.equal(admit(archivedRootPage(3, 3, 1, 9)), true);
  assert.equal(count('root'), null, 'an older page cannot carry proof retired by an unsend notice');
});

test('601 a page cannot prove an old count by retaining its position after an off-page unsend', () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't' });
  const count = () => views.confirmedArchiveCount(views.messages.get('root').stack_position);
  const admit = (page, windowReadStart = views.windowKnowledge) => views.messagesPage(page, {
    anchored: true, cursor: 5, windowReadStart,
  });
  assert.equal(admit(archivedRootPage(3, 3)), true);
  assert.equal(count(), 3);
  const earlier = views.windowKnowledge;
  views.learnRemoval('off-page', { kind: 'unsent' });
  assert.equal(admit(archivedRootPage(2, 2)), true, 'the fresh page has a lower message clock');
  assert.equal(views.messages.get('root').stack_position.at.messages, 3, 'position ordering retains the prior clock');
  assert.equal(count(), null, 'the retained position does not prove three members');
  assert.equal(admit(archivedRootPage(3, 3), earlier), true);
  assert.equal(count(), null, 'an answer begun before unsend does not restore the count');
  assert.equal(admit(archivedRootPage(2, 2, 2)), true);
  assert.equal(count(), 2, 'a new accepted position can prove the new count');
});

test('1966 an expired changes cursor fences a pending count without dropping the position', () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't' });
  const position = () => views.messages.get('root').stack_position;
  const admit = (count, start) => views.messagesPage(archivedRootPage(count, 3), { anchored: true, cursor: 5, windowReadStart: start });
  const before = views.windowKnowledge;
  admit(3, before);
  assert.equal(views.confirmedArchiveCount(position()), 3);
  views.forgetArchiveCounts();
  assert.equal(views.confirmedArchiveCount(position()), null);
  admit(3, before);
  assert.equal(position().below, true);
  assert.equal(views.confirmedArchiveCount(position()), null);
  admit(2, views.windowKnowledge);
  assert.equal(views.confirmedArchiveCount(position()), 2);
});

test('601 starred history cannot prove a count from a request begun before an off-page unsend', async () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't' });
  views.olderCursor = 10;
  views.starsLoaded = true;
  views.starRoots.add('root');
  let release;
  const loading = views.readStarred(() => new Promise(resolve => { release = resolve; }), () => true);
  views.learnRemoval('off-page', { kind: 'unsent' });
  release(archivedRootPage(3, 3));
  assert.equal(await loading, true);
  const position = views.messages.get('root').stack_position;
  assert.equal(position.member_count, 3, 'history still admits the real response');
  assert.equal(views.confirmedArchiveCount(position), null);
});

test('601 a send receipt can place the message without proving the archived count', () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't', reader: 'owner' });
  assert.equal(views.messagesPage(archivedRootPage(3, 3), { initial: true, windowReadStart: 0 }), true);
  const receiptPage = { ...archivedRootPage(4, 4), commit_seq: 4, membership_revision: 0, previous: { id: 'root', seq: 1 } };
  Object.assign(receiptPage.items[0], { id: 'sent', seq: 4, reply_to: 'root', author_id: 'owner', body: 'My reply' });
  views.learnRemoval('off-page', { kind: 'unsent' });
  assert.equal(views.placeSentMessage(receiptPage, { message_id: 'sent', seq: 4 }), true);
  assert.equal(views.confirmedArchiveCount(views.messages.get('sent').stack_position), null);
});

test('601 a split learned with no resident cards fences a delayed archived page', async () => {
  const views = new TopicViews({ instanceId: 'i', topicId: 't' });
  const earlier = views.windowKnowledge;
  assert.equal(await views.readActs(8, () => assert.fail('an empty view needs no acts read'), () => true), true);
  const admit = (page, windowReadStart = views.windowKnowledge) =>
    views.messagesPage(page, { anchored: true, cursor: 10, windowReadStart });
  assert.equal(admit(archivedRootPage(2, 2, 7), earlier), true);
  const count = () => views.confirmedArchiveCount(views.messages.get('root').stack_position);
  assert.equal(count(), null);
  assert.equal(admit(archivedRootPage(1, 1, 8)), true);
  assert.equal(count(), 1);
});

test('328 rail Undo of Bring back uses its receipt revision and says Archived', async () => {
  const commands = [], notices = [];
  const item = { id: 'root', topic_id: 'topic', acts: { aside: 2, aside_revision: 1 } };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }), viewer: 'reader', clock: () => 1,
    list: {}, messages: () => new Map([[item.id, item]]), pending: new Map(), made: new Map(), makes: 0,
    undos: [], chain: Promise.resolve(), settled() {}, arrange() {}, say() {}, focusOn() {}, reread() {},
    archiveShelf: () => null, dossierName: () => 'Weather log', refreshPositions: async () => {},
    rootOf: () => ({ item, position: { through: 2, order_key: 5, at: { messages: 2 } } }),
    commandOf(envelope) {
      commands.push(envelope);
      return { status: 'committed', result: { changed: true, through: envelope.args.through,
        aside_revision: 1 + commands.length } };
    },
  });
  Object.defineProperty(feed, 'state', { value: { peeked: new Set(), landingPeeks: new Set(), here: new Map() } });
  feed.setAside(item, false, { focus: false });
  await feed.chain;
  assert.equal(feed.undoRailDossier(words => notices.push(words)), true);
  await feed.chain;
  assert.equal(commands[1].expected.aside_revision, 2);
  assert.deepEqual(commands[1].args, { through: 2, key: 5 });
  assert.deepEqual(notices, ['Archived “Weather log”']);
});

test('328 rail Undo of leaving Trash says that it went back to Trash', async () => {
  const commands = [], notices = [];
  const item = { id: 'root', topic_id: 'topic', acts: { trashed: true, trash_revision: 1 } };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }), viewer: 'reader', clock: () => 1,
    messages: () => new Map([[item.id, item]]), pending: new Map(), made: new Map(), makes: 0, doubts: new Map(),
    standIns: new Map(), undos: [], chain: Promise.resolve(), settled() {}, arrange() {}, say() {},
    dossierName: () => 'Weather log', press: { after: (_key, act) => act() },
    commandOf(envelope) {
      commands.push(envelope);
      return { status: 'committed', result: { changed: true, trashed: envelope.args.trashed,
        trash_revision: 1 + commands.length } };
    },
  });
  assert.equal(feed.setTrash(item, false), true);
  await feed.chain;
  assert.equal(feed.undoRailDossier(words => notices.push(words)), true);
  await feed.chain;
  assert.equal(commands[1].expected.trash_revision, 2);
  assert.equal(commands[1].args.trashed, true);
  assert.deepEqual(notices, ['Moved “Weather log” to Trash']);
});

test('a confirmed kept return registers Undo before a positions read can fail', async () => {
  const atRead = Promise.withResolvers(), positions = Promise.withResolvers(), commands = [], notices = [];
  let aside = 17, revision = 2, rereads = 0;
  const before = { id: 'kept', topic_id: 'topic', acts: { aside, aside_revision: revision },
    stack_position: { through: aside, order_key: 1.5, aside_revision: revision } };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }), viewer: 'reader',
    clock: () => 1, messages: () => new Map([[before.id, before]]), pending: new Map(), made: new Map(), makes: 0,
    undos: [], chain: Promise.resolve(), settled() {}, arrange() {}, say() {},
    commandOf(envelope) {
      assert.equal(envelope.expected.aside_revision, revision);
      commands.push(envelope);
      aside = envelope.args.through;
      return { status: 'committed', result: { changed: true, through: aside, aside_revision: ++revision } };
    },
    refreshPositions() {
      if (commands.length !== 1) return Promise.resolve();
      atRead.resolve();
      return positions.promise;
    },
    status(error) { notices.push(error); },
    reread() { rereads++; },
  });

  const returning = feed.bringBackKeptDossier(before).catch(error => error);
  await atRead.promise;
  assert.equal(aside, null);
  const undoCount = feed.undos.length;
  const readError = Error('Connection failed during the positions read');
  positions.reject(readError);

  const result = await returning;
  assert.equal(undoCount, 1);
  assert.equal(typeof result.undo, 'function');
  assert.deepEqual(notices, [readError]);
  assert.equal(rereads, 1);
  result.undo();
  await feed.chain;
  assert.equal(aside, 17);
  assert.deepEqual(commands[1].args, { through: 17, key: 1.5 });
  assert.equal(feed.undos.length, 0);
});


test('714 an archive with no drawn replica can still slide away', () => {
  const item = { id: 'dossier', seq: 1 };
  const flight = { rect: {}, ghost: {} };
  const fallback = [];
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'instance', authority: () => ({ authority_id: 'authority' }),
    list: {}, messages: () => new Map([[item.id, item]]),
    shelf: { putAway() {}, land() {}, fly: () => false, departing: () => flight },
    archiveShelf() { return this.shelf; },
    arrange() {}, say() {}, act() {},
    rootOf: () => ({ item, position: { through: null, aside_revision: 1, at: { messages: 1 } } }),
  });
  Object.defineProperty(feed, 'state', { value: { starred: new Set(), peeked: new Set(), landingPeeks: new Set(), here: new Map() } });
  const phoneSwipe = { release(captured) {
    assert.equal(captured, flight);
    return { duration: 0, start: (_finished, landed) => { fallback.push(landed); return () => {}; } };
  } };
  assert.equal(feed.setAside({ id: item.id }, true, { undoable: false, focus: false, phoneSwipe }), true);
  assert.deepEqual(fallback, [false]);
});

test('714 a kept destination must fit inside the rail and its own scroll list', () => {
  const drawn = (top, height) => ({
    isConnected: true, clientLeft: 0, clientTop: 0, clientWidth: 200, clientHeight: height,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 1000, right: 1200, top, bottom: top + height, width: 200, height }),
  });
  const rail = drawn(0, 860), list = drawn(80, 210);
  const shelf = Object.assign(Object.create(ArchiveShelf.prototype), {
    doc: { defaultView: { innerWidth: 1280, innerHeight: 900 } },
    root: { parentElement: rail }, beside: () => true,
  });
  for (const top of [90, 280]) {
    const row = { ...drawn(top, 38), closest: () => list };
    assert.equal(shelf.visibleReplica(row)?.top ?? null, top === 90 ? 90 : null);
  }
});
