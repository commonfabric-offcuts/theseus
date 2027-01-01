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

async function exercise(browser, { origin, instance, large }, width, post, mode) {
  const phone = width === 390;
  const garden = ['size', 'mismatch', 'denied', 'table'].includes(mode);
  const data = garden ? await post('garden-' + width + '-' + mode) :
    ['large', 'packed'].includes(mode) ? { topic: 'large', root: large } : { topic: 'trail' };
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(8000);
  const visits = watchPage(page);
  const press = node => phone ? node.tap() : node.click();
  const find = selector => page.locator(selector);
  const writer = find('#reply[data-journal=ready] textarea');
  const retry = find('#retry');
  const reads = [];
  const count = name => reads.filter(read => read.name === name).length;
  const wake = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  const loaded = id => page.waitForFunction(id =>
    window[Symbol.for('theseus.topicWorkingSet')]?.().loaded.includes(id), id);
  async function picture(label) {
    if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES,
      [browser.browserType().name(), width, mode, label].join('-') + '.png') });
  }
  let whisper, feed, injected;
  try {
    // Drive a deterministic catch-up with online, without a racing socket wake.
    await page.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch(), answer = await response.json();
      delete answer.transport.live;
      if (mode === 'large' && answer.read_formats) delete answer.read_formats.topic_feed_positions;
      await route.fulfill({ response, json: answer });
    });
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (args.topic_id !== data.topic && !['changes', 'workspaces'].includes(name)) return route.continue();
      reads.push({ name, args });
      const refuse = code => route.fulfill({ status: 200, json: { instance_id: instance, error: { code } } });
      if (name === 'topic_opening' && count(name) === 1) {
        if (mode === 'busy') return refuse('DATABASE_BUSY');
        if (mode === 'size' || mode === 'denied') return refuse('VIEW_TOO_LARGE');
        if (mode === 'mismatch' || mode === 'table') {
          const response = await route.fetch(), answer = await response.json();
          if (mode === 'table') {
            assert.equal(answer.feed.position_format, 'root-table-v1');
            answer.feed.positions = {};
          } else answer.header.summary.topic_id = 'different';
          return route.fulfill({ response, json: answer });
        }
      }
      if (name === 'topic_dossiers' && garden && !feed) {
        const response = await route.fetch();
        feed = await response.json();
        // The server has served the feed but the reader has not received it.
        if (mode !== 'denied') whisper = await post('whisper');
        return route.fulfill({ response, json: feed });
      }
      if (mode === 'denied' && name === 'topic_messages' && args.message_ids?.includes(data.last)) {
        injected = true;
        return refuse('FORBIDDEN');
      }
      return route.continue();
    });
    await visits.goto(origin + '/clew/?topic=' + data.topic + (garden ? '&message=' + data.last : ''));
    if (process.env.CLEW_CONTROL && (garden || mode === 'large')) {
      await retry.waitFor();
      assert.equal(count('topic_dossiers'), 0);
      assert.equal(await writer.count(), 0);
      assert.match(await find('body').innerText(), /Couldn’t refresh this topic/);
    } else if (mode === 'large') {
      await retry.waitFor();
      assert.equal(await find('#reader-status').innerText(), 'This topic is too large to open. Choose another topic, or retry.');
      const other = find('#outline a[data-topic-id="trail"]');
      await other.waitFor({ state: 'attached' });
      await picture('refusal');
      await wake();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.equal(count('topic_opening'), 1);
      assert.equal(count('topic_dossiers'), 1);
      assert.equal(await writer.count(), 0);
      const second = page.waitForResponse(r => r.url() === origin + '/api/view' &&
        r.request().postDataJSON().name === 'topic_dossiers');
      await press(retry);
      assert.equal((await (await second).json()).error.code, 'VIEW_TOO_LARGE');
      await retry.waitFor();
      assert.equal(count('topic_opening'), 2);
      assert.equal(count('topic_dossiers'), 2);
      assert.equal(count('workspaces'), 1);
      if (phone) {
        await press(find('[aria-controls="topic-panel"]'));
        await other.waitFor();
        await picture('topics');
      }
      await press(other);
      await writer.waitFor();
      assert.equal(new URL(page.url()).searchParams.get('topic'), 'trail');
      assert.equal(await retry.isVisible(), false);
    } else if (mode === 'denied') {
      await find('#load-error').waitFor();
      assert(injected);
      assert.equal(count('workspaces'), 0);
      assert.equal(await find('#messages .message-card, #reply textarea').count(), 0);
    } else if (garden) {
      await writer.waitFor();
      assert.equal(await find('#messages').getAttribute('data-thread-id'), data.root);
      assert.equal(count('topic_opening'), 1);
      assert.equal(count('topic'), 1);
      assert.equal(count('topic_dossiers'), 1);
      const read = reads.find(r => r.name === 'topic_dossiers');
      assert.equal(read.args.limit, 8);
      assert.deepEqual(feed.next_cursor, data.cursor);
      assert.deepEqual(feed.dossiers.find(d => d.root_id === data.root).message_cursor, data.history);
      assert(reads.some(r => r.name === 'topic_messages' && r.args.message_ids?.includes(data.last) &&
        r.args.position_format === 'root-table-v1'));
      assert(!feed.items.some(item => item.id === whisper));
      await loaded(data.last);
      await find('#outline a[aria-current=page]').waitFor({ state: 'attached' });
      await picture('recovered');
      // A long unread thread fills its gap from the preview's history cursor.
      await loaded(data.older);
      assert(reads.some(r => r.name === 'topic_messages' && r.args.dossier_id === data.root &&
        r.args.cursor === data.history));
      // The phone keeps the side rail offscreen. Exercise the same pager
      // without changing the selected thread or the reader's location.
      const more = find('#threads [data-more=Open]');
      await more.waitFor({ state: 'attached' });
      const nextPage = page.waitForRequest(r => r.url() === origin + '/api/view' &&
        r.postDataJSON().name === 'topic_dossiers' && r.postDataJSON().args.cursor != null);
      if (phone) await more.evaluate(button => button.click());
      else await press(more);
      assert.deepEqual((await nextPage).postDataJSON().args.cursor, data.cursor);
      await find('#threads [data-thread-id="' + data.unseen + '"]').waitFor({ state: 'attached' });
      await wake();
      await loaded(whisper);
      assert.equal(reads.filter(r => r.name === 'topic_dossiers' && !r.args.cursor).length, 1);
      assert.equal(await post('unseen'), true);
      const body = 'New garden report ' + mode + ' ' + width;
      await writer.fill(body);
      await press(find('#reply [data-send]'));
      await find('#messages .message-card').filter({ hasText: body }).first().waitFor({ state: 'attached' });
      assert.equal(await post('unseen'), true);
    } else {
      if (mode === 'busy') {
        await find('#reply[data-journal=ready] textarea:visible, #retry:visible').first().waitFor();
        if (await retry.isVisible()) await press(retry);
      }
      await writer.waitFor();
      if (mode === 'packed') await loaded(large);
      assert.equal(count('topic_opening'), mode === 'busy' ? 2 : 1);
      assert.equal(count('topic_dossiers'), 0);
      assert.equal(count('topic'), 0);
    }
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ engine: browser.browserType().name(), width, mode,
      openings: count('topic_opening'), feeds: count('topic_dossiers'), replay: !!whisper }));
  } catch (error) {
    console.error({ width, mode, errors: visits.failures(), reads: reads.map(r => r.name),
      body: (await find('body').innerText()).slice(-310) });
    await picture('failure');
    throw error;
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'opening-fallback-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-opening-fallback.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const modes = ['normal', 'size', 'mismatch', 'large', 'busy', 'denied'];
    if (process.env.CLEW_COMBINED) modes.push('table', 'packed');
    for (const width of [390, 1280]) for (const mode of modes) {
      await exercise(browser, seed, width, async action => {
        host.stdin.write(action + '\n');
        return JSON.parse((await lines.next()).value);
      }, mode);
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
