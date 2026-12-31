// Run the same head driver from either checkout with OUT.json chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fixtureControl } from './fixture_control.mjs';
import { writeFile } from 'node:fs/promises';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2);
const build = pencilBuild(['outline-rail.mjs', 'outline-dossiers.mjs', 'attention.mjs']);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const runs = [];
let served;
try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  const busy = 't-' + 'a'.repeat(32), other = 't-' + 'b'.repeat(32);
  const [first, second] = await control({ method: 'navigation_topics',
    topics: [{ id: busy, title: 'Town hall' }, { id: other, title: 'Summer plans' }] });
  const star = async (receipt, starred) => {
    assert.equal(receipt.status, 'committed');
    const saved = await control({ method: 'stack_act', kind: 'message.star', operation_id: crypto.randomUUID(),
      sender: actor, message_id: receipt.result.message_id, args: { starred } });
    assert.equal(saved.status, 'committed', JSON.stringify(saved.error));
  };
  await star(first, true);
  await star(second, true);
  const unread = await control({ method: 'agent_message', operation_id: crypto.randomUUID(), source: 'topic',
    body: 'The meeting room is ready.', divergence_reason: 'A new report for the reader.', addressees: [actor] });
  assert.equal(unread.status, 'committed', JSON.stringify(unread.error));
  for (let index = 0; index <= 4; index++) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.addInitScript(scope => sessionStorage.setItem(
      'aim-next.outline-open.' + JSON.stringify(scope), JSON.stringify({ w1: true })), [instance_id, actor]);
    const reads = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/view') return;
      const { name, args } = request.postDataJSON();
      if (['attention', 'outline_star_pages', 'stars', 'image_stars', 'memory_stars'].includes(name))
        reads.push({ name, args, lane: request.headers()['x-aim-read-class'] });
    });
    const record = async opening => {
      if (opening === 'switch') {
        // An in-place switch has already reached the document's networkidle.
        // Start a fresh quiet interval after its scoped answer.
        let count;
        do {
          count = reads.length;
          await page.waitForTimeout(500);
        } while (count !== reads.length);
      } else await page.waitForLoadState('networkidle');
      await page.waitForFunction(() => /^\([1-9]/.test(document.title));
      runs.push({ index, opening, reads: reads.splice(0), title: await page.title() });
    };
    if (index === 4) {
      // Hold the old, empty projection until the live stream has announced
      // a star saved by another client. A later read must supply the link.
      await star(second, false);
      let socket, version, changed = false;
      page.on('websocket', ws => {
        if (new URL(ws.url()).pathname !== '/api/live') return;
        socket = ws;
        ws.on('framereceived', ({ payload }) => { version = JSON.parse(payload).browser_versions?.content; });
      });
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (changed || name !== 'outline_star_pages' || !args.topic_ids.includes(other)) return route.continue();
        changed = true;
        const response = await route.fetch();
        const old = (await response.json()).items.find(row => row.topic_id === other);
        assert.deepEqual(old.stars.items, []);
        const before = version;
        assert.ok(Number.isSafeInteger(before));
        const heard = socket.waitForEvent('framereceived', {
          predicate: ({ payload }) => JSON.parse(payload).browser_versions?.content > before, timeout: 10000,
        });
        await star(second, true);
        await heard;
        await route.fulfill({ response });
      });
      await page.goto(origin + '/?topic=' + busy);
      await page.locator('#outline .ol-dossiers[data-parent-topic-id="' + other + '"] a.ol-dossier').first().waitFor();
      assert.ok(changed);
      await record('changed');
      await context.close();
      continue;
    }
    await page.goto(origin + '/?topic=' + busy);
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#outline .ol-dossiers[data-parent-topic-id="' + busy + '"] a.ol-dossier').first().waitFor();
    served ??= await verifyPencilBuild(page, build);
    await record('cold');
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const attentionRead = page.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
      response.request().postDataJSON().name === 'attention' && response.request().postDataJSON().args.workspace_id === 'w1');
    await page.locator('#ol-topics-w1 a[data-topic-id="' + other + '"]').click();
    await page.waitForURL(url => url.searchParams.get('topic') === other);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
    await attentionRead;
    await record('switch');
    if (!index) {
      await page.goto(origin + '/?topic=t-' + '0'.repeat(32));
      await page.locator('#app-status').filter({ hasText: /./ }).waitFor();
      await record('unavailable');
    }
    await context.close();
  }
  await writeFile(out, JSON.stringify({ engine, served, runs }, null, 2) + '\n');
  for (const run of runs) {
    const attention = run.reads.filter(row => row.name === 'attention' && row.lane === 'foreground');
    const batches = run.reads.filter(row => row.name === 'outline_star_pages');
    console.log(engine, run.opening, JSON.stringify(attention.map(row => row.args)), batches.length);
    if (run.opening === 'changed') {
      assert.ok(run.reads.some(row => row.name === 'stars' && row.args.topic_id === other) ||
        batches.filter(row => row.args.topic_ids.includes(other)).length > 1, 'the change reached a fresh read');
      if (flag !== '--before') assert.ok(batches.filter(row => row.args.topic_ids.includes(other)).length <= 2,
        'one live change can require one replacement batch');
      continue;
    }
    if (flag === '--before') continue;
    assert.deepEqual(attention.map(row => row.args), [run.opening === 'unavailable' ? {} : { workspace_id: 'w1' }]);
    if (run.opening === 'cold') {
      const ids = batches.flatMap(row => row.args.topic_ids);
      assert.ok(ids.includes(busy) && ids.includes(other));
      assert.equal(new Set(ids).size, ids.length, 'each visible topic occurs once on a quiet opening');
    }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
