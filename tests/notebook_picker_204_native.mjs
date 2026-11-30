import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const first = 'picker-planting', second = 'picker-cuttings';
  const bed = 'picker-bed', seeds = 'picker-seeds', cuttings = 'picker-cuttings-page';
  for (const [id, title, exists] of [[first, 'Planting', false], [second, 'Cuttings', true]]) {
    const opening = await control({ method: 'light_outcome', outcome: 'picker-garden', title: 'Garden notebook',
      exists, topic: { id, title } });
    assert.equal(opening.status, 'committed');
  }
  for (const [id, topic_id, title] of [[bed, first, 'Garden beds'], [seeds, first, 'Seed orders'], [cuttings, second, 'Lavender cuttings']]) {
    const receipt = await control({ method: 'agent_page', operation_id: 'create-' + id, item_id: id,
      topic_id, title, body: 'Notes about ' + title.toLowerCase() });
    assert.equal(receipt.status, 'committed');
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();
  const url = (topic, item) => origin + '/?' + new URLSearchParams({ topic, ...(item ? { page: item } : {}) });

  for (const [width, colorScheme] of [[1280, 'light'], [1280, 'dark'], [390, 'light'], [390, 'dark']]) {
    const label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const pending = new Map();
    page.on('request', request => {
      if (!['/api/view', '/api/command'].includes(new URL(request.url()).pathname)) return;
      let done;
      const finished = new Promise(resolve => { done = resolve; });
      pending.set(request, { finished, done });
    });
    const settle = request => {
      pending.get(request)?.done();
      pending.delete(request);
    };
    page.on('requestfinished', settle);
    page.on('requestfailed', settle);
    const sheet = page.locator('#new-message-sheet[open]');
    const picker = sheet.locator('#inline-note-page');
    const open = async (topic, available, expected = null) => {
      if (page.url() !== url(topic)) {
        // Let the current document finish its reads before replacing it.
        do {
          await Promise.all([...pending.values()].map(request => request.finished));
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        } while (pending.size);
        await page.goto(url(topic));
        await page.locator('body[data-ready=true]').waitFor();
      }
      await page.keyboard.press('Alt+n');
      await picker.waitFor();
      await picker.locator(`option[value="${available}"]`).waitFor({ state: 'attached' });
      if (expected !== null) await page.waitForFunction(value => document.querySelector('#inline-note-page')?.value === value,
        expected, { timeout: 5000 });
    };
    const close = async () => {
      await page.locator('#new-message-close').click();
      await sheet.waitFor({ state: 'hidden' });
    };
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await open(first, bed, '');
      await picker.selectOption(seeds);
      await close();
      await open(first, bed, seeds);
      await page.screenshot({ path: join(output, label + '-remembered.png'), animations: 'disabled' });
      await picker.selectOption('');
      await close();
      await open(first, bed, '');
      await picker.selectOption(seeds);
      await close();

      await open(second, cuttings, '');
      await picker.selectOption(cuttings);
      await close();
      await open(first, bed, seeds);
      await close();
      await open(second, cuttings, cuttings);
      await close();

      if (label === '390-dark') {
        const elsewhere = await context.newPage();
        elsewhere.setDefaultTimeout(8000);
        await elsewhere.goto(url(first, seeds));
        const note = elsewhere.locator('#notebook-sheet-dialog[open]');
        await note.getByRole('button', { name: 'This page', exact: true }).click();
        const deleted = elsewhere.waitForResponse(response => {
          const request = response.request();
          return request.method() === 'POST' && new URL(request.url()).pathname === '/api/command' &&
            request.postDataJSON()?.kind === 'memory.delete';
        });
        await elsewhere.getByRole('menuitem', { name: 'Delete page', exact: true }).click();
        const removal = await (await deleted).json();
        assert.equal(removal.status, 'committed', JSON.stringify(removal));
        await note.waitFor({ state: 'hidden' });
        const state = await control({ method: 'agent_view', actor, name: 'memory_status', args: { item_id: seeds } });
        assert.equal(state.deleted, true);
        await elsewhere.close();
        await page.bringToFront();
        await open(first, bed, '');
        assert.equal(await picker.locator(`option[value="${seeds}"]`).count(), 0);
        assert.equal(await picker.getByText('Unavailable page', { exact: true }).count(), 0);
        assert.equal(await sheet.locator('#inline-notice').textContent(), '');

        const field = sheet.locator('#inline-writing-body');
        await field.fill('A new page\n\nA card for later.');
        const created = page.waitForResponse(response => {
          const request = response.request();
          return request.method() === 'POST' && new URL(request.url()).pathname === '/api/command' &&
            request.postDataJSON()?.kind === 'memory.create';
        });
        await sheet.getByRole('button', { name: 'Start page', exact: true }).click();
        const receipt = await (await created).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        await page.waitForURL(url => url.searchParams.get('cards') === receipt.result.item_id);
        await page.getByRole('heading', { name: 'A new page', exact: true }).first().waitFor();
        await open(first, receipt.result.item_id, '');
        await close();
      }
      assert.deepEqual(errors, []);
      report.cases.push({ label, remembered: true, forgot: true, separateTopic: true, deletedFallback: label === '390-dark',
        createdPageKeepsNew: label === '390-dark' });
      console.log('PASS', label);
    } catch (error) {
      await page.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
