import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
let browser;

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'tools_seed' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage(), faults = [], calls = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        const { name, args } = request.postDataJSON();
        if (name === 'search' || name === 'dossier_tag_names') calls.push({ name, args });
      });
      const activate = locator => phone ? locator.tap() : locator.click();
      await page.goto(origin + '/?workspace=w1');
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator('#topic-navigation');
      await section.waitFor();
      const position = async selector => page.locator(selector).evaluate(node => {
        const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom };
      });
      const tools = await position('#outcome-tools');
      if (phone) {
        assert.ok(tools.top >= (await position('#topic-navigation')).bottom);
        const tabs = page.locator('.outcome-tabs');
        assert.equal(await tabs.locator('button').count(), 3);
        await activate(tabs.getByRole('tab', { name: /^Agents/ }));
        await section.waitFor({ state: 'hidden' });
        await activate(tabs.getByRole('tab', { name: /^Topics/ }));
        await section.waitFor();
      } else {
        const agents = await position('#outcome-agents');
        assert.ok(tools.top >= agents.bottom, JSON.stringify({ agents, tools }));
        if (colorScheme === 'light') {
          const tabs = page.locator('.outcome-tabs');
          await page.setViewportSize({ width: 1100, height: 860 });
          await tabs.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: 1099, height: 860 });
          await tabs.waitFor();
          assert.ok((await position('#outcome-tools')).top >= (await position('#topic-navigation')).bottom);
          await page.setViewportSize({ width, height: 860 });
          await tabs.waitFor({ state: 'hidden' });
        }
      }
      assert.equal(await page.getByRole('region', { name: 'Tags', exact: true }).count(), 0);
      assert.deepEqual(calls.filter(read => read.name === 'dossier_tag_names'), []);
      await page.screenshot({ path: join(output, label + '-topics.png'), animations: 'disabled' });
      assert.deepEqual(faults, []);
      report.cases.push({ width, colorScheme, layout: true });
      console.log('PASS', label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'outcome-tabs-results.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 4);
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
