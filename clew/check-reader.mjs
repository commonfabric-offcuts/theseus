// Functional checks on a disposable loopback board. No timings or speed verdict.
import { beforePreload } from './check-cold.mjs';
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

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function openActions(page, card) {
  await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
  await page.keyboard.press('Shift+F10');
}

async function checkCover(page, origin, visits) {
  const main = page.locator('#clew'), dialog = page.locator('dialog.room[open]');
  const field = dialog.locator('textarea');
  const writes = [];
  let release, changed = false;
  await page.route(origin + '/api/bootstrap', async route => {
    const response = await route.fetch(), data = await response.json();
    if (release) await release.promise;
    await route.fulfill({ response, json: { ...data, person: true, actor: changed ? 'other-reader' : data.actor } });
  });
  page.on('request', request => {
    if (request.url() !== origin + '/api/command') return;
    const { kind } = request.postDataJSON();
    if (['submission.prepare', 'message.send'].includes(kind)) writes.push(kind);
  });
  await page.addInitScript(() => {
    if (!location.search.includes('no-marker')) return;
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'theseus-people-session-change') throw Error('Storage unavailable');
      return read.call(this, key);
    };
  });
  for (const marker of [false, true]) {
    try {
      changed = false;
      await visits.goto(origin + '/clew/?topic=harbor' + (marker ? '' : '&no-marker'));
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      const cards = page.locator('.message-card:visible');
      await openActions(page, marker ? cards.first() : cards.last());
      await page.locator('[role=menu] [data-command=reader]').click();
      const draft = 'Only the current reader can see this draft.';
      await field.fill(draft);
      await field.evaluate(el => el.setSelectionRange(8, 8));
      release = Promise.withResolvers();
      const held = page.waitForRequest(origin + '/api/bootstrap');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await held;
      await frames(page);
      assert.equal(await dialog.count(), 1);
      assert.equal(await main.isVisible(), marker);
      assert.equal(await dialog.isVisible(), marker);
      assert.equal(await field.isVisible(), marker);
      if (marker) {
        assert(await field.evaluate(el => el === document.activeElement && el.selectionStart === 8));
        await page.keyboard.type('same ');
        assert.equal(await field.inputValue(), draft.slice(0, 8) + 'same ' + draft.slice(8));
        await dialog.locator('[data-send]').click();
        await dialog.locator('[data-check]').waitFor();
        assert.deepEqual(writes, []);
        const sent = page.waitForResponse(response => response.url() === origin + '/api/command' &&
          response.request().postDataJSON().kind === 'message.send');
        release.resolve();
        assert((await sent).ok());
        await dialog.waitFor({ state: 'detached' });
        assert.deepEqual(writes, ['submission.prepare', 'message.send']);
      } else {
        release.resolve();
        await main.waitFor();
        await field.waitFor();
        assert.equal(await field.inputValue(), draft);
        assert.equal(await field.evaluate(el => el.selectionStart), 8);
        changed = true;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.locator('#load-error').waitFor();
        await page.locator('.fold-reader').waitFor({ state: 'detached' });
        assert.equal(await main.isVisible(), false);
        assert.deepEqual(writes, []);
      }
    } finally { release?.resolve(); release = null; }
  }
}
for (const engine of [chromium, webkit]) {
  // Desktop runs leave an unsent reply on the server. Give each
  // viewport a fresh board so restoring that draft cannot mask a quote.
  for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
    const directory = await mkdtemp(join(scratch, 'unread-'));
    const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
      { stdio: ['pipe', 'pipe', 'inherit'] });
    const exited = once(host, 'exit');
    const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    let browser;
    try {
      const { origin, instance } = JSON.parse((await lines.next()).value);
      assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.match(instance, /^synthetic-/);
      browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
      const page = await browser.newPage({viewport:{width,height}});
      const loaded = [], requests = [], prepared = [], sent = [];
      await beforePreload(page);
      page.setDefaultTimeout(6000);
      const visits = watchPage(page);
      page.on('request', request => {
        if (/reading-room\.(mjs|css)/.test(request.url())) loaded.push(request.url());
        if (request.url().endsWith('/api/view')) requests.push(request.postDataJSON().name);
        if (request.url().endsWith('/api/command')) {
          const { kind, args, operation_id } = request.postDataJSON();
          if (kind === 'submission.prepare') prepared.push(args);
          if (kind === 'message.send') sent.push(operation_id);
        }
      });
      const cards = page.locator('.message-card:visible');
      const dialog = page.locator('dialog.room[open]');
      const field = dialog.locator('textarea');
      try {
        await visits.goto(origin + '/clew/?topic=orchard');
        await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
        await page.locator('.history-gap:visible').waitFor();
        assert.deepEqual(loaded, []);
        const ids = await cards.evaluateAll(rows => rows.map(row => row.dataset.id));
        const held = 'Unsent on the last card at ' + width;
        await page.locator('#reply textarea').fill(held);
        await page.locator('#reply textarea').press('Escape');
        // Dismiss the first open before its import arrives.
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route('**/reading-room.mjs', async route => { await gate; await route.continue(); });
        await openActions(page, cards.first());
        await page.locator('[role=menu] [data-command=reader]').waitFor();
        assert.equal(await page.locator('[role=menu] [data-command=reader]').count(), 1, 'Missing Reader action');
        const request = page.waitForRequest('**/reading-room.mjs');
        await page.locator('[role=menu] [data-command=reader]').click();
        await request;
        await page.keyboard.press('Escape');
        await page.locator('.fold-reader').waitFor({ state: 'detached' });
        await cards.nth(1).evaluate(el => { el.tabIndex = -1; el.focus(); });
        await frames(page);
        const original = await cards.first().boundingBox();
        const open = async index => {
          await openActions(page, cards.nth(index));
          await page.locator('[role=menu] [data-command=reader]').click();
          await dialog.waitFor();
          await field.waitFor();
          await page.evaluate(() => document.fonts.ready);
          await frames(page);
          assert.equal(await dialog.getAttribute('data-message'), ids[index]);
        };
        const second = open(1);
        await page.locator('.fold-reader[open]').waitFor();
        release();
        await second;
        const lazyAssets = loaded.length;
        assert.equal(lazyAssets, 2);
        assert.equal(requests.filter(n => n === 'source').length, 0);
        assert.equal(await dialog.evaluate(el => el.scrollWidth - el.clientWidth), 0);
        const body = dialog.locator('.room-words');
        assert(await body.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'none'));
        assert.equal(await dialog.locator('.room-position').textContent(), '');
        assert.equal(await dialog.locator('.room-face').getAttribute('data-tone'), 'sa');
        const words = (await body.innerText()).trim();
        assert(words.length > 1);
        const right = await dialog.locator('.room-side').boundingBox(), left = await body.boundingBox();
        if (width > 760) assert(right.x >= left.x + left.width - 1);
        else assert(right.y >= left.y + left.height - 1);
        const sentence = 'A blue boat passed the marker.';
        const point = await body.evaluate((el, text) => {
          const spans = [...el.children].filter(node => node.textContent.trim() === text);
          const rect = spans[2].getClientRects()[0];
          return { x: rect.x + 5, y: rect.y + rect.height / 2 };
        }, sentence);
        await page.mouse.click(point.x, point.y);
        await dialog.getByRole('button', { name: 'Quote selection' }).waitFor();
        assert.equal(await page.evaluate(() => getSelection().toString()), sentence);
        if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES, engine.name() + '-reader-' + width + '.png') });
        await page.keyboard.press('Enter');
        assert.equal(await field.inputValue(), '> ' + sentence + '\n\n');
        await field.fill('');
        await body.evaluate(node => getSelection().selectAllChildren(node));
        await dialog.locator('.room-quote').click();
        const citation = await field.inputValue();
        assert(citation.startsWith('> Field report 23\n> \n> A blue boat passed the marker.'));
        assert(citation.endsWith('> | Pier | Boats |\n> | --- | --- |\n> | East | 8 |\n> | West | 12 |\n\n'));
        await field.press('End');
        await field.pressSequentially('A response at ' + width);
        const pending = await field.inputValue();
        await dialog.getByRole('button', { name: 'Next message' }).click();
        await page.locator('dialog[data-message="' + ids[2] + '"] textarea').waitFor();
        assert.equal(await dialog.locator('.room-neighbors button > span').evaluate(note =>
          note.lastChild.textContent.trim()), 'Field report 23');
        assert.equal(await field.inputValue(), held);
        await dialog.getByRole('button', { name: 'Previous message' }).click();
        await page.locator('dialog[data-message="' + ids[1] + '"] textarea').waitFor();
        assert.equal(await field.inputValue(), pending);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await page.locator('#reply textarea').inputValue(), held);
        await frames(page);
        assert.equal((await cards.first().boundingBox()).y, original.y);
        assert.equal(await page.evaluate(() => document.activeElement.closest('.message-card')?.dataset.id), ids[1]);
        await open(1);
        assert.equal(await field.inputValue(), pending);
        // Each star receipt schedules a fresh opening that retires the old
        // history cursor. Exercise Previous on the newly painted gap.
        for (const name of ['Star message', 'Unstar message']) {
          const opening = page.waitForResponse(response => response.url() === origin + '/api/view' &&
            response.request().postDataJSON().name === 'topic_opening');
          await dialog.getByRole('button', { name, exact: true }).click();
          assert.equal(await (await opening).finished(), null);
          await frames(page);
        }
        await dialog.getByRole('button', { name: 'Star message', exact: true }).waitFor();
        await dialog.locator('.room-bar').getByRole('button', { name: 'Previous message' }).click();
        await dialog.locator('.room-words').filter({ hasText: /^Field report 22/ }).waitFor();
        await field.waitFor();
        assert.match(await body.innerText(), /^Field report 22/);
        await dialog.locator('.room-bar').getByRole('button', { name: 'Next message' }).click();
        await page.locator('dialog[data-message="' + ids[1] + '"] textarea').waitFor();
        assert.equal(await field.inputValue(), pending);
        if (width === 390) {
          await field.press('Alt+Enter');
          await dialog.getByText('Sent.', { exact: true }).waitFor();
          assert.equal(await field.inputValue(), '');
          assert.equal(sent.length, 1);
          assert.equal(prepared.length, 1);
          assert.equal(prepared[0].visible_reply.source_ref.id, ids[1]);
          const { quotes } = prepared[0].visible_reply;
          assert.equal(quotes.length, 1);
          assert.deepEqual(quotes[0].source, { kind: 'message', id: ids[1], revision: 1 });
          assert.equal(quotes[0].excerpt.split('\n').map(line => '> ' + line).join('\n') + '\n\n', citation);
          await field.press('Shift+Meta+Enter');
        } else {
          const grip = dialog.getByRole('separator', { name: 'Reply width' });
          await grip.press('ArrowLeft');
          assert.equal(await grip.getAttribute('aria-valuenow'), '37');
          await grip.press('Shift+ArrowRight');
          assert.equal(await grip.getAttribute('aria-valuenow'), '27');
          await dialog.locator('.room-back').click();
        }
        await dialog.waitFor({ state: 'detached' });
        // Verify the sent reply in the thread before leaving. A hard
        // navigation immediately after Sent can interrupt the refresh.
        if (width === 390) {
          await cards.filter({ hasText: 'A response at ' + width }).last().waitFor();
          await frames(page);
        }
        // A short message keeps the input in view even on the phone.
        // Clip its opening words. An intervening revision must never
        // be inserted as the selected message's source.
        let clipped, expansions = 0;
        await page.route(origin + '/api/view', async route => {
          const { name, args } = route.request().postDataJSON();
          if (name === 'source') {
            assert.deepEqual(args, { kind: 'message', id: clipped });
            if (++expansions !== 1) return route.continue();
            const response = await route.fetch(), source = await response.json();
            return route.fulfill({ response, json: { ...source, revision: source.revision + 1, body: 'Wrong text' } });
          }
          if (name !== 'topic_opening' || args.topic_id !== 'trail') return route.continue();
          const response = await route.fetch(), json = await response.json();
          const [item, next] = [...json.feed.items].sort((a, b) => a.seq - b.seq).slice(-2);
          next.body = '| [Pier](https://example.org/plan) | Boats |\n| --- | --- |\n| East | 8 |';
          clipped = item.id;
          Object.assign(item, { body: item.body.slice(0, 8), preview: true });
          return route.fulfill({ response, json });
        });
        await visits.goto(origin + '/clew/?topic=trail');
        await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
        assert.equal(expansions, 0);
        await openActions(page, cards.nth(1));
        await page.locator('[role=menu] [data-command=reader]').click();
        await field.waitFor();
        const retry = body.getByRole('button', { name: /Retry/ });
        await retry.waitFor();
        assert.equal(await dialog.locator('.room-preview').textContent(), 'Field re');
        assert.equal(await dialog.locator('.room-neighbors button').first().textContent(), 'Previous message…');
        assert.equal(await dialog.locator('.room-neighbors button > span').evaluate(note =>
          note.lastChild.textContent.trim()), 'Pier Boats');
        assert(await dialog.locator('.room-quote').isDisabled());
        assert(!(await body.innerText()).includes('Wrong text'));
        await retry.click();
        await body.filter({ hasText: /blue boat/ }).waitFor();
        assert.equal(await dialog.locator('.room-preview').textContent(), 'Field report 17');
        assert.equal(expansions, 2);
        await page.evaluate(() => document.fonts.ready);
        await frames(page);
        const box = await dialog.locator('.reply-box').boundingBox();
        assert(box.y + box.height < height, 'Short message should show the reply box');
        assert.equal(box.height, width === 390 ? 96 : 134);
        if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES, engine.name() + '-short-' + width + '.png') });
        await page.keyboard.press('Meta+a');
        await page.keyboard.press('Enter');
        assert.match(await field.inputValue(), /^> Field report /);
        await field.fill('');
        await body.evaluate(el => {
          const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node; (node = nodes.nextNode());) {
            const index = node.data.indexOf('blue boat');
            if (index < 0) continue;
            getSelection().setBaseAndExtent(node, index + 9, node, index);
            return;
          }
          throw Error('No text to select');
        });
        await dialog.getByRole('button', { name: 'Quote selection' }).click();
        assert.equal(await field.inputValue(), '> blue boat\n\n');
        await dialog.locator('.room-back').click();
        await dialog.waitFor({ state: 'detached' });
        await visits.goto(origin + '/clew/?topic=harbor');
        await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
        await openActions(page, cards.last());
        await page.locator('[role=menu] [data-command=reader]').click();
        await field.waitFor();
        const later = dialog.locator('.room-bar').getByRole('button', { name: 'Next message' });
        assert(await later.isDisabled());
        host.stdin.write('harbor\n');
        const arrival = JSON.parse((await lines.next()).value);
        await later.click({ timeout: 12000 });
        await dialog.locator('.room-words').filter({ hasText: arrival.body }).waitFor();
        assert.equal(await dialog.getAttribute('data-message'), arrival.id);
        await dialog.locator('.room-more').click();
        await dialog.locator('[role=menu]:visible').waitFor();
        assert.equal(await dialog.locator('[data-command=reader], [data-command=fold]').count(), 0);
        await page.keyboard.press('Escape');
        await dialog.locator('[role=menu]').waitFor({ state: 'detached' });
        assert(await dialog.locator('.room-more').evaluate(node => node === document.activeElement));
        assert.equal(page.context().pages().length, 1);
        await checkCover(page, origin, visits);
        assert.deepEqual(visits.failures(), []);
        console.log(JSON.stringify({ engine: engine.name(), width, lazyAssets, shift: 0, citation: citation.length, drafts: 2, sent: sent.length, box: box.height }));
      } catch (e) {
        console.error({ engine: engine.name(), width, errors: visits.failures(), loaded, requests, notices: await dialog.locator('.room-notice').allTextContents(),
          dialog: (await dialog.allTextContents()).join(' ').slice(0, 225) });
        throw e;
      } finally { await page.close(); }
    } finally {
      await browser?.close();
      if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
      const [code] = await exited;
      assert.equal(code, 0);
      assert.deepEqual(await readdir(directory), []);
      await rmdir(directory);
    }
  }
}
