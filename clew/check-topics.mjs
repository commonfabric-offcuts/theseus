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

// Use real commands, opening records and loopback notifications. Only hold
// the destination response. A late paint cannot pass the pressed-state check.
async function exercise(browser, origin, width, post) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(8000);
  const receipts = [], reads = [];
  const visits = watchPage(page);
  const link = id => page.locator('#outline a[data-topic-id="' + id + '"]');
  const shown = id => page.locator('#clew[data-topic="' + id + '"] #reply[data-journal=ready]');
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const picture = async name => {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    // Let the system tap highlight fade before taking phone captures.
    if (phone) await page.waitForTimeout(350);
    await frame();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, [browser.browserType().name(),width,name].join('-') + '.png') });
  };
  const touch = async node => phone ? node.tap() : node.click();
  const topics = page.locator('[aria-controls=topic-panel]');
  const press = async id => {
    if (phone) {
      const back = page.locator('.held-back');
      await (await back.isVisible() ? back : topics).tap();
    }
    await touch(link(id));
  };
  const records = response => {
    if (response.url() !== origin + '/api/command') return [];
    const data = response.request().postDataJSON();
    return data.kind === 'performance.record' ? data.args.records.filter(row => row.kind === 'topic_open') : [];
  };
  page.on('response', response => receipts.push(...records(response)));
  const confirm = async (id, action) => {
    const accepted = page.waitForResponse(response => records(response).some(row => row.topic_id === id));
    const [response] = await Promise.all([accepted, action()]);
    await shown(id).waitFor({ state: 'attached' });
    const result = await response.json();
    assert.equal(result.status, 'committed');
    assert.equal(result.recorded, true);
    assert.equal(result.operation_id, response.request().postDataJSON().operation_id);
    await frame();
  };
  const lists = () => {
    const levels = reads.filter(name => name === 'workspace_topics').length;
    assert.equal(reads.filter(name => name === 'conversation').length, levels,
      'Expected one pinned Conversation read per outline load');
    return levels;
  };
  const current = page.locator('#outline a[aria-current=page]');
  const blocked = Promise.withResolvers(), release = Promise.withResolvers();
  let hold = true;
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      reads.push(name === 'workspace_topics' && args.build === false ? 'conversation' : name);
      if (hold && name === 'topic_opening' && args.topic_id === 'trail') {
        hold = false;
        const response = await route.fetch();
        blocked.resolve();
        await release.promise;
        return route.fulfill({ response });
      }
      return route.continue();
    });
    await post('harbor');
    await confirm('orchard', () => visits.goto(origin + '/clew/?topic=orchard'));
    await current.waitFor({ state: 'attached' });
    assert.equal(lists(), 1);
    const pinned = await page.locator('#outline > a[data-conversation]:first-child').getAttribute('data-topic-id');
    assert(pinned);
    const original = await link('orchard').elementHandle();
    const first = await page.locator('.message-card').first().getAttribute('data-id');
    const trailTitle = await link('trail').locator('span').textContent();
    const box = page.locator('#inline-writing-body');
    let geometry;
    const overview = await page.locator('#all-threads').count();
    const threads = overview ? '#phone-nav [aria-controls=all-threads]' : '[aria-controls=thread-panel]';
    const back = overview ? '#back-to-thread' : '#thread-panel .panel-back';
    if (phone) {
      await topics.tap();
      await page.locator('#topic-panel').waitFor();
      assert.equal(await page.locator('#messages').evaluate(n => n.inert), true);
      assert(await page.locator('#outline a').evaluateAll(links =>
        links.every(link => link.getBoundingClientRect().height >= 44)));
      await picture('topics');
      await page.locator('#topic-panel .panel-back').tap();
      await page.locator(threads).tap();
      await page.locator(overview ? '#all-threads' : '#thread-panel').waitFor();
      if (overview) await page.locator('#day-list a').first().waitFor();
      geometry = await page.locator(overview ? '#day-list a' : '#current-thread, #threads a').evaluateAll(rows =>
        rows.map(row => ({ height: row.getBoundingClientRect().height, preview: !!row.querySelector('p') })));
      assert(geometry.length >= 2 && geometry.every(({ height, preview }) =>
        overview && preview ? height > 44 : height === 44), JSON.stringify(geometry));
      await picture('threads');
      await page.locator(back).tap();
      if (overview) await page.locator('#all-threads').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#messages').evaluate(n => n.inert), false);
    }
    await picture('orchard');
    if (!phone) {
      await page.evaluate(() => document.fonts.ready);
      await frame();
      await page.locator('#thread-line[d]').waitFor({ state: 'attached' });
      geometry = await page.evaluate(() => {
        const head = document.querySelector('#thread-title');
        const thread = document.querySelector('#thread-line');
        const row = document.querySelector('#current-thread span').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(head.firstElementChild);
        const parts = [...range.getClientRects()];
        const first = parts.filter(rect => rect.top < parts[0].bottom);
        const arm = document.querySelector('#thread-arm') ?? thread;
        const start = arm.getPointAtLength(0).matrixTransform(arm.getScreenCTM());
        const end = thread.getPointAtLength(thread.getTotalLength());
        const turn = document.querySelector('#thread-panel').getBoundingClientRect().left + 15;
        const lines = head.firstElementChild.offsetHeight / 25;
        const edge = lines === 1 ? head.getBoundingClientRect().right : Math.max(...first.map(rect => rect.right));
        return { lines, gap: start.x - edge,
          endGap: row.left - end.x, dy: end.y - row.top, turn,
          path: thread.getAttribute('d'), topics: document.querySelector('#topic-line').getAttribute('d') };
      });
      assert(geometry.lines >= (width === 1280 ? 2 : 1) && geometry.lines <= 4);
      assert(Math.abs(geometry.gap - (geometry.lines === 1 ? 8 : 10)) < 0.1 && Math.abs(geometry.endGap - 8) < 0.1);
      assert(geometry.dy > 5 && geometry.dy < 16);
      assert(geometry.topics.includes(' Q62 ') && geometry.topics.includes(' V'));
      assert(geometry.path.includes(' Q' + geometry.turn + ' '));
    }
    const draft = 'Hold this draft at ' + width;
    await box.fill(draft);
    await frame();
    await page.evaluate(() => scrollTo(0, 215));
    await frame();
    const visible = () => page.locator('.message-card .message-words').evaluateAll(words => {
      const line = words.find(word => word.getBoundingClientRect().bottom > 0 && word.getBoundingClientRect().height > 0);
      return { id: line.closest('.message-card').dataset.id, top: line.getBoundingClientRect().top };
    });
    if (!phone) {
      // The pinned title keeps the line in its own layer as the page scrolls.
      await page.locator('#held-connector #thread-line[d]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#topic-connector #thread-line').count(), 0);
    }
    const place = await visible();
    const top = await page.evaluate(() => scrollY);
    assert(top > 0);
    if (phone) assert(await page.locator('.held-back').isVisible(), 'Topics remains reachable when the title starts to scroll away');
    if (overview) {
      // Once the title is held it covers the phone's top buttons. A
      // locator tap there scrolls back to the page header before pressing.
      if (phone && await page.locator('.held-title').isVisible()) {
        await page.locator('.message-card[data-id="' + place.id + '"] .message-words').evaluate(node => {
          for (const [type, clientX] of [['touchstart', 300], ['touchend', 120]]) {
            const point = { clientX, clientY: 210 };
            node.dispatchEvent(Object.assign(new Event(type, { bubbles: true }),
              { touches: type === 'touchend' ? [] : [point], changedTouches: [point] }));
          }
        });
      } else await touch(page.locator(phone ? threads : '#thread-heading [aria-controls=all-threads]'));
      await page.locator('#all-threads').waitFor();
      await visits.goBack();
      await page.locator('#all-threads').waitFor({ state: 'hidden' });
      await frame();
      assert.deepEqual(await visible(), place, 'Thread list Back moved the reading line');
      assert.equal(await box.inputValue(), draft);
    }
    const opening = confirm('trail', async () => {
      await press('trail');
      await blocked.promise;
      await frame();
      assert.equal(await current.getAttribute('data-topic-id'), 'trail', 'Highlight did not precede opening response');
      assert.equal(await page.locator('#topic-title').textContent(), trailTitle);
      assert.equal(await page.locator('#messages').getAttribute('aria-busy'), 'true');
      assert.equal(await page.locator('#messages > *, #reply > *').count(), 0);
      assert.equal(await page.locator('#clew').getAttribute('data-topic'), null);
      assert.equal(lists(), 1);
      await picture('pressed');
      release.resolve();
    });
    await opening;
    assert.equal(await box.inputValue(), '');
    assert.equal(await page.locator('.message-card[data-id="' + first + '"]').count(), 0);
    assert.equal(await page.evaluate(() => scrollY), 0);
    if (!phone) await page.locator('#topic-line[d]').waitFor({ state: 'attached' });
    await picture('trail');
    if (phone) {
      await page.locator(threads).tap();
      const row = page.locator(overview ? '#day-list [aria-current]' : '#current-thread');
      const height = await row.evaluate(el => el.getBoundingClientRect().height);
      if (overview && await row.locator('p').count()) assert(height > 44);
      else assert.equal(height, 44);
      await picture('short-thread');
      await page.locator(back).tap();
      if (overview) await page.locator('#all-threads').waitFor({ state: 'hidden' });
    }
    await confirm('orchard', () => visits.goBack());
    assert.equal(await box.inputValue(), draft);
    assert.deepEqual(await visible(), place, 'Back moved the reading line');
    await confirm('trail', () => visits.goForward());
    await confirm('orchard', () => press('orchard'));
    await confirm('trail', () => press('trail'));
    assert.equal(lists(), 1, 'Repeated list reads on navigation');
    assert.equal(await original.evaluate(node => node.isConnected), true);
    if (phone) await topics.tap();
    const harbor = link('harbor');
    await harbor.focus();
    const badge = harbor.locator('small');
    const before = Number(await badge.textContent());
    assert(Number.isInteger(before) && before > 0);
    assert.equal(await link('moorings').locator('small.ask').textContent(), 'Ask');
    const openings = reads.filter(name => name === 'topic_opening').length;
    const updated = await post('harbor');
    assert.equal(updated.unread, before + 1);
    await badge.filter({ hasText: new RegExp('^' + (before + 1) + '$') }).waitFor();
    assert(await harbor.evaluate(node => node === document.activeElement));
    assert.equal(reads.filter(name => name === 'topic_opening').length, openings);
    assert.equal(lists(), 1, 'Projected badge update reloaded list');
    assert.equal(await link('moorings').locator('small.ask').evaluate(el =>
      getComputedStyle(el).backgroundColor), 'rgb(239, 189, 85)');
    await picture('badges');
    const marked = await post('read-harbor');
    assert.equal(marked.unread, 0);
    await page.waitForFunction(() =>
      document.querySelector('#outline [data-topic-id=harbor] small')?.textContent === '');
    assert(await harbor.evaluate(node => node === document.activeElement));
    assert.equal(lists(), 1, 'Private read mark reloaded list');
    assert.equal(reads.filter(name => name === 'topic_opening').length, openings);
    if (phone) await page.locator('#topic-panel .panel-back').tap();
    const live = await post('trail');
    await page.locator('.message-card[data-id="' + live.id + '"]').waitFor({ state: 'attached' });
    await frame();
    assert.equal(lists(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    assert.deepEqual(receipts.map(r => r.topic_id), ['orchard','trail','orchard','trail','orchard','trail']);
    assert.equal(new Set(receipts.map(r => r.id)).size, 6);
    const switchReads = lists();
    if (!phone) {
      const order = () => page.locator('#outline a').evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
      await harbor.hover();
      const beforeOrder = await order();
      const completed = page.waitForResponse(response => response.url() === origin + '/api/view' &&
        response.request().postDataJSON().name === 'workspace_topics');
      const saved = await post('order');
      const ids = [pinned, ...saved.ids];
      await (await completed).finished();
      await frame();
      assert.notDeepEqual(ids, beforeOrder);
      assert.deepEqual(await order(), beforeOrder, 'The link under the pointer moved');
      await page.mouse.move(500, 120);
      await page.waitForFunction(ids => [...document.querySelectorAll('#outline a')]
        .every((link, index) => link.dataset.topicId === ids[index]), ids);
      assert.deepEqual(await order(), ids);
      assert(await harbor.evaluate(node => node === document.activeElement));
      assert.equal(lists(), 2, 'Expected one new read after a saved order change');
      assert.equal(await current.getAttribute('data-topic-id'), 'trail');
    }
    // Lose the next local write. A refused press must keep the address,
    // highlight and draft together and make the editor accessible again.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (value?.pending?.length) throw new DOMException('Storage full', 'QuotaExceededError');
        return put.call(this, value, ...args);
      };
    });
    const writing = 'Keep this draft on failed storage';
    await box.fill(writing);
    const prior = page.url();
    await press('orchard');
    await page.locator('.reply-feedback [role=status]').filter({ hasText: /keep this draft|Storage full/i }).waitFor();
    if (phone) await page.locator('#topic-panel').waitFor({ state: 'hidden' });
    await frame();
    assert.equal(await box.inputValue(), writing);
    assert.equal(await current.getAttribute('data-topic-id'), 'trail');
    assert.equal(page.url(), prior);
    if (overview) {
      await touch(page.locator(phone ? threads : '#thread-heading [aria-controls=all-threads]'));
      await touch(page.locator('#day-list a').first());
      await page.locator('#all-threads').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#reply').evaluate(n => n.inert), false);
      assert.equal(await box.inputValue(), writing);
      assert.equal(page.url(), prior);
    }
    assert.equal(receipts.length, 6);
    assert.deepEqual(visits.failures(), []);
    return { width, tap:phone, switchReads, orderReads: lists() - switchReads, openings, receipts: receipts.length, top, geometry, badge: [before, updated.unread, marked.unread] };
  } finally {
    release.resolve();
    await page.close();
  }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'topics-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-topics.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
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
