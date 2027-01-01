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
  const { origin, other, asks, thread, topic, answer, empty } = JSON.parse(value);
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const visits = watchPage(page);
  const find = selector => page.locator(selector);
  const title = id => find('#topic-home a[data-thread-id="' + id + '"]');
  const open = async (destination, message) => {
    await page.goto(origin + '/clew/?' + new URLSearchParams({ topic: destination, message }));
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
    }
    if (CLEW_PICTURES) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ fullPage: true,
        path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-populated.png') });
    }
    const next = title(asks[1][0]), rest = title(thread);
    const y = (await next.boundingBox()).y, nextY = (await rest.boundingBox()).y;
    const choice = find('#topic-home article[data-id="' + asks[0][1] + '"] .clew-ask-choice').first();
    if (phone) await choice.tap();
    else await choice.press('Enter');
    await title(asks[0][0]).waitFor({ state: 'detached' });
    assert.equal((await next.boundingBox()).y, y);
    assert.equal((await rest.boundingBox()).y, nextY);
    if (!phone) assert(await next.evaluate(node => node === document.activeElement));
    await find('#topic-home article[data-id="' + answer + '"] .message-words').scrollIntoViewIfNeeded();
    for (let attempt = 0; attempt < 40 && !observedAnswer; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert(observedAnswer, 'Viewing the answer should report its specific revision.');
    assert(await rest.isVisible(), 'A read answer remains in the current visit.');
    const stay = (await rest.boundingBox()).y;
    const second = find('#topic-home article[data-id="' + asks[1][1] + '"] .clew-ask-choice').first();
    const refresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON().name === 'topic_opening');
    if (phone) await second.tap();
    else await second.press('Enter');
    await title(asks[1][0]).waitFor({ state: 'detached' });
    await refresh;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal((await rest.boundingBox()).y, stay);
    await open(topic, other);
    await find('#topic-home-clear:visible').waitFor();
    assert.equal(await title(thread).count(), 0, 'The read answer leaves on the next visit.');
    await open('clear', empty);
    await find('#topic-home-clear:visible').waitFor();
    assert.match(await find('#topic-home-clear').innerText(), /Nothing here needs you\..*One thread is with someone\./s);
    if (CLEW_PICTURES) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-empty.png') });
    }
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
    for (const width of [1280, 390]) await check(browser, width);
  } finally {
    await browser.close();
  }
}
