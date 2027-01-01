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

async function exercise(browser, { origin }, width, post) {
  const { walks, pier, empty, child } = await post('folders');
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const find = css => page.locator(css);
  const folder = id => find('#outline [data-folder="' + id + '"]');
  const badge = id => folder(id).locator('small');
  const press = row => phone ? row.tap() : row.click();
  const show = async () => { if (phone) await press(find('[aria-controls=topic-panel]')); };
  const ready = id => find('#clew[data-topic="' + id + '"] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const values = () => Promise.all([walks, pier, empty].map(id => badge(id).textContent()));
  const waitBadge = (id, text) => badge(id).filter({ hasText: new RegExp('^' + text + '$') }).waitFor({ state: 'attached' });
  const turn = async () => {
    await folder(walks).focus();
    await page.keyboard.press('Enter');
    assert(await folder(walks).evaluate(el => document.activeElement === el));
  };
  try {
    await page.addInitScript(() => {
      const send = window.fetch;
      const test = window.badges = { calls: [], levels: [], openings: [], refused: 0, omitted: 0, first: 0, failures: 0 };
      const refuse = () => Response.json({ recorded: false, error: { code: 'SERVER_BUSY' } }, { status: 503 });
      window.fetch = async function(url, init) {
        if (!String(url).endsWith('/api/view')) return send.call(this, url, init);
        const { name, args } = JSON.parse(init.body);
        if (name === 'topic_opening') test.openings.push(args.topic_id);
        if (name === 'workspace_topics' && args.build !== false) {
          test.levels.push(args.folder_id || args.scope || 'flat');
          if (test.fail && args.folder_id === test.fail) {
            test.failures++;
            return refuse();
          }
          if (test.hold?.includes(args.folder_id)) {
            const result = await send.call(this, url, init);
            test.gate ??= new Promise(resolve => { test.release = resolve; });
            await test.gate;
            test.returned = true;
            return result;
          }
        }
        if (name === 'workspace_counts') {
          const priority = new Headers(init.headers).get('X-AIM-Read-Class');
          test.calls.push({ args, priority, painted: !!document.querySelector('#outline [data-folder]') });
          // Marking the opening read can supersede the initial count with
          // a fresh batch. Refuse the first four attempts across both paths.
          if (args.folder_counts && ++test.first <= 4) return refuse();
          if (test.mode === 'refuse' && args.workspace_ids.includes('east')) {
            test.refused++;
            return refuse();
          }
          if (args.folder_counts && test.mode === 'omit') {
            const result = await send.call(this, url, init);
            const json = await result.json();
            delete json.folder_counts.w;
            test.omitted++;
            return Response.json(json);
          }
        }
        return send.call(this, url, init);
      };
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await ready('orchard');
    await show();
    const other = find('#outcomes [data-outcome=east] small');
    async function refuseArrival() {
      assert.equal(await other.textContent(), '');
      await page.evaluate(() => { window.badges.mode = 'refuse'; });
      assert.equal(await post('east'), 1);
      await page.waitForFunction(() => window.badges.refused >= 1);
      await frame();
      assert.equal(await other.textContent(), '');
      assert(await find('#retry-outcomes').isHidden());
      await page.evaluate(() => { window.badges.mode = null; });
    }
    if (process.env.CLEW_CONTROL) {
      await folder(walks).waitFor();
      await frame();
      assert.deepEqual(await values(), ['', '', '']);
      await refuseArrival();
      await other.filter({ hasText: /^1$/ }).waitFor({ state: 'attached' });
      assert.deepEqual(errors, []);
      return { width, missingOnBase: true, other: await other.textContent() };
    }
    await page.waitForFunction(() => window.badges.first >= 4);
    assert(await find('#retry-outcomes').isHidden());
    await waitBadge(walks, '1');
    assert.deepEqual(await values(), ['1', 'Ask', '']);
    assert(await badge(pier).evaluate(el => el.classList.contains('ask')));
    const opening = await page.evaluate(() => window.badges);
    assert.deepEqual(opening.levels, ['root']);
    assert.deepEqual(opening.openings, ['orchard']);
    assert(opening.first >= 5);
    assert.deepEqual(opening.calls.find(c => c.args.folder_counts).args.workspace_ids, ['w']);
    assert(await find('#retry-outcomes').isHidden());
    await page.evaluate(() => document.fonts.ready);
    if (phone) await page.waitForTimeout(350);
    await frame();
    if (process.env.CLEW_PICTURES) await page.screenshot({
      path: join(process.env.CLEW_PICTURES, [browser.browserType().name(), width, 'closed'].join('-') + '.png'),
    });
    await press(find('#outline [data-topic-id=flowers]'));
    await ready('flowers');
    await show();
    assert.deepEqual(await values(), ['1', 'Ask', '']);
    await page.evaluate(ids => { window.badges.hold = ids; }, [walks, pier]);
    await turn();
    assert.equal(await folder(walks).getAttribute('aria-expanded'), 'true');
    assert.equal(await folder(walks).getAttribute('aria-busy'), 'true');
    assert.equal(await badge(walks).textContent(), '1');
    await page.waitForFunction(() => !!window.badges.release);
    await waitBadge(walks, 'Loading…');
    await press(folder(pier));
    for (const id of [walks, pier]) {
      assert.equal(await folder(id).getAttribute('aria-expanded'), 'true');
      assert.equal(await folder(id).getAttribute('aria-busy'), 'true');
    }
    assert.equal(await badge(walks).textContent(), 'Loading…');
    await waitBadge(pier, 'Loading…');
    assert.deepEqual(await values(), ['Loading…', 'Loading…', '']);
    if (process.env.CLEW_PICTURES) await page.screenshot({
      path: join(process.env.CLEW_PICTURES, [browser.browserType().name(), width, 'siblings'].join('-') + '.png'),
    });
    await press(folder(pier));
    assert.equal(await folder(pier).getAttribute('aria-busy'), null);
    assert.equal(await folder(walks).getAttribute('aria-busy'), 'true');
    assert.deepEqual(await values(), ['Loading…', 'Ask', '']);
    await turn();
    assert.equal(await folder(walks).getAttribute('aria-expanded'), 'false');
    assert.equal(await folder(walks).getAttribute('aria-busy'), null);
    assert.equal(await badge(walks).textContent(), '1');
    await page.evaluate(() => { window.badges.hold = null; window.badges.release(); });
    await page.waitForFunction(() => window.badges.returned);
    await frame();
    assert.equal(await folder(walks).evaluate(el => document.activeElement === el), true);
    assert.equal(await find('#outline [data-topic-id=trail]').count(), 0);
    assert.deepEqual(await values(), ['1', 'Ask', '']);
    const right = el => el.evaluate(n => n.getBoundingClientRect().right);
    const column = await right(badge(walks));
    await turn();
    await waitBadge(child, '1');
    assert.equal(await badge(walks).textContent(), '');
    const trail = find('#outline [data-topic-id=trail] small');
    assert.equal(await trail.textContent(), '1');
    assert(Math.abs(column - await right(trail)) < 1);
    await turn();
    assert.deepEqual(await values(), ['1', 'Ask', '']);
    await page.evaluate(id => { window.badges.fail = id; }, pier);
    await press(folder(pier));
    await page.waitForFunction(id => {
      const button = document.querySelector('[data-folder="' + id + '"]');
      return window.badges.failures >= 4 && button.getAttribute('aria-expanded') === 'true' && !button.hasAttribute('aria-busy');
    }, pier);
    assert.equal(await badge(pier).textContent(), 'Ask');
    assert.equal(await find('#outline [data-topic-id=harbor]').count(), 0);
    if (process.env.CLEW_PICTURES) await page.screenshot({
      path: join(process.env.CLEW_PICTURES, [browser.browserType().name(), width, 'failed'].join('-') + '.png'),
    });
    await page.evaluate(() => { window.badges.fail = null; });
    const ask = find('#outline [data-topic-id=harbor] small.ask');
    await ask.waitFor();
    const style = el => el.evaluate(n => {
      const css = getComputedStyle(n);
      return [css.backgroundColor, css.color, css.fontWeight, css.fontSize, n.getBoundingClientRect().right];
    });
    const expected = await style(ask);
    assert.equal(await badge(pier).textContent(), '');
    await press(folder(pier));
    await waitBadge(pier, 'Ask');
    assert.deepEqual(await style(badge(pier)), expected);
    await page.evaluate(() => { window.badges.mode = 'omit'; });
    await post('trail');
    await page.waitForFunction(() => window.badges.omitted > 0);
    await frame();
    assert.deepEqual(await values(), ['1', 'Ask', '']);
    await refuseArrival();
    assert.deepEqual(await values(), ['1', 'Ask', '']);
    // No more posts or navigation. Both counts need to recover on their own.
    await other.filter({ hasText: /^1$/ }).waitFor({ state: 'attached' });
    await waitBadge(walks, '2');
    assert(await find('#retry-outcomes').isHidden());
    const calls = await page.evaluate(() => window.badges.calls);
    assert(calls.some(c => c.args.folder_counts && c.args.workspace_ids.includes('east')));
    for (const call of calls.filter(c => c.args.folder_counts)) {
      assert.deepEqual(call.args.workspace_ids, call.args.workspace_ids.length === 1 ? ['w'] : ['w', 'east']);
      assert.equal(call.priority, 'background');
      assert(call.painted);
    }
    assert.deepEqual(errors, []);
    return { width, badges: await values(), other: await other.textContent(), focus: true, siblings: true, alias: true, late: true, omitted: true, refused: true };
  } catch (error) {
    console.error(JSON.stringify({ errors, state: await page.evaluate(() => window.badges), rows: await find('#outline').textContent() }));
    throw error;
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) for (const width of [1280,390]) {
  const directory = await mkdtemp(join(scratch, 'badges-'));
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
