import { withReaderArchive } from './fixtures/reader_archive.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startAnswerFeedback, finishAnswerFeedback } from '../web/answer-feedback.mjs';
import { OutlineRail, Opened } from '../web/outline-rail.mjs';
import { TopicPages, TopicRail, landsOnUnread, paintUnread } from '../web/topic-navigation.mjs';
import { RailRenameClick } from '../web/rail-rename.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

// Real outcome creation, paint, disclosure and Topic rows. Only the DOM,
// transport and unrelated pencil/dossier/dimming ports are modeled. No native
// gesture, layout, timing or server read-state claim follows from this fixture.
function fixture(t, { phone = false, expanded = true, items = null } = {}) {
  const previous = globalThis.document, doc = miniDocument(), make = doc.createElement;
  doc.createElement = tag => {
    const node = make(tag); node.ownerDocument = doc;
    node.hasAttribute = name => node.getAttribute(name) !== null;
    node.contains = other => node === other || [...node.descendants()].includes(other);
    let words = '';
    Object.defineProperties(node, {
      parentElement: { get: () => node.parent },
      firstChild: { get: () => node.children[0] ?? null },
      lastChild: { get: () => node.children.at(-1) ?? null },
      textContent: { get: () => words, set: value => { words = String(value); node.replaceChildren(); } },
    });
    return node;
  };
  doc.body = doc.createElement('body'); doc.body.root = true;
  doc.defaultView = { matchMedia: () => ({ matches: phone }) };
  doc.getElementById = id => doc.body.querySelector('#' + id);
  withReaderArchive(doc);
  doc.addEventListener = () => {};
  globalThis.document = doc; t.after(() => { globalThis.document = previous; });
  const node = (tag = 'div') => doc.createElement(tag), host = node('aside'); doc.body.append(host);
  const header = id => { const el = node('button'); el.id = id; doc.body.append(el); return el; };
  const outcomesHeader = header('rail-open'), buildHeader = header('things-open');
  // The outline borrows both drawings from the page's New message control.
  const newMessage = header('new-message');
  for (const drawing of ['pencilGlyph', 'folderPlusGlyph']) {
    const svg = node('svg'); svg.cloneNode = () => node('svg');
    svg.dataset[drawing] = '';
    newMessage.append(svg);
  }
  const navigated = [], reads = [], data = items ?? [
    { id: 'w1', title: 'Outcome one', unread: 9, addressed: 3, build: { unread: 4, addressed: 2 }, light: null },
  ];
  const rail = Object.assign(Object.create(OutlineRail.prototype), {
    host, doc, storage: null, run: 1, outcomes: new Map(), opened: new Opened(), folderOpened: new Opened(),
    tree: { soon() {} }, filter: null, failed: false,
    pages: { items: data, started: true, next: null }, bootstrap: { instance_id: '1164-fixture', actor: 'reader' }, pageMax: 20,
    handles: { route: { kind: 'topic', id: 'current' }, workspaceId: 'w1' },
    open: (...args) => navigated.push(args),
    // Topic transport is inert by default. Individual cases supply a pending
    // read; badge paint itself must never invoke a Core read or command.
    loadTopics: outcome => { reads.push(outcome.id); return Promise.resolve(true); },
    topicLine() {}, dossiers: { sync() {} }, notebookStars: { sync() {} }, imageStars: { sync() {} }, dimming: { paintRows() {} },
  });
  rail.build(); host.hidden = false;
  for (const item of data) rail.opened.set(item.id, expanded);
  rail.paint();
  return { doc, rail, data, node, reads, navigated, outcomesHeader, buildHeader, outcome: rail.outcomes.get('w1') };
}

const badgeCount = host => host.querySelectorAll('.unread-count').length;
const noOutcomeUnread = outcome => {
  assert.equal(badgeCount(outcome.name), 0, 'expanded outcome has no visual unread badge');
  assert.equal(outcome.unreadMark.querySelector('.sr-only') === null, true, 'expanded outcome has no spoken unread count');
  assert.equal(outcome.title.text, outcome.item.title, 'only the outcome title remains');
};
const foldedCount = (outcome, unread, addressed) => {
  const pips = outcome.unreadMark.querySelectorAll('.rail-pip');
  assert.equal(badgeCount(outcome.name), 0, 'the folded unread count is spoken only');
  assert.equal(pips.length, 1);
  assert.equal(pips[0].dataset.lands, 'unread');
  assert.equal(outcome.unreadMark.querySelector('.sr-only').textContent,
    `, ${unread} unread` + (addressed ? `, ${addressed} sent to you by name` : ''));
};
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test('1164 initially expanded desktop outcome omits Build unread and spoken count', t => {
  const f = fixture(t); noOutcomeUnread(f.outcome);
  assert.equal(f.outcome.disclosure.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(f.reads, []); assert.deepEqual(f.navigated, []);
});

test('1164 initially expanded phone outcome omits Build unread and spoken count', t => {
  const f = fixture(t, { phone: true }); noOutcomeUnread(f.outcome);
  assert.equal(f.buildHeader.querySelector('.unread-count').textContent, '4');
  assert.equal(f.buildHeader.getAttribute('aria-label'), 'Pipeline & pages, 4 new in Build topics');
});

test('1164 disclosure removes an existing folded badge immediately', async t => {
  const f = fixture(t, { expanded: false }); foldedCount(f.outcome, 9, 3);
  f.outcome.disclosure.onclick({ button: 0, preventDefault() {}, stopPropagation() {} });
  try {
    noOutcomeUnread(f.outcome); assert.equal(f.outcome.topics.hidden, false);
    assert.deepEqual(f.reads, ['w1']);
  } finally { await settle(); }
  noOutcomeUnread(f.outcome);
  assert.deepEqual(f.navigated, []);
});

test('1164 pending Topic load and its completion cannot restore the expanded badge', async t => {
  const f = fixture(t, { expanded: false }); let release;
  f.rail.loadTopics = () => new Promise(resolve => { release = resolve; });
  f.rail.setOpen(f.outcome, true);
  try {
    noOutcomeUnread(f.outcome);
    f.data[0] = { ...f.data[0], unread: 15, addressed: 5, build: { unread: 7, addressed: 2 } };
  } finally { release(true); await settle(); }
  noOutcomeUnread(f.outcome);
  assert.equal(f.rail.newCount.textContent, '15');
});

test('1164 live count refresh keeps an expanded outcome silent while totals update', t => {
  const f = fixture(t), source = structuredClone(f.data[0]);
  f.data[0] = { ...source, unread: 18, addressed: 6, build: { unread: 11, addressed: 4 } };
  const refreshed = structuredClone(f.data[0]); f.rail.paint(); noOutcomeUnread(f.outcome);
  assert.equal(f.rail.newCount.textContent, '18');
  assert.equal(f.outcomesHeader.querySelector('.unread-count').textContent, '18');
  assert.equal(f.buildHeader.querySelector('.unread-count').textContent, '11');
  assert.deepEqual(f.data[0], refreshed, 'painting does not alter Core-supplied counts');
  assert.deepEqual(f.reads, []); assert.deepEqual(f.navigated, []);
});

test('1164 folding restores latest outcome total and addressed words rather than Build subtotal', t => {
  const f = fixture(t);
  f.data[0] = { ...f.data[0], unread: 17, addressed: 5, build: { unread: 2, addressed: 1 } };
  f.rail.paint(); f.rail.setOpen(f.outcome, false); foldedCount(f.outcome, 17, 5);
  assert.equal(f.outcome.disclosure.getAttribute('aria-expanded'), 'false');
  assert.equal(f.outcome.topics.hidden, true); assert.deepEqual(f.reads, []);
});

test('1164 repeated paint and disclosure cycles leave no stale or duplicated unread nodes', async t => {
  const f = fixture(t);
  for (let n = 0; n < 3; n++) {
    f.rail.paint(); noOutcomeUnread(f.outcome);
    f.rail.setOpen(f.outcome, false); f.rail.paint(); foldedCount(f.outcome, 9, 3);
    f.rail.setOpen(f.outcome, true); await settle(); f.rail.paint(); noOutcomeUnread(f.outcome);
  }
  assert.equal(f.rail.outcomes.get('w1') === f.outcome, true, 'same retained outcome owner');
});

test('1164 open all and fold all apply the same badge rule to each outcome', async t => {
  const f = fixture(t, { expanded: false, items: [
    { id: 'w1', title: 'One', unread: 9, addressed: 3, build: { unread: 4 } },
    { id: 'w2', title: 'Two', unread: 6, addressed: 0, build: { unread: 2 } },
  ] });
  f.rail.setAll(true); await settle();
  for (const outcome of f.rail.outcomes.values()) noOutcomeUnread(outcome);
  f.rail.setAll(false);
  foldedCount(f.outcome, 9, 3); foldedCount(f.rail.outcomes.get('w2'), 6, 0);
  assert.equal(f.rail.newCount.textContent, '15');
});

test('1164 New filter retains an outcome whose only unread is in Build topics', t => {
  const f = fixture(t, { expanded: false, items: [
    { id: 'w1', title: 'Build only', unread: 4, addressed: 2, build: { unread: 4, addressed: 2 } },
    { id: 'w2', title: 'Quiet', unread: 0, addressed: 0, build: { unread: 0 } },
  ] });
  f.rail.filter = 'new'; f.rail.paint(); noOutcomeUnread(f.outcome);
  assert.equal(f.outcome.li.hidden, false); assert.equal(f.outcome.li.getAttribute('data-fresh'), '');
  assert.equal(f.rail.outcomes.get('w2').li.hidden, true);
  assert.equal(f.rail.onlyNew.getAttribute('aria-pressed'), 'true');
  assert.equal(f.rail.onlyNew.disabled, false); assert.equal(f.rail.newCount.textContent, '4');
  assert.equal(f.buildHeader.querySelector('.unread-count').textContent, '4');
});

test('1164 child Topic Conversation and dossier unread nodes survive outcome repaint and folding', async t => {
  const f = fixture(t), topic = { id: 't-child', workspace_id: 'w1', title: 'Child Topic', list_position: 2, unread: 3, addressed: 1 };
  const conversation = { id: 't-conversation', workspace_id: 'w1', title: 'Conversation', kind: 'conversation', list_position: 1, unread: 2, addressed: 0 };
  const owner = f.rail.ownRail(f.outcome);
  owner.pages.accept({ instance_id: '1164-fixture', items: [topic], conversation_topic: conversation, next_cursor: null }); owner.paint();
  const child = owner.links.get(topic.id), { balloon: chat, waitingBadge: chatBadge } = f.outcome;
  assert.equal(owner.links.has(conversation.id), false, 'Conversation is outside the topic list');
  assert.equal(chat.getAttribute('aria-label'), `${f.outcome.item.title}, its page`);
  assert.equal(owner.unreadDestination().topic.id, topic.id, 'the first unread topic precedes the footer');
  const dossier = f.node('a'); dossier.className = 'dossier-row'; dossier.textContent = 'Kept dossier';
  paintUnread(dossier, { unread: 5, addressed: 1 }); f.outcome.topics.append(dossier);
  const childBadge = child.querySelector('.rail-pip'), dossierBadge = dossier.querySelector('.unread-count');
  const facts = JSON.stringify(owner.pages.items);
  f.rail.paint(); noOutcomeUnread(f.outcome); f.rail.setOpen(f.outcome, false); f.rail.setOpen(f.outcome, true); await settle();
  noOutcomeUnread(f.outcome);
  assert.equal(owner instanceof TopicRail, true); assert.equal(owner.pages instanceof TopicPages, true);
  assert.equal(f.outcome.rail === owner, true); assert.equal(owner.links.get(topic.id) === child, true);
  assert.equal(child.querySelector('.rail-pip') === childBadge, true); assert.equal(childBadge.dataset.lands, 'unread');
  assert.equal(chat.contains(chatBadge), true); assert.equal(chatBadge.hidden, true);
  assert.equal(dossier.querySelector('.unread-count') === dossierBadge, true); assert.equal(dossierBadge.textContent, '5');
  assert.equal(JSON.stringify(owner.pages.items), facts, 'outcome paint never consumes child unread facts');
  owner.pages.accept({ instance_id: '1164-fixture', items: [{ ...topic, unread: 0 }],
    conversation_topic: conversation, next_cursor: null });
  owner.paint();
  assert.equal(owner.unreadDestination().topic.id, conversation.id, 'the Conversation remains an unread destination');
  assert.equal(f.outcome.conversationStars.dataset.starTopicId, conversation.id);
  f.rail.filter = 'new';
  owner.pages.accept({ instance_id: '1164-fixture', items: [topic],
    conversation_topic: { ...conversation, unread: 0 }, next_cursor: null });
  owner.paint();
  assert.equal(f.outcome.conversationStars.dataset.starTopicId, undefined);
  assert.equal(chat.hidden, false, 'Only New still keeps the outcome page link in reach');
});

test('1164 disclosure preserves focused outcome name navigation and its pencil', async t => {
  const f = fixture(t, { expanded: false }), name = f.outcome.name, pencil = f.outcome.newTopic, href = name.href;
  name.focus(); f.rail.setOpen(f.outcome, true); await settle(); noOutcomeUnread(f.outcome);
  assert.equal(f.doc.activeElement === name, true); assert.equal(f.outcome.name === name, true);
  assert.equal(f.outcome.newTopic === pencil, true); assert.equal(name.href, href);
  assert.equal(f.outcome.name.getAttribute('aria-controls'), f.outcome.topics.id);
  assert.deepEqual(f.navigated, []);
});

test('1164 outcome standing waiting light and aggregate questions survive badge removal', async t => {
  const f = fixture(t, { phone: true, expanded: false, items: [
    { id: 'w1', title: 'Waiting outcome', unread: 8, addressed: 3, build: { unread: 4 },
      light: { light: 'waiting', short: { kind: 'asks', count: 2 } }, cover_waiting: 1 },
  ] });
  const words = f.outcome.standing.text; f.rail.setOpen(f.outcome, true); await settle(); noOutcomeUnread(f.outcome);
  assert.equal(f.outcome.standing.text, words); assert.equal(f.outcome.standing.dataset.light, 'waiting');
  assert.equal(f.outcome.waiting.hidden, false); assert.equal(f.outcome.li.getAttribute('data-waiting'), '');
  assert.equal(f.rail.waitingCount.textContent, '3'); assert.equal(f.rail.onlyWaiting.disabled, false);
  assert.equal(f.outcome.waitingBadge.textContent, '3 Asks');
  assert.equal(f.outcome.waitingBadge.getAttribute('title'), '3 Asks waiting on you');
  assert.equal(f.outcome.balloon.getAttribute('aria-label'), 'Waiting outcome, its page, 3 Asks waiting on you');
  assert.equal(f.outcomesHeader.getAttribute('aria-label'), 'Outcomes, 8 new, 3 waiting on you');
});

test('1568 the outline repaints the same row for a needs-only change and preserves navigation', t => {
  const f = fixture(t);
  const rail = f.rail.ownRail(f.outcome);
  const row = { id: 'camp', workspace_id: 'w1', title: 'Camp', state: 'waiting',
    waiting_on: ['reader'], unread: 1, addressed: 1, wait_counts: { questions: 1, to_accept: 0 } };
  const link = rail.row({ ...row, needs_you: 1 });
  assert.equal(link.querySelector('.rail-need').textContent, 'Ask', 'an unread Ask counts once');
  assert.equal(link.querySelector('.topic-state'), null);
  assert.equal(link.querySelector('.unread-count'), null);
  assert.equal(link.querySelector('.rail-pip').dataset.lands, 'unread');
  assert.equal(landsOnUnread(link, { detail: 0 }), true, 'Return recognizes the painted unread pip');
  assert.equal(landsOnUnread(link, { detail: 1 }), false, 'a pointer must hit the mark');
  assert.equal(rail.row({ ...row, needs_you: 2 }) === link, true);
  assert.equal(link.querySelector('.rail-need').textContent, 'Ask', 'the named Tell leaves the Ask count alone');
  const moves = [];
  rail.open = (...args) => moves.push(args[3]);
  rail.activateTopic = null;
  rail.selectTopic = null;
  for (const target of [link, link.querySelector('.rail-need')]) link.onclick({ button: 0, target, preventDefault() {} });
  assert.deepEqual(moves, ['unread', 'waiting']);
  const read = { ...row, addressed: 0, unread: 0 };
  rail.row({ ...read, needs_you: 1 });
  assert.equal(landsOnUnread(link, { detail: 0 }), false, 'a read Ask has no unread destination');
  assert.equal(link.querySelector('.rail-pip').dataset.lands, undefined, 'a read Ask stays bright without being new');
  assert.equal(link.querySelector('.rail-need').textContent, 'Ask');
  rail.row({ ...read, needs_you: 0, wait_counts: { questions: 0, to_accept: 0 } });
  assert.equal(link.querySelector('.rail-pip'), null, 'the cleared Ask and unread state remove the pip');
  assert.equal(link.querySelector('.rail-need'), null);
  rail.row(read);
  assert.equal(link.querySelector('.rail-need').textContent, 'Ask', 'an older snapshot falls back to waits');
  rail.row({ ...row, state: 'active', waiting_on: [], wait_counts: { questions: 0, to_accept: 0 }, needs_you: 1 });
  assert.equal(link.querySelector('.rail-need'), null, 'a Tell alone has no yellow badge');
  const named = link.querySelector('.rail-pip');
  assert.equal(named.dataset.lands, 'unread');
  link.onclick({ button: 0, target: named, preventDefault() {} });
  assert.equal(moves.at(-1), 'unread', 'a Tell alone has no question destination');
});

test('1568 double-clicking the unread pip navigates twice while the title can still rename', t => {
  const f = fixture(t), actions = [];
  const rail = f.rail.ownRail(f.outcome);
  f.rail.renameClick = new RailRenameClick(f.doc);
  f.rail.topicRename = { allows: () => true, request: () => actions.push('rename') };
  rail.open = (id, title, message, destination) => actions.push(destination);
  const link = rail.row({ id: 'camp', workspace_id: 'w1', title: 'Camp', state: 'active', unread: 1 });
  rail.host.append(link);
  const twice = selector => {
    const target = link.querySelector(selector);
    assert.ok(target.isConnected);
    for (const detail of [1, 2]) link.onclick({ button: 0, detail, pointerType: 'mouse', target, preventDefault() {} });
    return actions.splice(0);
  };
  for (let cycle = 0; cycle < 2; cycle++) {
    assert.deepEqual(twice('.rail-pip'), ['unread', 'unread'], 'the pip never starts rename');
    assert.deepEqual(twice('.topic-rail-title'), ['unread', 'rename']);
  }
});

test('1568 a read Ask on a folded outcome keeps a pip and a gold count independent of the header', t => {
  const f = fixture(t, { expanded: false, items: [{ id: 'w1', title: 'One', unread: 0, addressed: 0,
    needs_you: 1, wait_counts: { questions: 1, to_accept: 0 }, light: null }] });
  assert.equal(f.outcome.unreadMark.querySelector('.rail-pip').dataset.lands, undefined);
  assert.equal(f.outcome.unreadMark.querySelector('.rail-need').textContent, 'Ask');
  assert.equal(f.outcome.waitingBadge.hidden, true);
  assert.equal(f.outcome.waitingBadge.getAttribute('title'), null);
  assert.equal(f.outcome.unreadMark.querySelector('.rail-need').getAttribute('title'), '1 Ask waiting on you');
  f.data[0] = { ...f.data[0], needs_you: 2, unread: 1, addressed: 1 };
  f.rail.paint();
  foldedCount(f.outcome, 1, 1);
  assert.equal(f.outcome.unreadMark.querySelector('.rail-need').textContent, 'Ask');
  assert.equal(f.outcome.waitingBadge.hidden, true);
  assert.equal(f.outcome.waitingBadge.getAttribute('title'), null);
  assert.equal(f.outcome.unreadMark.querySelector('.rail-need').getAttribute('title'), '1 Ask waiting on you');
  assert.equal(f.rail.newCount.textContent, '1');
  assert.equal(f.rail.waitingCount.textContent, '1');
});

function badgeFixture(t, total, phone = false) {
  const waits = questions => ({ questions, to_accept: 0 });
  const f = fixture(t, { phone, items: [{ id: 'w1', title: 'Trips', unread: 2, addressed: 1, wait_counts: waits(total) }] });
  const { rail, outcome } = f, root = rail.ownRail(outcome);
  const topic = (id, n, extra) => ({ id, title: id, workspace_id: 'w1', list_position: 1, wait_counts: waits(n), ...extra });
  const page = (items, extra) => ({ instance_id: '1164-fixture', items, next_cursor: null, ...extra });
  const check = (n, header = total) => {
    const { waitingBadge, balloon } = outcome;
    const title = n === 1 ? '1 Ask waiting on you' : n + ' Asks waiting on you';
    assert.equal(waitingBadge.hidden, !n);
    assert.equal(waitingBadge.textContent, !n ? '' : n === 1 ? 'Ask' : n + ' Asks');
    assert.equal(waitingBadge.getAttribute('title'), n ? title : null);
    assert.equal(balloon.getAttribute('aria-label'), 'Trips, its page' + (n ? ', ' + title : ''));
    assert.equal(rail.waitingCount.textContent, String(header));
    assert.deepEqual(f.reads, []);
  };
  return { ...f, root, topic, page, check };
}

for (const phone of [false, true]) test('2056 only drawn topic Asks leave the open outcome total on ' + (phone ? 'phone' : 'desktop'), t => {
  const { rail, root, outcome, topic, page, check } = badgeFixture(t, 2, phone);
  const one = topic('a', 1, { unread: 2 }), two = topic('b', 1, { list_position: 0 });
  for (let pass = 0; pass < 2; pass++) {
    root.pages.accept(page([one], { next_cursor: '0:1:a' }));
    root.paint();
    check(1); // A topic on a later page still counts.
    root.pages.accept(page([two]), root.pages.next);
    root.paint();
    assert.equal(outcome.topics.querySelectorAll('.rail-need').length, 2);
    check(0);
    rail.filter = 'new'; rail.paint(); check(1); // The read Ask is filtered out.
    rail.filter = 'waiting'; rail.paint(); check(0);
    rail.filter = null; rail.setOpen(outcome, false);
    assert.equal(outcome.unreadMark.querySelector('.rail-need').textContent, '2 Asks');
    assert.equal(outcome.waitingBadge.hidden, true);
    rail.setOpen(outcome, true, { load: false }); check(0);
    root.pages.accept(page([])); root.paint(); check(2);
  }
});

test('2056 a folded parent hides its nested topic but an open alias still counts it once', t => {
  const { rail, root, outcome, topic, page, check } = badgeFixture(t, 4);
  const { folders } = outcome;
  rail.refreshFolders = () => {};
  folders.load = folders.createActions = () => {};
  const tree = [{ id: 'parent', parent_id: null }, { id: 'child', parent_id: 'parent' }, { id: 'alias', parent_id: null }]
    .map(folder => ({ ...folder, name: folder.id }));
  root.pages.accept(page([], { folders: tree }));
  root.paint();
  const [parent, child, alias] = [...folders.rows.values()];
  folders.counts = new Map([['parent', { wait_counts: { questions: 2, to_accept: 0 } }]]);
  folders.paint();
  for (const folder of [child, alias]) {
    folder.rail = rail.folderRail(outcome, folder);
    folder.rail.pages.accept(page([topic('a', 2, { home: 'child', aliases: ['alias'] })]));
    folder.rail.paint();
  }
  folders.setOpen(child, true);
  for (let pass = 0; pass < 2; pass++) {
    check(4);
    folders.setOpen(parent, true); check(2);
    folders.setOpen(alias, true); check(2);
    folders.setOpen(parent, false); check(2);
    folders.setOpen(alias, false); check(4);
    assert.equal(parent.marks.querySelector('.rail-need').textContent, '2 Asks');
  }
});

test('2056 hidden groups, withheld rows, direct replies and Conversation leave their Asks on the outcome', t => {
  const { rail, root, outcome, topic, page, check } = badgeFixture(t, 3);
  const done = root.lists.find(list => list.name === 'done');
  done.pages.accept(page([topic('done', 1, { state: 'done', unread: 1 })]));
  const reply = topic('reply', 0, { unread: 1, rail_badges: { asks: 0, replies: 2, oldest_reply_id: 'm', oldest_reply_topic_id: 'reply' } });
  root.pages.accept(page([reply, topic('a', 1)], { conversation_topic: topic('chat', 1, { kind: 'conversation' }) }));
  root.paint();
  const link = root.links.get('a');
  for (let pass = 0; pass < 2; pass++) {
    check(2);
    done.details.open = true; root.paint(); check(1);
    rail.filter = 'new'; rail.paint(); check(3);
    rail.filter = null; rail.paint(); check(1);
    done.details.open = false; root.paint(); check(2);
    outcome.fold.foldNode(link); outcome.fold.afterMeasure(); check(3);
    outcome.fold.unfoldNode(link); outcome.fold.afterMeasure(); check(2);
  }
});

test('2056 answering a visible Ask leaves the unseen one counted until its row loads', t => {
  const { doc, rail, root, outcome, topic, page, check } = badgeFixture(t, 2);
  const current = topic('a', 1, { asks: [{ message_id: 'ask', actor_id: 'reader' }] });
  rail.handles.topic = current;
  rail.handles.askDossier = () => ({ root: 'dossier' });
  root.pages.accept(page([current])); root.paint(); check(1);
  for (let pass = 0; pass < 2; pass++) {
    const record = startAnswerFeedback(doc, 'ask', 'reader', 1, 0);
    rail.paintWaitingCount();
    assert.equal(rail.waitingCount.textContent, '1');
    assert.equal(outcome.waitingBadge.textContent, 'Ask');
    finishAnswerFeedback(record, 'refused');
    rail.paintWaitingCount(); check(1);
  }
});

for (const remaining of [0, 1]) {
  test('2056 failed alias reopen keeps the Conversation Ask when home drops to ' + remaining,
    t => failedAliasReopen(t, remaining, false));
  test('2056 renaming before a failed alias reopen preserves the Conversation Ask when home drops to ' + remaining,
    t => failedAliasReopen(t, remaining, true));
  test('2056 a visit holding the previous topic through a partial refresh preserves the Conversation Ask at ' + remaining,
    async t => {
      const { rail, root, outcome, topic, page, check, tree, row, home, open } = aliasFixture(t, remaining);
      await open(true);
      home(remaining);
      rail.handles.topic = row(remaining);
      root.updateCurrent(rail.handles.topic);
      rail.renameTopicShown(outcome, { topic_id: 'a', title: 'Renamed', version: 2 });
      root.paintActorNames();
      rail.paintWaitingCount();
      check(1, remaining + 1);

      // A partial answer can omit the old selection without settling its
      // absence. Its held home row still outranks the older, visible alias.
      const next = topic('b', 0, { home: null, aliases: [], list_position: 2 });
      const tail = topic('c', 0, { home: null, aliases: [], list_position: 0 });
      rail.startTopicVisit(outcome, next.id);
      assert.equal(root.visitPrevious?.title, 'Renamed');
      root.updateCurrent(next);
      root.read = async () => page([next, tail], { folders: tree, next_cursor: '0:0:c',
        conversation_topic: topic('chat', 1, { kind: 'conversation' }) });
      for (let pass = 0; pass < 2; pass++) {
        assert.equal(await root.load(false, true), true);
        assert.equal(root.pages.loaded.has('a'), false);
        assert.equal(outcome.topics.querySelectorAll('a[data-topic-id]').filter(link => link.dataset.topicId === 'a').length, 2);
        check(1, remaining + 1);
      }
      outcome.fold.invalidate = () => {}; // No layout scheduler in the fixture.
      rail.finishTopicVisit();
      assert.equal(root.visitPrevious, null);
    });
}

function aliasFixture(t, remaining) {
  const fixture = badgeFixture(t, remaining + 2);
  const { rail, root, outcome, topic, page, data } = fixture;
  const { folders } = outcome;
  rail.refreshFolders = () => {};
  folders.createActions = () => {};
  const tree = [{ id: 'alias', name: 'Also', parent_id: null }];
  const row = n => topic('a', n, { version: 1, home: null, aliases: ['alias'] });
  const home = n => {
    root.pages.accept(page([row(n)], { folders: tree, conversation_topic: topic('chat', 1, { kind: 'conversation' }) }));
    root.paint();
    data[0] = { ...data[0], wait_counts: { questions: n + 1, to_accept: 0 } };
    rail.paint();
  };
  home(remaining + 1);
  const alias = folders.rows.get('alias');
  alias.rail = rail.folderRail(outcome, alias);
  let fail = false;
  alias.rail.read = async () => {
    if (fail) throw Error('Failed reopen.');
    return page([{ ...row(remaining + 1), unread: 1 }]);
  };
  const open = async success => {
    fail = !success;
    folders.setOpen(alias, true);
    assert.equal(await alias.rail.loading, success);
    assert.equal(alias.rail.retry.hidden, success);
  };
  return { ...fixture, tree, row, home, alias, open };
}

async function failedAliasReopen(t, remaining, rename) {
  const { rail, root, outcome, topic, check, row, home, alias, open } = aliasFixture(t, remaining);
  const { folders } = outcome;
  for (let pass = 0; pass < 2; pass++) {
    await open(true);
    check(1);
    folders.setOpen(alias, false);
    home(remaining);
    check(1, remaining + 1);
    // With no list watermark the earlier alias in the DOM must still lose
    // to a newer home count, even when a rename replaces both loaded rows.
    if (rename) {
      for (const list of [root, alias.rail]) list.updateCurrent(row(remaining));
      rail.renameTopicShown(outcome, { topic_id: 'a', title: 'Renamed', version: 2 });
      for (const list of [root, alias.rail]) {
        assert.equal(list.pages.loaded.get('a').title, 'Renamed');
        list.updateCurrent(topic('b', 0, { home: null, aliases: [] }));
      }
    }
    await open(false);
    const copies = outcome.topics.querySelectorAll('a[data-topic-id]').filter(link => link.dataset.topicId === 'a');
    assert.equal(copies[0] === alias.rail.links.get('a') && copies[1] === root.links.get('a'), true);
    assert.equal(alias.rail.links.get('a').querySelector('.rail-need').textContent, remaining ? '2 Asks' : 'Ask');
    check(1, remaining + 1);
    alias.rail.paint(); // A repaint of retained data is not a fresh read.
    rail.filter = 'new'; rail.paint(); check(1, remaining + 1);
    rail.filter = null;
    folders.setOpen(alias, false);
    home(remaining + 1);
  }
}

test('2056 a fresh alias can raise or lower the count despite a later paint of older home data', t => {
  const { rail, root, outcome, topic, page, check } = badgeFixture(t, 3);
  const { folders } = outcome;
  rail.refreshFolders = () => {};
  folders.load = folders.createActions = () => {};
  const tree = [{ id: 'alias', name: 'Also', parent_id: null }];
  const copy = (n, version) => page([topic('a', n, { home: null, aliases: ['alias'] })], { folders: tree, commit_seq: version });
  root.pages.accept(copy(0, 2)); root.paint();
  const alias = folders.rows.get('alias');
  alias.rail = rail.folderRail(outcome, alias);
  folders.setOpen(alias, true);
  for (const version of [3, 6]) {
    alias.rail.pages.accept(copy(2, version)); alias.rail.paint(); check(1);
    root.pages.accept(copy(0, version - 1)); root.paint(); check(1);
    alias.rail.pages.accept(copy(1, version + 1)); alias.rail.paint(); check(2);
    root.pages.accept(copy(2, version)); root.paint(); check(2);
    root.pages.accept(copy(0, version + 2)); root.paint(); check(3);
  }
});

function summaryFixture(t, phone = false) {
  const f = badgeFixture(t, 4, phone);
  const { rail, outcome, root, page, doc } = f, { folders } = outcome;
  const tree = ['pack', 'lunch', 'alias', 'route'].map(id => ({ id, name: id, parent_id: id === 'lunch' ? 'pack' : null }));
  const counts = (questions, unread = 0) => ({ unread, addressed: 0, wait_counts: { questions, to_accept: 0 } });
  const answer = {
    instance_id: '1164-fixture', items: [{ id: 'w1', ...counts(4) }],
    folder_counts: { w1: { pack: counts(2, 1), lunch: counts(2, 1), alias: counts(2, 1), route: counts(1) } },
    folder_ask_topics: { w1: {
      food: { asks: 2, folders: ['pack', 'lunch', 'alias'] },
      map: { asks: 1, folders: ['route'] }, unseen: { asks: 1, folders: [] },
    } },
  };
  folders.load = async () => true;
  folders.createActions = rail.restoreSnapshotScroll = () => {};
  rail.pages.loaded = new Map([['w1', outcome.item]]);
  doc.defaultView.requestAnimationFrame = fn => fn();
  const pending = [];
  rail.handles.bootstrap = rail.bootstrap;
  rail.handles.view = (name, args) => {
    assert.equal(name, 'workspace_counts');
    assert.deepEqual(args, { workspace_ids: ['w1'], folder_counts: true });
    return new Promise(resolve => pending.push(resolve));
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const deliver = async (result = answer) => {
    await tick();
    assert.equal(pending.length, 1);
    pending.shift()(result);
    await tick();
  };
  root.pages.accept(page([], { folders: tree }));
  root.paint();
  return { ...f, folders, tree, answer, deliver, tick, pending };
}

for (const phone of [false, true]) test('2070 a delayed folder summary repaints once per topic on ' + (phone ? 'phone' : 'desktop'), async t => {
  const { folders, rail, topic, outcome, page, check, deliver } = summaryFixture(t, phone);
  check(4);
  await deliver();
  const [pack, lunch, alias] = [...folders.rows.values()];
  assert.equal(pack.marks.querySelector('.rail-need').textContent, '2 Asks');
  check(1); // Pack, its hidden child and Alias all include the same two.
  for (let pass = 0; pass < 2; ++pass) {
    rail.filter = 'new'; rail.paint(); check(2); // Route has only a read Ask.
    rail.filter = null; rail.paint(); check(1);
    folders.setOpen(pack, true); check(1);
    folders.setOpen(alias, true);
    alias.rail ??= rail.folderRail(outcome, alias);
    alias.rail.pages.accept(page([topic('food', 2, { home: 'lunch', aliases: ['alias'] })]));
    alias.rail.paint(); check(1); // Visible alias and closed home.
    folders.setOpen(pack, false); check(1);
    folders.setOpen(alias, false); check(1);
    assert.equal(lunch.body.hidden, true);
  }
});

test('2070 missing, inconsistent and retired folder details cannot spend a hidden Ask', async t => {
  const { check, deliver, tick, pending, answer, rail, outcome, root, page } = summaryFixture(t);
  await tick();
  const old = pending.shift();
  for (const id of ['spare', 'next']) {
    ++rail.run;
    rail.handles = { ...rail.handles, route: { kind: 'topic', id } };
  }
  rail.refreshFolders(outcome);
  await deliver({ ...answer, folder_ask_topics: undefined });
  old(answer); await tick(); check(4);
  rail.refreshFolders(outcome);
  await deliver({ ...answer, folder_ask_topics: { w1: { food: { asks: 4, folders: ['pack'] } } } });
  check(4);
  rail.refreshFolders(outcome);
  await deliver(); check(1);
  root.pages.accept(page([], { folders: [] })); root.paint(); check(4);
});

test('2070 a fresh summary supersedes a retained zero, but a later zero limits that summary', async t => {
  const { folders, rail, outcome, page, topic, deliver, check } = summaryFixture(t);
  const lunch = folders.rows.get('lunch');
  lunch.rail = rail.folderRail(outcome, lunch);
  const refresh = n => {
    lunch.rail.pages.accept(page([topic('food', n, { home: 'lunch', aliases: ['alias'] })]));
    lunch.rail.paint();
  };
  refresh(0);
  await deliver(); check(1);
  refresh(0); check(3);
  rail.refreshFolders(outcome);
  await deliver(); check(1);
});

test('2070 answering a root Ask leaves the unrelated summary deducted, even on refusal', async t => {
  const { rail, root, doc, page, topic, tree, deliver, check } = summaryFixture(t);
  const current = topic('unseen', 1, { asks: [{ message_id: 'question', actor_id: 'reader' }] });
  rail.handles.topic = current;
  rail.handles.askDossier = () => ({ root: 'question' });
  root.pages.accept(page([current], { folders: tree })); root.paint();
  await deliver(); check(0);
  const record = startAnswerFeedback(doc, 'question', 'reader', 1, 0);
  rail.paintWaitingCount(); check(0, 3);
  finishAnswerFeedback(record, 'refused');
  rail.paintWaitingCount(); check(0);
});

test('2070 a stale visible row cannot consume a filtered folder Ask even with no summaries drawn', async t => {
  const { answer, rail, root, tree, topic, page, deliver, check } = summaryFixture(t);
  root.pages.accept(page([topic('old', 1, { unread: 1 })], { folders: tree })); root.paint();
  for (const row of Object.values(answer.folder_counts.w1)) row.unread = 0;
  rail.filter = 'new'; rail.paint();
  await deliver(); check(4);
});

test('2070 an omitted outcome retries after an intervening zero from a retained child', async t => {
  const { folders, rail, outcome, page, topic, answer, check, tick } = summaryFixture(t);
  const other = { id: 'w2', li: {}, folders: { rows: new Map([['extra', {}]]), load: async () => true, paint() {} } };
  rail.opened.set(other.id, true);
  rail.pages.loaded.set(other.id, {});
  rail.refreshFolders(other);
  const requests = [];
  rail.handles.view = async (_, { workspace_ids }) => {
    requests.push(workspace_ids);
    if (requests.length === 1) {
      const row = folders.rows.get('lunch');
      row.rail = rail.folderRail(outcome, row);
      row.rail.pages.accept(page([topic('food', 0, { home: 'lunch', aliases: ['alias'] })]));
      row.rail.paint();
      return { instance_id: answer.instance_id, folder_counts: { w2: {} } };
    }
    return answer;
  };
  await tick();
  assert.deepEqual(requests, [['w1', 'w2'], ['w1']]);
  check(1);
});
