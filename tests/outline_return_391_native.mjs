import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const { AIM_TEST_PASSKEY_PYTHON, AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING } = process.env;
assert.ok(AIM_TEST_PASSKEY_PYTHON && AIM_PLAYWRIGHT_CORE && AIM_CHROME_FOR_TESTING);
const outcomePage = process.argv.includes('--outcome');
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--outline-return'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const stopped = once(fixture, 'exit');
const replies = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();

async function receive() {
  const { done, value } = await replies.next();
  assert.equal(done, false, 'The isolated fixture is still running.');
  const reply = JSON.parse(value);
  assert.equal(reply.error, undefined);
  return reply;
}
async function control(operation, args = {}) {
  fixture.stdin.write(JSON.stringify({ operation, ...args }) + '\n');
  return (await receive()).value;
}
async function visibility(page, state) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    Object.defineProperty(document, 'hidden', { value: value === 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

let browser;
try {
  const { local, origin: people, topic, topics, viewer } = await receive();
  const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  const otherTopic = Object.values(topics).find(item => item.id !== topic).id;
  let title = 'Outline first page', revision = 1;
  for (const [door, origin] of Object.entries({ local, people })) {
    const context = await browser.newContext({ ignoreHTTPSErrors: door === 'people' });
    try {
      if (door === 'people') await context.addCookies([{
        url: origin, name: '__Host-theseus-session', value: await control('return_session', { person: viewer }),
        secure: true, httpOnly: true, sameSite: 'Lax',
      }]);
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      let feed, sequence = null;
      page.on('websocket', socket => {
        if (new URL(socket.url()).pathname !== '/api/live') return;
        feed = socket;
        socket.on('framereceived', ({ payload }) => {
          const observed = JSON.parse(payload).seq;
          if (Number.isSafeInteger(observed)) sequence = observed;
        });
      });
      await page.goto(`${origin}/${outcomePage ? '?workspace=fixture' : `?topic=${topic}`}`);
      await page.locator('body[data-ready=true]').waitFor();
      const outline = page.locator('#outline');
      const disclosure = outline.locator('.ol-outcome[data-workspace-id="fixture"] .ol-disclosure');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
      const notebook = (id, words) => outline.locator(`.ol-pages[data-parent-topic-id="${id}"]`).getByText(words, { exact: true });
      await notebook(topic, title).waitFor();
      await notebook(otherTopic, 'Outline second page').waitFor();
      await page.waitForLoadState('networkidle');
      // The initial projection can discover new scopes after the first pane paint.
      await page.waitForTimeout(900);
      assert.ok(feed && Number.isSafeInteger(sequence), 'The live sequence is established before the return.');

      const reads = [], views = [];
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const { name, args } = request.postDataJSON();
        views.push({ name, scope: args.scope, checkpoint: Boolean(args.cursor) });
        if (name === 'stars' || name === 'memory_stars') reads.push([name, args.topic_id]);
      });
      const quietAt = sequence;
      await visibility(page, 'hidden');
      await visibility(page, 'visible');
      await page.locator('body[data-ready=true]:not([data-people-checking])').waitFor();
      // Give scheduled requests time to start before making the next commit.
      await page.waitForTimeout(750);
      assert.deepEqual(reads, [], `${door}: a quiet return makes no starred reads (${quietAt}→${sequence}; ${JSON.stringify(views)})`);

      await visibility(page, 'hidden');
      const before = sequence;
      const heard = feed.waitForEvent('framereceived', {
        predicate: ({ payload }) => JSON.parse(payload).seq > before, timeout: 12_000,
      });
      title = `Outline first page after ${door} return`;
      await control('revise_outline_page', { title, revision: revision++ });
      await heard;
      assert.deepEqual(reads, [], `${door}: the hidden view has no starred reads`);
      await visibility(page, 'visible');
      await notebook(topic, title).waitFor();
      assert.ok(reads.length > 0);
      assert.deepEqual([...new Set(reads.map(read => JSON.stringify(read)))], [JSON.stringify(['memory_stars', topic])]);
      console.log(`${door}, ${outcomePage ? 'outcome' : 'topic'}: no starred reads on quiet return; only the changed Notebook row refreshed`);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const [status] = await stopped;
  assert.equal(status, 0);
}
