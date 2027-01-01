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
  assert.deepEqual(events, [{ topicId: 't', pin, pinned: false, changed: true }]);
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
