import assert from 'node:assert/strict';
import test from 'node:test';
import { readNamedMessagePages } from '../web/named-message-reads.mjs';
import { SheetDossier } from '../web/sheet-dossier.mjs';

const oversized = () => Object.assign(Error('The named messages cannot fit in one bounded response'),
  { details: { error: { code: 'VIEW_TOO_LARGE' } } });

test('named messages use one read when they fit and retry oversized halves in order', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e'], reads = [];
  const read = async batch => {
    reads.push(batch);
    if (batch.length > 2) throw oversized();
    return { items: batch.map(id => ({ id })) };
  };
  const pages = await readNamedMessagePages(ids, read);
  assert.deepEqual(reads, [ids, ['a', 'b'], ['c', 'd', 'e'], ['c'], ['d', 'e']]);
  assert.deepEqual(pages.flatMap(({ page }) => page.items.map(item => item.id)), ids);
  reads.length = 0;
  await readNamedMessagePages(ids.slice(0, 2), read);
  assert.deepEqual(reads, [['a', 'b']]);
});

test('an expired or non-size read never sends another batch', async () => {
  const sizeError = oversized(), refused = Object.assign(Error('Unavailable'), { code: 'FORBIDDEN' });
  let current = true, reads = 0;
  const cancelled = await readNamedMessagePages(['a', 'b'], async () => {
    reads++;
    current = false;
    throw sizeError;
  }, () => current);
  assert.equal(cancelled, null);
  assert.equal(reads, 1);
  await assert.rejects(readNamedMessagePages(['a', 'b'], async () => { throw refused; }), error => error === refused);
  await assert.rejects(readNamedMessagePages(['a'], async () => { throw sizeError; }), {
    message: 'This message is too large to open here.', code: 'VIEW_TOO_LARGE',
  });
});

test('oversized retained reaction reads keep all the replies and the window read fence', async () => {
  const signal = new AbortController().signal, flight = { signal }, calls = [];
  const ids = ['a', 'b', 'c', 'd'];
  const sheet = { flight, current: () => true, posted: { topicId: 'topic', rootId: 'root' },
    bootstrap: { instance_id: 'instance' }, api: { view: async (name, args, options) => {
      assert.equal(name, 'topic_messages');
      assert.equal(args.topic_id, 'topic');
      assert.deepEqual(options, { signal, readClass: 'background' });
      calls.push(args.message_ids);
      if (args.message_ids.length > 2) throw oversized();
      return { instance_id: 'instance', items: args.message_ids.map(id => ({
        id, topic_id: 'topic', stack_position: { root_id: 'root' }, reactions: { version: 1 },
      })) };
    } },
  };
  const updated = await SheetDossier.prototype.readRetainedReactions.call(sheet, ids, flight);
  assert.deepEqual(calls, [ids, ['a', 'b'], ['c', 'd']]);
  assert.deepEqual(updated.map(item => item.id), ids);
  assert.ok(updated.every(item => item.reactions.version === 1));
});
