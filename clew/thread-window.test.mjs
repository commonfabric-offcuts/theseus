import assert from 'node:assert/strict';
import test from 'node:test';
import { threadWindows } from './src/thread-window.mjs';

function harness(t) {
  const session = { bootstrap: { instance_id: 'fixture', actor: 'reader' } };
  const life = new AbortController(), children = [], calls = [], notes = [];
  const page = {}, messages = { dataset: { threadId: 'root' } };
  globalThis.document = {
    getElementById: id => id === 'messages' ? messages : page, dispatchEvent() {},
  };
  globalThis.window = { open() {
    const child = { focused: 0, closed: false,
      focus() { this.focused++; }, close() { this.closed = true; },
      location: { href: 'about:blank', replace(url) { this.href = url; } },
      sessionStorage: { setItem(key, value) { child.ticket = JSON.parse(value); } },
    };
    children.push(child);
    return child;
  } };
  t.after(() => { life.abort(); delete globalThis.window; delete globalThis.document; });
  const windows = threadWindows(session, life.signal, (...args) => calls.push(args));
  const writer = Object.assign(async () => true, {
    target: { id: 'reply' }, journal: { writerId: 'writer' },
    field: { value: 'private', selectionStart: 1, selectionEnd: 4, selectionDirection: 'backward' },
  });
  const room = { signal: life.signal, place: { handoff: () => ({ id: 'first', top: 13 }) },
    handoff: () => ({ primary: writer, target: writer.target.id }) };
  const open = (id, root = 'root') => windows.open({ topic_id: 'topic', id, stack_position: { root_id: root } },
    room, page, () => !life.signal.aborted, text => notes.push(text));
  return { open, room, writer, calls, children, windows, page, notes };
}

test('two message IDs focus one window, including during the first save', async t => {
  const { open, room, calls, children, windows, page } = harness(t);
  const gate = Promise.withResolvers();
  room.keep = () => gate.promise;
  const opening = open('one');
  await open('two');
  assert.equal(children.length, 1);
  assert.equal(children[0].focused, 1);
  assert.equal(children[0].ticket, undefined);
  assert.equal(page.inert, true);
  gate.resolve(false);
  await opening;
  assert(children[0].closed);
  assert.equal(calls.length, 0);
  assert(!windows.away('topic', 'root'));
  assert.equal(page.inert, false);
  delete room.keep;
  await open('one');
  await open('two');
  assert.equal(children.length, 2);
  assert.equal(children[1].focused, 1);
  assert.equal(children[1].ticket.target, 'reply');
  assert.deepEqual(children[1].ticket.caret, [1, 4, 'backward']);
  assert(!JSON.stringify(children[1].ticket).includes('private'));
  assert(!children[1].location.href.includes('writer'));
  assert.equal(calls.length, 1);
  assert(windows.away('topic', 'root'));
  assert(windows.reserved('writer'));
  assert(!windows.reserved('different'));
});

test('moving another thread leaves the current writer untouched', async t => {
  const { open, room, children, calls, windows } = harness(t);
  room.handoff = () => assert.fail('unrelated writer accessed');
  await open('sibling', 'another');
  assert(windows.away('topic', 'another'));
  assert.equal(calls.length, 0);
  assert.equal(children[0].ticket.writer, undefined);
  assert.equal(children[0].ticket.target, 'sibling');
});

test('a switch or retirement during a strict save cannot open a stale writer', async t => {
  const { open, room, calls, children, notes } = harness(t);
  const pending = open('one');
  room.handoff = () => null;
  await pending;
  await open('two');
  assert.equal(calls.length, 0);
  assert.equal(notes.length, 2);
  assert(children.every(child => child.closed && !child.ticket));
});
