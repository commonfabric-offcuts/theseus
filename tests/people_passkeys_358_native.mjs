import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const { AIM_TEST_PASSKEY_PYTHON, AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING } = process.env;
if (![AIM_TEST_PASSKEY_PYTHON, AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING].every(Boolean)) {
  throw Error('Set AIM_TEST_PASSKEY_PYTHON, AIM_PLAYWRIGHT_CORE and AIM_CHROME_FOR_TESTING for the native passkey run.');
}
const started = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const replies = createInterface({input: started.stdout})[Symbol.asyncIterator]();
const stopped = once(started, 'exit');
async function receive() {
  const next = await replies.next();
  if (next.done) throw Error('The isolated passkey fixture stopped.');
  const reply = JSON.parse(next.value);
  if (reply.error) throw Error('Passkey fixture refused: ' + reply.error);
  return reply;
}
async function control(operation, values = {}) {
  started.stdin.write(JSON.stringify({operation, ...values}) + '\n');
  return (await receive()).value;
}
let browser;
try {
  const fixture = await receive();
  const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
  browser = await chromium.launch({executablePath: AIM_CHROME_FOR_TESTING});
  const { origin, topic, message } = fixture;
  const destination = `/?topic=${topic}&message=${message}`;
  const cookieName = '__Host-theseus-session';

  async function newDevice(options = {}) {
    const context = await browser.newContext({ignoreHTTPSErrors: true, ...options});
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    }});
    return { context, page };
  }
  async function post(page, operation, data) {
    const response = await page.request.post(`${origin}/api/auth/${operation}`, {data, headers: {Origin: origin}});
    const body = await response.json();
    return { status: response.status(), body, cookie: response.headers()['set-cookie'] };
  }
  function success(result) {
    assert.equal(result.status, 200, result.body.error?.code);
    return result.body;
  }
  function refusal(result, code) {
    assert.equal(result.body.error?.code, code);
    assert.equal(result.cookie, undefined, 'a refused verification issued no session cookie');
  }
  async function credential(page, kind, options) {
    return await page.evaluate(async ({ kind, options }) => {
      const api = PublicKeyCredential;
      const publicKey = kind === 'create' ? api.parseCreationOptionsFromJSON(options) : api.parseRequestOptionsFromJSON(options);
      return (await navigator.credentials[kind]({publicKey})).toJSON();
    }, {kind, options});
  }
  async function assertion(page) {
    const offered = success(await post(page, 'sign-in/options', {}));
    const signed = await credential(page, 'get', offered.options);
    return { ticket: offered.challenge_ticket, challenge: offered.options.challenge, signed };
  }
  async function redeem(page, offer) {
    return await post(page, 'sign-in/verify', { challenge_ticket: offer.ticket, credential: offer.signed, return: destination });
  }
  const issued = (person) => control('issue', {person});
  const secret = (setup) => new URL(setup).hash.slice(1);
  async function prepare(page, setup) {
    const token = secret(setup);
    const answer = success(await post(page, 'setup/options', {setup_token: token}));
    return { challenge: answer.options.challenge, data: {
      setup_token: token, challenge_id: answer.challenge_id, credential: await credential(page, 'create', answer.options),
    } };
  }
  const hold = challenge => control('hold', {challenge});
  const release = challenge => control('release', {challenge});
  async function arrived(challenge) {
    assert.equal(await control('arrived', {challenge}), true, 'the real verifier returned before the competing commit');
  }
  async function step(label, check) {
    await check();
    process.stdout.write('PASS ' + label + '\n');
  }
  const alice = await newDevice({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = alice.page;
  const passkeyButton = page.locator('#passkey-action');
  await step('real registration, explicit continuation, topic/message return and sign-out', async () => {
    const address = await issued('alice');
    const requests = [];
    page.on('request', req => requests.push(req.url()));
    await page.goto(address);
    await page.getByRole('heading', {name: 'Make a passkey for Fixture Alice'}).waitFor();
    await passkeyButton.click();
    await page.getByRole('heading', {name: 'Your passkey is ready'}).waitFor();
    assert.equal((await alice.context.cookies()).some(cookie => cookie.name === cookieName), false);
    await passkeyButton.click();
    await page.locator('body[data-ready=true]').waitFor();
    const prior = (await alice.context.cookies()).find(item => item.name === cookieName);
    const bearer = await page.locator('meta[name="aim-next-session"]').getAttribute('content');
    const witness = await alice.context.newPage();
    await witness.addInitScript(() => {
      window.holdSessionStorage = true;
      window.addEventListener('storage', event => {
        if (window.holdSessionStorage && event.key?.startsWith('theseus-people-session-change')) event.stopImmediatePropagation();
      }, true);
    });
    await witness.goto(origin + `/?topic=${topic}`);
    await witness.locator('body[data-ready=true]').waitFor();
    await witness.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('.person-account.rail-tile').tap();
    await page.locator('#settings-dialog [data-section="You"]').tap();
    await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }));
    const signOutRequests = requests.filter(url => url.endsWith('/api/auth/sign-out')).length;
    await page.locator('#person-sign-out').click();
    await page.getByText('Sign out didn’t start: this browser can’t change accounts safely right now. Try again.', { exact: true }).waitFor();
    assert.equal(requests.filter(url => url.endsWith('/api/auth/sign-out')).length, signOutRequests);
    await page.evaluate(() => { delete navigator.locks; });
    await page.locator('#person-sign-out').click();
    await page.getByRole('heading', {name: 'Sign in', exact: true}).waitFor();
    assert.equal((await alice.context.cookies()).some(cookie => cookie.name === cookieName), false);
    const separate = await browser.newContext({ignoreHTTPSErrors:true});
    try {
      const old = await separate.request.get(origin + '/api/bootstrap', {headers: {
        Cookie: cookieName + '=' + prior.value, Authorization: 'Bearer ' + bearer,
      }});
      assert.equal(old.status(), 401, 'the old session ended on the server');
    } finally {
      await separate.close();
    }
    await page.goto(origin + destination);
    await page.getByText('Then you’ll go to the message you opened.').waitFor();
    await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }));
    const priorVerifications = requests.filter(url => url.endsWith('/api/auth/sign-in/verify')).length;
    await passkeyButton.tap();
    await page.getByText('Sign-in didn’t start: this browser can’t change accounts safely right now.', { exact: false }).waitFor();
    assert.equal(requests.filter(url => url.endsWith('/api/auth/sign-in/verify')).length, priorVerifications);
    const evidence = process.env.AIM_RETURN_EVIDENCE;
    if (evidence) {
      const viewport = page.viewportSize();
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: viewport.height });
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await page.screenshot({ path: resolve(evidence, `account-unavailable-${width}-${colorScheme}.png`) });
        }
      }
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: null });
    }
    await page.evaluate(() => { delete navigator.locks; });
    await page.evaluate(() => {
      const original = Response.prototype.json;
      Response.prototype.json = async function () {
        if (new URL(this.url).pathname === '/api/auth/sign-in/verify') {
          await new Promise(resolve => { window.finishVerification = resolve; });
        }
        return original.call(this);
      };
    });
    let releaseReader;
    const readerHeld = new Promise(resolve => { releaseReader = resolve; });
    let reportReader;
    const readerRequested = new Promise(resolve => { reportReader = resolve; });
    let feedReads = 0, held = false, reloading = false;
    const countRead = request => {
      if (request.url() === origin + '/api/command' && request.postDataJSON()?.kind === 'topic.read_through') feedReads++;
    };
    const waitForReader = async route => {
      const { name, args } = route.request().postDataJSON();
      if (!held && name === 'editor_state' && args.source_ref?.id === message) {
        held = true;
        reportReader();
        await readerHeld;
        // Reload has already cancelled this document's paused request.
        if (reloading) { await route.abort().catch(() => {}); return; }
      }
      await route.continue();
    };
    await page.route('**/api/view', waitForReader);
    page.on('request', countRead);
    try {
      const returned = page.waitForRequest(request => request.isNavigationRequest() && request.url() === origin + destination);
      // Report the actual failed assertion if the test closes the browser before the redirect.
      void returned.catch(() => {});
      await passkeyButton.tap();
      await page.waitForFunction(() => typeof window.finishVerification === 'function');
      const duringVerify = (await alice.context.cookies()).find(item => item.name === cookieName);
      assert.ok(duringVerify?.value && duringVerify.value !== prior.value, 'the new cookie arrived before the body was consumed');
      const duringReturn = await witness.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        return getComputedStyle(document.body).display;
      });
      assert.equal(duringReturn, 'none', 'the old page covers before the first frame while the sign-in response is held');
      await witness.evaluate(() => { window.holdSessionStorage = false; });
      await page.evaluate(() => window.finishVerification());
      assert.equal((await returned).url(), origin + destination);
      const witnessBody = witness.locator('body[data-ready=true]:not([data-people-checking])');
      await witnessBody.waitFor();
      if (await witnessBody.getAttribute('data-people-session')) {
        assert.equal(await witnessBody.getAttribute('data-people-session'), 'other-person');
        assert.equal(await witness.getByText('A private fixture message.', { exact: true }).first().isVisible(), false);
      }
      await witness.close();
      await Promise.race([readerRequested, page.waitForSelector('#reader[open]')]);
      const card = page.locator('#messages .message-card').first();
      await card.waitFor({ state: 'attached' });
      assert.deepEqual({ address: new URL(page.url()).search, cardVisible: await card.isVisible() },
        { address: destination.slice(1), cardVisible: false }, 'the linked message must survive startup before the topic list is shown');
      assert.equal(await page.getByText('Opening the linked message…').isVisible(), true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(feedReads, 0, 'hidden feed cards must stay unread');
      reloading = true;
      await page.reload({ waitUntil: 'domcontentloaded' });
    } finally {
      page.off('request', countRead);
      releaseReader();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('#topic-title').textContent(), 'Fixture topic');
    const opened = page.locator('#reader[open] #source-body');
    await opened.waitFor();
    assert.match(await opened.textContent(), /A private fixture message\./);
    assert.equal(new URL(page.url()).search, `?topic=${topic}`);
    const cookie = (await alice.context.cookies()).find(item => item.name === cookieName);
    assert.ok(cookie?.secure && cookie?.httpOnly && cookie?.sameSite === 'Lax');
    assert.ok(requests.every(url => !url.includes(secret(address))), 'the setup secret did not enter an HTTP URL');
  });

  await step('restart preserves the cookie and the open page renews its bearer', async () => {
    const meta = page.locator('meta[name="aim-next-session"]');
    const before = await meta.getAttribute('content');
    const oldCookie = (await alice.context.cookies()).find(item => item.name === cookieName);
    await control('restart');
    const checkOld = await page.request.get(`${origin}/api/bootstrap`, {headers: {Authorization: 'Bearer ' + before}});
    assert.equal(checkOld.status(), 401);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(old => document.querySelector('meta[name="aim-next-session"]')?.content !== old, before);
    const current = await meta.getAttribute('content');
    const confirmed = await page.request.get(`${origin}/api/bootstrap`, {headers: {Authorization: 'Bearer ' + current}});
    assert.equal((await confirmed.json()).actor, 'alice');
    assert.ok(oldCookie.value === (await alice.context.cookies()).find(item => item.name === cookieName).value);
  });

  await step('an expired setup link is refused before registration', async () => {
    const address = await issued('bob');
    await control('expire', {link: secret(address).split('.')[0]});
    const other = await newDevice();
    try {
      await other.page.goto(address);
      await other.page.getByRole('heading', {name: 'This setup link has expired'}).waitFor();
      assert.equal((await control('facts', {person:'bob'})).passkeys, 0);
    } finally { await other.context.close(); }
  });

  await step('one setup link is consumed once even with two verified redemptions', async () => {
    const first = await newDevice(), second = await newDevice();
    try {
      await Promise.all([first.page.goto(origin), second.page.goto(origin)]);
      for (const page of [first.page, second.page]) {
        await page.waitForFunction(() => !document.querySelector('#passkey-action').disabled);
      }
      const address = await issued('bob');
      const a = await prepare(first.page, address), b = await prepare(second.page, address);
      await hold(a.challenge);
      await hold(b.challenge);
      const firstResult = post(first.page, 'setup/verify', a.data), secondResult = post(second.page, 'setup/verify', b.data);
      await arrived(a.challenge);
      await arrived(b.challenge);
      await release(a.challenge);
      assert.deepEqual(success(await firstResult), {enrolled: true, person_id: 'bob'});
      await release(b.challenge);
      refusal(await secondResult, 'SETUP_LINK_USED');
      assert.equal((await control('facts', {person:'bob'})).passkeys, 1);
    } finally { await Promise.all([first.context.close(), second.context.close()]); }
  });

  await step('a verified lower nonzero assertion loses to the newer counter', async () => {
    const older = await assertion(page), newer = await assertion(page);
    const count = value => Buffer.from(value.response.authenticatorData, 'base64url').readUInt32BE(33);
    assert.ok(count(older.signed) > 0 && count(newer.signed) > count(older.signed));
    const oldSessions = (await control('facts', {person: 'alice'})).active_sessions;
    await hold(older.challenge);
    const oldResult = redeem(page, older);
    await arrived(older.challenge);
    success(await redeem(page, newer));
    await release(older.challenge);
    refusal(await oldResult, 'PASSKEY_COUNTER_REFUSED');
    assert.equal((await control('facts', {person: 'alice'})).active_sessions, oldSessions + 1);
  });

  await step('revocation during verification refuses that assertion and subsequent sign-in', async () => {
    const offered = await assertion(page);
    await hold(offered.challenge);
    const pending = redeem(page, offered);
    await arrived(offered.challenge);
    assert.equal(await control('revoke', {credential: offered.signed.rawId}), true);
    await release(offered.challenge);
    refusal(await pending, 'PASSKEY_SIGN_IN_REFUSED');
    refusal(await redeem(page, await assertion(page)), 'PASSKEY_SIGN_IN_REFUSED');
    assert.equal((await control('facts', {person: 'alice'})).active_sessions, 0);
  });
} finally {
  await browser?.close();
  started.stdin.end();
  await stopped;
}
