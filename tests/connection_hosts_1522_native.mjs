// Exercise the real phone drawer, Pencil, modal Reader and Bookends rail.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['connection-panel.mjs', 'release-toasts.mjs', 'read-notices.mjs',
  'outline-dossiers.mjs', 'aim.css', 'reader-dense.css']);
const report = { engine, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const first = await control({ method: 'agent_message', sender: actor, topic_id: 't1', whole_topic: true,
    operation_id: 'connection-reader', body: 'Check Reader controls' });
  assert.equal(first.status, 'committed');
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const record = { width, hits: [], refused: [], retries: [] };
    report.cases.push(record);
    const openPage = async () => {
      page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone,
        hasTouch: phone, colorScheme: 'light', reducedMotion: 'reduce' });
      page.setDefaultTimeout(8000);
      page.on('pageerror', e => report.errors.push(e.message));
    };
    await openPage();
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = key => page.screenshot({ path: join(output, width + '-' + key + '.png') });
    const panel = page.locator('.connection-panel');
    const inspect = async (parent, key) => {
      const dot = page.locator(parent + ' .connection-dot');
      await dot.waitFor();
      assert.equal(await page.locator('button.connection-dot').count(), 1);
      const box = await dot.boundingBox();
      assert.deepEqual([box.width, box.height], Array(2).fill(phone ? 44 : 24));
      assert.deepEqual(await dot.evaluate(button => {
        const rect = button.getBoundingClientRect();
        return [...button.closest('.reader-header, .connection-brand').querySelectorAll('button, a, h2')]
          .filter(other => {
            if (button === other) return false;
            const r = other.getBoundingClientRect();
            return r.width && r.height && rect.left < r.right && rect.right > r.left && rect.top < r.bottom && rect.bottom > r.top;
          }).map(node => node.id || node.className);
      }), []);
      record.hits.push({ key, box });
      const url = page.url();
      await shot(key);
      for (let i = 0; i < 2; i++) {
        await press(dot);
        await panel.waitFor();
        await press(panel.locator('.connection-close'));
        await panel.waitFor({ state: 'detached' });
        assert.equal(page.url(), url);
      }
    };
    await page.goto(origin + '/?topic=t1&message=' + first.result.message_id);
    await page.locator('body[data-ready=true]').waitFor();
    record.served = await verifyPencilBuild(page, build);
    await inspect('#reader:modal .reader-title-row', 'reader');
    await page.keyboard.press('Escape');
    await page.locator('#rail .connection-dot').waitFor({ state: 'attached' });
    if (phone) {
      await press(page.locator('#things-open'));
      await press(page.locator('html[data-things-open] #things #new-message'));
      await page.locator('#new-message-sheet[open]').waitFor();
      assert.equal(await page.locator('#new-message-sheet .connection-dot').count(), 0);
      await shot('pencil');
      await press(page.locator('#inline-kind-note-card'));
      assert.equal(await page.locator('#inline-kind-note-card').getAttribute('aria-selected'), 'true');
      await page.keyboard.press('Escape');
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
      await press(page.locator('#rail-open'));
    }
    await inspect('#rail', 'rail');
    await press(page.locator('.wordmark'));
    await inspect('#main > .brand', 'main');

    // One failed batch covers multiple topics. Retry their original lists
    // without presenting duplicate controls or warnings in the drawer.
    // Start without a saved outline from the first visit.
    await page.close();
    await openPage();
    const notices = page.locator('.connection-panel');
    let refuse = true;
    await page.route('**/api/view*', async route => {
      const req = route.request().postDataJSON();
      if (req.name === 'outline_star_pages' && refuse) {
        record.refused.push(req.args.topic_ids);
        return route.fulfill({ status: 500,
          json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'Fixture refusal.' } } });
      }
      if (!refuse && ['stars', 'memory_stars', 'image_stars'].includes(req.name)) record.retries.push(req);
      await route.continue().catch(() => {});
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await press(page.locator('#rail-open'));
    const disclosure = page.locator('#rail .ol-disclosure').first();
    await disclosure.waitFor();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
    const warning = page.locator('#rail .connection-dot[data-state=warn]');
    await warning.waitFor();
    assert.equal(await warning.locator('.connection-core').evaluate(core => getComputedStyle(core).outlineStyle), 'none');
    assert.ok(record.refused.length);
    await shot('bookends');
    await press(warning);
    const retry = notices.getByRole('button', { name: /^Retry starred/ });
    await retry.first().waitFor();
    assert.doesNotMatch(await page.locator('#rail').innerText(), /Starred .* could not be read|Retry starred/);
    const labels = await retry.allTextContents();
    assert.equal(new Set(labels).size, labels.length);
    await shot('starred');
    refuse = false;
    for (const name of labels) await press(notices.getByRole('button', { name, exact: true }));
    await notices.getByText('No warnings.').waitFor();
    const names = { dossiers: 'stars', pages: 'memory_stars', pictures: 'image_stars' };
    for (const label of labels) {
      const list = names[label.split(' ').at(-1)];
      const retried = record.retries.filter(read => read.name === list).map(read => read.args.topic_id);
      assert.deepEqual(new Set(retried), new Set(record.refused.flat()));
    }
    assert.equal(await page.locator('#rail .connection-dot').getAttribute('data-state'), 'good');
    await page.close();
    console.log(width, 'passed');
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}
