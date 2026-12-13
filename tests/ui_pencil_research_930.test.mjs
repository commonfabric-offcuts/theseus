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
