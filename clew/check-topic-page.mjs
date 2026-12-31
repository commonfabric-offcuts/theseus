// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(browser, origin, width, post) {
  const { active, prior, kept, latest, none, last, archive, done, never, former, only } = await post(String(width));
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(7000);
  const visits = watchPage(page);
  const find = selector => page.locator(selector);
  const go = (topic, id) => visits.goto(origin + '/clew/?topic=' + topic + (id ? '&message=' + id : ''));
  const ready = id => find('#messages[data-thread-id="' + id + '"] ~ #reply[data-journal=ready] textarea').waitFor();
  const press = node => phone ? node.tap() : node.click();
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const rows = find('#topic-active a'), past = find('#topic-past a');
  const box = find('#inline-writing-body'), arrow = find('#close-thread'), create = find('#topic-new');
  const row = id => find('#topic-list a[data-thread-id="' + id + '"]');
  const toast = find('.release-toast'), undo = toast.getByText('Undo');
  const order = node => node.evaluateAll(rows => rows.map(row => row.dataset.threadId));
  const writes = [];
  page.on('request', req => {
    if (req.url() === origin + '/api/command' && req.postDataJSON().kind === 'stack.aside') writes.push(req.postDataJSON());
  });
  async function picture(name) {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    await frame();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES,
      [browser.browserType().name(), width, name].join('-') + '.png') });
  }
  async function checkTopic() {
    await find('#topic-list:visible').waitFor();
    await frame();
    assert.equal(await find('#messages').getAttribute('data-thread-id'), '');
    assert.equal(await find('#messages .message-card, #reply textarea').count(), 0);
    assert(await find('#topic-title').isVisible() && await find('#topic-views').isVisible());
    assert(!await find('#thread-line').getAttribute('d'));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function menu(key, node = find('#thread-title:visible, #held-more:visible').first()) {
    await frame();
    await node.press('Shift+F10');
    await press(find('[role=menu] [data-command="' + key + '"]'));
  }
  const focused = node => node.evaluate(element => element === document.activeElement);
  try {
    if (width === 1280) {
      // The first press must survive the deferred actions import.
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/menus.mjs', async route => { await gate; await route.continue(); }, { times: 1 });
      try {
        await go(active, prior);
        await ready(prior);
        await find('#thread-title').press('Meta+ArrowRight');
      } finally { release(); }
    } else {
      await go(active, prior);
      await ready(prior);
      await press(arrow);
    }
    await checkTopic();
    await row(kept).waitFor();
    assert.deepEqual(await order(rows), [latest, kept, prior]);
    assert(await focused(row(prior)));
    assert.equal(await toast.count(), 0);
    await picture('active');
    await press(row(kept));
    await ready(kept);
    await menu('close-thread');
    await checkTopic();
    await row(kept).waitFor();
    assert(await focused(row(kept)));
    await page.keyboard.press('Enter');
    await ready(kept);
    await find('#thread-title').press('Meta+ArrowRight');
    await checkTopic();
    assert.equal(writes.length, 0);
    await visits.reload();
    await checkTopic();
    await post('arrival');
    await row(prior).locator('strong').filter({ hasText: /new/ }).waitFor({ timeout: 15000 });
    await checkTopic();
    assert.equal((await order(rows))[0], prior);
    await go(former);
    await checkTopic();
    await row(only).waitFor();
    assert(await focused(row(only)));
    assert(!await find('#topic-finished').isVisible());
    await press(row(only));
    await ready(only);
    await press(arrow);
    await checkTopic();
    await row(only).waitFor();
    assert.equal(writes.length, 0);
    await go(none);
    await ready(last);
    const draft = 'Keep these notes about the garden.';
    await box.fill(draft);
    await box.blur();
    const line = find('#messages .message-card').last();
    await line.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frame();
    const before = (await line.boundingBox()).y;
    await page.keyboard.press('Shift+Meta+ArrowRight');
    await toast.getByText('Marked done').waitFor();
    await checkTopic();
    await past.nth(19).waitFor();
    assert(await focused(create));
    assert.deepEqual(await order(past), [last, ...done.slice(0, 9), ...archive.slice(0, 10)]);
    await picture('finished');
    await press(undo);
    await ready(last);
    await frame();
    assert.equal(await box.inputValue(), draft);
    const after = (await line.boundingBox()).y;
    assert(Math.abs(before - after) < 1, JSON.stringify({ before, after }));
    assert.equal(writes[1].args.undo_done, writes[0].operation_id);
    await page.route(origin + '/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'stack.aside') return route.continue();
      await route.fulfill({ json: { ...request, recorded: true, result: null, status: 'rejected',
        error: { code: 'REVISION_CONFLICT', message: 'This thread already changed.' } } });
    });
    await menu('aside');
    await find('.fold-note').filter({ hasText: 'This thread already changed.' }).waitFor();
    await ready(last);
    assert.equal(await box.inputValue(), draft);
    await page.unrouteAll({ behavior: 'wait' });
    await find('#messages .message-card').last().press('Control+Meta+ArrowRight');
    await toast.getByText('Archived').waitFor();
    await checkTopic();
    await press(undo);
    await ready(last);
    assert.equal(await box.inputValue(), draft);
    await menu('mark-done');
    await toast.getByText('Marked done').waitFor();
    const since = Date.now();
    await checkTopic();
    await past.nth(19).waitFor();
    await press(find('#topic-past [data-more=Done]'));
    await press(find('#topic-past [data-more=Archived]'));
    await past.nth(22).waitFor();
    assert.deepEqual(await order(past), [last, ...done, ...archive]);
    await toast.waitFor({ state: 'detached', timeout: 10500 });
    const duration = Date.now() - since;
    assert(duration > 7300 && duration < 10000, String(duration));
    await go(none);
    await checkTopic();
    await press(row(last));
    await ready(last);
    assert.match(await find('#thread-people').innerText(), /^Done/);
    await press(arrow);
    await checkTopic();
    await row(last).waitFor();
    assert(await focused(row(last)));
    await go(none, done.at(-1));
    await ready(done.at(-1));
    assert.match(await find('#thread-people').innerText(), /^Done/);
    await go(never);
    await checkTopic();
    assert(await focused(create));
    assert.equal(await find('#topic-finished').isVisible(), false);
    assert.equal(await past.count(), 0);
    await picture('never');
    await press(create);
    await box.waitFor();
    assert.equal(await box.inputValue(), '');
    assert.equal(await find('#topic-list').isVisible(), false);
    await go(active, latest);
    await ready(latest);
    if (!phone) {
      const draft = 'Keep this separate reply.';
      await box.fill(draft);
      const other = find('#threads a[data-thread-id="' + prior + '"]');
      await menu('aside', other);
      await toast.getByText('Archived').waitFor();
      await ready(latest);
      assert.equal(await box.inputValue(), draft);
      await press(undo);
      await other.waitFor();
      await ready(latest);
      const [child] = await Promise.all([page.waitForEvent('popup'), menu('window')]);
      const monitor = watchPage(child);
      await child.locator('#reply[data-journal=ready] textarea').waitFor();
      await Promise.all([child.waitForEvent('close'), child.locator('#thread-title').press('Meta+ArrowRight')]);
      await checkTopic();
      await press(row(latest));
      await ready(latest);
      assert.equal(await box.inputValue(), draft);
      assert.deepEqual(monitor.failures(), []);
    }
    assert.deepEqual(visits.failures(), []);
    return { width, phone, duration, before, after, standalone: !phone, filed: writes.length };
  } catch (error) {
    console.error({ width, errors: visits.failures(), writes: writes.map(w => w.args), body: (await find('body').innerText()).slice(-550) });
    await picture('failure');
    throw error;
  } finally { await page.close(); }
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'topic-page-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-topic-page.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1440,1280,390]) {
      const result = await exercise(browser, origin, width, async topic => {
        host.stdin.write(topic + '\n');
        return JSON.parse((await lines.next()).value);
      });
      console.log(JSON.stringify({ engine:engine.name(), version:browser.version(), ...result }));
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
