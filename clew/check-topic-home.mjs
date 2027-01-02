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
  const { origin, other, held, sent, asks, thread, topic, answer, empty, quiet, only, otherTable, table, quietSent,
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
  const picture = async (name, fullPage = true) => {
    if (!CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ fullPage, path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-' + name + '.png') });
  };
  const press = node => phone ? node.tap() : node.press('Enter');
  const open = async (destination, message) => {
    const query = new URLSearchParams({ topic: destination });
    if (message) query.set('message', message);
    await visits.goto(origin + '/clew/?' + query);
    const thread = find('#thread-title:visible');
    const home = find('#topic-list[data-topic-home]:visible');
    await thread.or(home).first().waitFor();
    if (await thread.isVisible()) await thread.press('Meta+ArrowRight');
    await home.waitFor();
  };
  const composerGeometry = () => {
    const start = document.getElementById('topic-new');
    const a = start.getBoundingClientRect(), b = document.getElementById('for-you').getBoundingClientRect();
    const x = a.right - 5, y = (a.top + a.bottom) / 2;
    return {
      start: a.toJSON(), forYou: b.toJSON(), x, y, scroll: window.scrollY,
      maxScroll: document.scrollingElement.scrollHeight - innerHeight,
      columnWidth: document.getElementById('topic-list').getBoundingClientRect().width,
      hitsComposer: start.contains(document.elementFromPoint(x, y)),
    };
  };
  const atScroll = async desired => {
    await page.evaluate(y => window.scrollTo(0, y), desired);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return page.evaluate(composerGeometry);
  };
  const groupOf = id => find('#topic-active a[data-thread-id="' + id + '"]').evaluate(link => {
    let heading = link.previousElementSibling;
    while (heading && heading.tagName !== 'H2') heading = heading.previousElementSibling;
    return heading?.textContent;
  });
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
      const initial = await atScroll(0);
      const before = await atScroll(initial.start.top - initial.forYou.bottom - 2);
      assert(before.start.top >= before.forYou.bottom);
      await picture('composer-before-for-you', false);
      const beside = await atScroll(initial.start.bottom - initial.forYou.bottom + 2);
      assert(beside.start.top < beside.forYou.bottom && beside.start.bottom > beside.forYou.top);
      assert(beside.start.right > beside.forYou.left);
      await picture('composer-beside-for-you', false);
      const after = await atScroll(before.maxScroll);
      assert(after.start.bottom <= after.forYou.top, 'The full composer must clear the fixed button.');
      assert(after.hitsComposer, 'The right edge must hit the composer after scrolling.');
      assert.equal(before.start.width, before.columnWidth);
      assert.equal(beside.start.width, before.start.width);
      assert.equal(after.start.width, before.start.width);
      await picture('composer-clear-of-for-you', false);
      await atScroll(0);
      console.log(browser.browserType().name(), width, 'composer positions', JSON.stringify({ before, beside, after }));
      assert.equal(await groupOf(held), 'In their hands');
      assert.equal(await groupOf(sent), 'In their hands');
      assert.match(await find('#topic-active a[data-thread-id="' + sent + '"]').innerText(), /Sent/);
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
    await open('settle');
    await title(only).waitFor();
    await find('#topic-home .clew-ask-choice').first().waitFor();
    if (phone) {
      assert.equal(await find('#topic-home > article').count(), 1);
      assert.equal(await find('#topic-active a').count(), 0);
      await find('#for-you:visible').waitFor();
      const start = await page.evaluate(composerGeometry);
      const clear = await atScroll(start.maxScroll);
      assert.equal(clear.scroll, clear.maxScroll);
      assert.equal(clear.start.width, start.columnWidth);
      assert(clear.start.bottom <= clear.forYou.top);
      assert(clear.hitsComposer);
      await picture('shortest-page-maximum-scroll', false);
      console.log(browser.browserType().name(), width, 'shortest populated page', JSON.stringify(clear));
      await page.touchscreen.tap(clear.x, clear.y);
      await find('#reply[data-journal=ready] textarea').waitFor();
      await find('#reply [data-close]:visible').tap();
      await find('#topic-list:visible').waitFor();
    }
    await press(find('#topic-home .clew-ask-choice').first());
    await find('#topic-home-clear:visible').waitFor();
    assert.equal(await find('#topic-home > .topic-home-space').count(), 0);
    await picture('last-settled');
    await open('quiet', quiet);
    assert.match(await find('#topic-home-clear:visible').innerText(), /Nobody is asking you anything\.\s*One thread has no answer yet\./);
    await picture('no-answer');
    if (phone) {
      assert.equal(await groupOf(quiet), 'In your hands');
      assert.equal(await groupOf(quietSent), 'In their hands');
      assert.match(await find('#topic-active a[data-thread-id="' + quiet + '"]').innerText(), /No answer yet/);
      assert.match(await find('#topic-active a[data-thread-id="' + quietSent + '"]').innerText(), /Sent/);
      await picture('phone-groups');
    }
    await open('schedule', otherTable);
    await find('#topic-home .message-words table').waitFor();
    assert.equal(await find('#topic-home .message-words table tbody tr').count(), 8);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const typography = await find('#topic-home .message-words').evaluate(words => {
      const lead = words.querySelector('.message-lead');
      const bold = words.querySelector('strong:not(.message-lead)'), cell = words.querySelector('td');
      const panel = words.closest('.topic-home-entry');
      const title = panel.querySelector('header > a');
      const type = node => {
        const { fontSize, fontWeight, lineHeight } = getComputedStyle(node);
        return { fontSize, fontWeight, lineHeight };
      };
      return {
        lead: type(lead), bold: type(bold), table: type(cell),
        titleX: title.getBoundingClientRect().left + parseFloat(getComputedStyle(title).paddingInlineStart),
        panelX: panel.getBoundingClientRect().left,
      };
    });
    assert(parseFloat(typography.lead.fontSize) >= parseFloat(typography.table.fontSize));
    assert.equal(typography.bold.fontSize, typography.table.fontSize);
    assert(Math.abs(typography.titleX - typography.panelX) < 0.5);
    await picture('long-table');
    await visits.goto(origin + '/clew/?' + new URLSearchParams({ topic: 'schedule', message: table }));
    const threadBold = await find('#messages .message-words strong').filter({ hasText: 'west entrance' }).evaluate(bold => {
      const { fontSize, fontWeight, lineHeight } = getComputedStyle(bold);
      return { fontSize, fontWeight, lineHeight };
    });
    assert.deepEqual(typography.bold, threadBold);
    console.log(browser.browserType().name(), width, 'typography', JSON.stringify(typography));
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
    const widths = [1280, 390];
    for (const width of widths) await check(browser, width);
  } finally {
    await browser.close();
  }
}
