import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, mode] = process.argv.slice(2);
const itemPayload = mode === 'item-payload';
await mkdir(output, { recursive: true });
const receipts = [];
for (const [label, engine, width, colorScheme] of [
  ['desktop-light', chromium, 1280, 'light'],
  ['desktop-dark', chromium, 1280, 'dark'],
  ['phone-light', webkit, 390, 'light'],
  ['phone-dark', webkit, 390, 'dark'],
]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const seed = await fixture.control({
      method: 'release-cover-wait', accepted: label.endsWith('dark'), item_payload: itemPayload,
    });
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme,
      hasTouch: width < 400, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?topic=t1&land=dossier&message=' + seed.root);
    await page.locator('body[data-ready=true]').waitFor({ timeout: 15000 });
    const cover = page.locator(`[data-stack="${seed.root}"] > .dossier-cover`);
    const delivery = cover.locator('.cover-payload[data-release=true]');
    const live = delivery.getByRole('link', { name: 'Live in Release 9' });
    await live.waitFor({ timeout: 15000 });
    assert.equal(await live.getAttribute('href'), `?topic=${seed.release_topic}&message=${seed.card}`);
    assert.equal(await delivery.getByText('Print edition in Release 9').count(), 1);
    if (itemPayload) {
      assert.equal(await delivery.getByRole('link', { name: 'Print edition in Release 9' }).getAttribute('href'), seed.delivery_link);
    }
    assert.equal(await delivery.getByRole('button', { name: 'Accept', exact: true }).count(), 0);
    assert.equal(await delivery.getByText(/Accepted/).count(), Number(label.endsWith('dark')));
    const statusBox = await live.boundingBox();
    const textBox = await delivery.locator('.cover-payload-text').boundingBox();
    assert.ok(statusBox && textBox && statusBox.y < textBox.y, 'the live line sits above the authored delivery');
    if (width > 400) {
      const list = page.getByRole('treeitem', { name: /^The field guide is live/ });
      await list.getByText('Live · Release 9', { exact: true }).waitFor({ timeout: 15000 });
      assert.doesNotMatch(await list.getAttribute('aria-label'), /waits on you|to accept/);
    }
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(output, label + '.png') });
    receipts.push({ label, liveLink: true, statusAboveDelivery: true, waiting: false,
      acceptedReceipt: label.endsWith('dark') });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
await writeFile(join(output, 'results.json'), JSON.stringify(receipts, null, 2) + '\n');
