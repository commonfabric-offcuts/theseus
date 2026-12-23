// Stall the real changes pass and refuse the next feed read on a local page.
// Observe both existing retry paths, with the Reader open and closed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['release-toasts.mjs', 'connection-panel.mjs', 'read-notices.mjs', 'freshness.mjs']);
const report = { engine, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const send = body => control({ method: 'agent_message', sender: actor, topic_id: 't1', whole_topic: true,
    operation_id: 'warning-' + body, body });
  const first = await send('Starting');
  assert.equal(first.status, 'committed');
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const reader of [false, true]) {
    const key = reader ? 'reader' : 'rail';
    const record = { key, changes: 0, attempts: [] };
    report.cases.push(record);
    page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => report.errors.push(e.message));
    const stalled = Promise.withResolvers();
    let phase = 'open';
    await page.route('**/api/view*', async route => {
      const req = route.request().postDataJSON();
      if (phase !== 'open' && req.name === 'changes' && req.args.scope.kind === 'topic') {
        record.changes++;
        if (phase === 'stall') {
          stalled.resolve();
          // Keep background updates stalled without severing the socket or
          // resetting the lag clock through an HTTP transport recovery.
          return route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY', message: 'Busy' } } });
        }
      }
      if (['fail', 'retry'].includes(phase) && req.name === 'topic_messages' && req.args.direction === 'after') {
        record.attempts.push(req);
        if (phase === 'fail') return route.fulfill({ status: 500,
          json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'Fixture refusal.' } } });
      }
      await route.continue().catch(() => {});
    });
    await page.goto(origin + '/?topic=t1' + (reader ? '&message=' + first.result.message_id : ''));
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    await page.waitForLoadState('networkidle');
    record.served = await verifyPencilBuild(page, build);
    const dot = page.locator((reader ? '#reader[open]' : '#rail') + ' .connection-dot');
    const panel = page.locator('.connection-panel');
    const checkLocal = async () => {
      assert.equal(await page.locator('.connection-toast, .read-notice').count(), 0);
      for (const host of ['#page-notices', '#reader-updates'])
        assert.doesNotMatch(await page.locator(host).textContent(), /Reconnecting|Still catching up|Updates delayed|Couldn’t refresh/);
    };
    await dot.waitFor();
    await dot.click();
    await panel.getByText('No warnings.').waitFor();
    phase = 'stall';
    assert.equal((await send(key)).status, 'committed');
    await Promise.race([stalled.promise, new Promise((_, reject) =>
      setTimeout(() => reject(Error('No changes pass')), 8000).unref())]);
    const start = Date.now();
    await panel.getByText('Still catching up').waitFor({ timeout: 28000 });
    record.lagMs = Date.now() - start;
    await checkLocal();
    await page.screenshot({ path: join(output, key + '-lag.png') });
    phase = 'resume';
    const before = record.changes;
    await panel.getByRole('button', { name: 'Retry updates' }).click();
    await panel.getByText('No warnings.').waitFor();
    assert.ok(record.changes > before);
    phase = 'fail';
    assert.equal((await send(key + 'feed')).status, 'committed');
    const feed = panel.locator('li').filter({ hasText: 'Couldn’t refresh the feed.' });
    await feed.waitFor();
    await checkLocal();
    await page.screenshot({ path: join(output, key + '-failed.png') });
    phase = 'retry';
    const count = record.attempts.length;
    await feed.getByRole('button', { name: 'Try again' }).click();
    await panel.getByText('No warnings.').waitFor();
    assert.ok(count >= 1 && record.attempts.length > count);
    for (const failed of record.attempts.slice(0, count)) {
      const retried = record.attempts.slice(count).find(read => read.args.audience === failed.args.audience);
      assert.deepEqual(retried, failed);
    }
    assert.equal(await dot.getAttribute('data-state'), 'good');
    await checkLocal();
    await page.keyboard.press('Escape');
    await dot.waitFor();
    assert.equal(await dot.evaluate(node => node === document.activeElement), true);
    if (reader) {
      await page.keyboard.press('Escape');
      await page.locator('#rail .connection-dot').waitFor();
    }
    await page.close();
    console.log(key, 'passed');
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}
