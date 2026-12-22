import assert from 'node:assert/strict';
import test from 'node:test';
import { Editor, restoreEditor } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { EditorSession } from '../web/session.mjs';
import { addressedTo, broadcasts } from '../web/at-names.mjs';
import { formatWords } from '../web/message-format.mjs';
import { document1178 } from './fixtures/angle_links_1178.mjs';
import { changeLinks, knowledgeLinks, withLinks, writingWords } from '../web/knowledge-draft.mjs';
import { imageBarrier } from '../web/upload-state.mjs';
import { Uploads } from '../web/uploads.mjs';
import { writingState } from '../web/writing-helpers.mjs';

const context = { instanceId: 'fixture', actor: 'person', kind: 'reply', sourceRef: { kind: 'topic', id: 't' }, topicId: 't' };
const editor = (fields = {}) => new Editor(context, { id: 'draft', revision: 2, generation: 'current', ...fields });
const page = { kind: 'page', name: 'Agenda', url: 'https://example.org/?topic=t&page=agenda' };
const link = { kind: 'link', name: 'Library', url: 'https://library.example.org/' };
const pageLine = '[Agenda](' + page.url + ')', linkLine = '[Library](' + link.url + ')';
const source = { kind: 'message', id: 'shared' };

function composer(e) {
  return Object.assign(Object.create(InlineComposer.prototype), {
    sheet: { open: true }, presentation: { editors: { reply: e } }, mode: 'message',
    pop: kind => kind === 'message', admits: () => true, selectedPost: () => null,
    canMoveDraft: () => true, field: { value: writingWords(e), focus() {}, setSelectionRange() {} },
    callbacks: { edit() {} }, paintChoice() {}, paintRecipients() {}, paintStatus() {},
    notice(error) { this.error = error || undefined; },
  });
}

test('a Knowledge chip is real writing, keeps To, and sends only the exact trailing lines', async () => {
  const e = editor({ addressees: ['Finn'], intent: 'tell' }), c = composer(e);
  assert.equal(writingState(e).sendDisabled, true);
  await c.popResource(page);
  await c.popResource(page);
  assert.equal(writingWords(e), '');
  assert.equal(e.saveTicket('save').draft.body, pageLine);
  assert.equal(writingState(e).sendDisabled, false);
  const words = 'Read this\n\n' + link.url + '\n';
  e.edit({ body: withLinks(words, knowledgeLinks(e)) });
  await c.popResource(link);
  assert.equal(writingWords(e), words);
  assert.equal(e.draft.body, words + '\n\n' + pageLine + '\n' + linkLine);
  changeLinks(e, [link]);
  assert.equal(writingWords(e), words);
  const sent = e.beginPrepare({ prepareOperationId: 'prepare', sendOperationId: 'send', submissionId: 'submission' });
  assert.equal(sent.snapshot.body, words + '\n\n' + linkLine);
  assert.deepEqual(sent.snapshot.addressees, ['Finn']);
  assert.deepEqual(knowledgeLinks(e), []);
});

test('a Knowledge URL fragment cannot address a person or broadcast the draft', async () => {
  const e = editor({ addressees: ['Ari'], intent: 'tell' }), c = composer(e);
  for (const name of ['Finn', 'everyone']) await c.popResource({ ...link, url: link.url + '#@' + name });
  assert.equal(e.draft.body, '[Library](' + link.url + '#\\@Finn)\n[Library](' + link.url + '#\\@everyone)');
  assert.deepEqual(addressedTo(e.draft.body, [{ id: 'Finn' }], e.draft.addressees), ['Ari']);
  assert.equal(broadcasts(e.draft.body), false);
  assert.equal(broadcasts('@everyone\n' + e.draft.body), true);
});

test('a named chip renders one literal label and the original URL without adding recipients', () => {
  const name = 'Pier [A] *Guide* _x_ ~y~ | \\ @Finn @everyone';
  const url = 'https://example.org/guide(v2)?part=4#@Finn';
  const body = withLinks('', [{ ...link, name, url }]);
  const host = formatWords(document1178().createElement('div'), body);
  assert.equal(host.textContent, name);
  assert.equal(host.querySelector('a').href, url);
  assert.equal(broadcasts(body), false);
  assert.deepEqual(addressedTo(body, [{ id: 'Finn' }], []), []);
});

test('a tile name cannot close unfinished inline code and hide a draft recipient', () => {
  const words = 'Check `line @Finn', name = 'Use `x`', e = editor({ body: words });
  const names = () => addressedTo(e.draft.body, [{ id: 'Finn' }], []);
  assert.deepEqual(names(), ['Finn']);
  changeLinks(e, [{ ...link, name }]);
  assert.deepEqual(names(), ['Finn']);
  const host = formatWords(document1178().createElement('div'), e.draft.body);
  assert.equal(host.querySelector('a').textContent, name);
  assert.equal(host.querySelector('a').href, link.url);
  changeLinks(e, []);
  assert.equal(e.draft.body, words);
});

test('reload matches only the original draft and URL, and Remove preserves all typed words', t => {
  const store = new Map(), previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key),
  } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous); else delete globalThis.sessionStorage; });
  const original = editor({ body: 'Before' });
  changeLinks(original, [link]);
  const { body } = original.draft;
  assert.equal(writingWords(editor({ body, generation: 'another' })), body);
  assert.equal(writingWords(editor({ body: 'Before ' + link.url })), 'Before ' + link.url);
  const restored = editor({ body });
  assert.equal(writingWords(restored), 'Before');
  assert.deepEqual(knowledgeLinks(restored), [link]);
  changeLinks(restored, []);
  assert.equal(restored.draft.body, 'Before');
  assert.equal(writingWords(editor({ body })), body);
});

test('a routed or Wiki draft cannot pick up a resource for a different destination', async () => {
  for (const wiki of [true, false]) {
    const e = editor({ body: 'Keep me', ...(wiki ? { wiki_subject: { page_id: 'w' } } : {}) });
    const c = composer(e);
    c.selectedPost = () => wiki ? null : { topicId: 'elsewhere' };
    await c.popResource(link);
    assert.match(c.error, /Review/);
    assert.equal(e.localVersion, 0);
    assert.equal(e.draft.body, 'Keep me');
  }
});

function fixture() {
  const e = editor(), p = {}, ready = { media_id: 'picture', instance_id: context.instanceId,
    state: 'ready', media_revision: 2, name: 'Pier.png', content_type: 'image/png', size_bytes: 40,
    inline: true, sha256: 'a'.repeat(64) };
  const reads = [];
  const session = { editor: e, authority: { authority_id: 'runtime', authority_epoch: 1 }, api: {
    view: async (name, args) => { reads.push([name, args]); return ready; },
    media: async (instance, attachment, carrier) => { reads.push([instance, attachment.id, carrier]); return { inline: true, blob: 'bytes' }; },
  } };
  const registry = { sessions: new Map([[e.key, session]]), runtime: { current: session.authority }, changed() {},
    isCurrent: (active, owner) => active === p && owner === e, bootstrap: { limits: { attachment_count: 1, attachment_bytes: 40 } } };
  return { e, p, ready, reads, session, registry, uploads: new Uploads(session, registry) };
}

test('shared pictures use the readable message for validation and preview, once per media ID', async () => {
  const { e, p, reads, uploads } = fixture();
  await uploads.reuse(p, 'picture', source, () => true);
  await uploads.reuse(p, 'picture', source, () => true);
  assert.equal(imageBarrier(e), null);
  assert.deepEqual(e.draft.attachments, [{ id: 'picture' }]);
  assert.equal(uploads.current().length, 1);
  assert.equal(await uploads.preview(uploads.current()[0].selection_id), 'bytes');
  assert.deepEqual(reads, [['media', { media_id: 'picture', source_ref: source }], ['fixture', 'picture', source]]);
  assert.deepEqual(uploads.current()[0].attempts, []);
});

test('an expired opening, changed cycle, unavailable file or full draft keeps all its writing', async () => {
  for (const reason of ['closed', 'cycle', 'removed', 'capacity', 'offline']) {
    const { e, p, ready, uploads, session, registry } = fixture();
    e.edit({ body: 'Original' });
    if (reason === 'removed') ready.state = 'removed';
    if (reason === 'capacity') registry.bootstrap.limits.attachment_bytes--;
    if (reason === 'offline') session.api.view = async () => { throw Error('Offline'); };
    const action = uploads.reuse(p, 'picture', source, () => reason !== 'closed');
    assert.ok(imageBarrier(e));
    if (reason === 'cycle') e.clientCycleId = 'next';
    await assert.rejects(action);
    assert.equal(imageBarrier(e), null);
    assert.deepEqual(e.draft.attachments, []);
    assert.equal(e.draft.body, 'Original');
  }
});

test('a frozen shared attachment keeps its own message through a new draft, recovery and correction', async () => {
  const { e, p, reads, uploads, session, registry } = fixture();
  await uploads.reuse(p, 'picture', source, () => true);
  const item = e.beginPrepare({ prepareOperationId: 'prepare', sendOperationId: 'send', submissionId: 'submission' });
  item.authority = session.authority;
  e.edit({ body: 'Next subject' });
  const restored = session.editor = restoreEditor(context, null, e.snapshot());
  const recovered = new Uploads(session, registry);
  session.api.bootstrap = async () => ({ instance_id: 'fixture', authority: session.authority });
  assert.equal(await recovered.previewSubmission(restored.submissions[0], { id: 'picture' }), 'bytes');
  await recovered.validateCorrection(restored.submissions[0]);
  assert.deepEqual(reads.slice(1), [['fixture', 'picture', source], ['media', { media_id: 'picture', source_ref: source }]]);
  assert.equal(restored.draft.body, 'Next subject');
});

test('a refused Send restores the shared file from the frozen selection into the empty box', async () => {
  const { e, p, reads, uploads, session } = fixture();
  await uploads.reuse(p, 'picture', source, () => true);
  const item = e.beginPrepare({ prepareOperationId: 'prepare', sendOperationId: 'send', submissionId: 'submission' });
  item.authority = session.authority;
  assert.equal(writingWords(e), '');
  item.status = 'refused';
  e.draft.generation = 'next';
  let checked;
  session.uploads = { importRetained: uploads.importRetained.bind(uploads),
    validateRetained: () => (checked = uploads.validateRetained()) };
  EditorSession.prototype.returnToBox.call(session, item);
  await checked;
  assert.equal(item.restoredWriting, true);
  assert.deepEqual(reads[1], ['media', { media_id: 'picture', source_ref: source }]);
  assert.equal(imageBarrier(e), null);
  assert.equal(await uploads.preview(uploads.current()[0].selection_id), 'bytes');
  assert.deepEqual(reads[2], ['fixture', 'picture', source]);
});

test('Discuss waits for the committed message, follows it once, and reuses a chip after Cancel', async () => {
  const e = editor(), c = composer(e), routes = [];
  let resolve;
  const receipt = new Promise(done => { resolve = done; });
  const item = { status: 'preparing' };
  Object.assign(c, {
    opening: Symbol(), kind: 'message', state: () => ({}), names: () => [], $: () => ({}),
    bar: { holdSend: () => false, close() {}, fold() {} }, naming: { sheet: { open: false } },
    root: { contains: () => false, ownerDocument: {} },
    sheet: { open: true, addEventListener(_, listener) { this.closed = listener; }, close() { this.open = false; this.closed(); } },
  });
  c.callbacks.send = () => { e.submissions.push(item); return receipt; };
  c.callbacks.pending = () => { assert.fail('Discuss may not leave for a pending card'); };
  await c.popResource(page, null, () => assert.fail('The first opening was cancelled'));
  c.opening = Symbol();
  await c.popResource(page, null, (id, current) => { if (current()) routes.push(id); });
  assert.deepEqual(knowledgeLinks(e), [page]);
  const sent = c.send();
  assert.equal(c.error, undefined);
  assert.equal(c.sheet.open, true);
  assert.deepEqual(routes, []);
  item.status = 'confirmed';
  item.receipt = { result: { message_id: 'new-id' } };
  c.published(item);
  resolve(item);
  await sent;
  assert.equal(c.error, undefined);
  assert.equal(c.sheet.open, false);
  assert.deepEqual(routes, ['new-id']);
});

test('a refusal, closed sheet, new opening or new writing cannot route a stale Discuss receipt', async () => {
  for (const reason of ['refusal', 'closed', 'new sheet', 'new words', 'detached']) {
    const e = editor(), c = composer(e);
    Object.assign(c, { kind: 'message', opening: Symbol(), bar: {}, naming: { sheet: {} } });
    await c.popResource(link, null, () => assert.fail(reason));
    const completion = { p: c.presentation, editor: e, opening: c.opening, version: e.localVersion,
      cycle: e.clientCycleId, openSent: c.resourceSent };
    if (reason === 'closed') c.sheet.open = false;
    if (reason === 'new sheet') c.opening = Symbol();
    if (reason === 'new words') e.edit({ body: 'Next subject' });
    await c.finishSend(completion, { status: reason === 'refusal' ? 'refused' : 'confirmed',
      detached: reason === 'detached', receipt: { result: { message_id: 'late' } } });
    assert.equal(c.sheet.open, reason !== 'closed');
  }
});

test('a refused send restores named Knowledge links after drawing the empty successor', () => {
  const e = editor({ body: 'Keep these words' });
  changeLinks(e, [page, link]);
  const item = e.beginPrepare({ prepareOperationId: 'prepare', sendOperationId: 'send', submissionId: 'submission' });
  assert.equal(writingWords(e), '');
  assert.deepEqual(knowledgeLinks(e), []);
  e.draft.generation = 'next';
  item.status = 'refused';
  assert.ok(e.restoreRefused(item));
  assert.equal(writingWords(e), 'Keep these words');
  assert.deepEqual(knowledgeLinks(e), [page, link]);
  assert.equal(e.draft.body, item.snapshot.body);
});
