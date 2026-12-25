import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, target] = process.argv.slice(2);
if (output) await mkdir(output, { recursive: true });
const engine = target === 'chromium' ? chromium : webkit;
const browser = await engine.launch(target === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'for-you-paging', count: 12 });
  assert.equal(seeded.rows.length, 12);
  for (const width of [402, 390, 320]) {
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, colorScheme,
        reducedMotion: 'reduce' });
      page.setDefaultTimeout(8000);
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      const layout = () => page.evaluate(() => {
        const row = document.querySelector('.phone-header-controls');
        if (!row || row.hidden) return null;
        const box = node => {
          const { x, right, y, width, height } = node.getBoundingClientRect();
          return { x, right, y, width, height, radius: getComputedStyle(node).borderRadius };
        };
        const chip = row.querySelector('.for-you-chip');
        return {
          width: document.documentElement.scrollWidth,
          row: box(row),
          actions: [...row.querySelectorAll('button:not(.for-you-chip)')].filter(button => !button.hidden)
            .map(button => ({ id: button.id, ...box(button) })),
          chip: chip && { ...box(chip), words: chip.innerText.trim().replace(/\s+/g, ' ') },
          eyebrow: box(document.querySelector('#workspace-name')),
          title: box(document.querySelector('#topic-title')),
        };
      });
      // The phone chip counts waits in the open topic. Open the one seeded above.
      await page.goto(origin + '/?topic=t-for-you-paging');
      await page.locator('body[data-ready=true] #topic-title').waitFor();
      assert.ok(await layout(), 'topic has a phone controls row');
      await page.locator('#phone-note').waitFor();
      await page.locator('.for-you-chip').waitFor();
      const displayed = await layout();
      assert.equal(displayed.width, width, 'page fits the viewport');
      assert.equal(displayed.row.height, 52);
      assert.deepEqual(displayed.actions.map(action => action.id), ['rail-open', 'phone-note', 'things-open']);
      for (const action of displayed.actions) {
        assert.equal(action.width, 44);
        assert.equal(action.height, 44);
        assert.equal(action.radius, '50%');
        assert.equal(action.y, displayed.chip.y);
      }
      const [left, note] = displayed.actions;
      assert.ok(left.right <= displayed.chip.x && displayed.chip.right <= note.x, 'chip sits between the two groups');
      assert.equal(displayed.chip.words, width === 320 ? '? 12' : '? 12 for you');
      assert.ok(displayed.eyebrow.y < displayed.title.y, 'outcome eyebrow precedes the title');
      if (output) await page.screenshot({ path: join(output, width + '-' + colorScheme + '.png') });

      const open = async (button, sheet, close) => {
        const control = page.locator(button);
        await control.tap();
        await page.locator(sheet).waitFor();
        assert.equal(await control.getAttribute('aria-expanded'), 'true');
        if (close) await page.locator(close).tap();
        else await page.keyboard.press('Escape');
        await page.locator(sheet).waitFor({ state: 'hidden' });
        await page.waitForFunction(selector => document.querySelector(selector).getAttribute('aria-expanded') === 'false', button);
      };
      await open('#rail-open', '#rail.open');
      await open('#things-open', 'html[data-things-open] #things', '#things-close');
      await open('.for-you-chip[aria-haspopup=dialog]', '#for-you-sheet[open]', '.for-you-sheet-close');
      await page.locator('#phone-note').tap();
      await page.locator('#new-message-sheet[open] #inline-kind-note-card[aria-selected=true]').waitFor();
      assert.equal(await page.locator('#phone-note').getAttribute('aria-expanded'), 'true');
      await page.locator('#new-message-close').tap();
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await page.locator('#phone-note[aria-expanded=false]:focus').waitFor();
      await page.locator('#things-open').tap();
      await page.locator('#things [data-key=dossiers] #new-message[aria-label="New dossier"]').tap();
      await page.locator('#new-message-sheet[open] #inline-kind-message[aria-selected=true]').waitFor();
      assert.equal(await page.locator('#things-open').getAttribute('aria-expanded'), 'false');
      await page.locator('#new-message-close').tap();

      await page.goto(origin + '/?conversation=w1');
      await page.locator('.phone-header-controls:not([hidden])').waitFor();
      await page.locator('body[data-ready=true] #things-open').waitFor();
      assert.deepEqual((await layout()).actions.map(action => action.id), ['rail-open', 'things-open']);
      assert.deepEqual(faults, []);
      results.push({ width, colorScheme, displayed });
      await page.close();
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
if (output) await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
