import { graphFromHtml } from './served_modules.mjs';
// Run from a checkout of the code being measured. Use the same fixture and Chrome for each comparison.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { busyCode } from '../web/api.mjs';

const { AIM_TEST_PASSKEY_PYTHON, AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING } = process.env;
const output = process.argv[2];
assert.ok(output && AIM_TEST_PASSKEY_PYTHON && AIM_PLAYWRIGHT_CORE && AIM_CHROME_FOR_TESTING,
  'Supply the timing output path and the three native passkey fixture environment variables.');
const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixtureProcess = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--measure-topics'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const exit = once(fixtureProcess, 'exit');
const replies = createInterface({ input: fixtureProcess.stdout })[Symbol.asyncIterator]();
// The automatic busy backoffs total 2.5 seconds. Keep a fixed window so
// the app's normal background reads can't change when we stop counting.
const observationMs = 4000;
const evidence = {
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  observationMs, tabVisibility: 'controlled document visibility', topicOpens: [], tabReturns: [],
};
let browser;

async function receive() {
  const { done, value } = await replies.next();
  assert.equal(done, false, 'The isolated server is still running.');
  const reply = JSON.parse(value);
  assert.equal(reply.error, undefined);
  return reply;
}

function observe(page, origin) {
  const requests = new Map();
  const decoding = [];
  const start = request => {
    const url = new URL(request.url());
    if (url.origin !== origin || !(url.pathname.startsWith('/api/') || request.isNavigationRequest())) return;
    const payload = request.method() === 'POST' ? request.postDataJSON() : null;
    requests.set(request, { path: url.pathname, name: payload?.name ?? payload?.kind, method: request.method() });
  };
  const answer = response => {
    const row = requests.get(response.request());
    if (!row) return;
    row.status = response.status();
    const timing = response.headers()['server-timing'] ?? '';
    row.timing = Object.fromEntries([...timing.matchAll(/(aim_\w+);dur=([\d.]+)/g)].map(([, name, ms]) => [name, Number(ms)]));
    if (response.headers()['content-type']?.includes('application/json')) {
      decoding.push(response.json().then(body => {
        row.errorCode = body?.error?.code ?? body?.code ?? null;
        row.busy = busyCode(row.errorCode);
      }, () => { row.responseUnreadable = true; }));
    }
  };
  const failed = request => {
    const row = requests.get(request);
    if (row) row.failed = request.failure()?.errorText;
  };
  page.on('request', start);
  page.on('response', answer);
  page.on('requestfailed', failed);
  return {
    settle: () => new Promise(resolve => setTimeout(resolve, observationMs)),
    async stop() {
      page.off('request', start);
      page.off('response', answer);
      page.off('requestfailed', failed);
      await Promise.all(decoding);
      return [...requests.values()];
    },
  };
}

function installProbe() {
  const times = {}, notices = new Set();
  const visible = element => element?.getClientRects().length && getComputedStyle(element).visibility === 'visible';
  const record = (name, selector, ready = () => true) => {
    const element = [...document.querySelectorAll(selector)].find(visible);
    if (!(name in times) && element && ready(element)) times[name] = performance.now();
  };
  function sample() {
    record('title', '#topic-title', element => Boolean(element.textContent.trim()));
    record('card', '#messages .message-card');
    record('pencil', '#new-message-sheet[open] #inline-composer');
    for (const node of document.querySelectorAll('[role="status"], [role="alert"], .notice')) {
      if (!visible(node) || node.closest('[aria-hidden="true"], [inert]')) continue;
      const words = node.textContent.trim();
      if (/^(Sign in with a passkey\.|Checking sign-in|Reconnecting to Theseus)/.test(words)) notices.add(words);
    }
  }
  let frame;
  window.topicOpeningProbe = { times, notices, retries: [] };
  document.addEventListener('click', event => {
    if (event.target.closest('#new-message')) times.pencilClick = performance.now();
  }, true);
  new MutationObserver(() => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      sample();
    });
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
}

async function signIn(context, page, origin, viewer) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  fixtureProcess.stdin.write(JSON.stringify({ operation: 'issue', person: viewer }) + '\n');
  await page.goto((await receive()).value);
  const action = page.locator('#passkey-action');
  await page.getByRole('heading', { name: /^Make a passkey for / }).waitFor();
  await action.click();
  await page.getByRole('heading', { name: 'Your passkey is ready' }).waitFor();
  await action.click();
  await page.locator('body[data-ready=true]').waitFor();
  assert.ok((await context.cookies(origin)).some(cookie => cookie.name === '__Host-theseus-session'));
}

const saveEvidence = () => writeFile(output, JSON.stringify(evidence, null, 2) + '\n');

async function setVisibility(page, state) {
  // Match the isolated sheet-dossier fixture: keep real browser requests
  // and paint, and control the visibility signal without moving desktop focus.
  await page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    Object.defineProperty(document, 'hidden', { value: value === 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

async function verifyRetryProbe(browser, origin) {
  const context = await browser.newContext();
  try {
    const index = await (await context.request.get(origin)).text();
    const { imports } = graphFromHtml(index);
    assert.ok(imports['/api.mjs'], 'The fixture advertises its API module.');
    const page = await context.newPage();
    const counts = {};
    await page.route('**/probe-retries', route => route.fulfill({ contentType: 'text/html', body: `<script type="importmap">${JSON.stringify({ imports })}</script><title>Retry probe</title>` }));
    await page.route('**/api/view', route => {
      const sample = route.request().postDataJSON().args.sample;
      counts[sample] = (counts[sample] ?? 0) + 1;
      const refused = counts[sample] === 1;
      const code = sample === 'other-refusal' ? 'REQUEST_UNCONFIRMED' : 'SERVER_BUSY';
      return refused ? route.fulfill({ status: 503, json: { error: { code } } })
        : route.fulfill({ json: { commit_seq: 1, red: [] } });
    });
    await page.goto(origin + '/probe-retries');
    const capture = observe(page, origin);
    const result = await page.evaluate(async () => {
      const { Api, repeatBusyRead } = await import('/api.mjs');
      const { HealthLight } = await import('/health-light.mjs');
      const api = new Api('');
      const retries = [];
      window.topicOpeningProbe = { retries };
      const light = new HealthLight({
        link: document.createElement('a'), read: () => api.view('health_light', { sample: 'independent' }),
      });
      const first = await light.load(), second = await light.load();
      const independent = { first, second, retries: retries.splice(0) };
      await api.view('health_light', { sample: 'api-loop' }, { whileBusy: () => true });
      const apiLoop = retries.splice(0);
      await repeatBusyRead(() => api.view('health_light', { sample: 'read-loop' }), () => true);
      const readLoop = retries.splice(0);
      const other = await api.view('health_light', { sample: 'other-refusal' }).catch(error => error.details.error.code);
      return { independent, apiLoop, readLoop, other, finalRetries: retries };
    });
    const requests = await capture.stop();
    assert.deepEqual(counts, { independent: 2, 'api-loop': 2, 'read-loop': 2, 'other-refusal': 1 });
    assert.deepEqual(result, {
      independent: { first: false, second: true, retries: [] }, apiLoop: ['api'], readLoop: ['read'],
      other: 'REQUEST_UNCONFIRMED', finalRetries: [],
    });
    assert.equal(requests.filter(row => row.busy).length, 3);
    assert.equal(requests.find(row => row.errorCode === 'REQUEST_UNCONFIRMED').busy, false);
    return { result, counts, requests };
  } finally {
    await context.close();
  }
}

try {
  const fixture = await receive();
  evidence.shape = fixture.shape;
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  evidence.chrome = browser.version();
  evidence.retryProof = await verifyRetryProbe(browser, fixture.local);
  await saveEvidence();
  for (const [door, origin] of Object.entries({ local: fixture.local, people: fixture.origin })) {
    const context = await browser.newContext({ ignoreHTTPSErrors: door === 'people', viewport: { width: 1280, height: 850 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    if (door === 'people') await signIn(context, page, origin, fixture.viewer);
    await page.addInitScript(installProbe);
    for (const [title, topic] of Object.entries(fixture.topics)) {
      for (let repetition = 1; repetition <= 5; repetition++) {
        const capture = observe(page, origin);
        await page.goto(`${origin}/?topic=${topic.id}`, { waitUntil: 'commit' });
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        await page.locator('#messages .message-card').first().waitFor();
        await page.locator('#new-message').click();
        await page.locator('#new-message-sheet[open] #inline-composer').waitFor();
        await page.waitForFunction(() => ['title', 'card', 'pencil'].every(key => key in window.topicOpeningProbe.times));
        const times = await page.evaluate(() => window.topicOpeningProbe.times);
        times.pencilAfterClick = times.pencil - times.pencilClick;
        assert.ok(times.pencilAfterClick >= 0);
        await capture.settle();
        const retries = await page.evaluate(() => window.topicOpeningProbe.retries.slice());
        const requests = await capture.stop();
        assert.ok(requests.some(row => row.timing?.aim_store > 0), 'The measured opening includes Store timings.');
        if (door === 'people') assert.ok(requests.some(row => row.timing?.aim_session > 0), 'The people listener measured authentication.');
        evidence.topicOpens.push({ door, title, topic, repetition, times, requests, retries });
        await saveEvidence();
      }
    }
    await page.locator('#new-message-close').click();
    for (let repetition = 1; repetition <= 3; repetition++) {
      await setVisibility(page, 'hidden');
      await page.evaluate(() => {
        window.topicOpeningProbe.notices.clear();
        window.topicOpeningProbe.retries.length = 0;
      });
      const capture = observe(page, origin);
      await setVisibility(page, 'visible');
      await capture.settle();
      const { notices, retries } = await page.evaluate(() => ({
        notices: [...window.topicOpeningProbe.notices], retries: window.topicOpeningProbe.retries.slice(),
      }));
      const requests = await capture.stop();
      evidence.tabReturns.push({ door, repetition, requests, notices, retries });
      await saveEvidence();
    }
    await context.close();
  }
  assert.equal(evidence.topicOpens.length, 20);
  assert.equal(evidence.tabReturns.length, 6);
} catch (error) {
  evidence.failure = error.stack;
  throw error;
} finally {
  try {
    await browser?.close();
    evidence.browserClosed = browser ? !browser.isConnected() : null;
  } finally {
    fixtureProcess.stdin.end();
    const [code, signal] = await exit;
    evidence.fixtureExit = { code, signal };
    await saveEvidence();
    if (!evidence.failure) assert.equal(code, 0, 'The isolated listeners shut down.');
  }
}
console.log(`Measured ${evidence.topicOpens.length} opens and ${evidence.tabReturns.length} tab returns in Chrome ${evidence.chrome}.`);
