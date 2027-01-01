// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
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

async function exercise(browser, { origin, conversation, ask, latest }, width, post) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(8000);
  const find = css => page.locator(css);
  const press = css => phone ? find(css).tap() : find(css).click();
  const attached = css => find(css).first().waitFor({ state: 'attached' });
  const topics = async () => { if (phone) await press('[aria-controls=topic-panel]'); };
  const ready = id => attached('#clew[data-topic="' + id + '"] #reply[data-journal=ready]');
  const pictures = process.env.CLEW_PICTURES;
  async function capture(name) {
    if (!pictures) return;
    await page.evaluate(() => document.fonts.ready);
    if (phone) await page.waitForTimeout(350);
    await page.screenshot({ path: join(pictures, [browser.browserType().name(),width,name].join('-') + '.png') });
  }
  const errors = [], modules = [], opens = [], sends = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/summary.mjs')) modules.push(path);
    if (path === '/api/view' && req.postDataJSON().name === 'topic_opening') opens.push(req.postDataJSON().args);
    if (path === '/api/command' && /send|post/.test(req.postDataJSON().kind)) sends.push(req.postDataJSON().kind);
  });
  try {
    await page.addInitScript(() => {
      const send = window.fetch;
      window.fetch = async function(url, init) {
        if (window.interrupt && String(url).endsWith('/api/view')) {
          const { name, args } = JSON.parse(init.body);
          if (name === 'workspace_topics' && args.build === undefined && !args.scope && !args.folder_id) {
            const response = await send.call(this, url, init);
            const json = await response.json();
            if (window.interrupt === 'hold') {
              await new Promise(resolve => { window.releaseSummary = resolve; });
            } else json.items = [{ workspace_id: 'wrong', title: 'Wrong outcome' }];
            return new Response(JSON.stringify(json), { status: response.status, headers: response.headers });
          }
        }
        return send.call(this, url, init);
      };
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await ready('orchard');
    await attached('#outline > a[data-conversation]:first-child');
    assert.equal(modules.length, 0);
    const draft = 'Bring two baskets to the orchard.';
    const box = find('#inline-writing-body');
    await box.fill(draft);
    await topics();
    assert.equal(await find('#outcome-name').textContent(), 'Island garden');
    if (phone) for (const sel of ['#outcome-name', '#outline [data-conversation]'])
      assert((await find(sel).boundingBox()).height >= 44, sel);
    const visits = opens.length;
    await press('#outcome-name');
    await find('#summary > p').first().waitFor();
    await attached('#outcome-name[aria-current=page]');
    assert.equal(modules.length, 1);
    assert.equal(opens.length, visits);
    const counts = await post('counts');
    const unread = Object.values(counts).filter(Boolean);
    const total = unread.reduce((a,b) => a+b, 0);
    assert.equal(await find('#summary > p').first().textContent(), total + ' new in ' + unread.length + ' topics');
    assert.deepEqual(await find('#summary h2').allTextContents(), ['Asks you', 'New since you looked']);
    assert.equal(await find('#latest-title').textContent(), 'Latest in Island garden');
    const rows = find('#summary > a');
    assert.equal(await rows.count(), unread.length);
    assert.equal(await find('#summary a[data-topic=harbor]').count(), 1);
    await find('#outline [data-folder][aria-expanded=false] small').filter({ hasText: /^1$/ }).waitFor({ state: 'attached' });
    assert.equal(await find('#outline [data-folder] small').textContent(), '1');
    assert.equal(await find('#outline [data-topic-id=trail]').count(), 0);
    assert.equal(await rows.first().getAttribute('href'), '/clew/?topic=harbor&message=' + ask);
    assert.equal(await rows.nth(1).getAttribute('href'), '/clew/?topic=trail&message=' + latest);
    assert.match(await rows.nth(1).textContent(), /The steps by the river/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.mouse.move(1, 1);
    await capture('summary');
    await topics();
    const countRight = selector => find('#outline ' + selector + ' small').evaluate(node =>
      node.getBoundingClientRect().right);
    for (let visit = 0; visit < 2; visit++) {
      const folded = await countRight('[data-folder]');
      await press('#outline [data-folder]');
      await attached('#outline [data-topic-id=trail]');
      assert.equal(await find('#outline [data-folder] small').textContent(), '');
      assert.equal(await find('#outline [data-topic-id=trail] small').textContent(), '1');
      assert(folded > 0 && Math.abs(folded - await countRight('[data-topic-id=trail]')) < 1,
        'A folder count moved when expanded');
      await press('#outline [data-folder]');
      await attached('#outline [data-folder][aria-expanded=false]');
      assert.equal(await find('#outline [data-folder] small').textContent(), '1');
    }
    if (phone) await press('#topic-panel .panel-back');
    await rows.first().focus();
    await page.keyboard.press('ArrowDown');
    assert(await rows.nth(1).evaluate(a => a === document.activeElement));
    if (phone) {
      await press('[aria-controls=summary-latest]');
      await find('#summary-latest #latest-title').waitFor();
      await press('#summary-latest button');
    } else assert((await find('#topic-line').getAttribute('d'))?.includes('M'));
    assert.deepEqual(await post('counts'), counts);
    const arrival = await post('arrival');
    await find('#summary h2:last-of-type + a[href$="' + arrival + '"]').waitFor();
    await press('#summary h2:last-of-type + a');
    await ready('tools');
    assert.equal(await find('#outline [data-folder][aria-expanded=false] small').textContent(), '1');
    assert.equal(new URL(page.url()).searchParams.get('message'), arrival);
    await attached('.message-card[data-id="' + arrival + '"]');
    await page.goBack();
    await find('#summary > h2').first().waitFor();
    await page.goBack();
    await ready('orchard');
    assert.equal(await box.inputValue(), draft);
    await topics();
    await press('#outline [data-conversation]');
    await ready(conversation);
    await topics();
    await attached('#outline [data-conversation][aria-current=page]');
    await page.mouse.move(1, 1);
    if (!phone) assert.equal(await find('#outline [data-conversation]').evaluate(
      row => getComputedStyle(row).backgroundColor), 'rgba(0, 0, 0, 0)');
    await capture('conversation');
    assert.equal(await find('#outcome-name[aria-current]').count(), 0);
    await press('#outcome-name');
    await find('#summary > h2').first().waitFor();
    await press('#summary > a:first-of-type');
    await ready('harbor');
    await attached('.message-card[data-id="' + ask + '"]');
    assert.equal(new URL(page.url()).searchParams.get('message'), ask);
    // A late flat page must neither cover the opened topic nor discard its draft.
    await page.evaluate(() => { window.interrupt = 'hold'; });
    await topics();
    await press('#outcome-name');
    await page.waitForFunction(() => !!window.releaseSummary);
    await page.goBack();
    await ready('harbor');
    await page.evaluate(() => { window.interrupt = 'bad'; window.releaseSummary(); });
    assert(await find('#summary').isHidden());
    await topics();
    await press('#outcome-name');
    await find('#retry').waitFor();
    assert(await find('#summary').isHidden());
    await page.evaluate(() => { window.interrupt = null; });
    await press('#retry');
    await find('#summary > h2').first().waitFor();
    assert(await find('#retry').isHidden());
    assert.equal(await find('#summary').getByText('Wrong outcome').count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(sends, []);
    return { width, total, topics: unread.length, draft: true, arrival: true, late: true, retry: true, sends: sends.length };
  } catch (error) {
    console.error({ errors, text: (await find('body').innerText()).slice(0, 1300) });
    await capture('failure');
    throw error;
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) for (const width of [1440,1280,390]) {
  const directory = await mkdtemp(join(scratch, 'summary-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-summary.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value);
    assert.match(seed.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(seed.instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const result = await exercise(browser, seed, width, async command => {
      host.stdin.write(command + '\n');
      return JSON.parse((await lines.next()).value);
    });
    console.log(JSON.stringify({ engine:engine.name(), version:browser.version(), ...result }));
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
