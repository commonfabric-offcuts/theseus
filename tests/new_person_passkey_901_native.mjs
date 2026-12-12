import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const stopped = once(child, 'exit');
const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();

async function answer() {
  const { value, done } = await answers.next();
  assert.equal(done, false, 'Isolated HTTPS fixture is running');
  const response = JSON.parse(value);
  assert.equal(response.error, undefined);
  return response;
}

try {
  const { topic } = await answer();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 850 } });
  try {
    async function register(person, label, returnTopic = null) {
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const target = await context.newCDPSession(page);
      await target.send('WebAuthn.enable');
      await target.send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      } });
      child.stdin.write(JSON.stringify({ operation: 'issue', person }) + '\n');
      const url = new URL((await answer()).value);
      if (returnTopic) url.searchParams.set('topic', returnTopic);
      await page.goto(url.href);
      await page.getByRole('heading', { name: 'Make a passkey for ' + label }).waitFor();
      await page.locator('#passkey-action').click();
      await page.getByRole('heading', { name: 'Your passkey is ready' }).waitFor();
      return page;
    }

    const ready = page => page.locator('body[data-ready=true]').waitFor();
    const pressed = (page, name) => page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed');
    const alice = await register('alice', 'Fixture Alice', topic);
    await alice.locator('#passkey-action').click();
    await ready(alice);
    await alice.getByRole('button', { name: 'Black', exact: true }).click();
    const paragraphKey = reader => JSON.stringify(['aim-next', 'passkeys-fixture', reader, 'text-display', 'break-out-paragraphs']);
    // Alice represents a reader who already used Joined before Bob's setup.
    await alice.evaluate(key => localStorage.removeItem(key), paragraphKey('alice'));
    await alice.reload();
    await ready(alice);
    assert.equal(await pressed(alice, 'Joined'), 'true');

    const bob = await register('bob', 'Fixture Bob');
    await alice.reload();
    await ready(alice);
    assert.equal(await pressed(alice, 'Joined'), 'true', 'Alice still uses Joined while Bob is on Continue');
    assert.equal(await pressed(alice, 'Black'), 'true');
    assert.equal(await alice.evaluate(() => localStorage.getItem('theseus-new-person:bob')), '1');
    assert.equal(await alice.evaluate(key => localStorage.getItem(key), paragraphKey('alice')), null);

    const verification = bob.waitForResponse(response => response.url().endsWith('/api/auth/sign-in/verify'));
    await bob.locator('#passkey-action').click();
    assert.equal((await verification).ok(), true);
    await ready(bob);
    const applied = await bob.evaluate(key => ({
      look: document.documentElement.dataset.look,
      marker: localStorage.getItem('theseus-new-person:bob'),
      paragraphs: localStorage.getItem(key),
    }), paragraphKey('bob'));
    assert.deepEqual(applied, { look: 'black', marker: null, paragraphs: 'on' });
    console.log('PASS an existing session cannot take the enrolled reader’s one-time appearance marker');
  } finally {
    await context.close();
  }
} finally {
  try { await browser.close(); }
  finally {
    child.stdin.end();
    assert.equal((await stopped)[0], 0);
  }
}
