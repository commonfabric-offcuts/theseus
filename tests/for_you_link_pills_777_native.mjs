import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME);
await mkdir(output, { recursive: true });

for (const width of [1280, 390]) {
  const phone = width === 390;
  const browser = await (phone ? webkit : chromium).launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { origin } = await control({ method: 'ready' });
    const ids = await control({ method: 'for-you-link-pills' });
    const context = await browser.newContext({ viewport: { width, height: 880 }, hasTouch: phone, reducedMotion: 'reduce' });
    await context.route('https://example.test/**', route => route.fulfill({ body: 'Mock fixture' }));
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const press = locator => phone ? locator.tap() : locator.click();
    const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const heading = phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title');
    const row = id => panel.locator(`.for-you-list-row[data-dossier="${id}"]`);
    const pill = id => row(id).locator('a.for-you-link');
    const tapOrKey = async (link, href, keyboard = false) => {
      assert.equal(await link.evaluate(element => element.href), new URL(href, origin).href);
      assert.equal(await link.getAttribute('target'), '_blank');
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
      const before = page.url();
      const opened = context.waitForEvent('page');
      if (keyboard) await link.press('Enter');
      else await press(link);
      const tab = await opened;
      await tab.waitForURL(url => url.href === new URL(href, origin).href);
      assert.equal(await tab.evaluate(() => window.opener), null);
      assert.equal(page.url(), before);
      assert.equal(await panel.isVisible(), true);
      assert.equal(await page.locator('.card-reply-composer:visible').count(), 0);
      await tab.close();
    };

    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(heading);
    const named = pill(ids.named);
    const bare = pill(ids.bare);
    await row(ids.named).locator('.agent-card-wait-source').waitFor();
    assert.equal(await named.count(), 1, 'named link is a pill in the visible window row');
    assert.equal(await named.textContent(), 'Phone header mock');
    assert.match(await bare.textContent(), /^example\.test\/artifact\/.+…$/);
    assert.equal(await row(ids.repeat).locator('.for-you-context').count(), 0);
    assert.doesNotMatch(await row(ids.bare).locator('.for-you-context').textContent(), /Which mock|\*\*/);
    const box = await bare.boundingBox();
    assert.ok(box.width > 0 && box.height >= (phone ? 44 : 22));
    await row(ids.named).screenshot({ path: join(output, width + '-named.png') });
    await row(ids.bare).screenshot({ path: join(output, width + '-bare.png') });
    await tapOrKey(named, 'https://example.test/header');
    await tapOrKey(bare, 'https://example.test/artifact/abcdefghijklmnop');
    await tapOrKey(pill(ids.local), '/?topic=t1#fixture-anchor', !phone);
    await tapOrKey(pill(ids.link_title), 'https://example.test/only');
    const long = row(ids.long);
    assert.equal(await long.locator('.for-you-context').evaluate(element => getComputedStyle(element).webkitLineClamp), '3');
    assert.equal(await long.locator('.for-you-context a').count(), 0);
    await tapOrKey(long.locator('.for-you-link-strip a'), 'https://example.test/notes');

    const excerpts = await page.evaluate(async () => {
      const { forYouRow } = await import('/for-you-row.mjs');
      const address = 'https://example.test/short';
      const partial = (address + ' https://example.test/' + 'x'.repeat(290)).slice(0, 280);
      const links = row => [...row.querySelectorAll('a')].map(link => link.href);
      const place = () => document.createElement('span');
      return {
        clippedPreview: links(forYouRow(document, { kind: 'preview', text: partial }, null, place())),
        shortPreview: links(forYouRow(document, { kind: 'preview', text: address }, null, place())),
        agentButton: links(forYouRow(document, { kind: 'ask', text: address }, () => {})),
      };
    });
    assert.deepEqual(excerpts, {
      clippedPreview: ['https://example.test/short'], shortPreview: ['https://example.test/short'], agentButton: [],
    });

    await press(row(ids.named).locator('a.for-you-dossier'));
    await page.locator(`#messages [data-id="${ids.named}"]`).waitFor();
    console.log(JSON.stringify({ width, named: true, bare: true, originalFragment: true, duplicateRemoved: true,
      titleOnlyLink: true, longContextClamped: true, clippedUrlIgnored: true, agentButtonUnchanged: true }));
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
