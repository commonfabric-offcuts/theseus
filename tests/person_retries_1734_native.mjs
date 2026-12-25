// Run from the checkout being measured, using this same script with --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2), before = process.argv.includes('--before');
const build = pencilBuild(['person-pages.mjs', 'person-pages.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
await mkdir(out, { recursive: true });
const reports = [];
async function check(width) {
  const phone = width === 390, key = engine + '-' + width;
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/person_pages.py']);
  const fixture = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone, isMobile: phone });
  const record = { key, before, version: browser.version(), reads: {}, errors: [], steps: [] };
  reports.push(record);
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => record.errors.push(String(error.stack || error)));
  const stop = new Set(), once = new Set(['tells']);
  let delay, release;
  const press = el => phone ? el.tap() : el.click();
  const tab = part => press(page.locator('#person-' + part));
  const retry = page.locator('.person-retry');
  const old = page.locator('.person-notice');
  const dot = state => page.locator('.connection-dot[data-state=' + state + ']').first().waitFor({ state:'attached' });
  const shot = async name => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path:join(out, key + '-' + name + '.png'), animations:'disabled' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    record.steps.push(name);
  };
  try {
    const data = await fixture.control({ method:'ready' });
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket {
        constructor(...args) {
          super(...args);
          if (this.url.includes('/api/live')) window.personLive = this;
        }
      };
      window.banners = [];
      new MutationObserver(() => {
        const words = document.querySelector('.person-notice:not([hidden])')?.textContent;
        if (words && words.includes('Could not load')) window.banners.push(words);
      }).observe(document, { subtree:true, childList:true, attributes:true });
    }, phone ? 'black' : 'paper');
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      const part = name === 'people' ? 'profile' : name === 'person_shared' ? name : name === 'person' ? args.part : null;
      if (!part) return route.continue();
      record.reads[part] = (record.reads[part] ?? 0) + 1;
      if (stop.has(part) || once.delete(part)) {
        return route.fulfill({ status: 503, json:{ recorded:false, error:{ code:'DATABASE_BUSY', message:'Synthetic busy read' }} });
      }
      if (delay === part) {
        delay = null;
        const response = await route.fetch();
        await new Promise(resolve => { release = resolve; });
        return route.fulfill({ response });
      }
      return route.continue();
    });
    const socketReady = async () => {
      for (let count = 0; count < 120; ++count) {
        if (await page.evaluate(() => window.personLive?.readyState === 1 && window.personLive !== window.previousSocket)) return;
        await page.waitForTimeout(50);
      }
      assert.fail('live feed did not connect');
    };
    const reconnect = async () => {
      await socketReady();
      await page.evaluate(() => { window.previousSocket = window.personLive; window.personLive.close(); });
      await socketReady();
    };
    await page.goto(data.origin + '/?topic=' + data.dm);
    await page.locator('.person-message:enabled').waitFor();
    record.assets = await verifyPencilBuild(page, build);
    await page.locator('.person-tell').first().waitFor({ state:'attached' });
    await dot('good');
    assert.ok(record.reads.tells >= 2);
    await shot('recovered');
    stop.add('activity');
    await tab('activity');
    if (before) {
      await old.filter({hasText:/Could not load activity/}).waitFor();
      await shot('failure');
      return;
    }
    await dot('warn');
    assert.equal(await retry.count(), 0);
    await shot('quiet');
    await retry.filter({hasText:'Could not load activity'}).waitFor();
    assert.ok(record.reads.activity >= 4);
    assert.equal(await old.isVisible(), false);
    await shot('exhausted');
    stop.delete('activity');
    await reconnect();
    const activity = page.locator('.person-activity').first();
    await activity.waitFor();
    await dot('good');
    assert.equal(await retry.count(), 0);
    const text = await activity.innerText();
    await shot('automatic');
    // The same rows are returned after recovery, so no repaint is required.
    stop.add('activity');
    await reconnect();
    await dot('warn');
    assert.equal(await activity.innerText(), text);
    assert.equal(await retry.count(), 0);
    await shot('retained');
    stop.delete('activity');
    await dot('good');
    assert.equal(await activity.innerText(), text);
    stop.add('waiting_on_me');
    stop.add('waiting_on_them');
    await tab('waiting');
    await page.locator('#person-waiting-panel .outgoing .person-retry').waitFor();
    const incoming = page.locator('#person-waiting-panel section:not(.outgoing) .person-retry');
    await incoming.waitFor();
    await shot('both');
    stop.delete('waiting_on_me');
    await press(incoming.getByRole('button', {name:'Retry'}));
    await incoming.waitFor({ state:'detached' });
    await page.locator('#person-waiting-panel .wh-wait').first().waitFor();
    assert.equal(await retry.count(), 1);
    await dot('warn');
    await shot('one');
    stop.delete('waiting_on_them');
    await tab('messages');
    await dot('good');
    await page.locator('#messages .dm-bubble').first().waitFor();
    // The next profile read fails while the page has confirmed content.
    stop.add('profile');
    await reconnect();
    await dot('warn');
    assert.equal(await page.locator('#topic-title').innerText(), 'Maya Chen');
    assert.equal(await page.locator('.person-message:enabled').count(), 1);
    await shot('profile');
    stop.delete('profile');
    await dot('good');
    delay = 'activity';
    await tab('activity');
    for (let count = 0; !release && count < 120; ++count) await page.waitForTimeout(50);
    assert.ok(release, 'activity request held');
    await tab('shared');
    release();
    await page.locator('.person-shared-row').first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.person-activity').count(), 0);
    assert.equal(await retry.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.banners), []);
    await shot('navigated');
    // Release a real response for Maya only after Jordan's page is current.
    release = null;
    delay = 'waiting_on_me';
    await tab('waiting');
    for (let count = 0; !release && count < 120; ++count) await page.waitForTimeout(50);
    assert.ok(release, 'Waiting request held');
    if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
    await press(page.locator('.person-row[data-person-id="third"]:visible,.person-tile[data-person-id="third"]:visible').first());
    await page.locator('.person-message:enabled').filter({ hasText:'Jordan' }).waitFor();
    release();
    await dot('good');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#topic-title').innerText(), 'Jordan Ruiz');
    assert.equal(await page.locator('#person-waiting-panel .wh-wait').count(), 0);
    assert.equal(await retry.count(), 0);
    await shot('switched');
    assert.deepEqual(record.errors, []);
  } catch (error) {
    console.error(key, record.reads, record.steps, record.errors);
    await page.screenshot({ path:join(out, key + '-unexpected.png') });
    throw error;
  } finally {
    release?.();
    await page.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}
try {
  await check(1280);
  await check(390);
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(reports, null, 2));
}
