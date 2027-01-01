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
    // Let the real commit reach For you, but delay the projected rail poll
    // until navigating away has retired its workspace.
    await page.addInitScript(() => {
      const send = window.fetch;
      window.fetch = async function(url, init) {
        const request = String(url).endsWith('/api/view') && JSON.parse(init.body);
        const response = await send.call(this, url, init);
        if (window.delayRail && request.name === 'changes' && request.args.project) {
          const body = await response.arrayBuffer();
          window.delayRail = false;
          await new Promise(resolve => {
            window.releaseRail = resolve;
            document.body.dataset.held = 'true';
          });
          return new Response(body, { status: response.status, headers: response.headers });
        }
        return response;
      };
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    const reader = await page.locator('#clew').elementHandle();
    await compare('initial', false);
    const press = css => phone ? page.locator(css).tap() : page.locator(css).click();
    if (phone) await press('#phone-nav [aria-controls=topic-panel]');
    for (const [followed, destination] of [[true], [false], [true, 'east'], [false, 'bay']]) {
      if (destination) await page.evaluate(() => { window.delayRail = true; });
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
