import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const width = Number(process.env.W ?? 1280);
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, width, held: [], refreshed: 0, pageErrors: [] };
const words = 'The field log is ready after the connection recovers.';
let browser, releaseChanges;

try {
  const { origin, token } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width, height: width < 760 ? 844 : 900 } });
  page.setDefaultTimeout(28_000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  let armed = false, allHeld;
  const admitted = new Promise(resolve => { allHeld = resolve; });
  const changesGate = new Promise(resolve => { releaseChanges = resolve; });
  await page.route('**/api/view', async route => {
    const req = route.request(), held = req.headers()['x-aim-fixture-read'];
    if (held) {
      report.held.push(held);
      if (report.held.length === 3) allHeld();
      return;
    }
    const { name, args } = req.postDataJSON();
    if (armed && name === 'changes' && args.cursor && args.scope.kind === 'topic') {
      report.refreshed++;
      await changesGate;
    }
    await route.continue().catch(() => {});
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.waitForLoadState('networkidle');
  const notice = page.locator('#updates-status[data-lagging]');
  await notice.waitFor({ state: 'hidden' });
  await page.evaluate(async token => {
    const { Api } = await import('/api.mjs');
    window.heldReadResults = [];
    for (const id of [1, 2, 3]) {
      const api = new Api(token, (url, options) => fetch(url, {
        ...options, headers: { ...options.headers, 'X-AIM-Fixture-Read': String(id) },
      }));
      void api.view('topic', { topic_id: 't1' }, { readClass: 'background' }).then(
        () => window.heldReadResults.push('answered'), error => window.heldReadResults.push(error.name));
    }
  }, token);
  let admissionTimeout;
  try {
    await Promise.race([admitted, new Promise((_, reject) => {
      admissionTimeout = setTimeout(() => reject(Error('All three fixture reads did not dispatch.')), 5000);
    })]);
  } finally { clearTimeout(admissionTimeout); }
  armed = true;
  const started = Date.now();
  await control({ method: 'agent_message', sender: 'fixture-notebook-agent', topic_id: 't1', join: true,
    operation_id: '1170-held-lane', body: words, whole_topic: true,
    post_args: { divergence_reason: 'Isolated stalled-read fixture.' } });
  const message = page.locator('#messages').getByText(words, { exact: true });
  assert.equal(await message.count(), 0);
  assert.equal(report.refreshed, 0, 'freshness waits behind the three held transports');
  await page.waitForFunction(() => window.heldReadResults.length === 3);
  report.releasedMs = Date.now() - started;
  assert.deepEqual(await page.evaluate(() => window.heldReadResults), ['AttemptError', 'AttemptError', 'AttemptError']);
  await notice.waitFor();
  report.noticeMs = Date.now() - started;
  assert.equal(await notice.locator('#updates-message').textContent(), 'Still catching up. Updates will appear automatically.');
  assert.equal(await notice.getByRole('button').count(), 0);
  assert.equal(await message.count(), 0);
  await page.screenshot({ path: join(output, 'lag.png') });
  armed = false;
  releaseChanges();
  await message.waitFor({ state: 'attached' });
  report.arrivedMs = Date.now() - started;
  await notice.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#updates-status').isVisible(), false);
  assert.ok(report.refreshed > 0);
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  releaseChanges?.();
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
