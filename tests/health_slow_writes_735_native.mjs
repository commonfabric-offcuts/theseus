import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_HEALTH_ENGINE === 'webkit' ? webkit : chromium;
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser, page;

try {
  const { origin } = await control({ method: 'ready' });
  const health = action => control({ method: 'health_write_fixture', action });
  const release = await health('configure');
  browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const dark = process.env.AIM_HEALTH_THEME !== 'light';
  const width = Number(process.env.AIM_HEALTH_WIDTH ?? 1280);
  page = await browser.newPage({ colorScheme: dark ? 'dark' : 'light', viewport: { width, height: 900 } });
  if (!dark) await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin + '/?health');
  await page.locator('.health-top').waitFor();
  const incident = page.locator('[data-key=database-write-incident]');
  assert.equal(await incident.count(), 0);
  const { hold_ms } = await health('hold');
  assert.ok(hold_ms >= 1500, String(hold_ms));
  await incident.waitFor({ timeout: 15_000 });
  const amount = hold_ms.toLocaleString('en-US');
  const summary = await incident.locator('summary').textContent();
  assert.ok(summary.includes(`Core command held the database for ${amount} ms`), summary);
  assert.ok((await page.locator('.health-top').textContent()).includes(amount));
  assert.equal(await page.locator('#health-link').evaluate(link => link.classList.contains('red')), true);
  await incident.locator('summary').click();
  const releaseLink = incident.getByRole('link', { name: 'Release 735' });
  const target = new URL(await releaseLink.getAttribute('href'), origin + '/');
  assert.equal(target.searchParams.get('topic'), 't1');
  assert.equal(target.searchParams.get('message'), release.message_id);
  assert.match(await incident.textContent(), /It clears after ten minutes with no write over 500 ms\./);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await incident.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'slow-write-health.png'), animations: 'disabled' });

  const recovered = await health('clear');
  assert.equal(recovered.status, 'settled');
  await incident.waitFor({ state: 'detached' });
  assert.equal(await page.locator('#health-link').evaluate(link => link.classList.contains('red')), false);
  assert.deepEqual(pageErrors, []);
  results.push({ width, dark, hold_ms, summary, recovered: recovered.status, pageErrors });
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  results.push({ error: error.stack });
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ results, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
