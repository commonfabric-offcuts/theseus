import { pinAttempt } from './src/pins-load.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { menuActions } from './src/menu-actions.mjs';
import { attachmentToPin, pinIsSaved, pinTarget } from './src/pin-targets.mjs';
import { writePin } from './src/pin-write.mjs';

test('pin projections separate a thread, its message, and individual files', () => {
  const picture = attachmentToPin('m', { id: 'one', inline: true, content_type: 'image/png' });
  const file = attachmentToPin('m', { id: 'two', inline: false, content_type: 'image/png' });
  const saved = [picture, { kind: 'message', id: 'm' }];
  assert.deepEqual(pinTarget('t', picture), { topic_id: 't', message_id: 'm', attachment_id: 'one' });
  assert.deepEqual(pinTarget('t', { kind: 'page', id: 'p' }), { topic_id: 't', item_id: 'p' });
  assert.equal(file.kind, 'file');
  assert.equal(pinIsSaved(saved, file), false);
  assert.equal(pinIsSaved(saved, { kind: 'dossier', id: 'm' }), false);
  assert.equal(pinIsSaved(saved, picture), true);
  assert.equal(pinIsSaved(saved, { kind: 'message', id: 'm', attachment_id: null }), true);
});

test('a pin retry keeps its operation and announces only the matching receipt', async (t) => {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => { globalThis.window = previous; });
  const events = [], commands = [];
  window.addEventListener('clew:pins', event => events.push({ topicId: event.detail, ...event.pinChange }));
  const pin = { kind: 'file', id: 'm', attachment_id: 'one' };
  const bootstrap = { instance_id: 'board', actor: 'reader',
    authority: { authority_id: 'authority', authority_epoch: 1 } };
  const api = { async command(request) {
    commands.push(request);
    if (commands.length === 1) throw Error('Reply lost');
    const result = { ...request.target, ...request.args, changed: true };
    if (commands.length === 2) result.attachment_id = 'other';
    return { instance_id: bootstrap.instance_id, operation_id: request.operation_id,
      kind: request.kind, status: 'committed', recorded: true, result };
  } };
  const set = () => writePin({ bootstrap, api }, new AbortController().signal, () => true, 't', pin, false);
  await assert.rejects(set, /Unconfirmed/);
  await assert.rejects(set, /Unconfirmed/);
  assert.deepEqual(events, []);
  await set();
  assert.equal(new Set(commands.map(command => command.operation_id)).size, 1);
  assert.deepEqual(events, [{ topicId: 't', pin, pinned: false, changed: true, order: pinAttempt(commands[0]) }]);
});

test('a menu read taken before Undo cannot confirm a reopened menu', async (t) => {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => { globalThis.window = previous; });
  const reads = [];
  const bootstrap = { instance_id: 'board', actor: 'reader',
    authority: { authority_id: 'authority', authority_epoch: 1 } };
  const api = { view() {
    const result = Promise.withResolvers();
    reads.push(result);
    return result.promise;
  } };
  const { readPins } = menuActions({ bootstrap, api }, new AbortController().signal, () => true);
  const beforeUndo = readPins('t');
  assert.equal(beforeUndo, readPins('t'));
  window.dispatchEvent(new CustomEvent('clew:pins', { detail: 't' }));
  const reopened = readPins('t');
  assert.notEqual(reopened, beforeUndo);
  assert.equal(reads.length, 2);
  reads[0].resolve({ instance_id: 'board', topic_id: 't', pins: [] });
  await Promise.resolve();
  assert.equal(readPins('t'), reopened);
  const afterUndo = { instance_id: 'board', topic_id: 't', pins: [{ kind: 'dossier', id: 'm' }] };
  reads[1].resolve(afterUndo);
  assert.deepEqual(await Promise.all([beforeUndo, reopened]), [afterUndo, afterUndo]);
});

function pinWriter(t, id) {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => { globalThis.window = previous; });
  const events = [], sends = [];
  window.addEventListener('clew:pins', event => events.push(event.pinChange));
  const bootstrap = { instance_id: 'board', actor: 'reader',
    authority: { authority_id: 'authority', authority_epoch: 1 } };
  const api = { command(request) {
    const { promise, resolve, reject } = Promise.withResolvers();
    sends.push({ request, lose: () => reject(Error('Reply lost')), commit: () => resolve({
      instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
      status: 'committed', recorded: true, result: { ...request.target, ...request.args, changed: true },
    }) });
    return promise;
  } };
  const send = pinned => writePin({ bootstrap, api }, new AbortController().signal, () => true,
    't', { kind: 'message', id }, pinned);
  return { send, sends, events };
}

for (const first of [true, false]) {
  const action = first ? 'Pin' : 'Unpin';
  test('a delayed ' + action + ' preserves the newer opposite retry and suppresses duplicate presses', async t => {
    const { send, sends, events } = pinWriter(t, 'retry-' + action);
    const earlier = send(first);
    assert.equal(await send(first), undefined);
    const later = send(!first);
    assert.deepEqual(sends.map(s => s.request.args.pinned), [first, !first]);
    assert.equal(await send(!first), undefined);
    assert.equal(sends.length, 2);
    sends[1].lose();
    await assert.rejects(later, /Unconfirmed/);
    sends[0].commit();
    assert.equal(await earlier, undefined);
    assert.deepEqual(events, []);
    const retry = send(!first);
    assert.equal(sends[2].request.operation_id, sends[1].request.operation_id);
    sends[2].commit();
    await retry;
    assert.deepEqual(events.map(e => e.order), [pinAttempt(sends[1].request)]);
    assert(events[0].order > pinAttempt(sends[0].request));
  });
}

test('after Unpin commits, a new Pin survives the old Pin receipt', async t => {
  const { send, sends, events } = pinWriter(t, 'again');
  const old = send(true), unpin = send(false);
  assert.equal(sends.length, 2);
  sends[1].commit();
  await unpin;
  const again = send(true);
  assert.equal(sends.length, 3);
  assert.notEqual(sends[2].request.operation_id, sends[0].request.operation_id);
  sends[0].commit();
  assert.equal(await old, undefined);
  assert.equal(await send(true), undefined);
  assert.equal(sends.length, 3);
  assert.deepEqual(events.map(e => e.pinned), [false]);
  sends[2].lose();
  await assert.rejects(again, /Unconfirmed/);
  const retry = send(true);
  assert.equal(sends[3].request.operation_id, sends[2].request.operation_id);
  sends[3].commit();
  await retry;
  assert.deepEqual(events.map(e => e.pinned), [false, true]);
});

for (const first of [true, false]) {
  test('two lost replies need a fresh ' + (first ? 'Pin' : 'Unpin') + ' on reversal', async () => {
    const receipts = new Map();
    let state = !first;
    const bootstrap = { instance_id: 'board', actor: 'reader',
      authority: { authority_id: 'authority', authority_epoch: 1 } };
    const api = { async command(request) {
      // Core replays an old receipt without repeating its state change.
      const { operation_id, instance_id, kind, args, target } = request;
      if (receipts.has(operation_id)) return receipts.get(operation_id);
      const changed = state !== args.pinned;
      state = args.pinned;
      const receipt = { operation_id, instance_id, kind, recorded: true, status: 'committed',
        result: { ...target, ...args, changed } };
      receipts.set(operation_id, receipt);
      if (receipts.size <= 2) throw Error('Lost after commit');
      return receipt;
    } };
    const press = () => writePin({ bootstrap, api }, new AbortController().signal, () => true,
      't', { kind: 'message', id: 'replay-' + first }, !state);
    await assert.rejects(press(), /Unconfirmed/);
    assert.equal(state, first);
    await assert.rejects(press(), /Unconfirmed/);
    assert.equal(state, !first);
    const saved = await press();
    assert.equal(saved.pinned, state);
    assert.equal(state, first);
    assert.equal(receipts.size, 3);
  });
}
