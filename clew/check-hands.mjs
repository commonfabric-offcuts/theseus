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
  const full = phone || ['preview', 'recovery', 'banner', 'steady', 'untouched', 'flat'].includes(mode) ||
    mode.endsWith('-flat');
  const board = full ? '#day-list' : '#threads';
  const row = id => find(board + ' [data-thread-id="' + id + '"]');
  const open = async id => {
    await visits.goto(origin + '/clew/?topic=' + data.topic + '&message=' + id);
    await find('#messages[data-thread-id="' + id + '"] .message-card').first().waitFor();
    await find('#reply[data-journal=ready] textarea').waitFor();
  };
  const overview = async () => {
    if (full) {
      await press(find((phone ? '#phone-nav' : '#thread-heading') + ' [aria-controls=all-threads]'));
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
  async function omitHolder() {
    await page.evaluate(id => {
      const send = window.fetch;
      window.fetch = async (url, init) => {
        const result = await send(url, init);
        if (!window.dropHand || !String(url).endsWith('/api/view') || JSON.parse(init.body).name !== 'topic_opening') return result;
        const answer = await result.json();
        delete answer.feed.dossiers.find(item => item.root_id === id).hands;
        return new Response(JSON.stringify(answer), { status: result.status, headers: result.headers });
      };
      window.dropHand = true;
    }, data.named);
  }
  async function delayRefill() {
    // Hold only the continuation. A matching opening must still win.
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/api/view') || JSON.parse(init.body).name !== 'topic_dossiers') return send(url, init);
        return new Promise(resolve => {
          window.finishRefill = fail => {
            delete window.finishRefill;
            resolve(fail ? new Response('{}') : send(url, init));
          };
        });
      };
    });
  }
  try {
    if (mode === 'labels' || mode === 'calendar') {
      if (mode === 'calendar') {
        await page.route('**/api/view', async route => {
          if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
          const response = await route.fetch(), json = await response.json();
          delete json.feed.dossiers.find(item => item.root_id === data.named).hands;
          await route.fulfill({ response, json });
        });
      }
      await open(data.active);
      await overview();
      const selected = phone ? row(data.active) : find('#current-thread');
      const target = row(data.target), long = row(data.long);
      const title = row(data.named).locator('span'), sent = row(data.sent);
      await target.waitFor();
      assert.equal(await selected.getAttribute('data-hands'), mode === 'calendar' ? null : 'none');
      // Fit a read title exactly so making it bold requires another line.
      const single = !phone && await title.evaluate(async node => {
        await document.fonts.ready;
        const range = document.createRange();
        range.selectNodeContents(node);
        node.style.maxWidth = Math.ceil(range.getBoundingClientRect().width) + 'px';
        return node.getBoundingClientRect().height;
      });
      if (phone) {
        await target.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
      } else await target.hover();
      const y = (await target.boundingBox()).y;
      const countSlots = () => selected.evaluate(node => [...node.querySelectorAll('small, strong')]
        .filter(part => /^\d+ new$/.test(part.textContent)).map(part => [part.tagName, part.textContent,
          part.getBoundingClientRect().bottom <= node.getBoundingClientRect().bottom]));
      if (!phone) {
        assert(await long.evaluate(node => node.firstChild.getBoundingClientRect().height > parseFloat(getComputedStyle(node).lineHeight) + 1));
      }
      await post('ask');
      await find(board + ' [data-thread-id="' + data.long + '"].fresh').waitFor();
      const askWeight = () => long.locator('span').evaluate(node => getComputedStyle(node).fontWeight);
      assert.equal(await askWeight(), '650');
      assert.equal(await long.locator('strong').textContent(), '');
      assert.deepEqual(await countSlots(), []);
      assert.equal((await target.boundingBox()).y, y);
      for (const count of [1, 2]) {
        await post('reply');
        await page.waitForFunction(n => document.querySelector('#messages .new-line span')?.textContent === n + ' new', count);
        assert.deepEqual(await countSlots(), []);
        assert.equal((await target.boundingBox()).y, y);
      }
      await picture(mode + '-held');
      // A receipt clears unread, but the reader still owes this Ask.
      await post('read');
      await post('reply');
      await page.waitForFunction(() => document.querySelector('#messages .new-line span')?.textContent === '3 new');
      await find(board + ' [data-thread-id="' + data.long + '"]:not(.fresh)').waitFor();
      assert.equal(await askWeight(), '650');
      assert.equal(await long.locator('strong').textContent(), '');
      assert.deepEqual(await countSlots(), []);
      assert(await target.evaluate((node, phone) => node.matches(phone ? ':focus' : ':hover'), phone));
      assert.equal((await target.boundingBox()).y, y);
      await picture(mode + '-receipt');
      if (!phone) {
        await post('wrap');
        await find(board + ' [data-thread-id="' + data.named + '"].fresh').waitFor();
        assert.equal((await title.boundingBox()).height, single);
        assert.equal((await target.boundingBox()).y, y);
      }
      if (mode === 'labels') {
        await post('pickup');
        await sent.filter({ hasText: 'worker has it' }).waitFor();
        assert.equal(await sent.locator('.message-face').count(), 0);
        assert.equal((await target.boundingBox()).y, y);
      }
      if (phone) await find('#back-to-thread').focus();
      else await page.mouse.move(0, 0);
      await selected.locator('strong').filter({ hasText: '3 new' }).waitFor();
      assert.deepEqual(await countSlots(), [['STRONG', '3 new', true]]);
      if (mode === 'labels') await sent.locator('.message-face').waitFor();
      await long.locator('strong').filter({ hasText: /ask/i }).waitFor();
      assert.equal(await askWeight(), '400');
      if (!phone) {
        assert((await title.boundingBox()).height > single);
        await title.evaluate(node => { node.style.maxWidth = ''; });
      }
      await picture(mode + '-released');
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'banner') {
      await open(data.done);
      await press(find('#close-thread'));
      await find('#messages[data-thread-id=""]').waitFor({ state: 'attached' });
      await find('#close-thread').waitFor({ state: 'hidden' });
      await overview();
      const more = find(board + ' [data-more=Open]');
      await press(more);
      const banner = find('#all-threads .hands-clear');
      await banner.waitFor();
      const older = row(data.older);
      await older.locator('.message-face').waitFor();
      await page.mouse.move(0, 0);
      await older.evaluate(node => {
        document.activeElement?.blur();
        for (let p = node; p; p = p.parentElement) p.scrollTop = 0;
      });
      const original = await older.elementHandle();
      const position = () => original.evaluate(node => {
        const face = node.querySelector('.message-face');
        return [node.isConnected, node.getBoundingClientRect().y, face?.textContent, node.innerText];
      });
      const before = await position();
      assert(before[0] && before[2]);
      await delayRefill();
      await post('arrival');
      await page.waitForFunction(() => !!window.finishRefill);
      assert.deepEqual(await position(), before);
      assert.deepEqual(await banner.evaluate(node => [node.hidden, node.style.visibility]), [false, 'hidden']);
      await picture('banner-pending');
      await page.evaluate(() => window.finishRefill(false));
      await banner.waitFor();
      await more.waitFor({ state: 'detached' });
      assert.deepEqual(await position(), before);
      await picture('banner-restored');
      assert.deepEqual(visits.failures(), []);
      return { mode, width, y: before[1], passed: true };
    }
    if (mode === 'delayed') {
      await open(data.done);
      await overview();
      const older = row(data.older), more = find(board + ' [data-more=Open]');
      await press(more);
      await older.locator('.message-face').waitFor();
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.activeElement?.blur());
      const position = () => older.evaluate(node => {
        let heading = node;
        while (heading && !heading.matches('[data-group], h4')) heading = heading.previousElementSibling;
        return [heading?.firstChild.data, [...node.parentNode.children].indexOf(node),
          node.querySelector('.message-face')?.textContent, node.querySelector('strong').textContent];
      });
      const before = await position();
      assert.equal(before[0], 'In their hands');
      assert(before[2]);
      await delayRefill();
      await post('answer');
      await page.waitForFunction(() => !!window.finishRefill);
      await row(data.named).filter({ hasText: 'worker answered' }).waitFor();
      assert.deepEqual(await position(), before);
      await picture('more-pending');
      await page.evaluate(() => window.finishRefill(true));
      await more.filter({ hasText: 'Retry' }).waitFor();
      const failed = await position();
      assert.equal(failed[0], 'Additional threads');
      assert(!failed[2] && !failed[3]);
      await press(more);
      await page.waitForFunction(() => !!window.finishRefill);
      assert.deepEqual(await position(), failed);
      await page.evaluate(() => window.finishRefill(false));
      await older.locator('.message-face').waitFor();
      assert.equal((await position())[0], 'In their hands');
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'refusal') {
      await open(data.done);
      await overview();
      const named = row(data.named), more = find(board + ' [data-more=Open]');
      await press(more);
      await row(data.older).waitFor();
      await named.filter({ hasText: 'worker has it' }).waitFor();
      // The first page refreshes for real. Only its continuation fails.
      await page.evaluate(() => {
        const send = window.fetch;
        window.fetch = (url, init) => String(url).endsWith('/api/view') && JSON.parse(init.body).name === 'topic_dossiers'
          ? Promise.resolve(new Response('{}')) : send(url, init);
      });
      await post('answer');
      await more.filter({ hasText: 'Retry' }).waitFor();
      assert.equal(await named.getAttribute('data-hands'), 'yours');
      assert.match(await named.innerText(), /worker answered/);
      assert.equal(await named.locator('.message-face').count(), 0);
      assert(await row(data.older).isVisible());
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'switch' || mode === 'preview' || mode === 'recovery') {
      await open(data.sent);
      await overview();
      const target = row(data.done);
      const heading = () => target.evaluate(node => {
        while (node && !node.matches('[data-group], h4')) node = node.previousElementSibling;
        return node?.firstChild.data;
      });
      const hold = async () => {
        if (!phone) return target.hover();
        await target.focus();
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
        assert(await target.evaluate(node => node === document.activeElement));
      };
      const release = () => phone ? find('#back-to-thread').focus() : page.mouse.move(0, 0);
      await omitHolder();
      await hold();
      const y = (await target.boundingBox()).y;
      if (mode === 'preview') {
        const fresh = row(data.fresh), named = row(data.named);
        await fresh.locator('p').filter({ hasText: 'The kiln is booked' }).waitFor();
        await post('answer');
        await named.filter({ hasText: '1 new' }).waitFor();
        assert.equal(await heading(), 'Answered');
        assert.equal((await target.boundingBox()).y, y);
        assert.equal(await named.locator('p').count(), 0);
        assert.equal(await named.locator('.message-face').count(), 0);
        // Clear a different, visible preview in a second refresh. Insertion
        // and removal in the same frame could hide each other's movement.
        await post('read');
        await post('pickup');
        await find('.message-handoff').waitFor({ state: 'attached' });
        await fresh.locator('p').waitFor({ state: 'detached' });
        assert.equal(await heading(), 'Answered');
        assert.doesNotMatch(await fresh.innerText(), /The kiln is booked/);
        assert.equal((await target.boundingBox()).y, y);
        await release();
        await find(board + ' [data-hands]').first().waitFor({ state: 'detached' });
        assert.equal(await heading(), 'Today');
        assert.equal(await fresh.locator('p').count(), 0);
        assert.deepEqual(visits.failures(), []);
        return { mode, width, passed: true };
      }
      await post('pickup');
      await find('.message-handoff').waitFor({ state: 'attached' });
      assert.equal(await heading(), 'Answered');
      assert.equal((await target.boundingBox()).y, y);
      assert.equal(await row(data.named).locator('.message-face').count(), 0);
      assert.doesNotMatch(await row(data.named).innerText(), /worker has it/);
      await release();
      await find(board + ' [data-hands]').first().waitFor({ state: 'detached' });
      assert.equal(await heading(), 'Today');
      await hold();
      const dayY = (await target.boundingBox()).y;
      const recovering = mode === 'recovery', fresh = row(data.fresh);
      if (recovering) await fresh.locator('p').filter({ hasText: 'The kiln is booked' }).waitFor();
      const before = recovering && await fresh.boundingBox();
      await page.evaluate(() => { window.dropHand = false; });
      if (recovering) await post('read');
      await post('answer');
      await find(board + ' [data-thread-id="' + data.named + '"].fresh').waitFor();
      assert.equal(await heading(), 'Today');
      assert.equal((await target.boundingBox()).y, dayY);
      assert.doesNotMatch(await row(data.named).innerText(), /1 new/);
      if (recovering) {
        assert(before.y < dayY);
        await fresh.locator('p').waitFor({ state: 'detached' });
        assert.equal((await fresh.boundingBox()).height, before.height);
        // An incomplete opening during recovery cannot release the hold.
        for (const missing of [true, false]) {
          await page.evaluate(drop => { window.dropHand = drop; }, missing);
          const arrival = await post('arrival');
          await row(arrival).waitFor();
          assert.equal(await row(data.named).locator('p').count(), 0);
          assert.equal((await target.boundingBox()).y, dayY);
          assert.equal(await heading(), 'Today');
        }
      }
      await release();
      await find(board + ' [data-hands=answered]').first().waitFor();
      assert.equal(await heading(), 'Answered');
      if (recovering) {
        await row(data.named).locator('p').waitFor();
        assert.equal(await fresh.evaluate(node => node.style.minHeight), '');
      }
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode.endsWith('-flat')) {
      const plain = mode === 'edge-flat';
      await open(data.done);
      await press(find('#close-thread'));
      await find('#messages[data-thread-id=""]').waitFor({ state: 'attached' });
      await find('#close-thread').waitFor({ state: 'hidden' });
      await overview();
      const active = find(board);
      const ids = () => active.locator('a').evaluateAll(rows => rows.map(row => row.dataset.threadId));
      const thread = id => active.locator('[data-thread-id="' + id + '"]');
      await thread(data.done).waitFor();
      if (plain) {
        await omitHolder();
        await post('pickup');
        await active.locator('h4').filter({ hasText: /^Today$/ }).waitFor();
      }
      for (let i = (await ids()).length; i < 8; i++) await thread(await post('arrival')).waitFor();
      const order = await ids();
      assert.equal(order.length, 8);
      const id = order.at(-1), target = thread(id);
      if (phone) {
        await target.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
      } else await target.hover();
      const original = await target.elementHandle();
      const position = () => original.evaluate((node, keys) => ({
        held: node.isConnected && (keys ? document.activeElement === node : node.matches(':hover')),
        y: node.getBoundingClientRect().y,
      }), phone);
      const before = await position();
      assert(before.held);
      await page.evaluate(() => { window.dropHand = false; });
      const fresh = await post('arrival');
      await thread(fresh).waitFor();
      assert.deepEqual(await position(), before);
      assert.deepEqual(await ids(), [...order, fresh]);
      assert.equal(await target.locator('.message-face').count(), 0);
      assert.equal(await target.evaluate(node => node.classList.contains('fresh')), false);
      if (phone) await page.keyboard.press('Enter');
      else await page.mouse.click((await target.boundingBox()).x + 10, before.y + 8);
      await find('#messages[data-thread-id="' + id + '"] .message-card').first().waitFor();
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'flat') {
      await open(data.done);
      await press(find('#close-thread'));
      await find('#messages[data-thread-id=""]').waitFor({ state: 'attached' });
      await find('#close-thread').waitFor({ state: 'hidden' });
      await overview();
      const active = find(board);
      const target = active.locator('[data-thread-id="' + data.done + '"]');
      const ids = () => active.locator('a').evaluateAll(rows => rows.map(row => row.dataset.threadId));
      await target.waitFor();
      await omitHolder();
      await post('pickup');
      await active.locator('h4').filter({ hasText: /^Today$/ }).waitFor();
      if (phone) {
        await target.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
        assert(await target.evaluate(node => node === document.activeElement));
      } else await target.hover();
      const y = (await target.boundingBox()).y;
      const order = await ids();
      assert(order.indexOf(data.done) > 0);
      const arrivals = [];
      for (const missing of [false, true, false]) {
        await page.evaluate(drop => { window.dropHand = drop; }, missing);
        const id = await post('arrival');
        await active.locator('[data-thread-id="' + id + '"]').waitFor();
        arrivals.push(id);
        assert.deepEqual(await ids(), [...order, ...arrivals]);
        assert.equal((await target.boundingBox()).y, y);
        assert.equal(await active.locator('h4').first().textContent(), 'Today');
        assert.equal(await active.locator('h4').filter({ hasText: /In (your|their) hands|Answered/ }).count(), 0);
      }
      await post('answer');
      await active.locator('[data-thread-id="' + data.named + '"].fresh').waitFor();
      assert.deepEqual(await ids(), [...order, ...arrivals]);
      assert.equal((await target.boundingBox()).y, y);
      if (phone) await page.keyboard.press('Shift+Tab');
      else await page.mouse.move(0, 0);
      await active.locator('[data-hands=answered]').first().waitFor();
      await active.locator('[data-hands=yours]').filter({ hasText: 'worker answered' }).first().waitFor();
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'untouched' || mode === 'steady') {
      const steady = mode === 'steady';
      const id = steady ? data.done : data.named;
      await open(id);
      await press(find('#close-thread'));
      await page.waitForFunction(id => document.activeElement.dataset.threadId === id, id);
      await overview();
      const target = row(id);
      await target.waitFor();
      const group = node => {
        while (node && node.tagName !== 'H4') node = node.previousElementSibling;
        return node?.textContent;
      };
      if (steady) {
        const older = row(data.older);
        assert.equal(await older.count(), 0);
        await press(find(board + ' [data-more=Open]'));
        await older.waitFor();
        assert.equal(await older.getAttribute('data-hands'), 'none');
        if (phone) {
          await target.press('ArrowDown');
          await page.keyboard.press('ArrowUp');
          assert(await target.evaluate(node => node === document.activeElement));
        } else await target.hover();
        const y = (await target.boundingBox()).y;
        const held = async () => {
          assert.equal(await target.evaluate(group), 'Answered');
          assert.equal((await target.boundingBox()).y, y);
        };
        await post('move');
        await find(board + ' [data-thread-id="' + data.other + '"][data-hands=yours]').waitFor();
        await held();
        // The self-reply stays on the previously loaded second page.
        const refill = page.waitForResponse(response => response.url() === origin + '/api/view' &&
          response.request().postDataJSON().name === 'topic_dossiers');
        await post('refill');
        await refill;
        await find(board + ' [data-thread-id="' + data.older + '"][data-hands=yours]').waitFor();
        await held();
        if (phone) await page.keyboard.press('Shift+Tab');
        else await page.mouse.move(0, 0);
        await find(board + ' h4').filter({ hasText: 'In your hands' }).waitFor();
        assert((await target.boundingBox()).y > y);
        // A successful final page can prove a filing even though the
        // new opening still has a cursor. Do not resurrect that row.
        if (phone) {
          await target.press('ArrowUp');
          await page.keyboard.press('ArrowDown');
        } else await target.hover();
        await post('file');
        await older.waitFor({ state: 'detached' });
        assert(await target.isVisible());
      } else {
        assert.equal(await target.evaluate(group), 'In their hands');
        assert(await target.evaluate(node => node === node.parentNode.querySelector('a')));
        await post('answer');
        const arrival = await post('arrival');
        await row(arrival).waitFor();
        await target.filter({ hasText: 'worker answered' }).waitFor();
        assert.equal(await target.evaluate(group), 'In your hands');
        await picture('untouched');
      }
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
    if (mode === 'return') {
      await open(data.sent);
      const line = find('#messages .message-handoff');
      assert.equal(await line.count(), 0);
      // Simulate just the visibility signal. The private receipt, opening
      // and paint are real. A delivery acknowledgement adds no reaction.
      const hide = value => page.evaluate(hidden => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }, value);
      let openings = 0;
      page.on('request', request => {
        if (request.url() === origin + '/api/view' && request.postDataJSON().name === 'topic_opening') openings++;
      });
      await hide(true);
      await post('ack');
      assert.equal(openings, 0);
      await hide(false);
      await line.waitFor();
      assert.equal(await line.innerText(), 'worker has it');
      assert.equal(await find('#messages .message-reactions').count(), 0);
      assert.equal(openings, 1);
      assert.deepEqual(visits.failures(), []);
      return { mode, width, passed: true };
    }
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
    assert.equal(await find('#messages .message-reactions + .message-handoff').count(), 1);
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
    await row(data.quiet).focus();
    await page.keyboard.press('ArrowDown');
    assert(await named.evaluate(node => node === document.activeElement));
    const prior = await named.boundingBox();
    await post('answer');
    await find('#threads [data-thread-id="' + data.named + '"].fresh').waitFor({ state: 'attached' });
    assert(await named.evaluate(node => node === document.activeElement));
    assert.equal((await named.boundingBox()).y, prior.y);
    await named.filter({ hasText: 'worker answered' }).waitFor();
    const newcomer = await post('arrival');
    await row(newcomer).waitFor();
    assert.equal((await named.boundingBox()).y, prior.y);
    if (!phone) await row(newcomer).hover();
    const firstY = (await row(newcomer).boundingBox()).y;
    const later = await post('arrival');
    await row(later).waitFor();
    assert(await named.evaluate(node => node === document.activeElement));
    assert.equal((await row(newcomer).boundingBox()).y, firstY);
    assert.equal(await row(newcomer).evaluate(node => node.nextElementSibling?.dataset.threadId), later);
    if (phone) await find('#back-to-thread').focus();
    else {
      await page.keyboard.press('Shift+Tab');
      assert.equal((await named.boundingBox()).y, prior.y);
      await page.mouse.move(0, 0);
    }
    await page.waitForFunction(({ board, id }) => {
      const node = document.querySelector(board + ' [data-thread-id="' + id + '"]');
      return node?.previousElementSibling?.firstChild?.data === 'In your hands';
    }, { board, id: data.named });
    assert.equal(await row(later).evaluate(node => node.nextElementSibling?.dataset.threadId), newcomer);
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
    for (const width of [1280, 390]) for (const mode of ['groups', 'untouched', 'steady', 'return', 'empty', 'fallback', 'refusal', 'switch', 'preview', 'recovery', 'flat', 'edge-flat', 'group-flat', 'delayed', 'banner', 'labels', 'calendar']) {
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
