import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { traceRequests } from '../tools/walkthrough_fetch.mjs';

test('the application receives headers while the probe still waits for the body', async () => {
  const pending = { requests: [], commits: [] };
  let body;
  const win = { location: { href: 'http://127.0.0.1/' }, speedTrace: { reads: [] },
    fetch: async (_, { headers }) => {
      assert.equal(headers.get('X-Replay-Request'), String(pending.requests.length));
      return new Response(new ReadableStream({ start(controller) { body = controller; } }));
    } };
  traceRequests(win, pending);
  for (const fail of [false, true]) {
    const response = await win.fetch('/api/view', {});
    const row = pending.requests.at(-1);
    assert.equal(row.end, null);
    if (fail) {
      body.error(new Error('lost body'));
      await assert.rejects(response.text());
    } else {
      body.enqueue(new TextEncoder().encode('private'));
      body.close();
      assert.equal(await response.text(), 'private');
    }
    for (let i = 0; i < 50 && row.end == null; i++) await setImmediate();
    assert.ok(row.end != null && row.end >= row.start);
    assert.equal(Boolean(row.bodyFailed), fail);
    assert.ok(!JSON.stringify(pending).includes('private'));
  }
});
