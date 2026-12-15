import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-timeline-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, pageErrors: [], cases: {} };
let browser;

try {
  const { origin } = await control({ method: 'ready' });
  const day = Date.parse(new Date().toISOString().slice(0, 10));
  const { page: wikiPage } = await control({ method: 'wiki_timeline_setup', day, plain_facts: true });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'UTC' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Harbor Plan', exact: true }).click();

  const frame = page.locator('.wiki-page-frame');
  await frame.getByRole('button', { name: /^Pier renovation/ }).click();
  const factCard = frame.locator('.wiki-fact-card-host .knowledge-card');
  for (const { section, button, rowSelector, wordSelector, readName, labelSuffix = '' } of [
    { section: 'Milestones', button: 'More rows', rowSelector: '.wiki-timeline > li',
      wordSelector: '.wiki-timeline-fact', readName: 'knowledge_page_view' },
    { section: 'Inspections', labelSuffix: '.', button: 'More facts', rowSelector: '.wiki-section-prose .wiki-prose-sentence',
      wordSelector: '.wiki-section-prose .wiki-prose-sentence', readName: 'knowledge_page' },
  ]) {
    const result = report.cases[section] = {};
    const rows = frame.locator(rowSelector);
    const words = frame.locator(wordSelector).filter({ visible: true });
    await frame.getByRole('tab', { name: section, exact: true }).click();
    const more = frame.getByRole('button', { name: button, exact: true });
    await more.waitFor();
    assert.equal(await rows.count(), 20, section);
    await more.click();
    await rows.nth(23).waitFor();
    await more.waitFor({ state: 'hidden' });
    assert.equal(await rows.count(), 24, section);

    const latest = section + ' logged';
    await control({ method: 'wiki_timeline_add', page: wikiPage, section, key: section + '-more', words: latest, day });
    await frame.getByRole('button', { name: latest + labelSuffix, exact: true }).waitFor();
    result.rowsAfterRefresh = await rows.count();

    const held = words.nth(2);
    await held.scrollIntoViewIfNeeded();
    const original = await held.elementHandle();
    const label = await original.textContent();
    const box = await held.boundingBox();
    const arrival = section + ' added during press';
    const newRow = frame.getByRole('button', { name: arrival + labelSuffix, exact: true });
    const pendingRefresh = page.waitForResponse(async response => {
      if (!response.url().endsWith('/api/view')) return false;
      const request = response.request().postDataJSON();
      if (request.name !== readName || request.args.page_id !== wikiPage || request.args.section !== section) return false;
      return (await response.json()).items?.some(item => item.words === arrival);
    });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      assert.equal((await control({ method: 'wiki_row_task_add', page: wikiPage, section,
        words: arrival, day: day - 2 * 86_400_000 })).status, 'committed');
      await (await pendingRefresh).finished();
      result.newRowVisibleDuringPress = await newRow.waitFor({ timeout: 1200 }).then(() => true, () => false);
      result.originalRowSurvived = await original.evaluate(node => node.isConnected);
    } finally {
      await page.mouse.up();
      await original.dispose();
    }
    await newRow.waitFor();
    result.rowsAfterHeldRefresh = await rows.count();
    result.releasedIntoCard = await factCard.locator('.knowledge-card-words').filter({ hasText: label })
      .waitFor({ timeout: 3000 }).then(() => true, () => false);
    const close = factCard.getByRole('button', { name: 'Close' });
    if (await close.isVisible()) await close.click();
  }
  for (const [section, mapped] of Object.entries(report.cases)) {
    assert.deepEqual(mapped, { rowsAfterRefresh: 25, newRowVisibleDuringPress: false,
      originalRowSurvived: true, rowsAfterHeldRefresh: 26, releasedIntoCard: true }, section);
  }
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  assert.equal(status.code, 0, errors());
}
