import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, {recursive: true});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/delegated_credit.py']);
const fixture = fixtureControl(child);
const browser = await chromium.launch({executablePath: process.env.AIM_CHROME, headless: true});
try {
  const {origin, message} = await fixture.control({method: 'ready'});
  for (const [width, height, colorScheme] of [
    [1280, 900, 'light'], [1280, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark'],
  ]) {
    const context = await browser.newContext({viewport: {width, height}, colorScheme, reducedMotion: 'reduce',
      isMobile: width === 390, hasTouch: width === 390});
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(8000);
      await page.goto(origin + '/?topic=t1&message=' + message);
      await page.locator('body[data-ready=true]').waitFor();
      const reader = page.locator('#reader[open] #reader-origin');
      await reader.locator('.delegated-for').waitFor();
      assert.match(await reader.textContent(), /tony-hands for Tony/);
      await page.screenshot({path: join(output, `reader-${width}-${colorScheme}.png`)});
      await page.keyboard.press('Escape');
      await page.locator('#reader[open]').waitFor({state: 'hidden'});
      const card = page.locator(`#messages .message-card[data-id="${message}"]`);
      const byline = card.locator('.message-author');
      await byline.locator('.delegated-for').waitFor();
      assert.equal(await byline.locator('.author-name').textContent(), 'tony-hands');
      assert.equal(await byline.locator('.delegated-for').textContent(), 'for Tony');
      assert.match(await card.getAttribute('class'), /agent-card/);
      const cover = page.locator(`#messages .reply-stack[data-stack="${message}"] .stack-head .stack-who:visible`);
      await cover.locator('.delegated-for').waitFor();
      assert.equal(await cover.textContent(), 'tony-hands for Tony');
      assert.equal(await cover.locator('.delegated-for').textContent(), 'for Tony');
      assert.equal(await cover.locator('..').locator('.stack-count').textContent(), '0 replies');
      assert.equal(await page.locator('#messages .stack-who').filter({hasText: /^You$/}).count(), 1);
      await page.evaluate(() => document.activeElement?.blur());
      await page.screenshot({path: join(output, `byline-${width}-${colorScheme}.png`)});
      if (width === 1280) {
        await byline.locator('.author-name').click();
        const colors = page.getByRole('dialog', {name: 'Color for agent-a'});
        await colors.waitFor();
        await page.keyboard.press('Escape');
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
