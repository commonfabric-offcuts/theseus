import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, {recursive: true});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/piece_lane_run.py']);
const fixture = fixtureControl(child);
const browser = await chromium.launch({executablePath: process.env.AIM_CHROME, headless: true});
try {
  const {origin} = await fixture.control({method: 'ready'});
  const pages = [];
  for (const width of [390, 1280]) {
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({viewport: {width, height: 900}, colorScheme});
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/?work-through');
      const build = page.locator('.work-through-holdings li').filter({hasText: /^Build/});
      await build.filter({hasText: /· coder ·/}).waitFor();
      assert.doesNotMatch(await build.textContent(), /Relief coder/);
      const suffix = `${width}-${colorScheme}`;
      await page.screenshot({path: join(output, `run-before-${suffix}.png`)});
      pages.push({page, build, errors, suffix});
    }
  }
  await fixture.control({method: 'handoff'});
  for (const {page, build, errors, suffix} of pages) {
    await build.filter({hasText: /· Relief coder ·/}).waitFor({timeout: 20000});
    assert.doesNotMatch(await build.textContent(), /coder, Relief|Relief coder, coder/);
    assert.doesNotMatch(await build.textContent(), /built-ins unknown/);
    await page.screenshot({path: join(output, `run-after-${suffix}.png`)});
    await page.bringToFront();
    // Replay returns to Live as soon as the event stream drains.
    await page.evaluate(() => {
      const controls = [...document.querySelectorAll('.work-through-controls button')];
      const replay = controls.find(button => button.textContent === 'Replay ×4');
      const pause = controls.find(button => button.textContent === 'Pause');
      const holdings = document.querySelector('.work-through-holdings > ul');
      const watch = new MutationObserver(() => {
        const build = [...holdings.children].find(row => row.textContent.startsWith('Build'));
        if (replay.getAttribute('aria-pressed') === 'true' && /· coder ·/.test(build?.textContent)) {
          watch.disconnect();
          pause.click();
        }
      });
      watch.observe(holdings, {childList: true});
    });
    await page.getByRole('button', {name: 'Replay ×4'}).click();
    await page.getByRole('button', {name: 'Pause', pressed: true}).waitFor({timeout: 10000});
    await build.filter({hasText: /· coder ·/}).waitFor({timeout: 20000});
    assert.doesNotMatch(await build.textContent(), /Relief coder/);
    await page.screenshot({path: join(output, `run-replay-${suffix}.png`)});
    assert.deepEqual(errors, []);
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
