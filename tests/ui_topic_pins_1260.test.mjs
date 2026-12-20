import assert from 'node:assert/strict';
import test from 'node:test';
import { ReadThrough, sightingArgs } from '../web/read-through.mjs';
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
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
  f.pins.nameOf = id => id;
  f.pins.displayRules = () => [];
  f.pins.read = async (name, args, options) => name === 'topic_messages'
    ? { instance_id: instance, topic_id: topic, next_cursor: null, ...messages(args) }
    : read(name, args, options);
  return f;
}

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

test('one message footer follows summary changes, leaves modified clicks alone and expires on close', async t => {
  const record = source('b', { kind: 'message', root_id: 'a', replies: 0 });
  let reads = 0;
  const f = renderedPins(t, [record], () => {
    reads++;
    return { items: [{ id: 'b', topic_id: topic, author_id: 'writer', stack_position: { root_id: 'a' },
      body: 'The route', preview: true, attachments: [{ id: 'map' }] }] };
  });
  // The preview cue is inserted after the message words.
  const create = f.pins.doc.createElement;
  f.pins.doc.createElement = tag => Object.assign(create(tag), {
    after(node) { this.parent.insertBefore(node, this.parent.children[this.parent.children.indexOf(this) + 1]); },
  });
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
