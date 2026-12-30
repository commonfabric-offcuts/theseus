import assert from 'node:assert/strict';
import test from 'node:test';
import { attachmentActions, configureAttachmentMenus } from '../web/attachment-open.mjs';
import { configureCoverRefresh } from '../web/cover-refresh.mjs';
import { placeLink, shareLinksFrom } from '../web/links.mjs';
import * as pinModule from '../web/topic-pins.mjs';
import { notebookMenuItems } from '../web/notebook-page.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const topic_id = 'harbor';
const scope = { kind: 'topic', id: topic_id };
const page = { id: 'plan', kind: 'page', revision: 1, excerpt: 'At the pier', edited_ms: 12345, title: 'Day plan', scope_kind: 'topic', scope_id: topic_id };
const picture = (id = 'plan', attachment_id = 'map') => ({
  id, kind: 'picture', attachment_id, root_id: 'trip', title: attachment_id + '.png',
  attachment: { id: attachment_id, sha256: 'hash' }, source_ref: { kind: 'message', id },
});

async function fixture(t, records = [picture(), page]) {
  const doc = miniDocument(), host = doc.byId('pins');
  host.ownerDocument = doc;
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
  const events = new EventTarget();
  doc.addEventListener = events.addEventListener.bind(events);
  doc.dispatchEvent = events.dispatchEvent.bind(events);
  doc.defaultView = new EventTarget();
  const reads = [], writes = [], opened = [];
  const pins = new pinModule.TopicPins({ host, topicId: topic_id, bootstrap: { instance_id: 'test' },
    current: () => true, run: job => job(), openPage: (...args) => opened.push(args),
    openPicture: (...args) => opened.push(args), openFile: (...args) => opened.push(args),
    openTopic: (...args) => opened.push(args), focusFeed: () => opened.push('feed'),
    read: async (name, args) => {
      reads.push([name, args]);
      if (name === 'memory_current') return { instance_id: 'test', title: page.title, body: 'At the pier\nMeet at nine.',
        source_ref: { kind: 'memory', id: args.item_id, revision: 1 }, owner_scope: scope };
      return { instance_id: 'test', topic_id, pins: records };
    },
    send: async (target, args) => {
      writes.push([target, args]);
      if (!args.pinned) {
        const index = records.findIndex(p => p.id === (target.message_id ?? target.item_id) &&
          p.kind === args.kind && p.attachment_id === target.attachment_id);
        if (index >= 0) records.splice(index, 1);
      }
      return { status: 'committed' };
    } });
  t.after(() => pins.dispose());
  await pins.start();
  return { pins, doc, opened, records, reads, writes, rows: () => [...pins.rows.values()] };
}

test('one summary keeps two pictures on a message, reused media and a page with the same ID distinct', async t => {
  const f = await fixture(t, [picture(), picture('plan', 'dock'), picture('other'), page]);
  assert.equal(f.rows().length, 4);
  const [a, b, c, note] = f.rows();
  for (const row of f.rows()) {
    assert.equal(row.button.getAttribute('aria-expanded'), 'false');
    assert.equal(row.host.getAttribute('data-dimmed'), null);
    await row.button.onclick();
    assert.equal(row.button.getAttribute('aria-expanded'), 'true');
    assert.ok(!row.panel.hidden);
    await row.panel.querySelector('.topic-pin-launch').onclick();
  }
  assert.equal(a.button.getAttribute('aria-label'), 'map.png, Picture');
  assert.equal(note.button.getAttribute('aria-label'), 'Day plan, Page');
  assert.match(note.sheet.text, /Day planAt the pier/);
  assert.match(note.panel.text, /At the pier.*Meet at nine.*2 lines · edited/s);
  assert.equal(new Set(f.rows().map(row => f.pins.foldKey(row.pin))).size, 4);
  assert.deepEqual(f.opened.slice(0, 3).map(([ref]) => [ref.source_ref.id, ref.attachment.id]),
    [['plan', 'map'], ['plan', 'dock'], ['other', 'map']]);
  assert.deepEqual(f.opened[3], [page.id, note.panel.querySelector('.topic-pin-launch')]);
  assert.deepEqual(f.reads, [['topic_pins', { topic_id }], ['memory_current', { item_id: page.id }]]);
  await b.host.querySelector('.topic-pin-remove').onclick();
  assert.deepEqual(f.writes, [[{ topic_id, message_id: 'plan', attachment_id: 'dock' }, { kind: 'picture', pinned: false }]]);
  assert.deepEqual(f.rows(), [a, c, note]);
});

test('a metadata-only page keeps its title without another read until expansion', async t => {
  const f = await fixture(t, [{ ...page, excerpt: '' }]);
  const [note] = f.rows();
  assert.equal(note.sheet.text, page.title);
  assert.deepEqual(f.reads, [['topic_pins', { topic_id }]]);
  const read = f.pins.read;
  const body = '<!-- theseus-card: {"id":"c-' + 'a'.repeat(32) + '","aliases":[],"color":null} -->';
  f.pins.read = async (...args) => ({ ...await read(...args), body });
  await note.button.onclick();
  assert.equal(note.heading.textContent, page.title);
  assert.equal(note.panel.querySelector('.topic-pin-preview').text, '');
  assert.match(note.panel.text, /0 lines/);
  assert.deepEqual(f.reads, [['topic_pins', { topic_id }], ['memory_current', { item_id: page.id }]]);
});

test('the exact attachment and current page scope determine the first menu action', async t => {
  const { pins, writes } = await fixture(t);
  const file = { ...picture(), topic_id };
  assert.deepEqual(pins.pictureItems({ ...file, topic_id: 'other' }), []);
  assert.deepEqual(pins.pictureItems({ ...file, source_ref: { kind: 'memory', id: 'plan' } }), []);
  assert.deepEqual(pins.pageItems(page.id, { ...scope, id: 'other' }), []);
  assert.equal(pins.pageItems(page.id, { kind: 'workspace', id: 'w' }, 'w')[0].label, 'Unpin');
  const [add] = pins.pictureItems({ ...picture('plan', 'dock'), topic_id });
  assert.equal(add.label, 'Pin to top');
  await add.act();
  const [remove] = pins.pictureItems(file);
  assert.equal(remove.label, 'Unpin');
  const menu = () => notebookMenuItems({ writing: { pageState: {} }, ownerScope: () => scope, item: page.id,
    pagePinItems: (...args) => pins.pageItems(...args), drafted: () => false });
  assert.equal(menu()[0].label, 'Unpin');
  await menu()[0].act();
  assert.equal(menu()[0].label, 'Pin to top');
  assert.deepEqual(writes, [
    [{ topic_id, message_id: 'plan', attachment_id: 'dock' }, { kind: 'picture', pinned: true }],
    [{ topic_id, item_id: 'plan' }, { kind: 'page', pinned: false }],
  ]);
  pins.dispose();
  await remove.act();
  assert.equal(writes.length, 2);
});

test('a move drops the thumbnail and opens only a readable destination through the existing picture viewer', async t => {
  const f = await fixture(t);
  const [row] = f.rows();
  // paintThumb remembers the source on each host, which survives a move.
  row.thumb.imageWindowSource = row.headIcon.imageWindowSource = picture();
  f.records[0] = { id: 'plan', kind: 'picture', attachment_id: 'map', moved: true, destination: null };
  await f.pins.refresh();
  assert.equal(f.rows()[0], row);
  assert.equal(row.button.getAttribute('aria-label'), 'Moved');
  assert.ok(row.thumb.hidden);
  assert.equal(row.thumb.imageWindowSource, undefined);
  assert.equal(row.headIcon.imageWindowSource, undefined);
  await row.button.onclick();
  assert.equal(f.opened.length, 0);
  f.records[0] = { ...f.records[0], destination: { id: 'cove', title: 'Cove' } };
  await f.pins.refresh();
  await row.button.onclick();
  const [[ref]] = f.opened;
  assert.deepEqual(ref, { topic_id: 'cove', source_ref: picture().source_ref, attachment: { id: 'map' }, useMessagePictures: true });
  assert.equal(row.button.getAttribute('aria-label'), 'Moved to Cove ›, Picture');
});

test('rename preserves the focused page and losing it moves focus to the surviving neighbor', async t => {
  const f = await fixture(t);
  const [photo, note] = f.rows();
  note.button.focus();
  f.records[1] = { ...page, title: 'Sunday plan' };
  const refresh = f.pins.refresh.bind(f.pins);
  f.pins.changed({ resource_kind: 'memory', resource_id: page.id });
  assert.ok(f.pins.timer, 'the rename schedules a bounded read');
  clearTimeout(f.pins.timer);
  await refresh();
  assert.equal(note.button.getAttribute('aria-label'), 'Sunday plan, Page');
  assert.equal(f.doc.activeElement, note.button);
  f.records.pop();
  await refresh();
  assert.equal(f.doc.activeElement, photo.button);
  await f.pins.unpin(photo);
  assert.deepEqual(f.opened, ['feed']);
});

async function expectRefresh(pins, notify) {
  const refresh = pins.refresh.bind(pins);
  const painted = new Promise(resolve => { pins.refresh = () => resolve(refresh()); });
  notify();
  assert.ok(pins.timer, 'expected a scheduled summary read');
  assert.ok(await painted);
  pins.refresh = refresh;
}

test('returning from a separate picture tab picks up private unpin and pin, including an empty list', async t => {
  const { doc, pins, records, rows, reads } = await fixture(t, [picture()]);
  const file = { ...picture(), topic_id };
  for (const pinned of [false, true]) {
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.ok(!pins.timer);
    if (pinned) records.push(picture());
    else records.pop();
    await expectRefresh(pins, () => {
      doc.visibilityState = 'visible';
      doc.dispatchEvent(new Event('visibilitychange'));
      assert.ok(pins.timer, 'visibility alone schedules a read');
      doc.defaultView.dispatchEvent(new Event('focus'));
    });
    assert.equal(rows().length, Number(pinned));
    assert.equal(pins.pictureItems(file)[0].label, pinned ? 'Unpin' : 'Pin to top');
  }
  assert.deepEqual(reads, Array(3).fill(['topic_pins', { topic_id }]));
  pins.dispose();
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.ok(!pins.timer);
});

test('a second dossier move follows the pinned picture destination and ignores unrelated moves', async t => {
  const { pins, records, rows, reads, opened } = await fixture(t, [picture()]);
  const move = id => pins.changed({ resource_kind: 'dossier_move', resource_id: id });
  const moved = id => ({ id: 'plan', attachment_id: 'map', kind: 'picture', moved: true,
    destination: { id, title: id } });
  records[0] = moved('Inlet');
  await expectRefresh(pins, () => move(topic_id));
  const [row] = rows();
  assert.equal(row.title.textContent, 'Moved to Inlet ›');
  move('Elsewhere');
  assert.ok(!pins.timer);
  records[0] = moved('Cove');
  await expectRefresh(pins, () => { move('Inlet'); move('Cove'); });
  assert.equal(row.title.textContent, 'Moved to Cove ›');
  await row.button.onclick();
  assert.deepEqual(opened[0][0], { topic_id: 'Cove', source_ref: picture().source_ref,
    attachment: { id: 'map' }, useMessagePictures: true });
  move('Inlet');
  assert.ok(!pins.timer);
  assert.deepEqual(reads, Array(3).fill(['topic_pins', { topic_id }]));
});

test('undo restores the only outcome page pin live, while unpin and a move back stop watching', async t => {
  const outcome = { ...page, scope_kind: 'workspace', scope_id: 'w' };
  const { doc, pins, records, rows } = await fixture(t, [outcome]);
  doc.visibilityState = 'visible';
  const signal = id => pins.changed({ resource_kind: 'pin_workspace', resource_id: id });
  signal('other');
  assert.ok(!pins.timer);
  const change = () => expectRefresh(pins, () => signal(topic_id));
  records.pop();
  await change();
  assert.equal(rows().length, 0);
  records.push(outcome);
  await change();
  assert.equal(rows()[0].pin.title, page.title);
  // Even if a late cursor key arrives while hidden, the visible return
  // rechecks the saved tile without waiting for another commit or focus.
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  records[0] = { ...outcome, title: 'Night route', revision: 2 };
  signal(topic_id);
  assert.ok(!pins.timer);
  await expectRefresh(pins, () => {
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(rows()[0].pin.title, 'Night route');
  records[0] = page;
  await change();
  pins.workspaceChanged();
  assert.ok(!pins.timer, 'a topic page uses the topic cursor');
  records[0] = outcome;
  await pins.refresh();
  await pins.unpin(rows()[0]);
  pins.workspaceChanged();
  assert.equal(rows().length, 0);
  assert.ok(!pins.timer, 'an explicit unpin stops the last watch');
});

test('a standalone picture menu rechecks the verified topic and never sends after the viewer has moved on', async () => {
  const { attachment, source_ref } = picture(), media = { attachment, source: { topic_id, source_ref } };
  let active = true;
  const sent = [], handles = { view: async (name, args) => {
    assert.equal(name, 'topic_pins');
    assert.deepEqual(args, { topic_id });
    return { topic_id, pins: [picture('other'), picture('plan', 'dock')] };
  }, send: async (...args) => { sent.push(args); return { status: 'committed' }; } };
  const item = await pinModule.picturePagePin(media, handles, () => active);
  assert.equal(item.label, 'Pin to top');
  await item.act();
  active = false;
  await item.act();
  assert.equal(await pinModule.picturePagePin(media, handles, () => active), null);
  assert.deepEqual(sent, [[{ topic_id, message_id: 'plan', attachment_id: 'map' }, { kind: 'picture', pinned: true }]]);
});

test('an arrival keeps the page control and picture in place, a removed page invalidates its open menu and read', async t => {
  const { pins, rows, reads, records, doc } = await fixture(t);
  const [photo, note] = rows();
  await photo.button.onclick();
  await note.button.onclick();
  const viewer = photo.panel.querySelector('.topic-pin-picture');
  const link = note.panel.querySelector('.topic-pin-page-foot').querySelector('button');
  link.focus();
  pins.changed({ resource_kind: 'topic', resource_id: topic_id });
  await pins.refresh();
  assert.equal(note.panel.querySelector('.topic-pin-page-foot').querySelector('button'), link);
  assert.equal(doc.activeElement, link);
  assert.equal(photo.panel.querySelector('.topic-pin-picture'), viewer);
  assert.equal(reads.filter(([name]) => name === 'memory_current').length, 1);
  let stale;
  pins.openMenu = options => {
    stale = options;
    return { root: { isConnected: true }, close() { stale.closed = true; } };
  };
  pins.menu(note, note.button, { x: 2, y: 3 });
  assert.equal(stale.requirePress, true);
  assert.equal(stale.heading, page.title);
  const read = pins.read;
  let resolve;
  pins.read = (...args) => args[0] === 'memory_current' ? new Promise(done => { resolve = done; }) : read(...args);
  records[1] = { ...page, revision: 2 };
  await pins.refresh();
  assert.equal(stale.closed, true);
  assert.doesNotMatch(note.panel.text, /At the pier/);
  records.pop();
  await pins.refresh();
  resolve({ instance_id: 'test', source_ref: { kind: 'memory', id: page.id, revision: 2 },
    owner_scope: scope, body: 'Lost page contents' });
  await new Promise(done => setImmediate(done));
  assert.equal(note.panel.text, '');
  assert.equal(note.host.isConnected, false);
});

test('a current page read must match both the summary revision and Notebook scope', async t => {
  const { pins, rows } = await fixture(t, [page]);
  const [note] = rows();
  const read = pins.read;
  for (const overrides of [{ owner_scope: { kind: 'workspace', id: 'elsewhere' } },
    { source_ref: { kind: 'memory', id: page.id, revision: 3 } }, { deleted: true }, { withheld: true }]) {
    pins.read = async (...args) => ({ ...await read(...args), body: 'Do not preview', ...overrides });
    await note.button.onclick();
    assert.doesNotMatch(note.panel.text, /Do not preview/);
    assert.match(note.panel.text, /no longer available/);
    await note.button.onclick();
  }
});

test('the pin menu offers only distinct destinations after a move and on a Notebook page', async t => {
  const destination = { id: 'elsewhere', title: 'Elsewhere' };
  const { pins, rows } = await fixture(t, [page, { ...picture(), moved: true, destination },
    { id: 'former', kind: 'message', moved: true, destination }]);
  const opened = [];
  pins.openPage = id => opened.push(['page', id]);
  pins.openTopic = (target, id) => opened.push(['topic', target.id, id]);
  pins.openPicture = source => opened.push(['picture', source.topic_id, source.attachment.id]);
  let items;
  pins.openMenu = options => { items = options.items; };
  const actions = async row => {
    pins.menu(row, row.button);
    for (const item of items) if (item.label.startsWith('Open')) await item.act();
    return items.map(item => item.label);
  };
  assert.deepEqual(await actions(rows()[0]), ['Open in window', 'Copy link', 'Unpin']);
  assert.deepEqual(await actions(rows()[1]), ['Open in window', 'Open in topic', 'Copy link', 'Unpin']);
  assert.deepEqual(await actions(rows()[2]), ['Open in topic', 'Copy link', 'Unpin']);
  assert.deepEqual(opened, [['page', page.id], ['picture', destination.id, 'map'],
    ['topic', destination.id, 'plan'], ['topic', destination.id, 'former']]);
});

const filePin = (id, bytes) => ({
  ...picture('reply', id), kind: 'file', title: id + '.pdf', size_bytes: bytes,
  attachment: { id, name: id + '.pdf', content_type: 'application/pdf', size_bytes: bytes, sha256: id },
});

test('1582 file pins on one message open distinct attachments directly and unpin independently', async t => {
  const west = filePin('west', 4096), east = filePin('east', 167936);
  const f = await fixture(t, [west, east, picture('reply', 'map')]);
  const [a, b, photo] = f.rows();
  assert.equal(f.pins.pictureItems({ ...west, topic_id })[0].label, 'Unpin');
  assert.notEqual(f.pins.foldKey(west), f.pins.foldKey(east));
  for (const row of [a, b]) {
    assert.equal(row.button.getAttribute('aria-expanded'), null);
    assert.equal(row.panel, undefined);
    await row.button.onclick();
  }
  assert.equal(a.button.getAttribute('aria-label'), 'west.pdf, PDF · 4 KB');
  assert.equal(b.caption.textContent, 'PDF · 164 KB');
  assert.deepEqual(f.opened.map(([pin]) => pin.attachment.id), ['west', 'east']);
  assert.ok(f.opened.every(([, , current]) => current()));
  assert.equal(f.reads.length, 1);
  await a.host.querySelector('.topic-pin-remove').onclick();
  assert.deepEqual(f.writes, [[{ topic_id, message_id: 'reply', attachment_id: 'west' }, { kind: 'file', pinned: false }]]);
  assert.deepEqual(f.rows(), [b, photo]);
  assert.deepEqual(f.opened.map(([, , current]) => current()), [false, true]);
  f.records[0] = { kind: 'file', id: east.id, attachment_id: 'east', moved: true, destination: null };
  await f.pins.refresh();
  assert.equal(b.button.getAttribute('aria-label'), 'Moved');
  assert.doesNotMatch(b.button.text, /east|PDF|KB/);
  assert.equal(f.opened[1][2](), false);
  await b.button.onclick();
  assert.equal(f.opened.length, 2);
  const destination = { id: 'pier', title: 'Pier' };
  f.records[0] = { ...f.records[0], destination };
  await f.pins.refresh();
  await b.button.onclick();
  assert.deepEqual(f.opened[2], [destination, east.id, b.button]);
  await expectRefresh(f.pins, () => f.pins.changed({ resource_kind: 'dossier_move', resource_id: 'pier' }));
});

test('1582 message menus pin only current message files and keep inline image actions distinct', async t => {
  const west = filePin('west', 4096);
  const { pins, writes } = await fixture(t, [west, picture('reply', 'map')]);
  configureAttachmentMenus(null, item => pins.pictureItems(item));
  t.after(() => configureAttachmentMenus(null, null));
  const options = { topicId: topic_id, source: west.source_ref, attachment: west.attachment };
  const menu = extras => attachmentActions({ ...options, ...extras }).pinItems?.() ?? [];
  assert.deepEqual(menu({ source: { kind: 'memory', id: 'reply' } }), []);
  assert.deepEqual(menu({ topicId: 'other' }), []);
  assert.deepEqual(menu({ attachment: { ...west.attachment, removal: {} } }), []);
  assert.equal(menu({ inline: true, attachment: { id: 'map' } })[0].key, 'pin-picture');
  const [add] = menu({ attachment: { id: 'notes', content_type: 'text/plain' } });
  assert.equal(add.label, 'Pin to top');
  await add.act();
  const [remove] = menu({});
  assert.equal(remove.label, 'Unpin');
  await remove.act();
  assert.deepEqual(writes, [
    [{ topic_id, message_id: 'reply', attachment_id: 'notes' }, { kind: 'file', pinned: true }],
    [{ topic_id, message_id: 'reply', attachment_id: 'west' }, { kind: 'file', pinned: false }],
  ]);
});

test('new pictures change the panel and its actions without moving the pin or changing its key', async t => {
  const f = await fixture(t, [picture()]);
  const [row] = f.rows(), key = f.pins.foldKey(row.pin);
  let choices, copied;
  f.pins.openMenu = ({ items }) => { choices = items; };
  f.pins.copyLink = link => { copied = link; };
  shareLinksFrom('https://example.test');
  t.after(() => shareLinksFrom(null));
  await row.button.onclick();
  const menu = row.panel.querySelector('.topic-pin-menu');
  await menu.onclick();
  const stale = choices.find(item => item.label === 'Open in window');
  for (const id of ['fourth', 'fifth']) {
    // Equal bytes and filenames still have distinct attachment links.
    f.records[0] = { ...picture(), latest_attachment: { id, sha256: 'hash', name: 'New.png' } };
    await f.pins.refresh();
    assert.equal(f.rows()[0], row);
    assert.equal(row.title.textContent, 'map.png');
    assert.equal(row.heading.textContent, 'New.png');
    assert.equal(f.pins.foldKey(row.pin), key);
    await stale.act();
    await menu.onclick();
    await choices.find(item => item.label === 'Copy link').act();
    assert.equal(copied, placeLink({ kind: 'image', id, message: 'plan' }));
    await choices.find(item => item.label === 'Open in window').act();
    await row.panel.querySelector('.topic-pin-launch').onclick();
  }
  assert.deepEqual(f.opened.map(([ref]) => ref.attachment.id), ['fourth', 'fourth', 'fifth', 'fifth']);
  assert.ok(f.reads.every(([name]) => name === 'topic_pins'));
  await choices.find(item => item.label === 'Unpin').act();
  assert.deepEqual(f.writes, [[{ topic_id, message_id: 'plan', attachment_id: 'map' }, { kind: 'picture', pinned: false }]]);
});

test('agent eligibility comes from the current author of the pinned content', async t => {
  const { pins, rows } = await fixture(t, [picture()]);
  const [row] = rows();
  pins.bootstrap.actor = 'viewer';
  pins.nameOf = name => name;
  configureCoverRefresh(() => ({ bootstrap: pins.bootstrap }));
  t.after(() => configureCoverRefresh(null));
  let labels;
  pins.openMenu = ({ items }) => { labels = items.map(item => item.label); };
  const message = { id: 'plan', author_id: 'writer', author_kind: 'agent', revision: 1 };
  await row.button.onclick();
  const menu = row.panel.querySelector('.topic-pin-menu');
  for (const [author_id, author_kind, eligible] of [['viewer', 'agent', false], ['person', 'human', false], ['writer', 'agent', true]]) {
    row.pin.update_message = { ...message, author_id, author_kind };
    await menu.onclick();
    assert.equal(labels.includes('Ask for update'), eligible);
    await row.host.querySelector('.topic-pin-actions').onclick();
    assert.ok(!labels.includes('Ask for update'));
  }
});

test('the open picture menu mutes an in-flight update and rechecks the outcome on activation', async t => {
  const message = { id: 'plan', author_id: 'guide', author_kind: 'agent', revision: 1 };
  const f = await fixture(t, [{ ...picture(), update_message: message }]);
  const [row] = f.rows();
  let choices, finish, open = true;
  const sent = [];
  f.pins.nameOf = id => id;
  f.pins.canUpdate = () => open;
  f.pins.openMenu = ({ items }) => { choices = items; };
  f.doc.defaultView.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  f.doc.querySelectorAll = selector => row.panel.querySelectorAll(selector);
  configureCoverRefresh(() => ({ bootstrap: { actor: 'reader', instance_id: 'pin-1528', authority: {} },
    api: { command: envelope => new Promise(resolve => { sent.push(envelope); finish = resolve; }) }, changed() {} }));
  t.after(() => configureCoverRefresh(null));
  await row.button.onclick();
  const ask = () => {
    row.panel.querySelector('.topic-pin-menu').onclick();
    return choices.find(item => item.label === 'Ask for update');
  };
  const face = row.head.querySelector('.topic-pin-update');
  assert.equal(face.text, 'Ask for update');
  const stale = ask();
  open = false;
  await face.onclick();
  assert.equal(ask(), undefined);
  await stale.act();
  assert.equal(sent.length, 0);
  open = true;
  const sending = ask().act();
  assert.equal(face.disabled, true);
  assert.match(face.text, /^Asked · /);
  await face.onclick();
  assert.equal(sent.length, 1);
  assert.equal(ask().awaiting, true);
  finish({ ...sent[0], status: 'rejected', recorded: true, error: { message: 'The outcome is closed.' } });
  await sending;
  assert.equal(ask().awaiting, false);
  assert.equal(face.disabled, false);
  assert.equal(face.text, 'Not sent · Try again');
});

test('a failed picture reread keeps only Fold through a repaint and restores actions on recovery', async t => {
  const message = { id: 'plan', author_id: 'guide', author_kind: 'agent', revision: 1 };
  const { pins, rows } = await fixture(t, [{ ...picture(), update_message: message }]);
  pins.bootstrap.actor = 'viewer';
  pins.nameOf = id => id;
  configureCoverRefresh(() => ({ bootstrap: pins.bootstrap }));
  t.after(() => configureCoverRefresh(null));
  const [row] = rows();
  await row.button.onclick();
  assert.ok(row.activity && row.panel.contains(row.activity));
  const read = pins.read;
  pins.read = async () => { throw Error('Read unavailable'); };
  pins.changed();
  assert.equal(await pins.refresh(), false);
  pins.paint();
  assert.equal(row.panel.contains(row.activity), false);
  assert.deepEqual(row.head.children, [row.fold]);
  pins.read = read;
  await pins.refresh();
  assert.ok(row.panel.contains(row.heading));
  assert.ok(row.panel.contains(row.activity));
  assert.ok(row.panel.querySelector('.topic-pin-menu'));
});
