// Run against the checkout in cwd with the native browser settings.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const results = [], failures = [];
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  for (let batch = 0; batch < 6; batch++) {
    const attachments = [{ name: 'Notes ' + batch + '.txt', text: 'Field notes' }];
    for (let i = 1; i <= 5; i++) attachments.push({
      name: (i === 5 ? 'A long landscape photograph ' : 'Picture ') + batch + '-' + i + '.png',
      png: [130 + batch * 8, 80 + i * 24],
    });
    const sent = await control({ method: 'agent_message', operation_id: 'photos-' + batch, sender: agent,
      topic_id: 't1', source: 'topic', member: !batch, join: !batch, divergence_reason: 'A new roll of photos.',
      body: 'Pictures from trip ' + batch, attachments });
    assert.equal(sent.status, 'committed');
  }
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) for (const width of [1440, 390]) {
    const phone = width === 390, id = look + '-' + width;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce', hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const reads = [], faults = [];
    page.on('pageerror', error => faults.push(error.message));
    await page.addInitScript(theme => {
      localStorage.setItem('theseus-look', theme);
      window.revoked = [];
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = url => { window.revoked.push(url); revoke(url); };
    }, look);
    // This picture is removed between the history and media reads.
    await page.route('**/api/media/read', route => {
      const key = route.request().postDataJSON().media_id;
      reads.push(key);
      return key === 'photos-4-media-5' ? route.fulfill({ status: 404, json: {} }) : route.continue();
    });
    const press = element => phone ? element.tap() : element.click();
    const sheet = page.locator('.agent-card-output-sheet');
    const tiles = sheet.locator('.file-tile');
    const capture = name => page.screenshot({ path: join(out, id + '-' + name + '.png') });
    const loaded = async tile => {
      const picture = tile.locator('img[src]');
      await picture.waitFor();
      await picture.evaluate(img => img.decode());
    };
    const urls = () => sheet.locator('img[src]').evaluateAll(images => images.map(img => img.src));
    const released = async sources => {
      await sheet.waitFor({ state: 'detached' });
      assert.ok(sources.length > 0);
      assert.ok(await page.evaluate(list => list.every(url => window.revoked.filter(u => u === url).length === 1), sources));
    };
    try {
      await page.goto(origin + '/?topic=t1&view=agents');
      await press(page.locator('[data-team-actor="' + agent + '"] button.pill-name'));
      const panel = page.locator('[data-agent-view] .agent-card-outputs');
      const all = panel.locator('.agent-card-all');
      await panel.locator('.file-tile').nth(5).waitFor();
      // The topic Feed also reads pictures before the Agent page opens.
      reads.length = 0;
      await press(all);
      await tiles.nth(23).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await tiles.count(), 24);
      assert.equal(await tiles.first().locator('img').count(), 1, 'the full window includes pictures');
      await loaded(tiles.nth(20));
      assert.equal(await tiles.nth(22).locator('img[src]').count(), 0);
      assert.ok(!reads.includes('photos-2-media-1'), 'the last row waits until visible');
      assert.ok(reads.includes('photos-4-media-5'));
      assert.equal(await tiles.nth(6).locator('.file-kind').innerText(), 'PHOTO');
      assert.equal(await tiles.nth(6).locator('img[src]').count(), 0);
      assert.equal(await tiles.nth(5).locator('.file-kind').innerText(), 'FILE');
      const layout = await tiles.first().evaluate(tile => {
        const img = tile.querySelector('img'), name = tile.querySelector('.file-name'), stamp = tile.querySelector('time');
        const css = getComputedStyle(img), label = getComputedStyle(name);
        return { fit: css.objectFit, top: /^50% 0(px|%)$/.test(css.objectPosition), filled: img.clientWidth === name.clientWidth,
          photoHidden: !tile.querySelector('.file-kind').getClientRects().length,
          oneLine: name.clientHeight <= Math.ceil(parseFloat(label.lineHeight)) && name.clientHeight > 0,
          dated: stamp.clientHeight > 0 && stamp.getBoundingClientRect().top >= name.getBoundingClientRect().bottom,
          contained: tile.scrollWidth <= tile.clientWidth && tile.scrollHeight <= tile.clientHeight };
      });
      assert.deepEqual(layout, { fit: 'cover', top: true, filled: true, photoHidden: true,
        oneLine: true, dated: true, contained: true });
      await capture('first');
      const more = sheet.getByRole('button', { name: 'More' });
      await press(more);
      await tiles.nth(35).waitFor();
      const names = await sheet.locator('.file-name').allTextContents();
      assert.equal(new Set(names.filter(name => /^(Picture |A long landscape photograph |Notes )/.test(name))).size, 36);
      assert.ok(!reads.includes('photos-0-media-1'), 'More does not eagerly read the final row');
      await tiles.last().scrollIntoViewIfNeeded();
      await loaded(tiles.nth(34));
      await capture('more');
      const first = await urls();
      await press(sheet.getByRole('button', { name: 'Close' }));
      await released(first);
      await press(all);
      await loaded(tiles.first());
      const second = await urls();
      const target = await tiles.first().evaluate(tile => tile.href);
      assert.equal(new URL(target).searchParams.get('image'), 'photos-5-media-5');
      await page.evaluate(() => { window.outputsDocument = true; });
      await press(tiles.first().locator('img'));
      await loaded(page.locator(phone ? '.image-page-view' : '.image-window'));
      if (phone) {
        // Phones navigate away. The new image page has its own URL registry.
        assert.equal(page.url(), target);
        assert.equal(await page.evaluate(() => window.outputsDocument), undefined);
      } else await released(second);
      await capture('open');
      assert.deepEqual(faults, []);
      results.push({ id, layout, revoked: first.length + (phone ? 0 : second.length), reads: reads.length });
    } catch (error) {
      await capture('failure');
      failures.push({ id, error: error.message, stage: error.stack.split('\n')[1], url: page.url(), faults, reads });
    } finally { await context.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await writeFile(join(out, 'result.json'), JSON.stringify({ results, failures }, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
