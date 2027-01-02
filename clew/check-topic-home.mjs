import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function check(browser, width) {
  const child = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-topic-home.py', import.meta.url)),
    fixture, checkout, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const { value } = await lines.next();
  assert(value, 'The isolated Core fixture did not start.');
  const { origin, other, held, sent, asks, thread, topic, answer, empty, quiet, only, otherSettle, otherTable,
    editor, otherEditor } = JSON.parse(value);
  const control = async words => {
    child.stdin.write(words + '\n');
    return JSON.parse((await lines.next()).value);
  };
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const visits = watchPage(page);
  const find = selector => page.locator(selector);
  const title = id => find('#topic-home a[data-thread-id="' + id + '"]');
  const settle = id => find('#topic-home article[data-id="' + id + '"] .clew-ask-choice').first();
  const picture = async name => {
    if (!CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ fullPage: true, path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-' + name + '.png') });
  };
  const press = node => phone ? node.tap() : node.press('Enter');
  const open = async (destination, message) => {
    await visits.goto(origin + '/clew/?' + new URLSearchParams({ topic: destination, message }));
    await find('#thread-title:visible').press('Meta+ArrowRight');
    await find('#topic-list[data-topic-home]:visible').waitFor();
  };
  let blocked = true, named = [];
  const release = Promise.withResolvers();
  let observedAnswer = false;
  try {
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'topic_messages' && args.message_ids?.some(id => [answer, ...asks.map(row => row[1])].includes(id))) {
        named.push(args.message_ids);
        if (blocked) await release.promise;
      }
      return route.continue();
    });
    page.on('response', async response => {
      if (!response.url().endsWith('/api/command')) return;
      const request = response.request().postDataJSON();
      if (request.kind !== 'topic.read_through' || !request.args.seen_revisions?.[answer]) return;
      const reply = await response.json().catch(() => null);
      if (reply?.result?.seen_revisions?.[answer]) observedAnswer = true;
    });
    const openingRead = page.waitForRequest(request => request.url().endsWith('/api/view') &&
      request.postDataJSON().args?.message_ids?.includes(answer));
    await open(topic, other);
    await openingRead;
    assert(await find('#topic-new').isVisible());
    assert.equal(await find('#topic-home .clew-ask').count(), 0);
    blocked = false;
    release.resolve();
    await find('#topic-home .clew-ask').last().waitFor();
    await find('#topic-home .message-words').getByText('The shop opens at nine tomorrow.').waitFor();
    const from = [...asks, [thread, answer]].map(([, id]) => id);
    assert.deepEqual(await find('#topic-home > article').evaluateAll(nodes => nodes.map(node => node.dataset.id)), from);
    assert(named.every(ids => ids.length <= 4 && ids.every(id => from.includes(id))));
    assert.equal(await title(other).count(), 0);
    assert.equal(await find('#topic-active').isVisible(), phone);
    if (phone) {
      assert((await find('#topic-active').boundingBox()).y >= (await find('#topic-new').boundingBox()).y);
      assert(!await find('#topic-active a[data-thread-id="' + asks[0][0] + '"]').count());
      await find('#for-you:visible').waitFor();
      const tapTargets = () => {
        const start = document.getElementById('topic-new'), forYou = document.getElementById('for-you');
        const a = start.getBoundingClientRect(), b = forYou.getBoundingClientRect();
        const intersects = a.top < b.bottom && a.bottom > b.top && a.right > b.left;
        const hit = document.elementFromPoint(a.right - 5, (a.top + a.bottom) / 2);
        const original = document.elementFromPoint(320, 860);
        const originalTarget = start.contains(original) ? 'New thread' : forYou.contains(original) ? 'For you' : null;
        return { intersects, originalTarget, startTap: start.contains(hit), forYouTap: forYou.contains(hit),
          start: a.toJSON(), forYou: b.toJSON(), scroll: window.scrollY };
      };
      const before = process.env.HOME_COMPOSER_PROBE && await page.evaluate(tapTargets);
      await page.evaluate(() => {
        const composer = document.getElementById('topic-new').getBoundingClientRect();
        const fixed = document.getElementById('for-you').getBoundingClientRect();
        window.scrollBy(0, composer.top - fixed.top - 4);
      });
      if (process.env.HOME_COMPOSER_PROBE) {
        console.log(browser.browserType().name(), width, JSON.stringify({ before, aligned: await page.evaluate(tapTargets) }));
        return;
      }
      await page.waitForFunction(() => {
        const start = document.getElementById('topic-new'), forYou = document.getElementById('for-you');
        const a = start.getBoundingClientRect(), b = forYou.getBoundingClientRect();
        return a.top < b.bottom && a.bottom > b.top && a.right <= b.left &&
          start.contains(document.elementFromPoint(a.right - 5, (a.top + a.bottom) / 2));
      });
      const tap = await page.evaluate(tapTargets);
      await page.touchscreen.tap(tap.start.right - 5, (tap.start.top + tap.start.bottom) / 2);
      await find('#reply[data-journal=ready] textarea').waitFor();
      await find('#reply [data-close]:visible').tap();
      await find('#topic-list:visible').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      const groupOf = id => find('#topic-active a[data-thread-id="' + id + '"]').evaluate(link => {
        let heading = link.previousElementSibling;
        while (heading && heading.tagName !== 'H2') heading = heading.previousElementSibling;
        return heading?.textContent;
      });
      assert.equal(await groupOf(held), 'In their hands');
      assert.equal(await groupOf(sent), 'Other threads');
    }
    await picture('populated');
    const next = title(asks[1][0]), rest = title(thread);
    const y = (await next.boundingBox()).y, nextY = (await rest.boundingBox()).y;
    await press(settle(asks[0][1]));
    await title(asks[0][0]).waitFor({ state: 'detached' });
    assert.equal((await next.boundingBox()).y, y);
    assert.equal((await rest.boundingBox()).y, nextY);
    if (!phone) assert(await next.evaluate(node => node === document.activeElement));
    await find('#topic-home article[data-id="' + answer + '"] .message-words').scrollIntoViewIfNeeded();
    for (let attempt = 0; attempt < 40 && !observedAnswer; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert(observedAnswer, 'Viewing the answer should report its specific revision.');
    assert(await rest.isVisible(), 'A read answer remains in the current visit.');
    const original = (await rest.boundingBox()).y;
    const [newThread, newAsk] = await control('arrival');
    await title(newThread).waitFor();
    assert.equal(await find('#topic-home > article').last().getAttribute('data-id'), newAsk);
    assert.equal((await rest.boundingBox()).y, original);
    await picture('ask-arrival');
    const stay = (await rest.boundingBox()).y;
    const refresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON().name === 'topic_opening');
    await control('settle ' + asks[1][1]);
    await title(asks[1][0]).waitFor({ state: 'detached' });
    await refresh;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal((await rest.boundingBox()).y, stay);
    await press(settle(newAsk));
    await title(newThread).waitFor({ state: 'detached' });
    await open(topic, other);
    await find('#topic-home-clear:visible').waitFor();
    assert.equal(await title(thread).count(), 0, 'The read answer leaves on the next visit.');
    await open('clear', empty);
    await find('#topic-home-clear:visible').waitFor();
    assert.match(await find('#topic-home-clear').innerText(), /Nothing here needs you\..*One thread is with someone\./s);
    await picture('empty');
    await open('settle', otherSettle);
    await title(only).waitFor();
    await press(find('#topic-home .clew-ask-choice').first());
    await find('#topic-home-clear:visible').waitFor();
    assert.equal(await find('#topic-home > .topic-home-space').count(), 0);
    await picture('last-settled');
    await open('quiet', quiet);
    assert.match(await find('#topic-home-clear:visible').innerText(), /Nobody is asking you anything\.\s*One thread has no answer yet\./);
    await picture('no-answer');
    await open('schedule', otherTable);
    await find('#topic-home .message-words table').waitFor();
    assert.equal(await find('#topic-home .message-words table tbody tr').count(), 8);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await picture('long-table');
    await open('editor', otherEditor);
    await press(find('#topic-home').getByRole('button', { name: 'Answer in your own words' }));
    const field = find('.topic-home-editor textarea');
    await field.fill('Friday works for me.');
    await press(find('.topic-home-editor').getByRole('button', { name: 'Send' }));
    await title(editor).waitFor({ state: 'detached' });
    await find('#topic-home-clear:visible').waitFor();
    assert.deepEqual(visits.failures(), []);
    console.log(browser.browserType().name(), width, 'topic home passed');
  } finally {
    release.resolve();
    await page.close();
    child.stdin.end('stop\n');
    assert.equal((await exited)[0], 0);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    const widths = process.env.HOME_COMPOSER_PROBE ? [390] : [1280, 390];
    for (const width of widths) await check(browser, width);
  } finally {
    await browser.close();
  }
}
