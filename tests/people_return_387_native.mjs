import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const engine = process.argv[2];
const oneTrip = process.argv.includes('--one-trip');
const evidence = process.env.AIM_RETURN_EVIDENCE;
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

async function focus(page, type) {
  await page.evaluate(event => window.dispatchEvent(new Event(event)), type);
}

async function watchFrames(page) {
  await page.evaluate(() => {
    window.returnFrames = new Promise(resolve => {
      let frames = 0, hidden = 0;
      const end = performance.now() + 500;
      function frame(now) {
        frames++;
        if (getComputedStyle(document.body).display === 'none') hidden++;
        if (now < end) requestAnimationFrame(frame);
        else resolve({ frames, hidden });
      }
      requestAnimationFrame(frame);
    });
  });
}

async function holdAccountChange(page, id, duration) {
  await page.evaluate(({ id, duration }) => {
    const marker = 'theseus-people-session-change';
    const key = marker + ':pending:' + id;
    window.settleAccountChange = null;
    void navigator.locks.request(key, () => new Promise(resolve => {
      localStorage.setItem(key, String(Date.now() + duration));
      localStorage.setItem(marker, id);
      window.settleAccountChange = () => {
        localStorage.setItem(marker, id + '-settled');
        localStorage.removeItem(key);
        resolve();
      };
    }));
  }, { id, duration });
  await page.waitForFunction(() => typeof window.settleAccountChange === 'function');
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
  await context.addInitScript(() => {
    window.addEventListener('storage', event => {
      if (window.holdPeopleStorage && event.key?.startsWith('theseus-people-session-change')) event.stopImmediatePropagation();
    }, true);
  });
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
  const windowReturn = await heldBootstrap(page);
  try {
    await focus(page, 'blur');
    await watchFrames(page);
    await focus(page, 'focus');
    await windowReturn.seen;
    assert.equal(await privateMessage.isVisible(), true, 'window focus leaves the confirmed account visible');
    assert.equal(await draft.isVisible(), true);
    if (evidence && engine === 'chromium') {
      const viewport = page.viewportSize();
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: viewport.height });
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await page.screenshot({ path: resolve(evidence, `window-return-${width}-${colorScheme}.png`) });
        }
      }
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: null });
    }
    const frames = await page.evaluate(() => window.returnFrames);
    assert.ok(frames.frames > 1 && frames.hidden === 0, JSON.stringify(frames));
  } finally { await windowReturn.release(); }
  await page.waitForLoadState('networkidle');
  assert.deepEqual(requests.filter(path => path === '/api/bootstrap'), ['/api/bootstrap']);
  requests.length = 0;

  await visibility(page, 'hidden');
  const quiet = await heldBootstrap(page);
  try {
    await watchFrames(page);
    await visibility(page, 'visible');
    await quiet.seen;
    assert.equal(await privateMessage.isVisible(), true);
    assert.equal(await draft.isVisible(), true);
    const frames = await page.evaluate(() => window.returnFrames);
    assert.ok(frames.frames > 1 && frames.hidden === 0, JSON.stringify(frames));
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
    await focus(page, 'focus');
    await page.waitForLoadState('networkidle');
    assert.deepEqual(requests.filter(path => path === '/' || path === '/api/bootstrap'), ['/api/bootstrap']);
  }

  const inaccessible = await heldBootstrap(page);
  const storage = await page.evaluateHandle(() => Object.getOwnPropertyDescriptor(window, 'localStorage'));
  try {
    await page.evaluate(() => Object.defineProperty(window, 'localStorage', {
      get() { throw new Error('storage unavailable'); }, configurable: true,
    }));
    await focus(page, 'blur');
    await focus(page, 'focus');
    await inaccessible.seen;
    assert.equal(await privateMessage.isVisible(), false);
    assert.equal(await draft.isVisible(), false);
  } finally {
    await inaccessible.release();
    await page.evaluate(descriptor => Object.defineProperty(window, 'localStorage', descriptor), storage);
    await storage.dispose();
  }
  await privateMessage.waitFor();
  await page.waitForLoadState('networkidle');

  const otherTab = await context.newPage();
  await otherTab.goto(origin);
  await otherTab.locator('body[data-ready=true]').waitFor();
  const change = async (phase, id, delay = 30_000) => otherTab.evaluate(({ phase, id, delay }) => {
    const marker = 'theseus-people-session-change';
    const key = marker + ':pending:' + id;
    if (phase === 'start') {
      localStorage.setItem(key, String(Date.now() + delay));
      localStorage.setItem(marker, id);
    } else {
      localStorage.setItem(marker, id + '-settled');
      localStorage.removeItem(key);
    }
  }, { phase, id, delay });

  await change('start', 'failed');
  await page.locator('body[data-people-checking]').waitFor({ state: 'attached' });
  assert.equal(await privateMessage.isVisible(), false, 'an active account change covers at the storage signal');
  await change('settle', 'failed');
  await privateMessage.waitFor();
  const closingTab = await context.newPage();
  await closingTab.goto(origin);
  await holdAccountChange(closingTab, 'abandoned', 750);
  await page.locator('body[data-people-checking]').waitFor({ state: 'attached' });
  await closingTab.close();
  const freshReader = await context.newPage();
  await freshReader.goto(`${origin}/?topic=${topic}`);
  await freshReader.locator('#messages .message-card .md-block').filter({ hasText: /^A private fixture message\.$/ }).waitFor();
  await freshReader.close();
  await privateMessage.waitFor();

  const unsupported = await context.newPage();
  await unsupported.goto(origin);
  const blocked = await unsupported.evaluate(async () => {
    const entry = document.querySelector('script[type="module"][src]').src;
    const { changePeopleSession, readPeopleSessionMarker } = await import(new URL('people-session-change.mjs', entry));
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    let sent = false, code;
    try { await changePeopleSession(window, () => { sent = true; }); }
    catch (error) { code = error.code; }
    return { sent, code, pending: readPeopleSessionMarker(window).pending };
  });
  assert.deepEqual(blocked, { sent: false, code: 'PEOPLE_SESSION_UNAVAILABLE', pending: false });
  await unsupported.close();

  // Start the delayed-delivery case with the previous confirmation's catch-up
  // reads drained, so the request counts belong to this return.
  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  await privateMessage.waitFor();
  await draft.fill('Alice’s local draft for the delayed storage check.');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => { window.holdPeopleStorage = true; });
  await visibility(page, 'hidden');
  await holdAccountChange(otherTab, 'changed', 750);
  requests.length = 0;
  await visibility(page, 'visible');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).display), 'none',
    'the synchronous marker covers the first frame with storage delivery delayed');
  assert.equal(await draft.isVisible(), false);
  await page.waitForTimeout(1400);
  assert.equal(await privateMessage.isVisible(), false, 'the old account is still hidden after the held operation expires');
  assert.deepEqual(requests, [], 'the expired marker cannot trigger confirmation under the still-current cookie');
  await setCookie('bob');
  assert.equal(await privateMessage.isVisible(), false, 'the new cookie can arrive while the old account is still covered');
  assert.deepEqual(requests, [], 'no confirmation or private read starts while the change is pending');
  const changed = await heldBootstrap(page);
  try {
    await page.evaluate(() => { window.holdPeopleStorage = false; });
    await otherTab.evaluate(() => window.settleAccountChange());
    await changed.seen;
    assert.equal(await privateMessage.isVisible(), false);
    assert.equal(await draft.isVisible(), false);
    assert.equal(requests.includes('/api/view'), false);
  } finally { await changed.release(); }
  await page.locator('body[data-people-session="other-person"] #people-signed-out').waitFor();
  assert.equal(await privateMessage.isVisible(), false);
  assert.equal(await draft.isVisible(), false);
  assert.equal(requests.includes('/api/view'), false);
  console.log(`${engine}: quiet returns, storage fallback, closed-tab recovery and a cookie change held beyond the marker deadline passed${oneTrip ? ' with one-trip confirmation' : ''}`);
} finally {
  await browser?.close();
  fixtureProcess.stdin.end();
  const [status] = await stopped;
  assert.equal(status, 0);
}
