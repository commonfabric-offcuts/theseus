import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING, AIM_PEOPLE_FIXTURE } = process.env;
const playwright = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const build = pencilBuild(['rail-drawer.mjs', 'for-you-window.mjs', 'read-notices.mjs', 'freshness.mjs', 'card-replies.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const server = spawn('/usr/bin/python3', ['-B', AIM_PEOPLE_FIXTURE || 'tests/fixtures/people_passkeys_358.py', '--return-check'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const stopped = once(server, 'exit');
const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
async function receive(request) {
  if (request) server.stdin.write(JSON.stringify(request) + '\n');
  const { value, done } = await lines.next();
  assert.equal(done, false, 'People fixture exited');
  const reply = JSON.parse(value);
  assert.equal(reply.error, undefined);
  return request ? reply.value : reply;
}

let browser, page;
try {
  const { origin, topic } = await receive();
  const other = await receive({ operation: 'elsewhere_ask' });
  const value = await receive({ operation: 'return_session', person: 'alice' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: AIM_CHROME_FOR_TESTING } : {});
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.addCookies([{ url: origin, name: '__Host-theseus-session', value, secure: true, httpOnly: true, sameSite: 'Lax' }]);
  context.setDefaultTimeout(10000);
  const report = { engine, version: browser.version(), before, results: [] };
  const errors = [];
  let sheet, row, reply, composer, retry, elsewhere;
  const finished = async () => {
    await elsewhere.waitFor();
    await sheet.locator('.for-you-group').filter({ hasText: /^Fixture topic · 0$/ }).waitFor();
    await row.locator('.for-you-done').waitFor();
  };
  const shot = name => page.screenshot({ animations: 'disabled', path: join(out, engine + '-' + name + '.png') });
  const view = request => request.url().endsWith('/api/view') ? request.postDataJSON() : {};
  const wide = ({ name, args }) => name === 'for_you' && args.window && !args.workspace_id;
  const narrow = ({ name, args }) => name === 'for_you' && args.window && args.workspace_id === 'fixture';
  const destination = ({ name, args }) => name === 'topic' && args.topic_id === other.topic;
  const changes = ({ name, args }) => name === 'changes' && args.scope?.id === topic;
  const refuse = route => route.fulfill({ status: 400, json: { error: { code: 'INVALID_ARGUMENT', message: 'Cannot refresh this view.' } } });
  const gates = [];
  function hold(matches, answer = route => route.continue()) {
    const gate = Promise.withResolvers();
    const arrived = Promise.withResolvers();
    const entry = { matches, handle: async route => {
      arrived.resolve();
      await gate.promise;
      await answer(route);
    } };
    gates.push(entry);
    return {
      get seen() {
        const timer = setTimeout(() => arrived.reject(Error('Missing ' + matches.name + ' read')), 10000);
        return arrived.promise.finally(() => clearTimeout(timer));
      },
      release() { gates.splice(gates.indexOf(entry), 1); gate.resolve(); },
    };
  }
  let listFailure;
  await context.route('**/api/view', route => {
    const data = view(route.request());
    const gate = gates.find(entry => entry.matches(data));
    if (gate) return gate.handle(route);
    if (listFailure && wide(data)) return listFailure(route);
    return route.continue();
  });
  const open = async (reached = false) => {
    // Reloading over outstanding reads makes WebKit report cancelled fetches as
    // page errors. Use a fresh page in the same signed-in context for each case.
    await page?.close();
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    sheet = page.locator('#for-you-sheet[open]');
    row = sheet.locator('.for-you-list-row').filter({ hasText: 'Could you check the pier map?' });
    reply = row.getByRole('button', { name: 'Reply…', exact: true });
    composer = row.locator('.card-reply-composer:not([hidden])');
    retry = sheet.getByRole('button', { name: 'Retry', exact: true });
    elsewhere = sheet.getByText('Elsewhere · 1', { exact: true });
    const light = reached && page.waitForResponse(response => {
      const { name, args } = view(response.request());
      return name === 'outcome_light' && args.workspace_id === 'fixture';
    });
    await page.goto(origin + '/?topic=' + topic);
    if (light) assert.equal((await (await light).json()).lead.kind, 'reached');
    await page.locator('body[data-ready=true]').waitFor();
    if (!report.build) {
      report.build = await verifyPencilBuild(page, build);
      assert.equal(await page.evaluate(() => innerWidth), 390);
      const token = await page.locator('meta[name="aim-next-session"]').getAttribute('content');
      const bootstrap = await page.request.get(origin + '/api/bootstrap', { headers: { Authorization: 'Bearer ' + token } });
      const account = await bootstrap.json();
      assert.equal(account.actor, 'alice');
      assert.equal(account.person.name, 'Fixture Alice');
      report.viewer = account.actor;
    }
    await page.locator('#rail-open').tap();
    const loaded = page.waitForResponse(response => wide(view(response.request())) && response.ok());
    await page.locator('.ol-for-you').tap();
    const result = await (await loaded).json();
    await finished();
    assert.equal(result.items[0].wait.ask_id, other.ask);
    await reply.waitFor();
    return result;
  };
  const checkWriting = async () => {
    await composer.waitFor();
    await page.waitForFunction(id => document.activeElement?.id.startsWith('reply-' + id + '-'), other.ask);
    assert.equal(await composer.count(), 1);
    if (!before) assert.equal(await composer.locator('.reply-target strong').innerText(), 'East pier');
    assert.equal(new URL(page.url()).searchParams.get('topic'), topic);
  };
  const record = (check, result) => {
    report.results.push({ check, result });
    console.log(engine, check, result);
  };

  // Repeat the real drawer gesture with an empty local outcome and a human Ask elsewhere.
  for (let i = 0; i < 2; i++) {
    await open();
    const read = page.waitForResponse(response => destination(view(response.request())));
    await reply.tap();
    assert.equal((await read).status(), 200);
    await checkWriting();
    if (!i) await shot('reply');
    record('Reply ' + (i + 1), 'focused the original Ask in the sheet');
  }

  // Close and reopen before the narrow read completes. This leaves the previous
  // Everywhere row tappable while openRail refreshes the widened list.
  const reopen = async (answer) => {
    const local = hold(narrow);
    await sheet.locator('.for-you-sheet-close').tap();
    await local.seen;
    const list = hold(wide, answer);
    await page.locator('.ol-for-you').tap();
    await sheet.getByText('Elsewhere · 1+', { exact: true }).waitFor();
    local.release();
    await list.seen;
    return list;
  };
  const answer = await open();
  const list = await reopen(route => route.fulfill({ json: {
    ...answer, items: [{ ...answer.items[0], topic_title: 'New pier title' }],
  } }));
  const target = hold(destination);
  const previous = await reply.elementHandle();
  await reply.tap();
  await target.seen;
  if (!before) {
    await row.getByText('Opening reply…').waitFor();
    await reply.tap();
  }
  list.release();
  await elsewhere.waitFor();
  const retained = await previous.evaluate(element => element.isConnected);
  const resumed = page.waitForResponse(response => destination(view(response.request())));
  target.release();
  await resumed;
  assert.equal(retained, !before);
  if (!before) await checkWriting();
  else {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await composer.count(), 0);
  }
  await shot('during-refresh');
  record('Same Ask during reload', retained ? 'retained and focused' : 'lost the tapped row');

  await open();
  // Keep the fault active until the screenshot, even if live schedules a second read.
  listFailure = refuse;
  const rejected = await reopen(refuse);
  const refused = page.waitForResponse(response => wide(view(response.request())) && response.status() === 400);
  rejected.release();
  await refused;
  await reply.waitFor();
  if (before) {
    await sheet.getByText('Could not read For you').waitFor();
    assert.equal(await retry.count(), 0);
    await shot('read-failed');
  } else {
    await retry.waitFor();
    await shot('read-failed');
    listFailure = null;
    await retry.tap();
    await finished();
    await retry.waitFor({ state: 'hidden' });
    await reply.tap();
    await checkWriting();
  }
  listFailure = null;
  record('Refused list', before ? 'stale counts without retry' : 'retried, resolved counts, Done and Reply');

  if (!before) {
    // A transport failure parks the list in the page's display-read retry queue.
    // The sheet can still resume that exact turn rather than waiting behind it.
    await open();
    listFailure = route => route.fulfill({ status: 503, body: 'Offline' });
    const outage = await reopen(listFailure);
    outage.release();
    await retry.waitFor();
    listFailure = null;
    await retry.tap();
    await finished();
    await retry.waitFor({ state: 'hidden' });
    record('Parked network read', 'sheet retry recovered the stale list');

    const denied = hold(destination, refuse);
    await reply.tap();
    await denied.seen;
    denied.release();
    await page.waitForFunction(() => {
      const words = document.querySelector('#for-you-sheet .cover-answer-status')?.textContent;
      return words && words !== 'Opening reply…';
    });
    assert.equal(await composer.count(), 0);
    await reply.tap();
    await checkWriting();
    record('Destination refused', 'visible feedback and a second tap succeeded');
  }

  async function stoppedUpdates(reached, reopenDrawer = false) {
    await open(reached);
    const stop = hold(changes, refuse);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await stop.seen;
    stop.release();
    const updates = page.locator('#updates-retry');
    await updates.waitFor();
    if (before) {
      await reply.tap();
      assert.equal(await composer.count(), 0);
      assert.equal(await row.locator('.cover-answer-status').textContent(), '');
      await shot('stopped');
      return;
    }
    await sheet.waitFor({ state: 'hidden' });
    if (!reached) await shot('stopped');
    await updates.tap();
    await updates.waitFor({ state: 'hidden' });
    await page.locator('#rail-open').tap();
    const button = page.locator('.ol-for-you');
    if (reopenDrawer) {
      const pending = hold(wide);
      const original = await button.elementHandle();
      await button.tap();
      await pending.seen;
      await page.locator('#rail-close').tap();
      await page.locator('#rail-open').tap();
      assert.ok(await original.evaluate(el => el === document.querySelector('.ol-for-you')));
      const late = page.waitForResponse(response => wide(view(response.request())) && response.ok());
      pending.release();
      await (await late).finished();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await sheet.count(), 0, 'the old tap cannot open a sheet over the reopened drawer');
      await page.locator('#rail.open').waitFor();
      await shot('reopened-drawer');
      // The old response must not even clear the fence for a future tap.
      const next = hold(wide);
      await button.tap();
      await next.seen;
      assert.equal(await sheet.count(), 0, 'the new drawer must wait for its own recovery read');
      next.release();
    } else await button.tap();
    await finished();
    await reply.tap();
    await checkWriting();
    if (reached) await shot('reached');
  }
  await stoppedUpdates(false);
  record('Stopped updates', before ? 'modal blocked recovery and ignored Reply' : 'Retry updates exposed, recovered and replied');
  if (!before) {
    await page.close();
    await receive({ operation: 'reach_fixture' });
    await stoppedUpdates(true);
    record('Reached outcome', 'first drawer tap after Retry updates reopened Elsewhere and focused Reply');
    await stoppedUpdates(true, true);
    record('Reopened drawer', 'ignored the old response, waited for a new tap and read, then focused Reply');
  }
  assert.deepEqual(errors, []);
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2) + '\n');
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(-1300));
  throw error;
} finally {
  await browser?.close();
  server.stdin.end();
  const [code, signal] = await stopped;
  assert.equal(code, 0, signal || 'People fixture failed');
}
