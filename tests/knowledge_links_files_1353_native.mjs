import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, errors, exit } = fixtureControl(child);
const mixed = 'Garden-plans', deep = 'Older-drawings';
const pr = 'https://github.com/example/garden/pull/27', preview = 'https://example.invalid/preview/garden';
const notes = 'https://example.invalid/garden-notes';
async function fileBehindText(topic, count) {
  const receipt = await control({ method: 'item_757', action: 'knowledge_topic_with_files', topic,
    attachments: [{ name: 'Garden plan.txt', text: 'Plant the beans in May.' }] });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  const gap = await control({ method: 'item_757', action: 'knowledge_paged_files_gap', topic, count });
  assert.equal(gap.count, count);
}

try {
  const { origin } = await control({ method: 'ready' });
  await fileBehindText(mixed, 1500);
  await fileBehindText(deep, 4100);
  const receipt = await control({ method: 'agent_message', topic_id: mixed, operation_id: 'garden-links',
    sender: 'person', source: 'topic', body: '[Planting changes](' + pr + ') [Layout preview](' + preview +
      ') [Garden notes](https://example.invalid/preview/notes)' });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));

  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
    const look = engine === chromium ? 'black' : 'paper';
    const name = engine.name() + '-' + look;
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.setDefaultTimeout(10000);
    try {
      await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname !== '/api/view') return route.continue();
        const query = route.request().postDataJSON();
        if (query.name !== 'topic_links' || query.args.topic_id !== mixed) return route.continue();
        // The current Core can index previews and PRs. Only the future WEB row is simulated.
        const response = await route.fetch();
        const json = await response.json();
        for (const row of json.items) {
          if (row.url === 'https://example.invalid/preview/notes') Object.assign(row, { url: notes, kind: 'WEB' });
        }
        return route.fulfill({ response, json });
      });
      const open = async topic => {
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        await page.getByRole('tab', { name: /^Knowledge/ }).click();
        await page.locator('.knowledge-resources [data-key=images]:visible').waitFor();
      };
      const resources = page.locator('.knowledge-resources');
      const files = resources.locator('[data-key=images]');
      const links = resources.locator('[data-key=previews]');
      const file = files.getByRole('link', { name: 'Garden plan.txt', exact: true });
      await open(mixed);
      await file.waitFor();
      assert.equal(await files.locator('.sum').textContent(), '1');
      await links.getByRole('link', { name: 'Garden notes' }).waitFor();
      assert.deepEqual(await links.locator('a.outcome-link').evaluateAll(rows => rows.map(row => row.href)), [pr, preview, notes]);
      assert.equal(await links.locator('.sum').textContent(), '3');
      await resources.screenshot({ path: join(output, name + '-links-and-files.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('tab', { name: /^Feed/ }).click();
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await file.waitFor();
      await links.getByRole('link', { name: 'Planting changes' }).waitFor();
      assert.equal(await links.locator('a.outcome-link:visible').count(), 3);
      assert.ok(await resources.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await resources.screenshot({ path: join(output, name + '-narrow.png') });

      await open(deep);
      const older = files.getByRole('button', { name: 'Check older messages' });
      await older.waitFor();
      assert.doesNotMatch(await files.innerText(), /0\+|No files yet/);
      await files.screenshot({ path: join(output, name + '-older.png') });
      await older.click();
      await file.waitFor();
      assert.equal(await files.locator('.sum').textContent(), '1');
      await older.waitFor({ state: 'hidden' });
      assert.deepEqual(pageErrors, []);
      console.log(name, 'mixed links and 1500 / 4100 message gaps passed');
    } catch (error) {
      await page.screenshot({ path: join(output, name + '-failure.png') });
      throw error;
    } finally {
      await browser.close();
    }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
