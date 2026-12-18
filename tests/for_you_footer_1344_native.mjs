import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const results = [];
const swatches = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white',
  'salmon', 'apricot', 'butter', 'sage', 'sky', 'lavender'];

function contrast(foreground, background) {
  const luminance = color => color.match(/\d+/g).slice(0, 3).map(n => n / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const [dark, light] = [foreground, background].map(luminance).sort((a, b) => a - b);
  return (light + .05) / (dark + .05);
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'for-you-outcome' });
    for (const look of ['black', 'paper']) {
      const name = engine.name() + '-' + look;
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
        colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
      page.setDefaultTimeout(10000);
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      // Retain the real scoped list, paging and scope changes. Vary only the three footer totals.
      let counts = [12, 119, 0];
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name !== 'for_you' || request.args.workspace_id !== 'w1') return route.continue();
        const response = await route.fetch();
        const answer = await response.json();
        [answer.elsewhere, answer.elsewhere_releases, answer.elsewhere_deadlines] = counts;
        await route.fulfill({ response, json: answer });
      });
      await page.goto(origin + '/?topic=t1');
      const panel = page.locator('.for-you-window');
      const footer = panel.locator('.floating-window-footer');
      const button = footer.locator('.for-you-scope-link');
      await panel.getByText('For you · 4', { exact: true }).waitFor();
      await panel.locator('.floating-window-title').click();
      await button.waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);

      // Move away from the right edge so the grip has room to reach the full width.
      const title = await panel.locator('.floating-window-title').boundingBox();
      await page.mouse.move(title.x + 32, title.y + 18);
      await page.mouse.down();
      await page.mouse.move(title.x - 128, title.y - 82, { steps: 5 });
      await page.mouse.up();
      async function measure(width, tag) {
        const delta = width - (await panel.boundingBox()).width;
        if (Math.abs(delta) >= 1) {
          const grip = await panel.locator('.floating-window-grip').boundingBox();
          await page.mouse.move(grip.x + 8, grip.y + 8);
          await page.mouse.down();
          await page.mouse.move(grip.x + 8 + delta - (width === 280 ? 10 : 0), grip.y + 8, { steps: 5 });
          await page.mouse.up();
        }
        await page.mouse.move(1, 1);
        await footer.screenshot({ path: join(output, name + '-' + tag + '-' + width + '.png') });
        const report = await footer.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const arrow = el.querySelector('.for-you-scope-arrow')?.getBoundingClientRect();
          const pieces = [...el.querySelectorAll('.for-you-count > *, .for-you-scope-arrow')];
          return {
            width: el.parentElement.getBoundingClientRect().width,
            labels: [...el.querySelectorAll('.for-you-count-label')].map(n => n.textContent),
            clipped: pieces.filter(n => {
              const r = n.getBoundingClientRect();
              return r.x < rect.x || r.right > rect.right || r.y < rect.y || r.bottom > rect.bottom ||
                n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1;
            }).map(n => n.textContent),
            arrowInset: arrow && rect.right - arrow.right,
            hit: [2, rect.width / 2, rect.width - 2].map(x =>
              Boolean(document.elementFromPoint(rect.x + x, rect.y + rect.height / 2)?.closest('.for-you-scope-link'))),
          };
        });
        results.push({ name, tag, ...report });
        assert.ok(Math.abs(report.width - width) < 1, JSON.stringify(report));
        assert.deepEqual(report.labels, ['other outcomes', 'releases', 'deadlines'].filter((_, i) => counts[i]));
        assert.deepEqual(report.clipped, []);
        assert.ok(report.arrowInset >= 16 && report.arrowInset < 28);
        assert.ok(report.hit.every(Boolean));
      }

      for (const width of [344, 324, 280]) await measure(width, 'mixed');
      const colors = await button.evaluate((el, swatches) => {
        const root = document.documentElement;
        const pair = node => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor];
        const token = document.createElement('span');
        token.style.cssText = 'background:var(--highlight);color:var(--highlight-ink)';
        el.append(token);
        const original = root.dataset.highlight;
        const palette = swatches.map(swatch => {
          root.dataset.highlight = swatch;
          const badge = el.querySelector('.for-you-waiting');
          return { swatch, rail: pair(token), count: pair(badge), mark: pair(badge.lastElementChild) };
        });
        token.remove();
        root.dataset.highlight = original;
        return { palette, notice: pair(el.querySelector('.unread-count')) };
      }, swatches);
      assert.ok(contrast(...colors.notice) >= 4.5);
      for (const entry of colors.palette) {
        assert.deepEqual(entry.mark, [...entry.count].reverse());
        entry.ratio = contrast(...entry.count);
        assert.deepEqual(entry.count, entry.rail, entry.swatch + ' uses the shared highlight and ink');
      }
      results.push({ name, ...colors });

      // Exercise the two edges, the badge, its label and the arrow on the same persistent button.
      for (const next of [[12,119,3], [0,119,3], [12,0,3], [0,0,3], [0,119,0], [12,0,0], [0,0,0]]) {
        const [waits, releases, deadlines] = counts;
        const words = [waits && '12 waiting on you in other outcomes', releases && '119 release notices elsewhere',
          deadlines && '3 comment deadlines elsewhere'].filter(Boolean).join(', ') + '. Show every outcome';
        await footer.getByRole('button', { name: words, exact: true }).waitFor();
        assert.equal(await footer.locator('button').count(), 1);
        await measure(280, counts.join('-'));
        const bounds = await footer.boundingBox();
        if (!deadlines) await page.mouse.click(bounds.x + (waits ? 2 : bounds.width - 2), bounds.y + bounds.height / 2);
        else if (waits && releases) await button.locator('.for-you-question-mark').click();
        else if (releases) await button.locator('.unread-count').last().click();
        else if (waits) await button.locator('.for-you-count-label').first().click();
        else await button.locator('.for-you-scope-arrow').click();
        await panel.getByText('For you · 82', { exact: true }).waitFor();
        counts = next;
        await footer.getByRole('button', { name: 'Only this outcome ›', exact: true }).click();
        await panel.getByText('For you · 4', { exact: true }).waitFor();
      }
      await footer.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  }
}
