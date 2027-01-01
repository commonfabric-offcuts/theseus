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

async function exercise(browser, origin, width, post, mode) {
  const data = await post('studio-' + width + '-' + mode);
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(8500);
  const visits = watchPage(page);
  const press = node => phone ? node.tap() : node.click();
  const find = selector => page.locator(selector);
  const board = phone ? '#day-list' : '#threads';
  const row = id => find(board + ' [data-thread-id="' + id + '"]');
  const open = async id => {
    await visits.goto(origin + '/clew/?topic=' + data.topic + '&message=' + id);
    await find('#messages[data-thread-id="' + id + '"] .message-card').first().waitFor();
    await find('#reply[data-journal=ready] textarea').waitFor();
  };
  const overview = async () => {
    if (phone) {
      await press(find('#phone-nav [aria-controls=all-threads]'));
      await find('#day-list a').first().waitFor();
    }
  };
  async function picture(label) {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(process.env.CLEW_PICTURES,
      [browser.browserType().name(), width, label].join('-') + '.png') });
  }
  try {
    if (mode === 'fallback') {
      // Change one row of a real opening in an isolated visit. No racing
      // request interception while leaving the previous thread.
      await page.addInitScript(() => {
        const send = window.fetch;
        window.fetch = async function(url, init) {
          const result = await send.call(this, url, init);
          if (!String(url).endsWith('/api/view') || JSON.parse(init.body).name !== 'topic_opening') return result;
          const answer = await result.json();
          delete answer.feed.dossiers.at(-1).hands;
          return new Response(JSON.stringify(answer), { status: result.status, headers: result.headers });
        };
      });
      await open(data.sent);
      await overview();
      assert.equal(await find(board + ' [data-hands]').count(), 0);
      assert.equal(await find(board + (phone ? ' h4' : ' button[data-group]')).first().evaluate(node => node.firstChild.data), 'Today');
      assert.equal(await find('#next-for-you').isVisible(), false);
      await picture('fallback');
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'empty') {
      await open(data.done);
      await overview();
      assert.equal(await find(board + ' [data-hands=yours]').count(), 0);
      assert.equal(await find(board + ' [data-hands=theirs]').count(), 0);
      assert.equal(await find(board + ' [data-hands=answered]').count(), 1);
      assert.equal(await find('#next-for-you').isVisible(), false);
      if (phone) {
        const note = find('#all-threads .hands-clear');
        assert.match(await note.innerText(), /Nothing here needs you./);
        assert.equal(await note.locator('small').innerText(), 'One thread has been answered.');
      }
      await picture('empty');
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    await open(data.named);
    await picture('reader');
    assert.equal(await find('.message-handoff').count(), 1);
    assert.equal(await find('#messages [data-id="' + data.named + '"] .message-handoff').innerText(), 'worker has it');
    const next = find('#next-for-you a');
    assert.equal(await next.getAttribute('data-thread-id'), data.fresh);
    await overview();
    await picture('groups');
    const labels = find(board + (phone ? ' h4' : ' button[data-group]'));
    assert.deepEqual(await labels.evaluateAll(nodes => nodes.map(node => node.firstChild.data)),
      ['In your hands', 'In their hands', 'Answered', 'Other threads']);
    assert.equal(await row(data.sent).getAttribute('data-hands'), 'theirs');
    assert.equal(await row(data.sent).locator('.message-face').count(), 0);
    assert.match(await row(data.sent).textContent(), /Sent, no one has picked it up yet/);
    assert.match(await row(data.quiet).textContent(), /No answer yet/);
    assert.match(await row(data.fresh).textContent(), /worker answered/);
    assert.equal(await row(data.done).getAttribute('data-hands'), 'answered');
    assert.equal(await row(data.other).getAttribute('data-hands'), 'none');
    assert.equal(await find(board + ' [data-hands=theirs] .message-face').count(), 1);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (phone) assert(await find('#day-list a').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44)));

    await press(row(data.sent));
    await find('#messages[data-thread-id="' + data.sent + '"] .message-card').waitFor();
    assert.equal(await find('.message-handoff').count(), 0);
    await post('pickup');
    await find('.message-handoff').waitFor();
    await picture('picked-up');
    await overview();
    const named = row(data.named);
    if (!phone) await named.hover();
    await named.focus();
    const prior = await named.boundingBox();
    await post('answer');
    await find('#threads [data-thread-id="' + data.named + '"].fresh').waitFor({ state: 'attached' });
    assert(await named.evaluate(node => node === document.activeElement));
    assert.equal((await named.boundingBox()).y, prior.y);
    await page.keyboard.press('Tab');
    if (!phone) {
      assert.equal((await named.boundingBox()).y, prior.y);
      await page.mouse.move(0, 0);
    }
    await find(board + ' [data-thread-id="' + data.named + '"][data-hands=yours]').waitFor();
    if (phone) await press(find('#back-to-thread'));
    await press(next);
    await find('#messages[data-thread-id="' + data.named + '"] .message-card').first().waitFor();
    await find('#reply[data-journal=ready] textarea').waitFor();
    assert.equal(await find('.message-handoff').count(), 0);

    assert.deepEqual(visits.failures(), []);
    return { mode, width, tap: phone, passed: true };
  } catch (error) {
    console.error({ width, errors: visits.failures(), body: (await find('body').innerText()).slice(-650) });
    await picture('failure');
    throw error;
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'thread-hands-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-hands.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1280, 390]) for (const mode of ['groups', 'empty', 'fallback']) {
      const result = await exercise(browser, origin, width, async topic => {
        host.stdin.write(topic + '\n');
        return JSON.parse((await lines.next()).value);
      }, mode);
      console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), ...result }));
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
