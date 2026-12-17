// Exercise the real act queue, status renderer and read fences with controlled Core answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { StackFeed } from '../web/stack-feed.mjs';
import { showLine } from '../web/lines.mjs';

function fixture({ folded = true, starred = false, revision = 1, before = false } = {}) {
  const item = { id: 'm', topic_id: 'work', seq: 14, body: 'Workshop notes', acts: { folded: before, fold_revision: 0 } };
  const messages = new Map([[item.id, item]]), writes = [], commands = [], reads = [];
  const line = {
    parentElement: { id: 'page-notices' }, ownerDocument: { createElement: () => ({ setAttribute() {} }) },
    dataset: {}, children: [], append(button) { this.children.push(button); },
    set textContent(value) { this.firstChild = value ? { textContent: value } : null; this.children = []; },
    get textContent() { return (this.firstChild?.textContent ?? '') + this.children.map(c => c.textContent).join(''); },
  };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    messages: () => messages, viewer: 'reader', instanceId: 'fixture', authority: () => ({}),
    clock: Date.now, pending: new Map(), made: new WeakMap(), makes: 0, chain: Promise.resolve(),
    notices: new Map(), reads: 0, noticeShown: '', line: () => line,
    status(text) { writes.push(text); showLine(line, text); },
    acted() {}, settled() {}, reread() { reads.push('refresh'); },
    commandOf: async envelope => {
      commands.push(envelope);
      return { status: 'rejected', recorded: true, error: { code: 'REVISION_CONFLICT' } };
    },
    readNamed: async (name, args) => {
      reads.push([name, args]);
      return { instance_id: 'fixture', topic_id: 'work', items: [{ message_id: 'm', seq: 14,
        acts: { folded, fold_revision: revision, starred, star_revision: +starred } }] };
    },
    hasOpenCardReply: () => false, paintMessageFold() {}, say() {}, remember() {}, arrange() {},
  });
  const state = { peeked: new Set(), reading: new Set(), landingPeeks: new Set() };
  Object.defineProperty(feed, 'state', { value: state });
  return { feed, item, line, writes, commands, reads, state };
}

test('a stale swipe after a reply and an already-saved unfold check one act without another write or a banner', async () => {
  for (const on of [true, false]) {
    const { feed, item, writes, commands, reads, state } = fixture({ folded: on, before: !on });
    if (on) for (const hold of Object.values(state)) hold.add(item.id);
    if (on) await feed.setFold(item, on, { focus: false });
    else await feed.act('message.fold', item, { folded: false });
    assert.equal(item.acts.folded, on);
    assert.equal(item.acts.fold_revision, 1);
    assert.equal(commands.length, 1);
    assert.deepEqual(reads, [['message_acts', { topic_id: 'work', cursor: 15, limit: 1 }]]);
    assert.deepEqual(writes, []);
    assert.ok(Object.values(state).every(hold => !hold.size));
  }
});

test('each local hold on an already saved fold yields to the swipe without a write', () => {
  for (const key of ['reading', 'landingPeeks', 'peeked']) {
    const { feed, item, state, commands } = fixture({ before: true });
    state[key].add(item.id);
    let paints = 0;
    feed.paintMessageFold = () => ++paints;
    assert.equal(feed.setFold(item, true, { focus: false }), true);
    assert.equal(paints, 1);
    assert.equal(state[key].size, 0);
    assert.deepEqual(commands, []);
  }
});

test('opposite or starred state explains the refusal until a later acts read, despite the close control', async () => {
  for (const starred of [false, true]) {
    const { feed, item, line, writes } = fixture({ folded: starred, starred, revision: 2 });
    const old = feed.reading('acts');
    await assert.rejects(feed.setFold(item, true), /did not commit/);
    old();
    assert.match(line.textContent, starred ? /Starred messages/ : /changed on another tab or device/);
    assert.ok(line.textContent.endsWith('×'));
    feed.paintNotice();
    assert.equal(writes.length, 1);
    feed.reading('acts')();
    assert.equal(line.hidden, true);
    assert.equal(line.textContent, '');
  }
});

test('a newer line survives resolution, even when its writer used the same words', () => {
  for (const next of ['Other work saved', 'Some words']) {
    const { feed, line } = fixture();
    feed.answered('fold', 'Some words', 'acts');
    const landed = feed.reading('acts');
    showLine(line, next);
    landed();
    assert.equal(line.textContent, next + '×');
  }
});

test('partial settlement updates only a line still owned by the feed', () => {
  for (const replaced of [true, false]) {
    const { feed, line } = fixture();
    feed.answered('fold', 'Fold failed', 'acts');
    feed.answered('thumb', 'Thumb failed', 'reaction:m');
    assert.equal(line.textContent, 'Fold failed Thumb failed×');
    if (replaced) showLine(line, 'Other work saved');
    feed.reading('acts')();
    assert.equal(line.textContent, replaced ? 'Other work saved×' : 'Thumb failed×');
    feed.reading('reaction:m')();
    assert.equal(line.textContent, replaced ? 'Other work saved×' : '');
  }
});

test('a newer saved revision wins over a late fold check and an unrelated read cannot confirm it', async () => {
  for (const missing of [true, false]) {
    const { feed, item, line } = fixture();
    const read = feed.readNamed;
    feed.readNamed = async (...args) => {
      const page = await read(...args);
      if (missing) page.items[0].message_id = 'older';
      else item.acts = { folded: false, fold_revision: 2 };
      return page;
    };
    await assert.rejects(feed.setFold(item, true), /did not commit/);
    assert.equal(item.acts.folded, false);
    assert.match(line.textContent, missing ? /could not check/i : /another tab or device/);
  }
});
