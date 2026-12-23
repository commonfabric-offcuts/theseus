// Run from the checkout being served. Pass OUT chromium|webkit [--before] [case pattern].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, pattern = '.'] = process.argv.slice(2).filter(arg => arg !== '--before');
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['reply-target.mjs', 'message-format.mjs', 'reader.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const result = { engine, version: browser.version(), before, build, cases: [] };
const body = '**Harbor routes is ready.** Ran 5:42–6:58 AM.\n\n[Review](https://example.org/log) the `north` route.';
const expected = before ? body.replace(/\s+/gu, ' ') : 'Harbor routes is ready. Ran 5:42–6:58 AM. Review the north route.';

async function scene(width, look) {
  const key = width + '-' + look, phone = width === 390;
  const sample = { key, targets: [], confirmations: [], errors: [] };
  result.cases.push(sample);
  const options = { viewport: { width, height: phone ? 844 : 960 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' };
  const pages = [];
  let page;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const press = element => phone ? element.tap() : element.click();
  const snap = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  try {
    const { origin, agent } = await control({ method: 'ready' });
    const topics = [{ id: 'harbor', title: 'Harbor notes' }, { id: 'archive', title: 'Route archive' }];
    await control({ method: 'navigation_topics', topics });
    for (const { id, title } of topics) {
      const archived = id === 'archive';
      const message = await control({ method: 'agent_message', sender: agent, topic_id: id, join: true,
        operation_id: 'report-' + id, whole_topic: true, body, post_args: { divergence_reason: 'New report.' } });
      assert.equal(message.status, 'committed', JSON.stringify(message));
      if (archived) assert.equal((await control({ method: 'topic_state', operation_id: 'close-report',
        topic_id: id, args: { archived: true } })).status, 'committed');
      // Keep both views open. Replacing a document interrupts its background reads in WebKit.
      page = await browser.newPage(options);
      pages.push(page);
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => sample.errors.push(error.message));
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const bar = page.locator('#reply-target'), field = page.locator('#writing-body');
      const dialog = page.locator('#reply-target-confirm');
      await page.goto(origin + '/?topic=' + id + '&message=' + message.result.message_id);
      await field.waitFor();
      await bar.waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const served = await verifyPencilBuild(page, build);
      if (sample.served) assert.deepEqual(served, sample.served);
      sample.served = served;
      const value = await bar.textContent();
      assert.equal(value, 'Reply in ' + title + (archived ? ' · Archived' : '') + ' · “' + expected + '”');
      const bounds = await bar.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      sample.targets.push({ value, bounds });
      await snap(id);
      if (!archived) continue;
      const draft = 'Please keep the north landing on the map.';
      await field.fill(draft);
      for (let attempt = 0; attempt < 2; attempt++) {
        await press(page.locator('#send-reply'));
        await dialog.waitFor();
        const line = await dialog.locator('.reply-target').textContent();
        assert.equal(line, 'In reply to “' + expected + '”');
        sample.confirmations.push(line);
        if (!attempt) await snap('confirm');
        await press(dialog.getByRole('button', { name: 'Cancel' }));
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await field.inputValue(), draft);
      }
    }
    assert.deepEqual(sample.errors, []);
    console.log(engine, key, 'two targets and two canceled confirmations');
  } catch (error) {
    if (page) {
      await snap('failure');
      sample.visible = (await page.locator('body').innerText()).slice(0, 1800);
    }
    throw error;
  } finally {
    for (const view of pages) await view.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper'])
    if (new RegExp(pattern).test(width + '-' + look)) await scene(width, look);
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  await browser.close();
}
