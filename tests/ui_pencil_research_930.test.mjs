import assert from 'node:assert/strict';
import test from 'node:test';
import { PencilResearch } from '../web/pencil-research.mjs';

test('a confirmed Research operation stays available until its actual topic opens', async () => {
  const rows = new Map(), writes = [];
  const binding = { instance_id: 'fixture', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 'e' } };
  const options = {
    bootstrap: binding,
    workspaceId: 'scope',
    storage: () => ({ getItem: key => rows.get(key), setItem: (key, value) => rows.set(key, value),
      removeItem: key => rows.delete(key) }),
    api: { command: async envelope => {
      writes.push(envelope);
      if (writes.length === 1) throw Error('Fixture dropped the response.');
      return { instance_id: 'fixture', operation_id: envelope.operation_id, kind: envelope.kind, recorded: true,
        status: 'committed', result: { topic: { id: 't-found' }, message_id: 'm-question' } };
    } },
  };
  const first = new PencilResearch(options);
  await assert.rejects(first.start('birds'), /could not be confirmed/);
  assert.deepEqual(first.recovery, { query: 'birds', confirmed: false });
  const recovered = new PencilResearch(options);
  const opened = await recovered.start('different input');
  assert.deepEqual(opened, { query: 'birds', topicId: 't-found', dossierId: 'm-question' });
  assert.deepEqual(writes[1], writes[0]);

  // A move refused by the page, or a different navigation, must not discard
  // either the committed destination or its durable operation.
  recovered.opened('t-unrelated');
  const nextPage = new PencilResearch(options);
  assert.deepEqual(nextPage.recovery, { query: 'birds', confirmed: true });
  assert.deepEqual(await nextPage.start('birds'), opened);
  assert.equal(writes.length, 2);
  nextPage.opened('t-found');
  assert.equal(nextPage.recovery, null);
});

test('Table Research recovers its original scope without consuming another Table or Pencil request', async () => {
  const storage = new Map();
  const writes = [];
  const options = {
    bootstrap: { instance_id: 'fixture', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 'e' } },
    workspaceId: 'outcome',
    storage: () => ({
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    }),
    api: { command: async request => {
      writes.push(request);
      if (writes.length === 1) throw Error('No reply');
      return { kind: request.kind, instance_id: request.instance_id, operation_id: request.operation_id,
        status: 'committed', recorded: true, result: { topic: { id: 't-found' }, message_id: 'm-ask' } };
    } },
  };
  const quotes = { wiki_id: 'wiki', page_id: 'page', section: 'Quotes' };
  await assert.rejects(new PencilResearch({ ...options, table: quotes }).start('Find suppliers'), /could not be confirmed/);
  assert.equal(new PencilResearch(options).recovery, null);
  assert.equal(new PencilResearch({ ...options, table: { ...quotes, section: 'Alternatives' } }).recovery, null);
  const retried = new PencilResearch({ ...options, table: quotes });
  assert.deepEqual(await retried.start('Other input'), { topicId: 't-found', dossierId: 'm-ask', query: 'Find suppliers' });
  assert.deepEqual(writes[0].args, { query: 'Find suppliers', table: quotes });
  assert.deepEqual(writes[1], writes[0]);
});
