import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, comparison] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME);
const controlRun = comparison === '--control';
const control = comparison && !controlRun ? JSON.parse(await readFile(comparison, 'utf8')) : {};
const longTitle = 'Cross-department refrigeration installation inspection paperwork';
const measurements = {};
await mkdir(output, { recursive: true });

const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
try {
  const { origin } = await fixture.control({ method: 'ready' });
  const { named, bare } = await fixture.control({ method: 'for-you-link-pills' });
  const titles = new Map([[named, longTitle + ' North'], [bare, longTitle + ' South']]);
  for (const [root, title] of titles) await fixture.control({ method: 'agent-card-name-wait', root, title });

  for (const [engine, launcher] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
        const key = `${engine}-${width}-${look}`;
        const phone = width === 390;
        const page = await browser.newPage({
          viewport: { width, height: 880 }, hasTouch: phone, reducedMotion: 'reduce',
          colorScheme: look === 'black' ? 'dark' : 'light',
        });
        try {
          await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
          await page.goto(origin + '/?topic=t1');
          await page.locator('body[data-ready=true]').waitFor();
          assert.equal(await page.locator('html').getAttribute('data-look'), look);
          const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
          if (phone) await page.locator('.for-you-chip[aria-haspopup="dialog"]').tap();
          else await panel.locator('.floating-window-title').click();
          const idleCards = [...titles.keys()]
            .map(id => `[data-dossier="${id}"]:not([data-open-now]):not([data-popped-out])`).join(', ');
          const root = await panel.locator(idleCards).first().getAttribute('data-dossier');
          const title = titles.get(root);
          const row = panel.locator(`[data-dossier="${root}"]`);
          const link = row.locator('.for-you-dossier');
          await link.scrollIntoViewIfNeeded();
          await page.mouse.move(0, 0);
          assert.equal(await row.getAttribute('data-open-now'), null, key);
          const name = link.locator('.for-you-dossier-name');
          const cue = link.locator('.for-you-dossier-cue');
          const icon = link.locator('[data-glyph="dossier"]');
          assert.equal(await name.textContent(), title, key);
          assert.equal(await link.getAttribute('href'), await row.locator('.agent-card-wait-dossier').getAttribute('href'), key);
          assert.equal(await cue.textContent(), '›', key);
          assert.equal(await cue.getAttribute('aria-hidden'), 'true', key);
          assert.ok(await name.evaluate(el => el.scrollWidth > el.clientWidth
            && getComputedStyle(el).textOverflow === 'ellipsis'), key + ' long name truncates');
          const footerHeight = (await row.locator('.for-you-footer').boundingBox()).height;
          const nameBox = await name.boundingBox();
          const cueBox = await cue.boundingBox();
          const linkBox = await link.boundingBox();
          assert.ok(cueBox.x >= nameBox.x + nameBox.width && cueBox.x + cueBox.width <= linkBox.x + linkBox.width + 1,
            key + ' cue stays visible after the truncated name');

          if (controlRun) {
            assert.match(await link.textContent(), /^in/, key);
            assert.equal(await icon.count(), 0, key);
          } else {
            assert.equal(await link.textContent(), title + '›', key);
            assert.equal(await icon.getAttribute('aria-hidden'), 'true', key);
            assert.equal(await icon.getAttribute('focusable'), 'false', key);
            const { width: iconWidth, height: iconHeight } = await icon.boundingBox();
            assert.deepEqual([iconWidth, iconHeight], [15, 15], key);
            assert.equal(await row.getByRole('link', { name: 'in ' + title, exact: true }).count(), 1, key);
            const appearance = () => link.evaluate(el => [...el.children].map(child => {
              const style = getComputedStyle(child);
              return [style.color, style.textDecorationLine];
            }));
            const rest = await appearance();
            assert.equal(rest[0][0], rest[1][0], key);
            assert.deepEqual(rest.map(([, decoration]) => decoration), ['none', 'none', 'none'], key);
            if (!phone) {
              await name.hover();
              const hover = await appearance();
              assert.equal(hover[0][0], hover[1][0], key);
              assert.deepEqual(hover.map(([, decoration]) => decoration), ['none', 'underline', 'none'], key);
              await page.mouse.move(0, 0);
            }
            if (comparison) assert.equal(footerHeight, control[key].footerHeight, key + ' footer height');
          }
          if (phone) assert.ok(linkBox.height >= 44 && linkBox.width >= 44, key + ' target size');
          measurements[key] = { footerHeight, targetHeight: linkBox.height };
          await row.screenshot({ path: join(output, key + '.png') });
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
  await writeFile(join(output, 'results.json'), JSON.stringify(measurements, null, 2) + '\n');
} finally {
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
