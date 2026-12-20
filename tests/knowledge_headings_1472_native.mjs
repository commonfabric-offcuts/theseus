// Run with AIM_PLAYWRIGHT_CORE and AIM_CHROME. Capture both engines even
// when a heading wraps so the failing layout can be compared with the fix.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const results = {}, failures = [];
const topic = 'Garden-notes';

function measure(shelf) {
  const overflow = node => Math.max(0, node.scrollWidth - node.clientWidth);
  const headings = [...shelf.querySelectorAll('.things-sec > summary')].map(head => {
    const label = head.querySelector('.things-section-name');
    // The Files count is inside the label. Measure the word independently.
    const word = document.createRange();
    word.selectNodeContents(label.firstChild);
    const count = head.querySelector('.sum');
    const add = head.querySelector('.notebook-create');
    const action = add.textContent.trim() || getComputedStyle(add, '::after').content.replaceAll('"', '');
    const title = word.getBoundingClientRect(), sums = [...count.getClientRects()];
    const button = add.getBoundingClientRect(), box = head.getBoundingClientRect();
    const overlaps = (a, b) => a.right > b.left && a.left < b.right && a.top < b.bottom && a.bottom > b.top;
    return {
      name: label.firstChild.textContent.trim().toUpperCase(), count: count.textContent, action,
      lines: word.getClientRects().length, height: label.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(label).lineHeight),
      overlaps: overlaps(title, button) || sums.some(sum => overlaps(title, sum) || overlaps(sum, button)),
      visible: title.width > 0 && sums.some(sum => sum.width > 0) && add.contains(document.elementFromPoint(
        button.left + button.width / 2, button.top + button.height / 2)),
      below: button.top >= title.bottom, width: box.width,
      overflow: Math.max(overflow(head), overflow(add), overflow(head.parentElement)),
    };
  });
  return { headings, overflow: Math.max(overflow(shelf), overflow(document.documentElement)) };
}

try {
  const { origin } = await control({ method: 'ready' });
  const receipt = await control({ method: 'item_757', action: 'knowledge_topic_with_files', topic,
    attachments: ['Planting.txt', 'Harvest.txt'].map(name => ({ name, text: 'Garden observations' })) });
  assert.equal(receipt.status, 'committed');
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic, count: 2 });
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
        const key = [engine.name(), width, look].join('-'), phone = width === 390;
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
          isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => failures.push(key + ' ' + error.message));
        try {
          await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
          await page.goto(origin + '/?topic=' + topic + (phone ? '' : '&page=knowledge-resource-' + topic + '-0'));
          await page.locator('body[data-ready=true]').waitFor();
          if (!phone) {
            const dock = page.locator('#notebook-sheet-dialog[open]').getByRole('button', { name: 'Side by side', exact: true });
            if (await dock.getAttribute('aria-pressed') !== 'true') await dock.click();
            await page.locator('body.notebook-docked').waitFor();
          }
          const tab = page.getByRole('tab', { name: /^Knowledge/ });
          if (phone) await tab.tap(); else await tab.click();
          const shelf = page.locator('.knowledge-resources');
          await shelf.locator('[data-key=images] .sum').filter({ hasText: /^2$/ }).waitFor();
          await shelf.locator('[data-key=notebook] .sum').filter({ hasText: /^2$/ }).waitFor();
          await shelf.locator('.link-create').waitFor();
          await shelf.evaluate(async el => {
            await document.fonts.ready;
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
          });
          await page.screenshot({ path: join(output, key + '.png'), animations: 'disabled' });
          const result = results[key] = await shelf.evaluate(measure);
          console.log(key, JSON.stringify(result));
          assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
          assert.equal(await page.locator('body.notebook-docked').count(), phone ? 0 : 1);
          assert.deepEqual(result.headings.map(h => [h.name, h.count, h.action]), [
            ['PAGES', '2', '+ New page'], ['FILES', '2', '+ Add file'], ['LINKS', '0', '+ Add link'],
          ]);
          assert.equal(result.overflow, 0);
          for (const heading of result.headings) {
            assert.ok(heading.visible, heading.name + ' must show the count and a reachable action');
            assert.equal(heading.lines, 1, heading.name + ' must stay on one line');
            assert.ok(Math.abs(heading.height - heading.lineHeight) < 1, heading.name + ' must fit one line box');
            assert.equal(heading.overlaps, false);
            assert.equal(heading.below, !phone, heading.name + ' action placement');
            assert.equal(heading.overflow, 0);
          }
          // Files nests the selection count in the label. Exercise its longest
          // display state without loading and selecting a hundred attachments.
          await shelf.locator('[data-key=images] .sum').evaluate(count => {
            count.dataset.dossierSelectionCount = '100 selected · limit 100';
          });
          const selection = await shelf.evaluate(measure);
          result.selectedFiles = selection.headings.find(h => h.name === 'FILES');
          assert.equal(result.selectedFiles.lines, 1);
          assert.equal(result.selectedFiles.overflow, 0);
          assert.equal(result.selectedFiles.overlaps, false);
          if (!phone) assert.ok(result.selectedFiles.height > result.selectedFiles.lineHeight + 1);
          assert.equal(selection.overflow, 0);
        } catch (error) {
          failures.push(key + ' ' + error.message);
          if (!results[key]) await page.screenshot({ path: join(output, key + '-failure.png') });
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'measurements.json'), JSON.stringify(results, null, 2));
}
assert.deepEqual(failures, []);
