import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const { AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING } = process.env;
const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--people-admin', '--no-live'], {
  env: { ...process.env, PYTHONPATH: process.cwd() },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const closed = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
async function receive() {
  const line = await lines.next();
  if (line.done) throw Error('The fixture stopped.');
  const answer = JSON.parse(line.value);
  if (answer.error) throw Error(answer.error);
  return answer;
}
async function control(operation, args = {}) {
  fixture.stdin.write(JSON.stringify({ operation, ...args }) + '\n');
  return (await receive()).value;
}

let browser;
try {
  const { origin, local } = await receive();
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  const person = await browser.newContext({ ignoreHTTPSErrors: true });
  const mac = await browser.newPage();
  await mac.goto(local + '/?people');
  const owner = mac.locator('.people-card').filter({ hasText: 'Fixture Owner' });

  async function showLink(device, age_ms = 0) {
    const cookie = await control('return_session', { person: 'owner', device, age_ms });
    await person.addCookies([{ name: '__Host-theseus-session', value: cookie, url: origin, httpOnly: true, secure: true }]);
    const page = await person.newPage();
    await page.clock.install();
    const starting = page.waitForResponse(response => new URL(response.url()).pathname === '/api/bootstrap');
    await page.goto(origin + '/?people');
    assert.equal((await (await starting).json()).transport?.live, undefined);
    const card = page.locator('.people-card').filter({ hasText: 'Fixture Owner' });
    await card.getByRole('button', { name: 'New setup link…' }).click();
    await card.getByRole('button', { name: 'Make setup link' }).click();
    await card.locator('.people-link-address').waitFor();
    await page.evaluate(() => {
      window.peopleReturnEvents = 0;
      window.addEventListener('focus', () => window.peopleReturnEvents++);
      document.addEventListener('visibilitychange', () => window.peopleReturnEvents++);
    });
    return { page, session_id: cookie.split('.')[0] };
  }

  async function expectClear(page) {
    await page.clock.fastForward(31000);
    await page.locator('#people-signed-out').waitFor({ timeout: 6000 });
    assert.equal(await page.locator('.people-link-address, .people-card, .people-add').count(), 0);
    assert.equal(await page.locator('#settings-people:not([hidden]), #settings-people[href], .settings-results button').count(), 0);
    assert.deepEqual(await page.evaluate(() => [document.visibilityState, window.peopleReturnEvents]), ['visible', 0]);
  }

  const remote = await showLink('remote-sign-out');
  await mac.reload();
  await owner.getByRole('button', { name: 'Sign out everywhere…' }).click();
  await owner.getByRole('button', { name: 'Sign out everywhere', exact: true }).click();
  await owner.getByText(/Signed Fixture Owner out/).waitFor();
  await expectClear(remote.page);
  await remote.page.close();
  process.stdout.write('PASS no-feed People clears its list and setup link on remote sign-out without a focus or visibility change\n');

  const interrupted = await showLink('interrupted-check');
  await interrupted.page.route(origin + '/', route => route.abort());
  await mac.reload();
  await owner.getByRole('button', { name: 'Sign out everywhere…' }).click();
  await owner.getByRole('button', { name: 'Sign out everywhere', exact: true }).click();
  await owner.getByText(/Signed Fixture Owner out/).waitFor();
  await interrupted.page.clock.fastForward(31000);
  await interrupted.page.locator('.people-link-address').waitFor({ state: 'hidden', timeout: 6000 });
  assert.equal(await interrupted.page.getByRole('button', { name: '+ Add a person' }).count(), 0);
  await interrupted.page.unroute(origin + '/');
  await expectClear(interrupted.page);
  await interrupted.page.close();
  process.stdout.write('PASS a refused bearer conceals private data through an interrupted renewal and clears it once confirmed\n');

  const idle = await showLink('idle-expiry', 8 * 24 * 60 * 60 * 1000);
  const before = await control('session_activity', { session_id: idle.session_id, age_ms: 2 * 60 * 60 * 1000 });
  const response = idle.page.waitForResponse(reply => new URL(reply.url()).pathname === '/api/bootstrap' &&
    reply.request().headers()['x-aim-session-check'] === 'passive', { timeout: 6000 });
  await idle.page.clock.fastForward(31000);
  assert.equal(await (await response).finished(), null);
  assert.deepEqual(await control('session_activity', { session_id: idle.session_id }), before);
  await idle.page.locator('.people-link-address').waitFor();
  const stale = await control('session_activity', { session_id: idle.session_id, age_ms: 7 * 24 * 60 * 60 * 1000 + 1000 });
  await expectClear(idle.page);
  assert.deepEqual(await control('session_activity', { session_id: idle.session_id }), [stale[0], 'idle-expired']);
  process.stdout.write('PASS passive checks preserve recorded activity and clear the private page on idle expiry\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await closed;
}
