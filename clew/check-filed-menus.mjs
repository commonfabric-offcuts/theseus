// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { POSITION_FORMAT } from '../web/dossier-positions.mjs';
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

const keyboard = process.argv.includes('--topic-keyboard');
const before = process.argv.includes('--expect-refusal');

// Every action starts on an unopened topic. In particular, opening a title
// before Copy link would load the target into the reader and mask this bug.
async function visit(browser, origin, width, scope, group, action, data, post) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const visits = watchPage(page);
  const { topic, id, rows } = data;
  const find = selector => page.locator(selector);
  const press = node => phone ? node.tap() : node.click();
  const menu = find('[role=menu]'), notice = find('.action-notice');
  const command = key => menu.locator('[data-command="' + key + '"]');
  const unopened = async () => {
    assert.equal(await find('#messages').getAttribute('data-thread-id'), '');
    assert(!new URL(page.url()).searchParams.has('message'));
  };
  const reads = [], writes = [];
  page.on('request', request => {
    if (request.url() === origin + '/api/view') reads.push(request.postDataJSON());
    if (request.url() === origin + '/api/command') {
      const body = request.postDataJSON();
      if (body.kind !== 'performance.record') writes.push(body);
    }
  });
  async function picture(name) {
    if (!process.env.CLEW_PICTURES) return;
    await page.screenshot({ path: join(process.env.CLEW_PICTURES,
      [browser.browserType().name(), width, scope.slice(1), group, name].join('-') + '.png') });
  }
  try {
    await page.addInitScript(topic => {
      history.replaceState({ ...history.state, clewTopic: topic }, '');
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    }, topic);
    // Serve the original archive snapshot. The one-root lookup and all
    // commands still reach the real board after a refile on the same shelf.
    if (action === 'stale') await page.route(origin + '/api/view', route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'dossier_archive' && args.topic_id === topic && args.fold === group.toLowerCase())
        return route.fulfill({ json: data.earlier });
      return route.continue();
    });
    await visits.goto(origin + '/clew/?topic=' + topic);
    await find('#topic-past .thread-pin').waitFor({ state: 'attached' });
    await find('#topic-past a').nth(3).waitFor();
    // The outline reads its root and conversation in parallel with the
    // topic. Wait for both to paint before measuring the menu alone.
    await find('#outline a[data-topic-id="' + topic + '"]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    async function expand() {
      if (phone) await press(find('[aria-controls=all-threads]:visible').first());
      const toggle = find(scope + ' button[data-group="' + group + '"]');
      if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
    }
    if (scope !== '#topic-past') await expand();
    const row = find(scope + ' a[data-thread-id="' + id + '"]');
    await row.waitFor();
    await unopened();
    const calls = name => reads.filter(q => q.name === name).map(q => q.args);
    assert.equal(calls('topic_opening').length, 1);
    assert.equal(calls('topic_pins').length, 1);
    assert.deepEqual(calls('dossier_archive').map(q => q.fold).sort(), ['archived', 'done']);
    const batches = calls('topic_messages').map(q => q.message_ids);
    assert.deepEqual(batches.map(batch => batch.length), [2, 2]);
    assert.deepEqual(batches.flat().sort(), [...rows].sort());
    const opening = reads.map(q => q.name).sort();
    const useKey = keyboard && scope === '#topic-past';
    async function openMenu() {
      if (useKey) return row.press('Shift+F10');
      if (!phone) await row.hover();
      await press(row.locator('.rail-actions'));
    }
    // A hidden opener cannot be confirmed by retrying. Only replace the
    // single lookup after the real rows and their pin summary have painted.
    if (action === 'hidden') await page.route(origin + '/api/view', route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic_messages' || args.message_ids?.[0] !== id) return route.continue();
      const reason = group === 'Done' ? { withheld: true } : { removal: {} };
      return route.fulfill({ json: { instance_id: data.earlier.instance_id, topic_id: topic,
        items: [{ id, topic_id: topic, ...reason }] } });
    });
    await openMenu();
    if (before || action === 'stale' || action === 'hidden') {
      await notice.waitFor();
      assert.equal(await notice.innerText(), action === 'stale' ? 'Thread changed. Try again.' : 'Open the thread first to use its actions.');
      assert(await notice.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        // WebKit may split one visible line into multiple text runs.
        const rects = [...range.getClientRects()].filter(r => r.width && r.height);
        return rects.length && rects.every(r => r.top < rects[0].bottom && r.bottom > rects[0].top);
      }));
      assert.equal(await menu.count(), 0);
      await picture(action);
    } else {
      await command('reopen').waitFor();
      assert.equal(await command('reopen').innerText(), group === 'Done' ? 'Reopen' : 'Bring back');
      await menu.locator('[data-command=pin]:not([aria-disabled])').waitFor();
      assert.equal(await command('pin').innerText(), group === 'Done' ? 'Unpin' : 'Pin');
      assert.equal(await row.getAttribute('aria-expanded'), 'true');
      if (action === 'copy') {
        await picture('menu');
        await press(command('link'));
        await page.waitForFunction(() => window.copied);
        assert.equal(await page.evaluate(() => window.copied), origin + '/clew/?' + new URLSearchParams({ topic, message: id }));
      }
    }
    await unopened();
    assert.deepEqual(writes.map(w => w.kind), []);
    const lookup = reads.slice(opening.length);
    assert.deepEqual(lookup.map(q => q.name), before ? [] : ['topic_messages']);
    if (!before) assert.deepEqual(lookup[0].args, { topic_id: topic, message_ids: [id], position_format: POSITION_FORMAT });
    if (action === 'restore') {
      const result = page.waitForResponse(r => r.url() === origin + '/api/command' && r.request().postDataJSON().kind === 'stack.aside');
      await press(command('reopen'));
      const receipt = await (await result).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.message_id, id);
      assert.deepEqual(writes.map(w => w.kind), ['stack.aside']);
      assert.equal(writes[0].target.message_id, id);
      assert.equal(writes[0].expected.aside_revision, data.revision);
      assert.equal(writes[0].args.through, null);
    }
    assert.deepEqual((await post('filed')).sort(), rows.filter(mid => action !== 'restore' || mid !== id).sort());
    // Check both directions. After Mark done the topic can reload the
    // opener, so this case alone does not prove the cached path.
    if (action === 'restore' && scope === '#topic-past' && group === 'Done') {
      await press(find('#topic-active a[data-thread-id="' + id + '"] span').first());
      await find('#messages[data-thread-id="' + id + '"] ~ #reply[data-journal=ready] textarea').waitFor();
      await find('#thread-title:visible, #held-more:visible').first().press('Shift+F10');
      await press(command('mark-done'));
      await find('.release-toast').getByText('Marked done').waitFor();
      await row.waitFor();
      await openMenu();
      await command('reopen').waitFor();
      assert.equal(await command('reopen').innerText(), 'Reopen');
      assert.equal(await row.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(writes.filter(w => w.kind === 'stack.aside').map(w => w.target.message_id), [id, id]);
      assert.deepEqual((await post('filed')).sort(), [...rows].sort());
    }
    // Now read the filed thread itself and use its row in the rail or
    // Threads panel. The visible card proves the opener is in this visit.
    let loadedReads;
    if (action === 'copy' && scope !== '#topic-past') {
      await press(row.locator('span').first());
      await find('#messages .message-card[data-id="' + id + '"]').waitFor();
      await expand();
      await row.waitFor();
      const start = calls('topic_messages').length;
      await openMenu();
      await command('reopen').waitFor();
      assert.equal(await command('reopen').innerText(), group === 'Done' ? 'Reopen' : 'Bring back');
      assert.equal(await row.getAttribute('aria-expanded'), 'true');
      loadedReads = calls('topic_messages').length - start;
      assert.equal(loadedReads, 0);
    }
    assert.deepEqual(visits.failures(), []);
    return { scope, group, action, useKey, opening, lookup: lookup.length, loadedReads, writes: writes.length };
  } catch (error) {
    console.error({ width, scope, group, action, reads: reads.map(q => q.name), writes: writes.map(w => w.kind),
      errors: visits.failures(), body: (await find('body').innerText()).slice(-490) });
    await picture('failure-' + action);
    throw error;
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'filed-menus-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-filed-menus.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    async function post(line) {
      host.stdin.write(line + '\n');
      return JSON.parse((await lines.next()).value);
    }
    for (const width of [390, 1280]) {
      for (const scope of ['#topic-past', width === 390 ? '#past-list' : '#threads']) {
        for (const group of ['Done', 'Archived']) {
          const data = await post(group);
          const actions = ['copy', 'stale', 'restore'];
          if (scope === '#topic-past') actions.unshift('hidden');
          for (const action of before ? ['refused'] : actions) {
            const result = await visit(browser, origin, width, scope, group, action, data, post);
            console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), width, ...result }));
          }
        }
      }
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
