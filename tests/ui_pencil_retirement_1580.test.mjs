import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PencilConversation } from '../web/pencil-conversation.mjs';
import { pencilShortcut } from '../web/pencil-keys.mjs';
import { parseRoute } from '../web/topic-navigation.mjs';

test('1580 topic Pencil has three modes and Option-C is unbound on both surfaces', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.deepEqual(Array.from(html.matchAll(/id="inline-kind-([^"]+)"[^>]*>([^<]+)/g), m => m[2]),
    ['Dossier', 'Note', 'Search']);
  assert.doesNotMatch(html, /inline-sheet-dossier|inline-conversation-/);
  for (const outcome of [false, true]) {
    const press = code => pencilShortcut({ altKey: true, code }, outcome);
    assert.equal(press('KeyC'), null);
    assert.equal(press('KeyD'), 'message');
    assert.equal(press('KeyM'), 'message');
    assert.equal(press('KeyS'), 'search');
  }
});

test('1580 the legacy outcome alias keeps the workspace identity and rejects unrelated keys', () => {
  const parse = query => parseRoute(new URL('https://example.invalid/?workspace=w1' + query));
  assert.deepEqual(parse('&legacy=1'), parse(''));
  for (const query of ['&legacy=0', '&legacy=1&topic=t1', '&legacy=1&legacy=1', '&extra=1'])
    assert.throws(() => parse(query));
});

const bootstrap = { instance_id: 'site', actor: 'author' };
const key = JSON.stringify(['pencil-conversation', 'site', 'author', 'source']);
const request = { instance_id: 'site', kind: 'message.post', operation_id: 'old', target: { topic_id: 'room' } };
const receipt = { instance_id: 'site', operation_id: 'old', kind: 'message.post', recorded: true, status: 'committed',
  result: { topic: { id: 'room' }, message_id: 'sent' } };

function fixture(t, old, answer) {
  const saved = new Map([[key, old]]);
  const selected = { request: { ...request, operation_id: 'selected' }, target: { topicId: 'other' }, writing: { body: 'Current draft' } };
  const reads = [];
  for (const [name, values] of [['sessionStorage', saved], ['localStorage', new Map([[key + '.selected', JSON.stringify(selected)]])]]) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value: {
      getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k),
    } });
    t.after(() => { if (prior) Object.defineProperty(globalThis, name, prior); else delete globalThis[name]; });
  }
  const api = { view: async (...args) => { reads.push(args); return answer; } };
  const pencil = new PencilConversation({ api, bootstrap, workspaceId: 'w1', sourceTopicId: 'source', changed() {} });
  return { saved, reads, pencil, selected };
}

test('1580 the old post is checked once and confirmation never clears the selected route', async t => {
  const { saved, reads, pencil, selected } = fixture(t, JSON.stringify({ request }), receipt);
  assert.equal(await pencil.earlierPost, null);
  assert.equal(saved.has(key), false);
  assert.deepEqual(pencil.pending, selected);
  assert.deepEqual(pencil.recoverWriting(), selected.writing);
  assert.deepEqual(pencil.savedPost(), selected);
  assert.deepEqual(reads, [['operation', { operation_id: 'old' }]]);
});

test('1580 mismatched or missing receipts preserve the old post and offer its outcome Conversation', async t => {
  for (const change of [{ recorded: false }, { status: 'rejected' }, { operation_id: 'other' },
    { instance_id: 'elsewhere' }, { kind: 'message.send' }, { result: { topic: { id: 'other' }, message_id: 'sent' } }]) {
    const old = JSON.stringify(request);
    const { saved, reads, pencil, selected } = fixture(t, old, { ...receipt, ...change });
    assert.equal(await pencil.earlierPost, '?conversation=w1');
    assert.equal(saved.get(key), old);
    assert.deepEqual(pencil.pending, selected);
    assert.equal(reads.length, 1);
  }
});

test('1580 late confirmation cannot remove a newer session entry', async t => {
  const { pencil, saved } = fixture(t, JSON.stringify(request), receipt);
  saved.set(key, 'newer');
  assert.equal(await pencil.earlierPost, null);
  assert.equal(saved.get(key), 'newer');
});

test('1580 no legacy post needs no extra read and no notice', async t => {
  const { reads, pencil } = fixture(t, null, receipt);
  assert.equal(await pencil.earlierPost, null);
  assert.deepEqual(reads, []);
});

test('1580 a confirmed post stays silent if storage will not let us clear it', async t => {
  const old = JSON.stringify(request);
  const { pencil, saved } = fixture(t, old, receipt);
  sessionStorage.removeItem = () => { throw Error('storage unavailable'); };
  assert.equal(await pencil.earlierPost, null);
  assert.equal(saved.get(key), old);
});

test('1580 unreadable legacy writing cannot be sent as the selected draft', async t => {
  const { pencil, reads, selected } = fixture(t, '{', receipt);
  assert.equal(await pencil.earlierPost, '?conversation=w1');
  assert.deepEqual(reads, []);
  assert.deepEqual(pencil.recoverWriting(), selected.writing);
});
