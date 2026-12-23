// A real dossier, with only the latest source request interrupted.
// Usage: node tests/dossier_end_1608_native.mjs OUTPUT chromium|webkit [control|overlap]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, side] = process.argv.slice(2);
const control = side === 'control', overlap = side === 'overlap';
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['app.mjs', 'message-menu.mjs', 'card-scroll.mjs', 'aim.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const fixture = fixtureControl(child);
const results = [];
try {
  const { origin, actor, agent } = await fixture.control({ method: 'ready' });
  for (const width of [1280, 390]) for (const colorScheme of ['dark', 'light']) {
    const phone = width === 390, id = [engine, width, colorScheme].join('-');
    const topic = 'reading-' + id;
    await fixture.control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
    const send = async (label, body, reply) => {
      const receipt = await fixture.control({ method: 'agent_message', operation_id: topic + '-' + label,
        topic_id: topic, source: 'topic', sender: agent, join: true, body,
        ...(reply ? { reply_to: reply, reply_without_quote: 'The field notes are relevant.', addressees: [actor], intent: 'tell' }
          : { divergence_reason: 'A separate dossier for each observation.' }) });
      assert.equal(receipt.status, 'committed');
      return receipt.result.message_id;
    };
    const root = await send('root', 'Notes from the coast');
    const body = Array.from({ length: 14 }, (_, i) =>
      'Survey ' + (i + 1) + '. We followed the trail east from the lighthouse. The water was calm and clear enough to see the rocky shelf below the pier.').join('\n\n');
    const last = await send('last', body, root);
    const mode = !overlap && colorScheme === 'dark' ? 'button' : phone ? 'focus' : 'hover';
    const row = { id, mode, lanes: [], faults: [] };
    results.push(row);
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone,
      colorScheme, reducedMotion: 'reduce' });
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => row.faults.push(e.message));
    const shot = name => page.screenshot({ path: join(out, id + '-' + name + '.png') });
    let deliver, releaseRetry;
    const retryHeld = new Promise(resolve => { releaseRetry = resolve; });
    const foreground = new Promise(resolve => { deliver = resolve; });
    try {
      await page.clock.install();
      const source = req => req.url().endsWith('/api/view') && req.postDataJSON()?.args?.source_ref?.id === last;
      await page.route('**/api/view', async route => {
        const req = route.request();
        if (!source(req)) return route.continue();
        const lane = req.headers()['x-aim-read-class'];
        row.lanes.push(lane);
        if (overlap && row.lanes.length === 4) await retryHeld;
        if (lane === 'background') return route.fulfill({ status: 503, json: {
          error: { code: 'SERVER_BUSY', message: 'The fixture read lane is busy.' },
        } });
        await foreground;
        return route.continue();
      });
      const miss = () => page.waitForResponse(r => source(r.request()) && r.status() === 503);
      const first = miss();
      await page.goto(origin + '/?topic=' + topic + '&message=' + root + '&land=dossier');
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator('#messages .message-card[data-id="' + last + '"][data-dossier-end]');
      const preview = card.locator(':scope > .message-preview');
      const show = card.getByRole('button', { name: 'Show all', exact: true });
      const retry = card.getByRole('button', { name: 'Retry', exact: true });
      const cue = card.locator(':scope > .message-preview-cue');
      const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const cut = () => preview.evaluate(node => node.scrollIntoView({ block: 'end', behavior: 'instant' }));
      await card.waitFor();
      await cut();
      await first;
      await settle();
      row.assets = await verifyPencilBuild(page, build);
      await cut(); await settle();
      await shot('quiet');
      if (control) {
        await page.clock.fastForward(41000);
        await settle();
        await cue.scrollIntoViewIfNeeded();
        await shot('stranded');
        assert.equal(await cue.isVisible(), true);
        assert.equal(await show.isVisible(), true);
        assert.deepEqual(row.lanes, ['background']);
        assert.equal(await card.getAttribute('data-whole'), null);
        console.log(id, 'control retained excerpt');
        continue;
      }
      assert.equal(await cue.isVisible(), false);
      assert.equal(await show.isVisible(), false);
      for (const ms of mode === 'button' || overlap ? [2000, 8000, 30000] : [2000]) {
        const step = overlap && ms === 30000 ? page.waitForRequest(source) : miss();
        await page.clock.fastForward(ms + 150);
        await step; await settle();
        if (ms === 2000) {
          const loading = card.getByText('Loading the rest…', { exact: true });
          await loading.waitFor();
          await loading.scrollIntoViewIfNeeded();
          assert.equal(await show.isVisible(), false);
          await shot('loading');
        }
      }
      if (mode === 'button') {
        await retry.waitFor();
        // Retry is inserted immediately. The menu paints Show all on the
        // next animation frame after observing the failed state.
        await show.waitFor({ state: 'visible' });
        await retry.scrollIntoViewIfNeeded();
        assert.equal(await show.isVisible(), true);
        if (phone) assert.ok((await retry.boundingBox()).height >= 44);
        await shot('failed');
      }
      const top = () => preview.evaluate(node => node.getBoundingClientRect().top);
      row.beforeIntent = await top();
      if (mode === 'button') await (phone ? retry.tap() : retry.click());
      if (mode === 'focus') await card.focus();
      if (mode === 'hover') {
        const point = await preview.boundingBox();
        await page.mouse.move(point.x + 20, Math.min(600, point.y + point.height - 25));
      }
      // Native focus may scroll the card into view. Isolate the effect of
      // replacing the excerpt by holding the response until focus settles.
      await settle();
      if (overlap) {
        // The third retry is still in flight at focus or hover. Only that
        // gesture may request one foreground read, without flashing Retry.
        assert.deepEqual(row.lanes, Array(4).fill('background'));
        await card.evaluate(node => {
          window.sawFailure = false;
          new MutationObserver(changes => {
            if (node.dataset.endRead === 'failed' || changes.some(change => change.oldValue === 'failed')) window.sawFailure = true;
          }).observe(node, { attributeFilter: ['data-end-read'], attributeOldValue: true });
        });
        const requested = page.waitForRequest(r => source(r) && r.headers()['x-aim-read-class'] === 'foreground');
        releaseRetry();
        await requested; await settle();
        assert.equal(await card.getAttribute('data-end-read'), 'loading');
        assert.equal(await retry.count(), 0);
        assert.equal(await show.isVisible(), false);
        assert.equal(await page.evaluate(() => window.sawFailure), false);
        await shot('overlap');
      }
      row.before = await top();
      deliver();
      await preview.getByText('Survey 14.', { exact: false }).waitFor();
      await settle();
      row.after = await top();
      await shot('whole');
      assert.ok(Math.abs(row.before - row.after) <= 2, JSON.stringify([row.before, row.after]));
      assert.equal(await retry.count(), 0);
      assert.equal(await show.isVisible(), false);
      assert.equal(await card.getAttribute('data-whole'), 'shown');
      await page.clock.fastForward(42000);
      await settle();
      assert.deepEqual(row.lanes, [...Array(mode === 'button' || overlap ? 4 : 2).fill('background'), 'foreground']);
      assert.deepEqual(row.faults, []);
      console.log(id, mode, row.lanes, row.before, row.after);
    } catch (error) {
      await shot('error').catch(() => {});
      console.error(id, row.lanes, row.faults);
      throw error;
    } finally { releaseRetry(); deliver(); await page.close(); }
  }
} finally {
  await browser.close();
  child.stdin.end();
  await fixture.exit;
  await writeFile(join(out, 'observations.json'), JSON.stringify(results, null, 2));
}
