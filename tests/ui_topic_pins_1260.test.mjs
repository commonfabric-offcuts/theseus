import assert from 'node:assert/strict';
import test from 'node:test';
import { ReadThrough, sightingArgs } from '../web/read-through.mjs';
import { paintCardWords } from '../web/message-card-content.mjs';
import { configureCoverRefresh } from '../web/cover-refresh.mjs';
import { clock } from '../web/times.mjs';
import { returnIntent } from '../web/pane-keys.mjs';
import { TopicPins } from '../web/topic-pins.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const source = (id, more) => ({ kind: 'dossier', id, root_id: id, title: 'Dossier ' + id, ...more });
const instance = 'fixture';
const topic = 'topic';

function setup(t, records = []) {
  const doc = miniDocument();
  const host = doc.byId('topic-pins');
  host.ownerDocument = doc;
  const calls = [];
  const navigations = [];
  const items = new Map(records.map(pin => [pin.id, pin]));
  const pins = new TopicPins({ host, topicId: topic, bootstrap: { instance_id: instance, actor: 'reader' },
    current: () => true, run: action => action(),
    read: async (name, args, options) => {
      calls.push([name, args, options.readClass]);
      return { instance_id: instance, topic_id: topic, pins: [...items.values()] };
    },
    send: async (target, value) => {
      calls.push(['write', target, value]);
      if (!value.pinned) items.delete(target.message_id);
      return { status: 'committed' };
    },
    openTopic: async (destination, id) => { navigations.push([destination, id]); },
  });
  t.after(() => pins.dispose());
  return { host, pins, calls, navigations, items };
}

test('Pins mount no rows before the topic starts and request one summary for seven items', async t => {
  const f = setup(t, Array.from({ length: 7 }, (_, i) => source(String(i))));
  assert.deepEqual(f.calls, []);
  await f.pins.start();
  assert.deepEqual(f.calls, [['topic_pins', { topic_id: topic }, 'background']]);
  assert.equal(f.pins.list.children.filter(row => !row.hidden).length, 5);
  assert.equal(f.pins.more.textContent, '+2 more');
  await f.pins.more.onclick();
  assert.equal(f.pins.list.children.filter(row => !row.hidden).length, 7);
  assert.equal(f.calls.length, 1, 'showing the summary overflow does not fetch content');
});

test('a folded page pin refreshes the hover title with the full heading and reuses it on reopen', async t => {
  const title = 'Bridge inspection '.padEnd(300, 'W');
  const summary = title.slice(0, 256);
  const { pins } = setup(t, [source('page', { kind: 'page', title: summary, title_cut: true })]);
  await pins.start();
  const [row] = pins.rows.values();
  let pending, reads = 0;
  pins.run = action => { pending = action(); };
  pins.currentPage = async () => { ++reads; return { title }; };
  pins.openMenu = ({ heading }) => {
    const root = pins.doc.createElement('div');
    root.append(Object.assign(pins.doc.createElement('div'), { className: 'menu-heading', textContent: heading, title: heading }));
    pins.host.append(root);
    return { root, close: () => root.remove() };
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    pins.menu(row, row.button);
    const caption = pins.menuState.menu.root.querySelector('.menu-heading');
    assert.equal(caption.title, attempt ? title : summary);
    await pending;
    assert.equal(caption.textContent, title);
    assert.equal(caption.title, title);
    pins.closeMenu();
  }
  assert.equal(reads, 1);
});

test('Fold cancels a fading tile and returns focus without changing either pin’s position', async t => {
  const { pins, items } = setup(t, [source('one'), source('two')]);
  await pins.start();
  const [first, second] = pins.rows.values();
  const fades = [];
  first.line.animate = (frames, options) => {
    const fade = { frames, options, cancel() { this.canceled = true; } };
    fades.push(fade);
    return fade;
  };
  first.button.focus();
  await first.button.onclick();
  assert.equal(pins.doc.activeElement, first.fold);
  assert.equal(first.line.inert, true);
  assert.equal(first.line.hidden, false);
  assert.equal(fades[0].options.duration, 120);
  assert.deepEqual(fades[0].frames, [{ opacity: 1 }, { opacity: 0 }]);
  await first.fold.onclick();
  assert.ok(fades[0].canceled);
  assert.equal(pins.doc.activeElement, first.button);
  assert.equal(first.line.inert, false);
  await first.button.onclick();
  fades[0].onfinish();
  assert.equal(first.line.hidden, false, 'the previous animation cannot hide a reopening tile');
  fades[1].onfinish();
  assert.equal(first.line.hidden, true);
  assert.equal(second.line.hidden, false);
  assert.deepEqual(pins.list.children, [first.host, second.host]);
  second.button.focus();
  await second.button.onclick();
  assert.equal(second.line.hidden, true);
  items.delete('two');
  await pins.refresh();
  assert.equal(pins.doc.activeElement, first.fold, 'the surviving panel has a visible focus target');
  await first.fold.onclick();
  assert.equal(first.line.hidden, false);
  assert.equal(first.panel.hidden, true);
});

test('restored panels and reduced motion hide the tile immediately without animating', async t => {
  const { pins } = setup(t, [source('one')]);
  await pins.start();
  const [row] = pins.rows.values();
  row.line.animate = () => assert.fail('unexpected animation');
  pins.more.focus();
  await pins.openPanel(row, 'background');
  assert.equal(row.line.hidden, true);
  assert.equal(pins.doc.activeElement, pins.more);
  await row.fold.onclick();
  pins.doc.defaultView = { matchMedia: query => ({ matches: query === '(prefers-reduced-motion: reduce)' }) };
  await row.button.onclick();
  assert.equal(row.line.hidden, true);
  assert.equal(pins.doc.activeElement, row.fold);
});

test('a lost snapshot clears the pin but leaves Fold available even if the summary fails', async t => {
  const { pins } = setup(t, [source('one')]);
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  row.fold.focus();
  const read = pins.read;
  pins.read = async () => { throw Error('Read unavailable'); };
  pins.changed();
  assert.equal(await pins.refresh(), false);
  assert.equal(pins.doc.activeElement, row.fold);
  assert.deepEqual(row.panel.children, [row.head]);
  assert.deepEqual(row.head.children, [row.fold]);
  pins.read = read;
  await pins.refresh();
  assert.equal(row.panel.contains(row.heading), true);
  assert.equal(pins.doc.activeElement, row.fold);
  pins.changed();
  await row.fold.onclick();
  assert.equal(row.line.hidden, false);
  assert.equal(pins.doc.activeElement, row.button);
  await row.button.onclick();
  assert.equal(row.panel.contains(row.heading), true);
});

test('a pin left by a move has one generic label without access and Delete can remove it', async t => {
  const f = setup(t, [
    source('hidden-move', { moved: true, destination: null }),
    source('permitted-move', { moved: true, destination: { id: 'to', title: 'Readable topic' } }),
  ]);
  await f.pins.start();
  const [hidden, permitted] = [...f.pins.rows.values()];
  assert.equal(hidden.title.textContent, 'Moved');
  assert.equal(hidden.button.getAttribute('aria-disabled'), 'true');
  await hidden.button.onclick();
  assert.deepEqual(f.navigations, []);
  await permitted.button.onclick();
  assert.deepEqual(f.navigations, [[permitted.pin.destination, permitted.pin.id]]);
  let prevented = false;
  await hidden.button.onkeydown({ key: 'Delete', preventDefault: () => { prevented = true; }, stopPropagation() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(prevented);
  assert.ok(f.calls.some(([verb, target, value]) =>
    verb === 'write' && target.topic_id === topic && target.message_id === 'hidden-move' && value.pinned === false));
  assert.equal(f.pins.rows.size, 1);
});

test('the only pin reappears when its dossier is restored from Trash', async t => {
  const f = setup(t);
  const read = f.pins.read;
  let trashed = true;
  f.pins.read = async (...args) => ({ ...await read(...args), has_trashed_pins: trashed });
  await f.pins.start();
  assert.equal(f.host.hidden, true);
  trashed = false;
  f.items.set('one', source('one'));
  const refresh = f.pins.refresh.bind(f.pins);
  const painted = new Promise(resolve => { f.pins.refresh = async () => resolve(await refresh()); });
  f.pins.changed({ resource_kind: 'acts', resource_id: topic });
  await painted;
  assert.equal(f.host.hidden, false);
});

test('an expanded pin reloads its content with explicit unread marks', async t => {
  const f = setup(t, [source('one')]);
  const read = f.pins.read;
  let body = 'Old words';
  f.pins.read = async (name, args, options) => {
    if (name !== 'topic_messages') return read(name, args, options);
    assert.equal(args.read_marks, true);
    assert.equal(args.window_snapshot, true, 'Core only includes the topic ID for a window snapshot');
    return { instance_id: instance, topic_id: topic, next_cursor: null,
      items: [{ id: 'one', topic_id: topic, stack_position: { root_id: 'one' }, body }] };
  };
  const painted = [];
  let finish = () => {};
  f.pins.paintPanel = row => { painted.push(row.items.get('one').body); finish(); };
  await f.pins.start();
  await f.pins.toggle([...f.pins.rows.values()][0]);
  assert.deepEqual(painted, ['Old words']);
  body = 'Edited words';
  const changed = new Promise(resolve => { finish = resolve; });
  f.pins.changed({ resource_kind: 'edit', resource_id: 'one' });
  await changed;
  assert.deepEqual(painted, ['Old words', 'Edited words']);
  f.pins.changed({ resource_kind: 'acts', resource_id: 'another-topic' });
  assert.equal(f.pins.timer, null, 'acts in a different topic do not start a read');
  body = 'Rechecked after a gap';
  const recovered = new Promise(resolve => { finish = resolve; });
  f.pins.changed();
  await recovered;
  assert.equal(painted.at(-1), body);
});


test('the name of a pin distinguishes a cover from its dossier when phone labels hide', async t => {
  const f = setup(t, [source('one')]);
  f.items.set('cover', source('one', { kind: 'cover' }));
  await f.pins.start();
  assert.deepEqual([...f.pins.rows.values()].map(row => row.button.getAttribute('aria-label')),
    ['Dossier one, Dossier', 'Dossier one, Cover card']);
});

function renderedPins(t, records, messages) {
  const f = setup(t, records);
  const { doc } = f.pins, create = doc.createElement, read = f.pins.read;
  doc.createElement = tag => Object.assign(create(tag), {
    ownerDocument: doc, style: { setProperty() {} },
    after(node) { this.parent.insertBefore(node, this.parent.children[this.parent.children.indexOf(this) + 1]); },
  });
  f.pins.nameOf = id => id;
  f.pins.paintCard = (card, item) => { paintCardWords(card, item); };
  f.pins.read = async (name, args, options) => name === 'topic_messages'
    ? { instance_id: instance, topic_id: topic, next_cursor: null, ...messages(args) }
    : read(name, args, options);
  return f;
}

async function updatePin(t, kind = 'cover') {
  const at = new Date(2026, 10, 19, 14, 14).getTime();
  const now = clock.now;
  clock.now = () => at;
  const cover = { writer: 'guide', by: 'guide', root_id: 'one', revision: 1, stands: 'Open at ten.', waiting: [] };
  const item = { id: 'one', topic_id: topic, revision: 1, body: 'A walk', author_kind: kind === 'cover' ? 'human' : 'agent',
    author_id: kind === 'cover' ? 'reader' : 'guide', stack_position: { root_id: 'one' }, acts: { cover } };
  const f = renderedPins(t, [source('one', { kind, agent_writer: 'guide' })], () => ({ items: [item] }));
  const { pins } = f, doc = pins.doc, sent = [], kept = new Map();
  const bootstrap = { ...pins.bootstrap, instance_id: crypto.randomUUID(), authority: { authority_id: 'local', authority_epoch: 1 } };
  doc.defaultView = { requestAnimationFrame() {}, localStorage: {
    getItem: key => kept.get(key), setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key),
  } };
  doc.querySelectorAll = selector => pins.host.querySelectorAll(selector);
  let choices;
  pins.openMenu = ({ items }) => { choices = items; };
  configureCoverRefresh(() => ({ bootstrap, changed() {}, api: { command: envelope => {
    const wait = Promise.withResolvers();
    sent.push({ envelope, ...wait });
    return wait.promise;
  } } }));
  t.after(() => { clock.now = now; configureCoverRefresh(null); });
  await pins.start();
  const [row] = pins.rows.values();
  assert.equal(row.host.querySelector('.topic-pin-update'), null);
  await row.button.onclick();
  const more = row.head.querySelector('.topic-pin-menu');
  const menu = () => {
    pins.menu(row, more);
    return choices.find(choice => choice.label === 'Ask for update');
  };
  const face = () => row.head.querySelector('.topic-pin-update');
  const button = face();
  assert.ok(button, 'an eligible panel exposes the action on its face');
  assert.equal(row.head.children[row.head.children.indexOf(more) - 1], button);
  // The same store also keeps the panel's fold preference.
  const saved = () => JSON.parse(kept.get(button.dataset.coverRefresh) ?? 'null');
  return { ...f, doc, row, button, face, menu, cover, item, sent, saved, at };
}

for (const kind of ['cover', 'message']) test('2051 ' + kind + ' pin shares a timed request and exact retry with its menu twice', async t => {
  const { pins, row, button, face, menu, cover, item, sent, saved, at, calls } = await updatePin(t, kind);
  const isCover = kind === 'cover', revision = isCover ? 'cover_revision' : 'message_revision';
  const reads = calls.length;
  for (const pass of [1, 2]) {
    assert.equal(button.text, 'Ask for update');
    assert.equal(button.disabled, false);
    assert.equal(menu().awaiting, false);
    const start = pass === 1 ? button.onclick() : menu().act();
    assert.equal(button.text, 'Asked · 2:14 PM');
    assert.equal(button.disabled, true);
    assert.equal(menu().awaiting, true);
    await button.onclick();
    await menu().act();
    assert.equal(sent.length, 2 * pass - 1);
    const { envelope, reject } = sent.at(-1);
    assert.equal(envelope.kind, isCover ? 'stack.cover_refresh' : 'message.refresh');
    assert.equal(envelope.expected[revision], pass);
    assert.deepEqual(envelope.target, { message_id: 'one' });
    reject(Error('Interrupted'));
    await start;
    assert.equal(button.text, 'Not sent · Try again');
    assert.equal(button.disabled, false);
    assert.deepEqual(saved(), envelope);
    const retry = pass === 1 ? menu().act() : button.onclick();
    assert.deepEqual(sent.at(-1).envelope, envelope);
    assert.equal(button.disabled, true);
    const refresh = { by: 'reader', recipient: 'guide', operation_id: envelope.operation_id, request_id: 'request-' + pass,
      observed_revision: pass, state: 'pending', at_ms: at + 60000 };
    sent.at(-1).resolve({ ...envelope, status: 'committed', recorded: true, result: { refresh, refresh_revision: 2 * pass - 1 } });
    await retry;
    assert.equal(saved(), null);
    assert.equal(button.text, 'Asked · 2:15 PM', 'Core time supersedes the local press time');
    assert.equal(button.disabled, true);
    pins.paintPanel(row, null, () => true);
    assert.equal(face(), button);
    assert.equal(button.text, 'Asked · 2:15 PM', 'a stale panel read does not revive the action');
    const done = { ...refresh, state: 'completed', completed_by: 'guide', completed_ms: at + 120000, completed_revision: pass + 1 };
    if (isCover) Object.assign(cover, { revision: pass + 1, refresh: done, refresh_revision: 2 * pass });
    else {
      item.revision++;
      item.acts = { message_refresh: done, message_refresh_revision: 2 * pass };
    }
    pins.paintPanel(row, null, () => true);
    assert.equal(face(), button);
    assert.equal(button.text, 'Ask for update');
    assert.equal(button.disabled, false);
    assert.equal(sent.length, 2 * pass);
  }
  assert.equal(calls.length, reads, 'no additional reads to paint or send');
});

test('2051 a completed cover arriving before its receipt frees the control and a late answer cannot clear the next send', async t => {
  const { pins, row, button, sent, cover, at } = await updatePin(t);
  const first = button.onclick();
  const refresh = { state: 'pending', operation_id: sent[0].envelope.operation_id, request_id: 'first', by: 'reader',
    recipient: 'guide', observed_revision: 1, at_ms: at };
  Object.assign(cover, { refresh_revision: 2, revision: 2, refresh: { ...refresh, state: 'completed',
    completed_by: 'guide', completed_revision: 2, completed_ms: at + 1000 } });
  pins.paintPanel(row, null, () => true);
  assert.equal(button.text, 'Ask for update');
  assert.equal(button.disabled, false);
  const second = button.onclick();
  assert.equal(sent.length, 2);
  sent[0].resolve({ ...sent[0].envelope, status: 'committed', recorded: true, result: { refresh, refresh_revision: 1 } });
  await first;
  assert.equal(button.disabled, true);
  assert.equal(button.text, 'Asked · 2:14 PM');
  await button.onclick();
  assert.equal(sent.length, 2);
  sent[1].reject(Error('Interrupted'));
  await second;
  assert.equal(button.text, 'Not sent · Try again');
});

test('2051 Return activates the focused pin update button even after pointer use', () => {
  const target = { matches: query => query.split(', ').includes('.topic-pin-update'), closest: () => null };
  const doc = { activeElement: target, querySelector: () => null };
  const feed = { contains: () => false, querySelectorAll: () => [] };
  assert.equal(returnIntent({ key: 'Enter', target }, doc, feed, undefined, false), null);
});

test('2051 an ordinary message edit keeps an unverified send busy through a late refusal', async t => {
  const { pins, row, button, menu, sent, item, saved } = await updatePin(t, 'message');
  const first = button.onclick();
  item.revision++;
  item.acts = {};
  pins.paintPanel(row, null, () => true);
  assert.equal(button.disabled, true);
  assert.equal(button.text, 'Asked · 2:14 PM');
  assert.equal(menu().awaiting, true);
  await button.onclick();
  await menu().act();
  assert.equal(sent.length, 1);
  const { envelope, resolve } = sent[0];
  assert.deepEqual(saved(), envelope);
  resolve({ ...envelope, status: 'rejected', recorded: true, error: { message: 'Edited' } });
  await first;
  assert.equal(button.disabled, false);
  assert.equal(button.text, 'Not sent · Try again');
  assert.equal(menu().awaiting, false);
  assert.equal(saved(), null);
  const retry = button.onclick();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].envelope.expected.message_revision, 2);
  assert.notEqual(sent[1].envelope.operation_id, envelope.operation_id);
  sent[1].reject(Error('Interrupted'));
  await retry;
});

test('2051 a refused pin request retries with a new operation and a stale button cannot send', async t => {
  const { pins, button, face, sent, saved, row } = await updatePin(t);
  const first = button.onclick();
  sent[0].resolve({ ...sent[0].envelope, status: 'rejected', recorded: true, error: { message: 'Closed' } });
  await first;
  assert.equal(button.text, 'Not sent · Try again');
  assert.equal(saved(), null);
  const retry = button.onclick();
  assert.notEqual(sent[0].envelope.operation_id, sent[1].envelope.operation_id);
  sent[1].reject(Error('Interrupted'));
  await retry;
  pins.canUpdate = () => false;
  await button.onclick();
  pins.updatePermissions();
  assert.equal(face(), null);
  pins.canUpdate = () => true;
  pins.updatePermissions();
  assert.equal(face().text, 'Not sent · Try again');
  const stale = face();
  pins.changed();
  assert.deepEqual(row.head.children, [row.fold]);
  await stale.onclick();
  assert.equal(sent.length, 2);
});

test('the cover update action follows its writer even when a person opened the dossier', async t => {
  const cover = { writer: 'guide', by: 'guide', root_id: 'one', revision: 3, stands: 'Open at ten.', waiting: [] };
  const item = { id: 'one', topic_id: topic, author_kind: 'human', author_id: 'reader',
    stack_position: { root_id: 'one' }, acts: { cover } };
  const f = renderedPins(t, [source('one', { kind: 'cover', agent_writer: 'guide' })], () => ({ items: [item] }));
  await f.pins.start();
  const [row] = f.pins.rows.values();
  assert.equal(f.pins.updateTarget(row), null);
  await row.button.onclick();
  assert.equal(f.pins.updateTarget(row).revision, 3);
  row.pin.agent_writer = 'other';
  assert.equal(f.pins.updateTarget(row), null, 'an old summary cannot authorize the new writer');
  delete row.pin.agent_writer;
  assert.equal(f.pins.updateTarget(row), null, 'a person wrote the cover');
  cover.writer = row.pin.agent_writer = 'reader';
  assert.equal(f.pins.updateTarget(row), null, 'own cover');
  row.items.clear();
  assert.equal(f.pins.updateTarget(row), null, 'lost access');
});

test('a visible cover leaves the unseen opener unread and the whole dossier shows its attachment link', async t => {
  const opener = { id: 'one', seq: 4, revision: 2, topic_id: topic, author_id: 'writer', unread: true,
    stack_position: { root_id: 'one' }, body: 'Read the route in the attached map.', attachments: [{ id: 'map' }],
    acts: { cover: { revision: 1, by: 'writer', waiting: [], stands: 'The gate opens at nine.' } } };
  const f = renderedPins(t, [source('one')], () => ({ items: [opener] }));
  f.items.set('cover', source('one', { kind: 'cover' }));
  const sent = [];
  const reading = new ReadThrough({ send: async (topicId, from, seq, versions) => {
    const args = sightingArgs(from, seq, versions);
    sent.push([topicId, args]);
    return { recorded: true, result: args };
  } });
  f.pins.see = (item, revision) => reading.seenMessage(item.topic_id, { id: item.id, seq: item.seq, revision });
  f.pins.active = () => true;
  let openerVisible = false;
  f.pins.onScreen = card => openerVisible || card.classList.contains('topic-pin-cover');
  await f.pins.start();
  const [whole, cover] = [...f.pins.rows.values()];
  await cover.button.onclick();
  assert.match(cover.panel.text, /The gate opens at nine/);
  assert.doesNotMatch(cover.panel.text, /Read the route/);
  f.pins.readShown();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [], 'reading the cover alone sends no message sighting');

  const previews = [];
  f.pins.openPreview = id => previews.push(id);
  await whole.button.onclick();
  assert.match(whole.panel.text, /The gate opens at nine.*Read the route/s);
  const card = whole.panel.querySelector('[data-pin-message="one"]');
  const link = card.querySelector('.topic-pin-source');
  assert.equal(link.text, 'Open message in topic ›');
  link.onclick({ button: 0, preventDefault() {} });
  assert.deepEqual(previews, ['one']);
  f.pins.readShown();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [], 'only the cover is on screen in the whole dossier');
  openerVisible = true;
  f.pins.readShown();
  f.pins.readShown();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [[topic, { from_seq: 4, seq: 4, seen_revisions: { one: 2 } }]]);
});

test('an open message pin keeps its name and footer in sync when replies arrive or disappear', async t => {
  const message = source('b', { kind: 'message', root_id: 'a', title: 'The route', unread: 2 });
  const f = renderedPins(t, [message], () => ({ items: [
    { id: 'b', topic_id: topic, author_id: 'writer', stack_position: { root_id: 'a' }, body: 'The route' },
  ] }));
  await f.pins.start();
  const [row] = f.pins.rows.values();
  await row.button.onclick();
  const check = suffix => {
    assert.equal(row.button.getAttribute('aria-label'), 'The route, 2 new, Message' + (suffix ? ' + ' + suffix : ''));
    assert.equal(row.panel.querySelector('a').text, (suffix ? suffix + ' · ' : '') + 'Open in topic ›');
  };
  check('');
  for (const [replies, suffix] of [[0, ''], [1, '1 reply'], [2, '2 replies'], [0, '']]) {
    f.items.set('b', { ...message, replies });
    await f.pins.refresh();
    check(suffix);
  }
  await row.fold.onclick();
  assert.equal(row.line.hidden, false);
  assert.equal(row.button.getAttribute('aria-label'), 'The route, 2 new, Message');
});

test('a message pin reads and shows just its target before and after a split', async t => {
  const joined = source('b', { root_id: 'a', kind: 'message', replies: 125 });
  const pages = [], seen = [];
  const f = renderedPins(t, [joined], args => {
    pages.push(args);
    const message = (id, seq) => ({ id, seq, topic_id: topic, author_id: 'writer', body: id,
      revision: 2, unread: true, stack_position: { root_id: f.items.get('b').root_id } });
    return { items: [message('b', 1), message('later', 3)], next_cursor: 3 };
  });
  f.pins.active = f.pins.onScreen = () => true;
  f.pins.see = async (item, revision) => {
    seen.push([item.id, revision]);
    return { result: { seen_revisions: { [item.id]: revision } } };
  };
  await f.pins.start();
  const [row] = f.pins.rows.values();
  for (const root_id of ['a', 'b']) {
    f.items.set('b', { ...joined, root_id });
    await f.pins.refresh();
    assert.equal(row.panel.hidden, true);
    await row.button.onclick();
    assert.deepEqual(pages.splice(0), [{ topic_id: topic, message_ids: ['b'], read_marks: true, window_snapshot: true }]);
    assert.deepEqual(row.panel.querySelectorAll('[data-pin-message]').map(card => card.dataset.pinMessage), ['b']);
    assert.doesNotMatch(row.panel.text, /Earlier replies|later/);
    assert.equal(row.panel.querySelector('a').text, '125 replies · Open in topic ›');
    f.pins.readShown();
    f.pins.readShown();
    assert.deepEqual(seen.splice(0), [['b', 2]]);
  }
});

const pinMessage = (id, seq, more = {}) => ({ id, seq, topic_id: topic, author_id: 'writer',
  stack_position: { root_id: 'root' }, body: 'Short note', revision: 1, ...more });
const fullSource = (id, body, revision = 1) => ({ instance_id: instance, topic_id: topic,
  source_ref: { kind: 'message', id }, body, revision });

test('2159 only open previews need the source, including earlier replies but never a cover', async t => {
  const root = pinMessage('root', 1, { preview: true }), earlier = pinMessage('earlier', 2, { preview: true });
  const full = '川と港 '.repeat(420) + 'Last line';
  const { pins } = renderedPins(t, [source('root'), source('root-cover', { kind: 'cover', root_id: 'root' })],
    args => args.cursor ? { items: [earlier] } : { items: [root, pinMessage('short', 3)], next_cursor: 3 });
  const read = pins.read, calls = [];
  pins.read = async (name, args, options) => {
    if (name !== 'source') return read(name, args, options);
    calls.push([args, options.readClass]);
    return fullSource(args.id, full);
  };
  await pins.start();
  const [dossier, cover] = pins.rows.values();
  await cover.button.onclick();
  assert.deepEqual(calls, []);
  await pins.openPanel(dossier, 'background');
  assert.deepEqual(calls, [[{ kind: 'message', id: 'root' }, 'background']]);
  assert.match(dossier.panel.text, /Last line.*Short note/s);
  await dossier.more.onclick();
  assert.deepEqual(calls.slice(1), [[{ kind: 'message', id: 'earlier' }, 'foreground']]);
  assert.equal(dossier.items.get('earlier').body, full);
  assert.equal(dossier.panel.querySelectorAll('.topic-pin-source').length, 2);
  assert.equal(dossier.panel.querySelectorAll('.message-preview-cue').length, 0);
  assert.equal(root.preview, true, 'the feed snapshot is not modified');
});

test('2159 an edit during Earlier replies retries the full range without adding a third page', async t => {
  const cursors = [];
  let revision = 1;
  const { pins } = renderedPins(t, [source('root')], args => {
    cursors.push(args.cursor);
    if (!args.cursor) return { items: [pinMessage('root', 1), pinMessage('recent', 5, { revision })], next_cursor: 5 };
    assert.equal(args.cursor, 5);
    return { items: [pinMessage('early', 4, { preview: true, revision })], next_cursor: 4 };
  });
  const read = pins.read;
  pins.read = (name, args, options) => {
    if (name !== 'source') return read(name, args, options);
    revision = 2;
    return fullSource(args.id, 'Revised early reply', revision);
  };
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  await row.more.onclick();
  assert.deepEqual(cursors, [undefined, 5, undefined, 5]);
  assert.equal(row.pages, 2);
  assert.equal(row.items.get('recent').revision, 2);
  assert.match(row.panel.text, /Revised early reply/);
  pins.reloadPanel(row, 'background');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cursors.slice(4), [undefined, 5]);
});

test('2159 Earlier replies during a refresh keeps the edit and extends the fresh range', async t => {
  let revision = 1, finish;
  const cursors = [];
  const { pins } = renderedPins(t, [source('root')], args => {
    cursors.push(args.cursor);
    if (args.cursor) return { items: [pinMessage('early', 2)], next_cursor: 2 };
    return { items: [pinMessage('recent', 3, { preview: true, revision })], next_cursor: 3 };
  });
  const read = pins.read;
  pins.read = (name, args, options) => {
    if (name !== 'source') return read(name, args, options);
    if (revision === 2 && !finish) return new Promise(resolve => { finish = resolve; });
    return fullSource(args.id, revision === 1 ? 'First ending' : 'Updated ending', revision);
  };
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  revision = 2;
  pins.changed({ resource_kind: 'edit', resource_id: 'recent' });
  await pins.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  assert.match(row.panel.text, /First ending/);
  await row.more.onclick();
  finish(fullSource('recent', 'Updated ending', 2));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(row.panel.text, /Short note.*Updated ending/s);
  assert.doesNotMatch(row.panel.text, /First ending/);
  assert.deepEqual(cursors, [undefined, undefined, undefined, 3]);
  assert.equal(row.pages, 2);
  pins.reloadPanel(row, 'background');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cursors.slice(4), [undefined, 3]);
});

test('2159 a summary arriving after an Earlier replies click retains the requested page', async t => {
  const { pins } = renderedPins(t, [source('root')], args => args.cursor
    ? { items: [pinMessage('early', 2)] }
    : { items: [pinMessage('recent', 3)], next_cursor: 3 });
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  const read = pins.read;
  let finish;
  pins.read = async (name, args, options) => {
    if (name === 'topic_messages' && args.cursor && !finish) await new Promise(resolve => { finish = resolve; });
    return read(name, args, options);
  };
  pins.changed({ resource_kind: 'edit', resource_id: 'recent' });
  const paging = row.more.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  assert.equal(row.pages, 1, 'the extra page is still in flight');
  await pins.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(row.pages, 2, 'the replacement supplied both pages');
  finish();
  await paging;
  assert.equal(row.pages, 2);
  assert.ok(row.panel.querySelector('[data-pin-message="early"]'));
});

test('2159 an edit while an earlier source is pending preserves the requested range without counting it twice', async t => {
  const cursors = [];
  let finish, revision = 1;
  const { pins } = renderedPins(t, [source('root')], args => {
    cursors.push(args.cursor);
    return args.cursor
      ? { items: [pinMessage('early', 2, { preview: true, revision })], next_cursor: 2 }
      : { items: [pinMessage('recent', 3)], next_cursor: 3 };
  });
  const read = pins.read;
  pins.read = (name, args, options) => {
    if (name !== 'source') return read(name, args, options);
    if (revision === 1) return new Promise(resolve => { finish = resolve; });
    return fullSource(args.id, 'New ending', revision);
  };
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  const paging = row.more.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  assert.equal(row.pages, 1);
  assert.equal(row.items.has('early'), false);
  revision++;
  pins.changed({ resource_kind: 'edit', resource_id: 'early', pin_hit: false });
  finish(fullSource('early', 'Old ending'));
  await paging;
  assert.equal(row.pages, 1);
  await pins.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cursors, [undefined, 3, undefined, 3]);
  assert.equal(row.pages, 2);
  assert.match(row.panel.text, /New ending/);
  assert.doesNotMatch(row.panel.text, /Old ending/);
});

test('2159 a short reply counts as seen only in the settled layout, including after a refused read', async t => {
  const { pins } = renderedPins(t, [source('root')], () => ({ items: [
    pinMessage('root', 1, { preview: true }), pinMessage('short', 2, { unread: true }),
  ] }));
  const read = pins.read, seen = [], frames = [];
  let finish, visible;
  pins.doc.defaultView = { requestAnimationFrame: cb => frames.push(cb) };
  pins.active = () => true;
  pins.onScreen = card => visible && card.dataset.pinMessage === 'short';
  pins.see = async item => { seen.push(item.id); return { result: { seen_revisions: { short: 1 } } }; };
  pins.read = (name, args, options) => name === 'source'
    ? new Promise(resolve => { finish = resolve; }) : read(name, args, options);
  await pins.start();
  const [row] = pins.rows.values();
  for (const refused of [false, true]) {
    visible = true;
    const opening = row.button.onclick();
    await new Promise(resolve => setImmediate(resolve));
    frames.splice(0).forEach(cb => cb());
    pins.readShown();
    assert.deepEqual(seen, []);
    visible = refused;
    finish(refused ? { error: { code: 'FORBIDDEN' } } : fullSource('root', 'Long text '.repeat(300)));
    await opening;
    frames.splice(0).forEach(cb => cb());
    assert.deepEqual(seen, refused ? ['short'] : []);
    visible = true;
    pins.readShown();
    assert.deepEqual(seen.splice(0), ['short']);
    await row.fold.onclick();
  }
});

test('2159 a late source cannot mark an excerpt read, undo an edit or repopulate a closed pin', async t => {
  let revision = 1;
  const { pins } = renderedPins(t, [source('b', { kind: 'message', root_id: 'root' })],
    () => ({ items: [pinMessage('b', 2, { preview: true, unread: true, revision })] }));
  const read = pins.read, seen = [], requests = [];
  pins.active = pins.onScreen = () => true;
  pins.see = async (item, rev) => { seen.push([item.id, rev]); return { result: { seen_revisions: { b: rev } } }; };
  pins.read = (name, args, options) => {
    if (name !== 'source') return read(name, args, options);
    return new Promise(resolve => requests.push({ resolve, live: options.whileBusy }));
  };
  await pins.start();
  const [row] = pins.rows.values();
  const first = row.button.onclick();
  await new Promise(resolve => setImmediate(resolve));
  pins.readShown();
  assert.deepEqual(seen, []);
  assert.equal(requests.length, 1);
  revision++;
  pins.changed({ resource_kind: 'edit', resource_id: 'b' });
  assert.equal(requests[0].live(), false);
  await pins.refresh();
  await new Promise(resolve => setImmediate(resolve));
  requests[1].resolve(fullSource('b', 'New ending', revision));
  await new Promise(resolve => setImmediate(resolve));
  requests[0].resolve(fullSource('b', 'Old ending'));
  await first;
  assert.match(row.panel.text, /New ending/);
  assert.doesNotMatch(row.panel.text, /Old ending/);
  pins.readShown();
  pins.readShown();
  assert.deepEqual(seen, [['b', 2]]);
  await row.fold.onclick();
  const reopened = row.button.onclick();
  await new Promise(resolve => setImmediate(resolve));
  await row.fold.onclick();
  requests[2].resolve(fullSource('b', 'Too late', revision));
  await reopened;
  assert.equal(row.panel.children.length, 0);
});

test('2159 a newer source needs a fresh page, and unavailable sources cannot leak words or hide siblings', async t => {
  let pages = 0;
  const { pins } = renderedPins(t, [source('root')], () => ({ items: [
    pinMessage('root', 1, { preview: true, revision: ++pages }),
    pinMessage('wrong', 2, { preview: true }), pinMessage('withheld', 3, { preview: true }),
    pinMessage('older', 4, { preview: true, revision: 2 }), pinMessage('denied', 5, { preview: true }),
    pinMessage('short', 6),
  ] }));
  const read = pins.read;
  pins.read = async (name, args, options) => {
    if (name !== 'source') return read(name, args, options);
    if (args.id === 'root') return fullSource('root', 'Current ending', 2);
    if (args.id === 'denied') throw Error('Private');
    if (args.id === 'wrong') return fullSource('someone-else', 'Private');
    return { ...fullSource(args.id, 'Private'), withheld: args.id === 'withheld' };
  };
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  assert.equal(pages, 2);
  assert.match(row.panel.text, /Current ending.*Short note/s);
  assert.doesNotMatch(row.panel.text, /Private/);
  assert.deepEqual(row.panel.querySelectorAll('[data-pin-message]').map(card => card.dataset.pinMessage), ['root', 'short']);
});

test('one message footer follows summary changes, leaves modified clicks alone and expires on close', async t => {
  const record = source('b', { kind: 'message', root_id: 'a', replies: 0 });
  let reads = 0;
  const f = renderedPins(t, [record], () => {
    reads++;
    return { items: [{ id: 'b', topic_id: topic, author_id: 'writer', stack_position: { root_id: 'a' },
      body: 'The route', preview: true, attachments: [{ id: 'map' }] }] };
  });
  const read = f.pins.read;
  f.pins.read = async (name, args, options) => name === 'source'
    ? fullSource('b', 'The route in full') : read(name, args, options);
  const visits = [];
  f.pins.openMessage = (...args) => visits.push(args);
  await f.pins.start();
  const [row] = f.pins.rows.values();
  await row.button.onclick();
  const link = row.panel.querySelector(':scope > a');
  assert.equal(link.href, '?topic=topic&message=b');
  assert.equal(link.text, 'Open in topic ›');
  link.focus();
  for (const [replies, prefix] of [[1, '1 reply · '], [2, '2 replies · '], [0, '']]) {
    f.items.set('b', { ...record, replies });
    await f.pins.refresh();
    assert.equal(row.panel.querySelectorAll('a').length, 1);
    assert.equal(row.panel.querySelector('a'), link);
    assert.equal(f.pins.doc.activeElement, link);
    assert.equal(link.text, prefix + 'Open in topic ›');
  }
  assert.equal(reads, 1, 'summary updates do not need the message body');
  let prevented = 0;
  const click = modifiers => link.onclick({ button: 0, preventDefault() { prevented++; }, ...modifiers });
  for (const key of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) click({ [key]: true });
  click({ button: 1 });
  assert.equal(prevented, 0);
  assert.equal(visits.length, 0);
  click();
  assert.equal(prevented, 1);
  assert.equal(visits[0][0], 'b');
  assert.equal(visits[0][1], link);
  assert.ok(visits[0][2]());
  await row.button.onclick();
  assert.equal(visits[0][2](), false);
  click();
  assert.equal(visits.length, 1);
});

test('a whole dossier still loads earlier replies in sequence', async t => {
  const pages = [];
  const f = renderedPins(t, [source('b')], args => {
    pages.push([args.dossier_id, args.dossier_branch, args.cursor]);
    const message = (id, seq) => ({ id, seq, topic_id: topic, author_id: 'writer', body: id,
      stack_position: { root_id: args.dossier_id } });
    return args.cursor ? { items: [message('earlier', 2)] }
      : { items: [message('b', 1), message('later', 3)], next_cursor: 3 };
  });
  await f.pins.start();
  const [row] = f.pins.rows.values();
  await row.button.onclick();
  await row.more.onclick();
  assert.deepEqual(pages, [['b', undefined, undefined], ['b', undefined, 3]]);
  assert.deepEqual(row.panel.querySelectorAll('[data-pin-message]').map(card => card.dataset.pinMessage),
    ['b', 'earlier', 'later']);
});

test('a retraction during the first pin read prevents a late snapshot from restoring the body', async t => {
  const pin = source('b', { kind: 'message', root_id: 'a' });
  const original = { id: 'b', topic_id: topic, author_id: 'writer', body: 'Old words', stack_position: { root_id: 'a' } };
  const f = renderedPins(t, [pin], () => ({ items: [{ ...original, removal: { kind: 'retracted' } }] }));
  const read = f.pins.read;
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await f.pins.start();
  const [row] = f.pins.rows.values();
  f.pins.read = () => delayed;
  const opening = row.button.onclick();
  f.pins.read = read;
  f.pins.changed({ resource_kind: 'removal', resource_id: pin.id });
  await f.pins.refresh();
  release({ instance_id: instance, topic_id: topic, items: [original], next_cursor: null });
  await opening;
  assert.doesNotMatch(row.panel.text, /Old words/);
  assert.match(row.panel.text, /Retracted message/);
});

test('a cover pin follows its current root when its former opening is retracted', async t => {
  const f = renderedPins(t, [source('former', { kind: 'cover', root_id: 'current' })], () => ({
    items: [{ id: 'current', topic_id: topic, stack_position: { root_id: 'current' },
      acts: { cover: { revision: 1, by: 'writer', waiting: [], stands: 'Keep the current route.' } } }],
  }));
  await f.pins.start();
  const [row] = f.pins.rows.values();
  await row.button.onclick();
  f.pins.changed({ resource_kind: 'removal', resource_id: 'former' });
  assert.ok(!row.refreshPanel);
  assert.match(row.panel.text, /Keep the current route/);
});

// A single store survives mounting a fresh topic and a fresh document.
function pinStore() {
  const saved = new Map(), reads = [];
  return { saved, reads, getItem(key) { reads.push(key); return saved.get(key); },
    setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
}

function withPreferences(t, store, records) {
  const f = renderedPins(t, records, () => ({ items: [] }));
  f.pins.doc.defaultView = { localStorage: store, requestAnimationFrame() {} };
  return f;
}

test('a cover pin uses the feed footer and Ask context of the current public or private root', async t => {
  const { configureCoverActions } = await import('../web/dossier-cover.mjs');
  const targets = [];
  configureCoverActions({ writeAsk: (_, target) => targets.push(target), privateReply() {}, useExample() {} });
  t.after(() => configureCoverActions(null));
  const f = renderedPins(t, [], args => ({ items: args.message_ids.map(id => ({
    id, topic_id: topic, stack_position: { root_id: id }, whisper: id === 'private',
    acts: { cover: { root_id: id, revision: 4, owner: 'reader', by: 'writer', waiting: [], stands: 'Check the tide.' } },
  })) }));
  f.items.set('public', source('old', { kind: 'cover', root_id: 'public' }));
  f.items.set('private', source('private', { kind: 'cover' }));
  f.pins.doc.getSelection = () => null;
  await f.pins.start();
  const [open, whisper] = f.pins.rows.values();
  await open.button.onclick();
  assert.match(open.panel.text, /How this card works/);
  assert.match(open.panel.text, /Use as example/);
  assert.ok(open.panel.querySelector('.cover-ask-field'));
  const example = open.panel.querySelector('.cover-example-button');
  assert.equal(f.pins.coverFor('public', example).cover.owner, 'reader');
  assert.equal(f.pins.coverFor('old', example), null);
  assert.equal(f.pins.coverFor('public', whisper.button), null);
  assert.deepEqual(targets.map(({ id, topicId, keeper, quote }) => [id, topicId, keeper, quote.source]),
    [['public', topic, 'writer', { kind: 'cover', id: 'public', revision: 4, part: 'stands' }]]);
  await whisper.button.onclick();
  assert.match(whisper.panel.text, /Reply privately/);
  await open.button.onclick();
  assert.equal(f.pins.coverFor('public', example), null);
  assert.equal(targets.length, 1);
});

test('only visible local panels restore once per pin, separately by kind, device, instance, reader and topic', async t => {
  const store = pinStore();
  const records = [source('a'), source('b', { kind: 'message' }), source('moved', { moved: true }), source('p', { kind: 'page' })];
  const open = async (prefs = store, identity, id = topic) => {
    const { pins, items, calls } = withPreferences(t, prefs, records);
    items.set('cover', source('a', { kind: 'cover' }));
    Object.assign(pins.bootstrap, identity);
    const read = pins.read;
    pins.topicId = id;
    pins.read = async (...args) => {
      if (args[0] === 'topic_messages') calls.push([args[0], args[1], args[2].readClass]);
      const answer = await read(...args);
      return { ...answer, instance_id: pins.bootstrap.instance_id, topic_id: id };
    };
    await pins.start();
    return { rows: [...pins.rows.values()], calls, pins };
  };
  const { pins, rows } = await open();
  assert.equal(store.reads.length, 4);
  const [dossier, reply, , , cover] = rows;
  await cover.button.onclick();
  assert.equal(store.saved.size, 1);
  await reply.button.onclick();
  assert.equal(store.saved.size, 2);
  assert.equal(dossier.panel.hidden, true);
  await pins.refresh();
  assert.equal(store.reads.length, 4, 'arrivals do not reread existing preferences');
  const restored = await open();
  const [d, r, , , c] = restored.rows;
  assert.deepEqual([c, d, r].map(row => row.panel.hidden), [false, true, false]);
  assert.deepEqual(restored.calls.slice(1).map(([name, args, priority]) => [name, args.message_ids, priority]),
    [['topic_messages', ['b'], 'background'], ['topic_messages', ['a'], 'background']]);
  for (const other of [await open(pinStore()), await open(store, { actor: 'other' }),
    await open(store, { instance_id: 'other' }), await open(store, {}, 'other')]) {
    assert.equal(other.calls.length, 1);
  }
  await c.button.onclick();
  const again = await open();
  assert.deepEqual(again.rows.map(row => row.panel.hidden), [true, false, true, true, true]);
});

test('showing fewer or leaving a topic preserves a hidden pin without requesting its content early', async t => {
  const store = pinStore(), records = Array.from({ length: 6 }, (_, i) => source(String(i)));
  const { pins } = withPreferences(t, store, records);
  await pins.start();
  await pins.more.onclick();
  const tail = [...pins.rows.values()].at(-1);
  await tail.button.onclick();
  await pins.more.onclick();
  assert.ok(tail.panel.hidden);
  const { pins: other } = withPreferences(t, store, records);
  other.center = () => assert.fail('restoring a panel must never navigate');
  await other.start();
  const last = [...other.rows.values()].at(-1);
  assert.ok(last.panel.hidden);
  await other.more.onclick();
  assert.equal(last.panel.hidden, false);
  await other.more.onclick();
  await other.more.onclick();
  assert.equal(last.button.getAttribute('aria-expanded'), 'true');
});

test('only a committed unpin clears the saved choice for that pin', async t => {
  const store = pinStore();
  const { pins } = withPreferences(t, store, [source('one'), source('two')]);
  await pins.start();
  const [one, two] = pins.rows.values();
  await one.button.onclick();
  await two.button.onclick();
  const otherKey = [...store.saved.keys()].at(-1);
  const send = pins.send;
  pins.send = async () => ({ status: 'rejected' });
  await assert.rejects(pins.unpin(one));
  assert.equal(store.saved.size, 2);
  pins.send = send;
  await pins.unpin(one);
  assert.deepEqual([...store.saved.keys()], [otherKey]);
});

test('unpinning an overflow cover from its dossier menu clears its choice before repinning', async t => {
  const store = pinStore(), cover = source('six', { kind: 'cover' });
  const records = [...Array.from({ length: 5 }, (_, i) => source(String(i))), cover];
  const first = withPreferences(t, store, records).pins;
  await first.start();
  await first.more.onclick();
  await [...first.rows.values()].at(-1).button.onclick();
  await first.more.onclick();
  assert.equal(store.saved.size, 1);
  first.dispose();

  const { pins, items } = withPreferences(t, store, records);
  const menu = () => pins.menuItems({ id: cover.id, topic_id: topic, stack_position: { root_id: cover.id } })
    .find(item => item.key === 'pin-cover');
  const send = pins.send;
  pins.send = (target, args) => {
    if (args.pinned) items.set(cover.id, cover);
    return send(target, args);
  };
  store.reads.length = 0;
  await pins.start();
  assert.equal(store.reads.length, 5);
  assert.equal(menu().label, 'Unpin cover card');
  await menu().act();
  assert.equal(store.saved.size, 0);
  assert.equal(menu().label, 'Cover card');
  await menu().act();
  assert.equal(store.reads.length, 5, 'the menu never reads a hidden preference');
  await pins.more.onclick();
  assert.equal([...pins.rows.values()].at(-1).button.getAttribute('aria-expanded'), 'false');
});

test('a confirmed unpin still clears its choice when the row disappeared before the receipt', async t => {
  const store = pinStore(), { pins } = withPreferences(t, store, [source('gone')]);
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  let finish;
  pins.send = () => new Promise(resolve => { finish = resolve; });
  const pending = pins.unpin(row);
  pins.current = () => false;
  pins.dispose();
  assert.equal(store.saved.size, 1);
  finish({ status: 'committed' });
  await pending;
  assert.equal(store.saved.size, 0);
});

test('denied storage leaves native pin toggles usable in memory', async t => {
  const { pins } = withPreferences(t, null, [source('one')]);
  Object.defineProperty(pins.doc.defaultView, 'localStorage', { get() { throw Error('denied'); } });
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  await pins.refresh();
  assert.equal(row.panel.hidden, false);
  await row.button.onclick();
  assert.equal(row.panel.hidden, true);
});

test('pin updates preserve accessible reply counts and notify card menus after refresh and disposal', async t => {
  const f = setup(t, [source('reply', { kind: 'message', root_id: 'root' })]);
  const snapshots = [];
  f.pins.pinsChanged = () => snapshots.push(f.pins.rows.size);
  await f.pins.start();
  const [row] = f.pins.rows.values();
  for (const [replies, suffix] of [[undefined, 'Message'], [0, 'Message'], [1, 'Message + 1 reply'], [2, 'Message + 2 replies']]) {
    f.items.set('reply', { ...row.pin, replies });
    await f.pins.refresh();
    assert.equal(row.button.getAttribute('aria-label'), 'Dossier reply, ' + suffix);
    assert.equal(row.button.querySelector('.topic-pin-kind'), null);
  }
  f.pins.dispose();
  assert.deepEqual(snapshots, [1, 1, 1, 1, 1, 0]);
});

test('strip transitions hold the layout through loading, failure, folding and final removal', async t => {
  const { pins, items, host } = setup(t, [source('one')]);
  const read = pins.read;
  pins.read = async (...args) => {
    if (args[0] === 'topic_messages') throw Error('Unavailable');
    return read(...args);
  };
  const states = [];
  pins.hold = paint => {
    const result = paint();
    states.push(host.hidden ? 'empty' : host.querySelector('.topic-pin-panel')?.querySelector('p')?.text ?? 'folded');
    return result;
  };
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  await row.button.onclick();
  items.clear();
  await pins.refresh();
  assert.deepEqual(states, ['folded', 'Opening…', 'Unavailable', 'folded', 'empty']);
});

test('1495 opening card, cover and dossier actions update independently on the same root', async t => {
  const { pins, items } = setup(t);
  const root = { id: 'one', topic_id: topic, stack_position: { root_id: 'one' } };
  const reply = { ...root, id: 'reply' };
  const menu = (item = root) => pins.menuItems(item);
  const labels = item => menu(item).map(choice => choice.label);
  pins.send = async ({ topic_id, message_id }, { kind, pinned }) => {
    assert.equal(topic_id, topic);
    if (pinned) items.set(kind, source(message_id, { kind }));
    else items.delete(kind);
    return { status: 'committed' };
  };
  await pins.start();
  assert.deepEqual(labels(), ['Whole dossier', 'Cover card', 'This card']);
  assert.deepEqual(labels(reply), ['Pin to top']);
  for (const index of [0, 2, 1]) await menu()[index].act();
  assert.deepEqual(labels(), ['Unpin whole dossier', 'Unpin cover card', 'Unpin this card']);
  assert.deepEqual([...pins.rows.values()].map(row => [row.pin.id, row.pin.kind]),
    [['one', 'dossier'], ['one', 'message'], ['one', 'cover']]);
  await menu()[0].act();
  assert.deepEqual(labels(), ['Whole dossier', 'Unpin cover card', 'Unpin this card']);
  await menu()[2].act();
  assert.deepEqual(labels(), ['Whole dossier', 'Unpin cover card', 'This card']);
  await menu(reply)[0].act();
  assert.deepEqual(labels(reply), ['Unpin']);
  assert.deepEqual(labels(), ['Whole dossier', 'Unpin cover card', 'This card']);
});

test('1495 Undo restores the opening message independently and excludes moved or joined dossier targets', async t => {
  for (const [kind, root_id, moved, eligible] of [
    ['message', 'one', false, true], ['message', 'parent', false, true],
    ['dossier', 'one', false, true], ['cover', 'one', false, true],
    ['message', 'one', true, false], ['dossier', 'parent', false, false], ['cover', 'parent', false, false],
  ]) {
    const { pins, items } = setup(t, [source('one', { kind, root_id, moved })]);
    const doc = pins.doc;
    doc.body = doc.byId('body');
    const writes = [];
    pins.send = async (target, args) => {
      writes.push([target.message_id, args.kind, args.pinned]);
      if (!args.pinned) items.delete(target.message_id);
      return { status: 'committed', result: { changed: true } };
    };
    await pins.start();
    await pins.unpin([...pins.rows.values()][0]);
    const undo = doc.body.querySelector('.kept-dossier-toast')?.querySelector('button');
    assert.equal(Boolean(undo), eligible, JSON.stringify({ kind, root_id, moved }));
    if (eligible) {
      await undo.onclick();
      assert.deepEqual(writes, [['one', kind, false], ['one', kind, true]]);
    }
  }
});

test('1550 a changed pin offers Undo for the exact target, replacing its earlier notice', async t => {
  const { pins, items } = setup(t);
  const doc = pins.doc;
  doc.body = doc.byId('body');
  const writes = [];
  pins.send = async (target, args) => {
    writes.push([target, args]);
    if (args.pinned) items.set(target.message_id, source(target.message_id, { kind: args.kind }));
    else items.delete(target.message_id);
    return { status: 'committed', result: { changed: true } };
  };
  await pins.start();
  const pin = { id: 'child', kind: 'message' };
  const notice = words => {
    const all = doc.body.querySelectorAll('.kept-dossier-toast');
    assert.equal(all.length, 1);
    assert.equal(all[0].querySelector('[role=status]').text, words);
    const undo = all[0].querySelector('button');
    assert.equal(undo.text, 'Undo');
    assert.equal(undo.getAttribute('aria-keyshortcuts'), null);
    return undo;
  };
  for (let turn = 0; turn < 2; turn++) {
    await pins.directItems(pin)[0].act();
    assert.equal(pins.directItems(pin)[0].glyph, 'unpin');
    await notice('Pinned to the top of the Feed.').onclick();
    assert.equal(pins.directItems(pin)[0].glyph, 'pin');
    notice('Unpinned.');
  }
  assert.deepEqual(writes, [true, false, true, false].map(pinned =>
    [{ topic_id: topic, message_id: 'child' }, { kind: 'message', pinned }]));
  pins.dispose();
  assert.equal(doc.body.querySelector('.kept-dossier-toast'), null);
});

test('1550 failed, unchanged and retired pin writes never announce success', async t => {
  const { pins } = setup(t);
  pins.doc.body = pins.doc.byId('body');
  const pin = { id: 'reply', kind: 'message' };
  const silent = () => assert.equal(pins.doc.body.querySelector('.kept-dossier-toast'), null);
  pins.send = async () => ({ status: 'committed', result: { changed: false } });
  await pins.set(pin, true);
  silent();
  pins.send = async () => ({ status: 'rejected', error: { message: 'refused' } });
  await assert.rejects(pins.set(pin, true), /refused/);
  silent();
  const held = Promise.withResolvers();
  pins.send = () => held.promise;
  const pending = pins.set(pin, true);
  pins.dispose();
  held.resolve({ status: 'committed', result: { changed: true } });
  await pending;
  silent();
});

test('1599 expanded dossier and cover pins offer Mark done independently of Ask for update and keep the pin', async t => {
  const cover = { writer: 'guide', by: 'guide', root_id: 'one', revision: 3, stands: 'Open at ten.', waiting: [] };
  const item = { id: 'one', topic_id: topic, author_kind: 'human', author_id: 'reader',
    stack_position: { root_id: 'one' }, acts: { cover } };
  for (const kind of ['dossier', 'cover', 'message']) {
    const f = renderedPins(t, [source('one', { kind, agent_writer: 'guide' })], () => ({ items: [item] }));
    const { pins } = f, done = [];
    let choices;
    pins.openMenu = ({ items }) => { choices = items; };
    pins.markDone = (target, opener) => done.push([target.id, opener]);
    await pins.start();
    const [row] = pins.rows.values();
    const offer = () => choices.find(choice => choice.key === 'mark-done');
    pins.menu(row, row.button);
    assert.equal(offer(), undefined);
    await row.button.onclick();
    configureCoverRefresh(() => ({ bootstrap: pins.bootstrap }));
    t.after(() => configureCoverRefresh(null));
    const opener = row.head.querySelector('.topic-pin-menu');
    pins.menu(row, opener);
    if (kind === 'message') {
      assert.equal(offer(), undefined);
      continue;
    }
    const choice = offer();
    assert.ok(choice, kind);
    assert.deepEqual([choice.label, choice.keys, choice.glyph], ['Mark done', '⇧⌘→', 'seat-done']);
    assert.deepEqual(choices.map(x => x.label).slice(-4), [
      kind === 'cover' ? 'Ask for update' : 'Open in topic', 'Mark done', 'Copy link', 'Unpin']);
    choice.act();
    assert.deepEqual(done, [['one', opener]]);
    assert.ok(row.open);
    assert.ok(!f.calls.some(call => call[0] === 'write'));
    row.pin = { ...row.pin, moved: true, destination: { id: 'elsewhere' } };
    choice.act();
    assert.equal(done.length, 1, 'a menu opened before a move cannot act on the old target');
    pins.menu(row, opener);
    assert.equal(offer(), undefined);
  }
});

test('1475 loading and error rows change height inside a hold on a click and a restored pin', async t => {
  const { pins } = setup(t, [source('one')]);
  await pins.start();
  const [row] = pins.rows.values();
  const read = pins.read;
  pins.read = async (...args) => {
    if (args[0] === 'topic_messages') throw Error('Unavailable');
    return read(...args);
  };
  const changes = [];
  const status = () => row.panel.querySelector('p')?.text;
  pins.hold = paint => {
    const before = status();
    const result = paint();
    if (status() !== before) changes.push(status());
    return result;
  };
  await pins.toggle(row);
  pins.close(row);
  await pins.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(changes, ['Opening…', 'Unavailable', 'Opening…', 'Unavailable']);
});

test('1665 Link pins open directly, track the latest save and clear all destinations when removed', async t => {
  const link = { kind: 'link', id: '9', link_seq: 12, title: 'Harbor '.padEnd(300, 'X'), url: 'https://www.harbor.test/pier' };
  const { pins, items, calls } = setup(t, [link]);
  pins.workspaceId = 'w1';
  const copied = [], opened = [], create = pins.doc.createElement;
  pins.doc.createElement = tag => {
    const node = create(tag);
    if (tag === 'a') node.click = () => opened.push([node.href, node.target, node.rel]);
    return node;
  };
  pins.copyLink = url => copied.push(url);
  let menu;
  pins.openMenu = options => {
    menu = options;
    return { root: pins.doc.createElement('div') };
  };
  await pins.start();
  const [row] = pins.rows.values();
  assert.equal(row.panel, undefined);
  assert.equal(row.caption.textContent, 'harbor.test');
  assert.equal(row.button.querySelector('.knowledge-site').textContent, 'H');
  assert.equal(row.button.querySelector('.link-browser-fallback'), null);
  assert.equal(row.button.querySelector('.link-favicon').src, 'https://www.harbor.test/favicon.ico');
  assert.equal(row.button.querySelector('.link-favicon').referrerPolicy, 'no-referrer');
  assert.equal(pins.linkItems(12, 'w1')[0].label, 'Unpin');
  assert.deepEqual(pins.linkItems(12, 'other'), []);
  await row.button.onclick();
  pins.menu(row, row.button);
  assert.equal(menu.heading, link.title);
  assert.deepEqual(menu.items.map(item => item.label), ['Open', 'Copy link', 'Unpin']);
  await menu.items[0].act();
  await menu.items[1].act();
  assert.deepEqual(opened, Array(2).fill([link.url, '_blank', 'noopener noreferrer']));
  assert.deepEqual(copied, [link.url]);
  const old = menu;
  items.set(link.id, { kind: 'link', id: link.id, gone: true });
  await pins.refresh();
  assert.equal(pins.menuState, null);
  assert.equal(row.title.textContent, 'Link removed');
  assert.equal(row.host.getAttribute('data-dimmed'), '');
  assert.equal(row.caption.textContent, '');
  assert.equal(row.button.querySelector('.link-favicon'), null);
  assert.equal(row.button.querySelector('.knowledge-site'), null);
  assert.ok(row.button.querySelector('.link-browser-fallback'));
  assert.equal(row.button.getAttribute('aria-label'), 'Link removed');
  await old.items[1].act();
  await row.button.onclick();
  assert.equal(copied.length, 1);
  assert.equal(opened.length, 2);
  pins.menu(row, row.button);
  assert.deepEqual(menu.items.map(item => item.label), ['Unpin']);
  await menu.items[0].act();
  assert.deepEqual(calls.find(call => call[0] === 'write'),
    ['write', { topic_id: topic, link_seq: 9 }, { kind: 'link', pinned: false }]);
});

test('1665 Link choices use the saved sequence, and never pin after navigation or a failed save', async t => {
  const { pins, items } = setup(t);
  pins.workspaceId = 'w1';
  pins.doc.body = pins.doc.byId('body');
  const writes = [];
  pins.send = async (target, args) => {
    writes.push([target, args]);
    items.clear();
    if (args.pinned) items.set('8', { id: '8', kind: 'link', link_seq: 8, title: 'Guide', url: 'https://guide.test/' });
    return { status: 'committed', result: { changed: true } };
  };
  await pins.start();
  await pins.linkItems(null, 'w1', async () => 8)[0].act();
  assert.equal(pins.doc.body.querySelector('[role=status]').text, 'Saved to Links and pinned.');
  const unpin = pins.linkItems(8, 'w1')[0];
  assert.equal(unpin.glyph, 'unpin');
  await unpin.act();
  assert.equal(pins.linkItems(8, 'w1')[0].glyph, 'pin');
  await assert.rejects(pins.linkItems(null, 'w1', async () => { throw Error('Save refused'); })[0].act(), /Save refused/);
  pins.send = async () => ({ status: 'rejected', error: { message: 'Pin refused.' } });
  await assert.rejects(pins.linkItems(null, 'w1', async () => 9)[0].act(), /Saved to Links\. Pin refused\./);
  pins.send = async () => assert.fail('Must not pin after navigation');
  await pins.linkItems(null, 'w1', async () => { pins.current = () => false; return 9; })[0].act();
  assert.deepEqual(writes, [true, false].map(pinned => [{ topic_id: topic, link_seq: 8 }, { kind: 'link', pinned }]));
});

test('1665 alias Unpin shares the strip request and notice, and Undo uses the newest sequence', async t => {
  const { pins, items } = setup(t);
  pins.workspaceId = 'w1';
  pins.doc.body = pins.doc.byId('body');
  const writes = [];
  const link = { kind: 'link', id: '5', link_seq: 5, title: 'Guide', url: 'https://guide.test/' };
  pins.send = async ({ link_seq }, { pinned }) => {
    writes.push([link_seq, pinned]);
    if (pinned) items.set(String(link_seq), { ...link, id: String(link_seq), link_seq });
    else items.clear();
    return { status: 'committed', result: { changed: true } };
  };
  await pins.start();
  await pins.linkItems(5, 'w1')[0].act();
  const alias = { ...link, link_seq: 8 };
  items.set(link.id, alias);
  await pins.refresh();
  await Promise.all([pins.linkItems(8, 'w1')[0].act(), pins.set(alias, false)]);
  assert.deepEqual(writes, [[5, true], [5, false]]);
  const notices = pins.doc.body.querySelectorAll('.kept-dossier-toast');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].querySelector('[role=status]').text, 'Unpinned.');
  await notices[0].querySelector('button').onclick();
  assert.deepEqual(writes.at(-1), [8, true]);
});

test('2077 only affected arrivals and private delivery or mark changes schedule a pin read', async t => {
  const { pins } = setup(t, [source('pinned')]);
  await pins.start();
  assert.ok(pins.watchMessages());
  for (const item of [
    { resource_kind: 'file_carriers', resource_id: 'another' },
    { resource_kind: 'edit_session', resource_id: 'different' },
    { resource_kind: 'reaction', resource_id: 'different', pin_hit: false },
    { resource_kind: 'delivery', resource_id: 'd1', version: 1, pin_hit: false },
    { resource_kind: 'delivery', resource_id: 'd1', version: 2, pin_hit: false },
    { resource_kind: 'mark', resource_id: 'other', topic_id: topic, pin_hit: false },
    { resource_kind: 'acts', resource_id: topic, pin_hit: false },
    { resource_kind: 'delivery', resource_id: 'd2', topic_id: 'another', pin_hit: true },
    { resource_kind: 'topic', resource_id: topic },
    { resource_kind: 'waiting', resource_id: topic },
    { resource_kind: 'whisper', resource_id: topic },
    { resource_kind: 'workspace', resource_id: 'another' },
  ]) pins.changed(item);
  pins.arrived([{ id: 'elsewhere', stack_position: { root_id: 'other' } }]);
  assert.ok(!pins.timer);
  for (const kind of ['delivery', 'mark', 'question', 'acts', 'reaction']) {
    pins.changed({ resource_kind: kind, resource_id: kind === 'acts' ? topic : 'off-page', pin_hit: true });
    assert.ok(pins.timer);
    clearTimeout(pins.timer);
    pins.timer = null;
  }
  pins.arrived([{ id: 'own-reply', stack_position: { root_id: 'pinned' } }]);
  assert.ok(pins.timer);
});

test('2077 an older summary cannot restore a masked rail after a move or access change', async t => {
  const { pins } = setup(t, [source('one')]);
  const updates = [];
  pins.rail = { update: items => updates.push(items.map(pin => pin.id)), mask: () => updates.push('masked'), clear() {} };
  await pins.start();
  const original = pins.read;
  for (const kind of ['participation', 'dossier_move']) {
    let complete;
    pins.read = () => new Promise(resolve => { complete = resolve; });
    const stale = pins.refresh();
    pins.changed({ resource_kind: kind, resource_id: topic });
    assert.equal(updates.at(-1), 'masked');
    complete({ instance_id: instance, topic_id: topic, pins: [source('older')] });
    assert.equal(await stale, false);
    assert.equal(updates.at(-1), 'masked');
    clearTimeout(pins.timer);
    pins.timer = null;
    pins.read = original;
    await pins.refresh();
    assert.deepEqual(updates.at(-1), ['one']);
  }
});

test('2077 an overflow rail action targets its original identity only while both pins are current', async t => {
  const { pins, host, calls } = setup(t, Array.from({ length: 8 }, (_, i) => source(String(i))));
  await pins.start();
  const row = [...pins.rows.values()].at(-1);
  assert.equal(row.host.hidden, true);
  const opening = source(row.pin.id, { kind: 'message' });
  pins.rows.set(JSON.stringify([opening.id, 'message', null]), { pin: opening });
  let actions, active = true;
  pins.openMenu = ({ items }) => { actions = items; };
  pins.railMenu(row.pin, host, null, { opening, open() {}, current: () => active });
  assert.deepEqual(actions.slice(-2).map(item => item.label), ['Unpin dossier', 'Unpin message']);
  active = false;
  for (const item of actions.slice(-2)) await item.act();
  assert.equal(calls.length, 1);
  pins.rows.delete(JSON.stringify([opening.id, 'message', null]));
  active = true;
  await actions.at(-1).act();
  assert.equal(calls.length, 1);
});

test('2077 a removal during the first read discards stale rows and schedules a replacement', async t => {
  const { pins, calls } = setup(t, [source('survivor')]);
  const read = pins.read;
  let finish;
  pins.read = () => new Promise(resolve => { finish = resolve; });
  const first = pins.start();
  pins.changed({ resource_kind: 'removal', resource_id: 'gone' });
  pins.read = read;
  finish({ instance_id: instance, topic_id: topic, pins: [source('gone')] });
  assert.equal(await first, false);
  assert.equal(pins.rows.size, 0);
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(calls.length, 1);
  assert.deepEqual([...pins.rows.values()].map(row => row.pin.id), ['survivor']);
});

test('2077 a masked read can be retried and a refusal clears both surfaces', async t => {
  const { RailPins } = await import('../web/rail-pins.mjs');
  const { pins, items } = setup(t, [source('old')]);
  const doc = pins.doc, create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: {} });
  const rail = pins.rail = new RailPins({ doc, current: pins.current, changed() {} });
  await pins.start();
  assert.equal(rail.items[0].pin.id, 'old');
  const read = pins.read;
  pins.changed({ resource_kind: 'withdrawal', resource_id: 'old' });
  assert.equal(rail.rows.size, 0);
  clearTimeout(pins.timer);
  pins.timer = null;
  pins.read = async () => { throw new TypeError('Offline'); };
  assert.equal(await pins.refresh(), false);
  assert.equal(rail.list.children.length, 0);
  assert.equal(rail.more.textContent, 'Pinned rows did not load. Try again.');
  assert.equal(rail.more.hidden, false);
  items.clear();
  items.set('current', source('current'));
  pins.read = read;
  assert.ok(await rail.more.onclick());
  assert.equal(rail.items[0].pin.id, 'current');
  assert.equal(rail.more.hidden, true);
  pins.read = async () => ({ error: { code: 'FORBIDDEN' } });
  await pins.refresh();
  assert.equal(rail.section.hidden, true);
  assert.equal(rail.rows.size, 0);
  assert.equal(pins.rows.size, 0);
  assert.ok(pins.abort.signal.aborted);
});

test('2077 a hidden attachment can return on its own edit closing without watching unrelated drafts', async t => {
  const { pins } = setup(t);
  const read = pins.read;
  pins.read = async (...args) => ({ ...await read(...args), has_attachment_pins: true });
  await pins.start();
  assert.ok(pins.watchMessages());
  pins.changed({ resource_kind: 'edit_session', resource_id: 'other', pin_hit: false });
  pins.changed({ resource_kind: 'file_carriers', resource_id: 'other-topic' });
  assert.ok(!pins.timer);
  pins.changed({ resource_kind: 'edit_session', resource_id: 'carrier', pin_hit: true });
  assert.ok(pins.timer);
});

test('2077 an unclassified thumb or receipt cannot refresh a page-only topic', async t => {
  const page = { id: 'note', kind: 'page', title: 'Notes', scope_kind: 'topic', scope_id: topic,
    revision: 1, excerpt: 'First draft', edited_ms: 12345 };
  const { pins, calls } = setup(t, [page]);
  assert.ok(await pins.start());
  assert.equal(pins.watchMessages(), false);
  for (const kind of ['reaction', 'delivery', 'mark', 'edit', 'removal', 'withdrawal', 'question']) {
    pins.changed({ resource_kind: kind, resource_id: 'elsewhere', version: 1 });
    assert.ok(!pins.timer, kind);
  }
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(calls.length, 1);
  pins.changed({ resource_kind: 'memory', resource_id: page.id });
  assert.ok(pins.timer, 'the page itself must stay current');
});

test('2077 Wiki archive and restore recheck open receipt cards without reading the rail', async t => {
  const receipt = { wiki_id: 'routes', topic_id: topic, name: 'Routes' };
  let wiki = receipt;
  const reads = [];
  const { pins, calls } = renderedPins(t, [source('a', { kind: 'message' }), source('folded')], args => {
    reads.push(args.message_ids);
    return { items: [{ id: 'a', topic_id: topic, body: 'Routes', author_id: 'writer', revision: 1,
      stack_position: { root_id: 'a' }, ...(wiki && { wiki_done: wiki }) }] };
  });
  await pins.start();
  const [row] = pins.rows.values();
  await row.button.onclick();
  const change = { resource_kind: 'topic_knowledge', resource_id: topic };
  pins.changed({ ...change, resource_id: 'other' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads.splice(0), [['a']]);
  for (wiki of [undefined, receipt]) {
    pins.changed(change);
    pins.changed(change);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reads.splice(0), [['a']]);
    assert.equal(row.items.get('a').wiki_done, wiki);
  }
  pins.changed(change);
  pins.close(row);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, []);
  assert.equal(calls.length, 1);
  assert.ok(!pins.timer);
});
