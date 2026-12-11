import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const cases = [
  ['390 light', 390, 'light', 'Builder'],
  ['390 dark', 390, 'dark', 'smarter-agent'],
  ['320 light', 320, 'light', 'tony-hands'],
  ['320 dark', 320, 'dark', 'Coordinator for the native release rehearsals'],
  ['desktop 320', 1280, 'light', 'smarter-agent', 320],
  ['desktop 390', 1280, 'dark', 'tony-hands', 390],
  ['1280 light', 1280, 'light', 'Builder', null, true],
  ['1280 dark', 1280, 'dark', 'smarter-agent', null, true],
];
const results = [];
for (const [label, width, colorScheme, asker, windowWidth, shortLabels] of cases.filter(([name]) => name.includes(filter))) {
  const phone = width < 761;
  const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { here } = await fixture.control({ method: 'for-you-topic-header', asker_name: asker, short_labels: shortLabels });
    const page = await browser.newPage({
      viewport: { width, height: 880 }, hasTouch: phone, colorScheme, reducedMotion: 'reduce',
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const surface = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    if (phone) {
      await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
    } else {
      const trigger = page.locator('.topic-header-wait');
      await trigger.getByText('2', { exact: true }).waitFor();
      await trigger.click();
    }
    if (windowWidth) {
      // Exercise the desktop row at this exact width in the real window.
      await surface.evaluate((element, width) => { element.style.width = width + 'px'; }, windowWidth);
    }
    const row = surface.locator(`[data-dossier="${here[1]}"] .agent-card-wait-meta`);
    await row.waitFor();
    const metrics = await row.evaluate((meta, asker) => {
      const pill = meta.querySelector('.for-you-agent');
      const topic = meta.querySelector('.for-you-topic');
      const dossier = meta.querySelector('.agent-card-wait-dossier');
      const time = meta.querySelector('time');
      const tail = pill.querySelector('.for-you-agent-tail');
      const prefix = new Range();
      prefix.setStart(pill.firstChild, 0);
      prefix.setEnd(pill.firstChild, Math.min(14, asker.length));
      const agentText = prefix.getBoundingClientRect();
      const place = pill.closest('.for-you-place').getBoundingClientRect();
      const bounds = meta.getBoundingClientRect();
      return {
        asker: pill.textContent,
        nameFits: agentText.right <= Math.min(place.right, pill.getBoundingClientRect().right) + 1,
        tailEllipsis: Boolean(tail && tail.clientWidth < tail.scrollWidth && getComputedStyle(tail).textOverflow === 'ellipsis'),
        topicLength: topic.textContent.length,
        dossierLength: dossier.textContent.length,
        topicEllipsis: topic.clientWidth > 0 && topic.scrollWidth > topic.clientWidth,
        dossierEllipsis: dossier.clientWidth > 0 && dossier.scrollWidth > dossier.clientWidth,
        timeFits: time.getBoundingClientRect().right <= bounds.right + 1 && time.clientWidth >= time.scrollWidth,
        within: meta.scrollWidth <= meta.clientWidth && document.documentElement.scrollWidth === innerWidth,
      };
    }, asker);
    const geometry = await row.evaluate(meta => Object.fromEntries(
      ['.for-you-agent', '.for-you-topic', '.agent-card-wait-dossier', 'time'].map(selector => {
        const { x, y, width, height } = meta.querySelector(selector).getBoundingClientRect();
        return [selector, { x, y, width, height }];
      }),
    ));
    await page.screenshot({ path: join(output, label.replace(' ', '-') + '.png') });
    results.push({ label, ...metrics, geometry });
    await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    assert.equal(metrics.asker, asker, label);
    assert.ok(metrics.nameFits && metrics.timeFits && metrics.within, label);
    assert.equal(metrics.tailEllipsis, asker.length > 14, label);
    if (!shortLabels) {
      assert.equal(metrics.topicLength, 300, label);
      assert.equal(metrics.dossierLength, 300, label);
      assert.ok(metrics.topicEllipsis && metrics.dossierEllipsis, label);
    }
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
