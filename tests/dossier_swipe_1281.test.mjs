import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';
import { contact } from '../web/api.mjs';
import { wheelSwipe, touchSwipe } from '../web/message-fold-swipe.mjs';
import { oneDossierSwipe } from '../web/one-dossier-swipe.mjs';
import { OneDossierWorkflow, OneDossierQueue } from '../web/one-dossier-workflow.mjs';

function swipe({ notices = false } = {}) {
  const actions = [];
  const doc = Object.assign(new EventTarget(), {
    defaultView: { innerHeight: 800, matchMedia: () => ({ matches: true }) },
    getSelection: () => null,
    getElementById: () => ({ querySelector: () => ({ cloneNode: () => doc.createElementNS() }) }),
    createElementNS: () => ({ setAttribute() {}, append() {} }),
    createElement: () => ({
      style: {}, setAttribute() {}, toggleAttribute() {},
      remove() { this.isConnected = false; },
      replaceChildren(icon, label) { this.label = label; },
    }),
  });
  let band;
  const section = Object.assign(new EventTarget(), {
    ownerDocument: doc, dataset: {}, style: {
      setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; },
    },
    getBoundingClientRect: () => ({ top: 40, bottom: 500, left: 300 }),
    before(node) { band = node; node.isConnected = true; },
  });
  const prepare = desktop => () => oneDossierSwipe(section, {
    desktop, prepareTrash: notices ? null : () => () => true, current: () => true,
    capture: node => ({ swipe: node, shift: node.style['--one-dossier-swipe-x'] }),
    putAway: ({ archived, trash, departure }) => {
      assert.equal(departure.swipe, section);
      assert.equal(departure.shift, section.style['--one-dossier-swipe-x']);
      if (band?.isConnected) assert.equal(departure.shift, band.style.width);
      actions.push(trash ? 'Trash' : archived ? 'Archive' : 'Dock');
    },
  });
  touchSwipe(section, prepare(false));
  let stamp = 0;
  const wheel = (deltaX, metaKey, shiftKey) => wheelSwipe(section, {
    target: section, timeStamp: (stamp += 16), deltaX, deltaY: 0, metaKey, shiftKey, preventDefault() {},
  }, prepare(true), x => x < 0, { release: true, strictVertical: true, allowMeta: true, commitAtThreshold: true });
  const touch = (type, x, metaKey = false, shiftKey = false) => {
    const points = [{ identifier: 1, clientX: x, clientY: 40 }];
    stamp += type === 'touchstart' ? 400 : 16;
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: stamp });
    section.dispatchEvent(Object.assign(event, {
      touches: type === 'touchend' ? [] : points, changedTouches: points, metaKey, shiftKey,
    }));
  };
  return { doc, actions, wheel, touch, label: () => band?.isConnected ? band.label : null };
}

test('1281 the exact swipe chord at commit chooses Dock, Archive or Trash only once', () => {
  for (const [meta, shift, action] of [[false, false, 'Dock'], [false, true, 'Dock'],
    [true, false, 'Archive'], [true, true, 'Trash']]) {
    const f = swipe();
    f.wheel(-40, meta, shift);
    assert.equal(f.label(), action === 'Dock' ? 'Close' : action);
    f.wheel(-41, meta, shift);
    f.wheel(-90, !meta, !shift);
    assert.deepEqual(f.actions, [action]);
  }
});

test('1383 an Option wheel swipe in Single Dossier folds through the third message with one Undo', async () => {
  const doc = Object.assign(new EventTarget(), {
    documentElement: { dataset: { foldOnSwipe: 'on' } }, getSelection: () => null,
  });
  const section = { isConnected: true, contains: node => node === target };
  const target = { closest: () => null };
  const items = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  const messages = new Map(items.map(item => [item.id, item]));
  const stack = { head: items[0], replies: items.slice(1) };
  const view = { enabled: true, root: 'a', section: () => section };
  const folded = new Set(), commands = [];
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    doc, list: { ownerDocument: doc }, singleDossierWorkflow: { view, sameSelection: () => () => true },
    gestureTarget: () => ({ found: { stack, section }, item: items[2], whole: false }),
    messages: () => messages, actsOf: id => ({ folded: folded.has(id) }),
    undos: [], settled() {}, say() {}, cardAct() {},
    async act(kind, item, args, also, { committed }) {
      commands.push([kind, item.id]);
      for (const [id] of also) folded.add(id);
      const result = { folds: also.map(([message_id]) => ({ message_id })) };
      await Promise.resolve();
      committed(result);
      return result;
    },
    setFold(item, on) { if (on) folded.add(item.id); else folded.delete(item.id); },
  });
  Object.defineProperty(feed, 'state', { value: { peeked: new Set() } });
  const wheel = (timeStamp, altKey) => feed.wheeled({
    target, timeStamp, deltaX: -92, deltaY: 0, altKey, preventDefault() {},
  });
  wheel(10, true);
  assert.deepEqual([...folded], ['a', 'b', 'c']);
  assert.deepEqual(commands, [['message.fold_through', 'c']]);
  assert.equal(feed.undo(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(folded.size, 0);
  wheel(510, false);
  assert.deepEqual([...folded], ['c']);
});

test('1281 holding or releasing Shift before the threshold updates the preview and commit', () => {
  const f = swipe();
  f.wheel(-50, true, false);
  assert.equal(f.label(), 'Archive');
  f.doc.dispatchEvent(Object.assign(new Event('keydown'), { metaKey: true, shiftKey: true }));
  assert.equal(f.label(), 'Trash');
  f.wheel(-10, true, false);
  assert.equal(f.label(), 'Archive');
  f.wheel(-22, true, true);
  assert.deepEqual(f.actions, ['Trash']);
  assert.equal(f.label(), null);
  const notices = swipe({ notices: true });
  notices.wheel(-90, true, true);
  assert.deepEqual(notices.actions, ['Archive']);
});

test('1281 modified touch uses the release chord and a cancelled drag never trashes', () => {
  const f = swipe();
  f.touch('touchstart', 10);
  f.touch('touchmove', 105, true, true);
  assert.equal(f.label(), 'Trash');
  f.touch('touchcancel', 105);
  assert.deepEqual(f.actions, []);
  f.touch('touchstart', 10);
  f.touch('touchmove', 105, true, true);
  f.touch('touchend', 105, true, false);
  assert.deepEqual(f.actions, ['Archive']);
  f.touch('touchstart', 10);
  f.touch('touchend', 105, true, true);
  assert.deepEqual(f.actions, ['Archive', 'Trash']);
});

test('1281 a queued Trash waits for confirmation and uses neither clear nor archive for the preview', async () => {
  for (const accepted of [false, true]) {
    const saving = Promise.withResolvers(), trashed = [], cleared = [];
    const view = {
      root: 'a', enabled: true, lastMessage: () => 'last',
      rows: () => ['b', 'c'].map(root_id => ({ root_id, unread: 1 })),
      open(root) { this.root = root; },
    };
    const flow = new OneDossierWorkflow({
      view, queue: new OneDossierQueue(), topic: 'topic', preloaded: () => true,
      clearNew: root => { cleared.push(root); return saving.promise; },
      archive: assert.fail, undo: () => () => {}, failed: assert.fail, leaving() {},
    });
    const first = flow.putAway();
    assert.equal(view.root, 'b');
    await flow.putAway({ trash: async center => {
      trashed.push(view.root);
      if (accepted) await center.commit({ trashed: true, trash_revision: 1 });
      return accepted;
    } });
    assert.deepEqual(trashed, []);
    saving.resolve(1);
    await first;
    assert.deepEqual(trashed, ['b']);
    assert.deepEqual(cleared, ['a']);
    assert.equal(view.root, accepted ? 'c' : 'b');
  }
});

test('1281 a busy Trash stays pending until the same operation is confirmed, with one Undo', async t => {
  const item = { id: 'b', topic_id: 'work', seq: 5, acts: {},
    stack_position: { root_id: 'b', at: { messages: 5 }, trash_revision: 0, trashed: false } };
  const sent = [], notices = [];
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }), viewer: 'reader', clock: () => 1,
    stackFor: () => ({ head: item, replies: [] }), messages: () => new Map([[item.id, item]]),
    pending: new Map(), made: new Map(), makes: 0, doubts: new Map(), notices: new Map(),
    standIns: new Map(), undos: [], chain: Promise.resolve(), settled() {}, arrange() {}, say() {},
    reread() {}, paintNotice() {}, dossierName: () => 'Orchard', press: { after: (_key, act) => act() },
    showDossierUndo: words => notices.push(words),
    commandOf(envelope) {
      sent.push(envelope);
      if (sent.length === 1) return { status: 'retryable', recorded: false };
      return { status: 'committed', operation_id: envelope.operation_id, recorded: true,
        result: { message_id: 'b', topic_id: 'work', through: 5, cleared_new: { through: 5, deliveries: 1, marks: 0 },
          changed: true, trashed: true, trash_revision: 1 } };
    },
  });
  const answered = contact.answered;
  t.after(() => { contact.answered = answered; feed.deafen(); });
  const view = { enabled: true, root: 'b', lastMessage: () => 'b', rows: () => [], clear() { this.root = null; } };
  const flow = new OneDossierWorkflow({ view, topic: 'work', queue: new OneDossierQueue(),
    failed: assert.fail });
  const moving = flow.putAway({ trash: feed.prepareSingleDossierTrash(view.root) });
  await feed.chain;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(flow.pending, true);
  assert.equal(view.root, 'b');
  assert.equal(feed.doubts.size, 1);
  assert.equal(notices.length, 0);
  contact.answered++;
  feed.askAgain();
  assert.equal(await moving, true);
  assert.equal(view.root, null);
  assert.deepEqual(sent, [sent[0], sent[0]]);
  assert.equal(feed.undos.length, 1);
  assert.deepEqual(notices, ['Moved “Orchard” to Trash']);
});

test('1281 a queued Trash cannot follow the swiped root into a new parent', async () => {
  const saving = Promise.withResolvers();
  const view = { enabled: true, root: 'a', lastMessage: () => 'last', rows: () => [{ root_id: 'b', unread: 1 }],
    open(root) { this.root = root; } };
  const feed = Object.create(StackFeed.prototype);
  const b = { id: 'b', seq: 5, stack_position: { root_id: 'b', trash_revision: 0, at: { messages: 5 } } };
  feed.messages = () => new Map([[b.id, b]]);
  let stack = { head: b, replies: [] };
  feed.stackFor = () => stack;
  feed.setTrash = assert.fail;
  const flow = new OneDossierWorkflow({ view, topic: 'topic', queue: new OneDossierQueue(),
    clearNew: () => saving.promise, preloaded: () => true, undo: () => () => {}, leaving() {},
    failed: assert.fail });
  const first = flow.putAway();
  assert.equal(view.root, 'b');
  await flow.putAway({ trash: feed.prepareSingleDossierTrash(view.root) });
  stack = { head: { id: 'c', stack_position: { root_id: 'c' } }, replies: [b] };
  saving.resolve(1);
  await first;
  assert.equal(view.root, 'b');
  assert.equal(flow.pending, false);
});

test('1281 queued Trash observes only the original replies and refuses a superseded choice', async () => {
  const feed = Object.create(StackFeed.prototype);
  const position = { root_id: 'b', trash_revision: 2, at: { messages: 5 } };
  const b = { id: 'b', seq: 5, stack_position: position };
  const messages = new Map([[b.id, b]]);
  feed.messages = () => messages;
  feed.stackFor = () => ({ head: b, replies: [] });
  const through = [];
  feed.setTrash = (item, trash, options) => {
    through.push(options.through);
    options.settle(true);
    return true;
  };
  const queued = feed.prepareSingleDossierTrash('b');
  messages.set('late', { id: 'late', seq: 6, stack_position: position });
  assert.equal(await queued(), true);
  assert.deepEqual(through, [5]);
  const superseded = feed.prepareSingleDossierTrash('b');
  position.trash_revision++;
  assert.equal(await superseded(), false);
  assert.deepEqual(through, [5]);
});

test('1281 confirmed Trash is absent from the next choice before the Dock refreshes', () => {
  const rows = [{ root_id: 'gone', unread: 2 }, { root_id: 'seen', unread: 0 }];
  const trashed = new Set(['gone']);
  const view = { enabled: true, root: null, rows: () => rows, registerWorkflow(callbacks) { this.callbacks = callbacks; } };
  const flow = new OneDossierWorkflow({ view, topic: 'work', queue: new OneDossierQueue(), trashedRoots: () => trashed });
  flow.start();
  assert.equal(flow.choices().next, null);
  assert.deepEqual(flow.rows(), [rows[1]]);
  assert.equal(view.callbacks.next(rows), null);
  trashed.clear();
  assert.equal(flow.choices().next.root_id, 'gone', 'Undo can immediately offer the restored dossier again');
});
