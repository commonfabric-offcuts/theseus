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
  const page = await browser.newPage({viewport: {width: 1280, height: 900}, reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/?work-through');
  const build = page.locator('.work-through-holdings li').filter({hasText: /^Build/});
  await build.getByText(/\bcoder\b/).waitFor();
  assert.doesNotMatch(await build.textContent(), /Relief coder/);
  await page.screenshot({path: join(output, 'run-build-before.png')});
  await fixture.control({method: 'handoff'});
  await build.getByText(/Relief coder/).waitFor({timeout: 20000});
  assert.doesNotMatch(await build.textContent(), /coder · Relief|Relief coder · coder/);
  await page.screenshot({path: join(output, 'run-build-after.png')});
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
