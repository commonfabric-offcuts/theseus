import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const engine = process.argv[2];
const oneTrip = process.argv.includes('--one-trip');
const { AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING, AIM_TEST_PASSKEY_PYTHON } = process.env;
assert.ok(['chromium', 'webkit'].includes(engine) && AIM_PLAYWRIGHT_CORE && AIM_TEST_PASSKEY_PYTHON);
assert.ok(engine !== 'chromium' || AIM_CHROME_FOR_TESTING);
const fixtureProcess = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--return-check'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const stopped = once(fixtureProcess, 'exit');
const replies = createInterface({ input: fixtureProcess.stdout })[Symbol.asyncIterator]();

async function receive() {
  const { done, value } = await replies.next();
  assert.equal(done, false, 'The isolated server is still running.');
  const reply = JSON.parse(value);
  assert.equal(reply.error, undefined);
  return reply;
}

async function control(operation, args = {}) {
  fixtureProcess.stdin.write(JSON.stringify({ operation, ...args }) + '\n');
  return (await receive()).value;
}

async function visibility(page, state) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

async function heldBootstrap(page) {
  const requested = page.waitForRequest(request => new URL(request.url()).pathname === '/api/bootstrap', { timeout: 12_000 });
  const arrived = Promise.withResolvers();
  const held = Promise.withResolvers();
  let continuing;
  const match = '**/api/bootstrap';
  const handler = async route => {
    continuing = held.promise.then(() => route.continue());
    arrived.resolve();
    await continuing.catch(() => {});
  };
  await page.route(match, handler, { times: 1 });
  return {
    seen: requested.then(() => arrived.promise),
    release: async () => { held.resolve(); await continuing; await page.unroute(match, handler); },
  };
}

let browser;
try {
  const { origin, topic } = await receive();
  const playwright = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: AIM_CHROME_FOR_TESTING } : {});
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  async function setCookie(person) {
    const value = await control('return_session', { person });
    await context.addCookies([{ url: origin, name: '__Host-theseus-session', value, secure: true, httpOnly: true, sameSite: 'Lax' }]);
  }

  await setCookie('alice');
  const page = await context.newPage();
  await page.goto(`${origin}/?topic=${topic}`);
  await page.locator('body[data-ready=true]').waitFor();
  const messageBody = page.locator('#messages .message-card .md-block');
  const privateMessage = messageBody.filter({ hasText: /^A private fixture message\.$/ });
  const draft = page.locator('#inline-writing-body');
  await privateMessage.waitFor();
  await draft.fill('Alice’s local draft for the return check.');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    window.returnNotices = [];
    new MutationObserver(() => {
      if (document.getElementById('people-signed-out')) window.returnNotices.push('signed out');
      const words = document.body.innerText;
      if (words.includes('Reconnecting to Theseus')) window.returnNotices.push('reconnecting');
      if (words.includes('could not be read just now') || words.includes('Sign in with a passkey. Retry topics.')) {
        window.returnNotices.push('failed read');
      }
    }).observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await privateMessage.isVisible(), true, 'visible blur keeps the page open');

  const requests = [];
  const viewResponses = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/' || path.startsWith('/api/')) requests.push(path);
  });
  const isView = response => new URL(response.url()).pathname === '/api/view';
  page.on('response', response => { if (isView(response)) viewResponses.push(response); });
  await visibility(page, 'hidden');
  const quiet = await heldBootstrap(page);
  try {
    await visibility(page, 'visible');
    await quiet.seen;
    assert.equal(await privateMessage.isVisible(), false);
    assert.equal(await draft.isVisible(), false);
    assert.equal(await control('post_during_return'), 'committed');
    assert.deepEqual(requests.filter(path => path === '/api/bootstrap'), ['/api/bootstrap']);
    if (oneTrip) assert.equal(requests.includes('/'), false);
  } finally { await quiet.release(); }
  await page.locator('body[data-ready=true]:not([data-people-checking])').waitFor();
  await privateMessage.waitFor();
  // A new dossier can be folded. Require its message in the refreshed feed,
  // and separately require the prior open message and draft to be visible again.
  await messageBody.filter({ hasText: /^Written during confirmation\.$/ }).waitFor({ state: 'attached' });
  assert.equal(await draft.isVisible(), true);
  assert.equal(await draft.inputValue(), 'Alice’s local draft for the return check.');
  const failures = viewResponses.filter(response => response.status() >= 400);
  for (const failure of failures) {
    const body = await failure.json();
    assert.deepEqual([failure.status(), body.error?.code ?? body.code], [503, 'SERVER_BUSY']);
    const recovered = response => isView(response) && response.ok() &&
      response.request().postData() === failure.request().postData();
    if (!viewResponses.slice(viewResponses.indexOf(failure) + 1).some(recovered)) {
      await page.waitForResponse(recovered, { timeout: 12_000 });
    }
  }
  assert.deepEqual(await page.evaluate(() => window.returnNotices), []);
  if (oneTrip) {
    assert.deepEqual(requests.filter(path => path === '/' || path === '/api/bootstrap'), ['/api/bootstrap']);
  }

  await visibility(page, 'hidden');
  const otherTab = await context.newPage();
  await setCookie('bob');
  await otherTab.goto(origin);
  await otherTab.locator('body[data-ready=true]').waitFor();
  requests.length = 0;
  const changed = await heldBootstrap(page);
  try {
    // The cookie has changed in the other tab, with no storage event delivered to this one yet.
    await visibility(page, 'visible');
    await changed.seen;
    assert.equal(await privateMessage.isVisible(), false);
    assert.equal(await draft.isVisible(), false);
    assert.equal(requests.includes('/api/view'), false);
  } finally { await changed.release(); }
  await page.locator('body[data-people-session="other-person"] #people-signed-out').waitFor();
  assert.equal(await privateMessage.isVisible(), false);
  assert.equal(await draft.isVisible(), false);
  assert.equal(requests.includes('/api/view'), false);
  console.log(`${engine}: quiet return, catch-up and changed-cookie fence passed${oneTrip ? ' with one-trip confirmation' : ''}`);
} finally {
  await browser?.close();
  fixtureProcess.stdin.end();
  const [status] = await stopped;
  assert.equal(status, 0);
}
