// Compare real sidebar and For you counts while a second tab changes follow state.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function check(browser, origin, width) {
  const engine = browser.browserType().name();
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone });
  const other = await context.newPage(), page = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  const errors = [];
  context.setDefaultTimeout(8000);
  for (const tab of [page, other]) tab.on('pageerror', error => errors.push(error.message));
  const snapshot = () => page.evaluate(() => {
    const badges = Object.fromEntries([...document.querySelectorAll('#outcomes [data-outcome]')].map(button =>
      [button.dataset.outcome, button.querySelector('small').textContent]));
    const total = Object.values(badges).reduce((n, value) => n + Number(value), 0);
    const count = Number(document.getElementById('for-you-waiting').textContent);
    const thread = document.querySelector('#outline [data-topic-id=orchard] small')?.textContent;
    return { badges, total, count, thread };
  });
  async function compare(phase, followed, switched = false) {
    const wanted = { badges: { w: followed ? '1' : '', east: '1', bay: '' },
      total: followed ? 2 : 1, count: followed ? 2 : 1, thread: switched ? undefined : 'Ask' };
    const until = Date.now() + 5000;
    let result;
    do {
      result = await snapshot();
      if (result.count === wanted.count && result.badges.w === wanted.badges.w && result.thread === wanted.thread) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < until);
    console.log(JSON.stringify({ engine, width, phase, ...result }));
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + phase + '.png') });
    assert.deepEqual(result, wanted);
    assert.equal((await page.locator('#outcomes [data-outcome=w]').getAttribute('aria-label'))
      .includes('1 waiting for you'), followed);
  }
  try {
    await other.goto(origin + '/?workspace=w');
    await other.locator('body[data-ready=true]').waitFor();
    async function setFollowed(followed) {
      await other.locator('a.ol-name[data-workspace-id=w]').click({ button: 'right' });
      const action = other.getByRole('menuitem', { name: followed ? 'Follow' : 'Unfollow…', exact: true });
      if (!followed) await action.click();
      const submit = followed ? action : other.locator('dialog.question-handover[open] .primary');
      const [response] = await Promise.all([
        other.waitForResponse(r => r.url() === origin + '/api/command' &&
          r.request().postDataJSON().kind === 'outcome.unfollow_set'),
        submit.click(),
      ]);
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.unfollowed, !followed);
      assert.equal(receipt.result.changed, true);
    }
    // Let the real commit reach For you, but delay the projected rail poll
    // until navigating away has retired its workspace.
    await page.addInitScript(() => {
      // Delay delivery only in this tab. The server and the other tab
      // still see the real commits in their original order.
      let paused = [];
      window.resumeLive = () => {
        const events = paused;
        paused = null;
        for (const deliver of events) deliver();
      };
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', event => {
            if (!paused) return;
            event.stopImmediatePropagation();
            paused.push(() => this.dispatchEvent(new MessageEvent('message', { data: event.data })));
          });
        }
      };
      const send = window.fetch;
      window.fetch = async function(url, init) {
        const request = String(url).endsWith('/api/view') && JSON.parse(init.body);
        const response = await send.call(this, url, init);
        // A read receipt can also refresh counts independently of Live.
        // Release it with the held events after sampling cold reads.
        if (paused && String(url).endsWith('/api/command') && JSON.parse(init.body).kind === 'topic.read_through') {
          await new Promise(resolve => paused.push(resolve));
        }
        if ((window.delayRail && request.name === 'changes' && request.args.project) ||
            (window.delayList && request.name === 'workspaces')) {
          const body = await response.arrayBuffer();
          window.delayRail = window.delayList = false;
          await new Promise(resolve => {
            window.releaseRail = resolve;
            document.body.dataset.held = 'true';
          });
          return new Response(body, { status: response.status, headers: response.headers });
        }
        return response;
      };
    });
    // A bare visit discovers its first outcome before baselining changes.
    // Count only the cold reads. Hold Live until the sample ends because
    // opening the thread can itself change the reader's unread marks.
    for (const path of ['/clew/', '/clew/?topic=orchard']) {
      const reads = [];
      const trace = request => {
        if (request.url() !== origin + '/api/view') return;
        const { name, args } = request.postDataJSON();
        if (path === '/clew/' && name === 'changes' && !args.project)
          reads.push(args.windows.map(w => w.scope.kind).join('+'));
        if (name === 'workspaces' || name === 'workspace_counts') reads.push(name);
      };
      page.on('request', trace);
      await page.goto(origin + path);
      await page.locator('#outcome-name[data-workspace-id]').waitFor({ state: 'attached' });
      if (path.includes('topic=')) await page.locator('#reply[data-journal=ready] textarea').waitFor();
      page.off('request', trace);
      console.log(JSON.stringify({ engine, width, path, reads }));
      assert.deepEqual(reads, path === '/clew/' ? ['workspaces', 'workspace+actor'] : ['workspaces']);
      if (path === '/clew/') {
        // The outcome name can appear before the first count starts. Let it
        // paint before matching the refresh triggered by releasing Live.
        await page.waitForFunction(() => document.getElementById('for-you-waiting').textContent.trim() === '1');
        const [count] = await Promise.all([
          page.waitForRequest(r => r.url() === origin + '/api/view' && r.postDataJSON().name === 'for_you'),
          page.evaluate(() => window.resumeLive()),
        ]);
        const response = await count.response();
        assert(response?.ok(), 'The resumed For you count did not succeed');
        assert.equal((await response.json()).count, 1);
      } else await page.evaluate(() => window.resumeLive());
    }
    const reader = await page.locator('#clew').elementHandle();
    await compare('initial', false);
    const press = css => phone ? page.locator(css).tap() : page.locator(css).click();
    if (phone) await press('#phone-nav [aria-controls=topic-panel]');
    for (const [followed, destination] of [[true], [false], [true, 'east'], [false, 'bay']]) {
      if (destination) await page.evaluate(() => { window.delayRail = true; });
      await setFollowed(followed);
      const phase = followed ? 'follow' : 'unfollow';
      if (destination) {
        await page.locator('body[data-held]').waitFor({ state: 'attached' });
        await press('[data-outcome=' + destination + ']');
        await page.locator('#outcome-name[data-workspace-id=' + destination + ']').waitFor({ state: 'attached' });
        await page.evaluate(() => {
          delete document.body.dataset.held;
          window.releaseRail();
        });
      }
      await compare(destination ? phase + '-switch' : phase, followed, !!destination);
      assert(await reader.evaluate(node => node.isConnected));
    }
    // A visit with no outcome in its URL reads the directory first.
    // Commit after its list snapshot. Deliver Live on either side of the
    // first workspace baseline, including when that baseline saw the commit.
    await page.addInitScript(() => { window.delayList = true; });
    for (const late of [true, false]) for (const followed of [true, false]) {
      await page.goto(origin + '/clew/');
      await page.locator('body[data-held]').waitFor({ state: 'attached' });
      const waiting = count => page.locator('#for-you-waiting').filter({ hasText: count }).waitFor({ state: 'attached' });
      await waiting(followed ? '1' : '2');
      if (!late) await page.evaluate(() => window.resumeLive());
      await setFollowed(followed);
      if (!late) await waiting(followed ? '2' : '1');
      await page.evaluate(() => window.releaseRail());
      const first = page.locator('#outcome-name[data-workspace-id]');
      await first.waitFor({ state: 'attached' });
      if (late) await page.evaluate(() => window.resumeLive());
      const phase = (followed ? 'follow' : 'unfollow') + (late ? '-late' : '-opening');
      await compare(phase, followed,
        (await first.getAttribute('data-workspace-id')) !== 'w');
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

const directory = await mkdtemp(join(scratch, 'badges-'));
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-badges.py', import.meta.url)),
  fixture, checkout, directory], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
try {
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const { origin, instance } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try { for (const width of [1280, 390]) await check(browser, origin, width); }
    finally { await browser.close(); }
  }
} finally {
  if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
