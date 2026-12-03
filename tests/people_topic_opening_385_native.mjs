// Run from a checkout of the code being measured. Use the same fixture and Chrome for each comparison.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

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
  const pendingBusy = new Map();
  const start = request => {
    const url = new URL(request.url());
    if (url.origin !== origin || !(url.pathname.startsWith('/api/') || request.isNavigationRequest())) return;
    const name = request.method() === 'POST' ? request.postDataJSON()?.name ?? request.postDataJSON()?.kind : undefined;
    const key = [request.method(), url.pathname, request.postData()].join(' ');
    const retry = pendingBusy.get(key) ?? 0;
    pendingBusy.delete(key);
    requests.set(request, { key, path: url.pathname, name, method: request.method(), retry });
  };
  const answer = response => {
    const row = requests.get(response.request());
    if (!row) return;
    row.status = response.status();
    const timing = response.headers()['server-timing'] ?? '';
    row.timing = Object.fromEntries([...timing.matchAll(/(aim_\w+);dur=([\d.]+)/g)].map(([, name, ms]) => [name, Number(ms)]));
    if (row.status === 503) pendingBusy.set(row.key, row.retry + 1);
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
    stop() {
      page.off('request', start);
      page.off('response', answer);
      page.off('requestfailed', failed);
      return [...requests.values()].map(({ key, ...row }) => row);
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
  window.topicOpeningProbe = { times, notices };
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

async function signIn(context, page, origin) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  fixtureProcess.stdin.write(JSON.stringify({ operation: 'issue', person: 'alice' }) + '\n');
  await page.goto((await receive()).value);
  const action = page.locator('#passkey-action');
  await page.getByRole('heading', { name: 'Make a passkey for Fixture Alice' }).waitFor();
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

try {
  const fixture = await receive();
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  evidence.chrome = browser.version();
  for (const [door, origin] of Object.entries({ local: fixture.local, people: fixture.origin })) {
    const context = await browser.newContext({ ignoreHTTPSErrors: door === 'people', viewport: { width: 1280, height: 850 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    if (door === 'people') await signIn(context, page, origin);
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
        const requests = capture.stop();
        assert.ok(requests.some(row => row.timing?.aim_store > 0), 'The measured opening includes Store timings.');
        if (door === 'people') assert.ok(requests.some(row => row.timing?.aim_session > 0), 'The people listener measured authentication.');
        evidence.topicOpens.push({ door, title, topic, repetition, times, requests });
        await saveEvidence();
      }
    }
    await page.locator('#new-message-close').click();
    for (let repetition = 1; repetition <= 3; repetition++) {
      await setVisibility(page, 'hidden');
      await page.evaluate(() => window.topicOpeningProbe.notices.clear());
      const capture = observe(page, origin);
      await setVisibility(page, 'visible');
      await capture.settle();
      const requests = capture.stop();
      const notices = await page.evaluate(() => [...window.topicOpeningProbe.notices]);
      evidence.tabReturns.push({ door, repetition, requests, notices });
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
