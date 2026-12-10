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
  ['1280 light', 1280, 'light', 'Builder'],
  ['1280 dark', 1280, 'dark', 'smarter-agent'],
];
const results = [];
for (const [label, width, colorScheme, asker] of cases.filter(([name]) => name.includes(filter))) {
  const phone = width < 761;
  const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { here } = await fixture.control({ method: 'for-you-topic-header', asker_name: asker });
    const page = await browser.newPage({
      viewport: { width, height: 880 }, hasTouch: phone, colorScheme, reducedMotion: 'reduce',
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const surface = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const trigger = page.locator('.topic-header-wait');
    await trigger.getByText('2', { exact: true }).waitFor();
    await (phone ? trigger.tap() : trigger.click());
    const row = surface.locator(`[data-dossier="${here[1]}"] .agent-card-wait-meta`);
    const metrics = await row.evaluate((meta, asker) => {
      const pill = meta.querySelector('.for-you-agent');
      const topic = meta.querySelector('.for-you-topic');
      const dossier = meta.querySelector('.agent-card-wait-dossier');
      const time = meta.querySelector('time');
      const prefix = new Range();
      prefix.setStart(pill.firstChild, 0);
      prefix.setEnd(pill.firstChild, Math.min(14, asker.length));
      const agentText = prefix.getBoundingClientRect();
      const place = pill.closest('.for-you-place').getBoundingClientRect();
      const bounds = meta.getBoundingClientRect();
      return {
        asker: pill.textContent,
        nameFits: agentText.right <= Math.min(place.right, pill.getBoundingClientRect().right) + 1,
        topicEllipsis: topic.clientWidth > 0 && topic.scrollWidth > topic.clientWidth,
        dossierEllipsis: dossier.clientWidth > 0 && dossier.scrollWidth > dossier.clientWidth,
        timeFits: time.getBoundingClientRect().right <= bounds.right + 1 && time.clientWidth >= time.scrollWidth,
        within: meta.scrollWidth <= meta.clientWidth && document.documentElement.scrollWidth === innerWidth,
      };
    }, asker);
    await page.screenshot({ path: join(output, label.replace(' ', '-') + '.png') });
    results.push({ label, ...metrics });
    await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    assert.deepEqual(metrics, {
      asker, nameFits: true, topicEllipsis: true, dossierEllipsis: true, timeFits: true, within: true,
    }, label);
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
