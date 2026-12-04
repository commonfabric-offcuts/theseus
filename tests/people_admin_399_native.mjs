import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const { AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING, AIM_PEOPLE_PREVIEWS } = process.env;
const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--people-admin'], {
  env: { ...process.env, PYTHONPATH: process.cwd(), AIM_TEST_PASSKEY_PYTHON: process.env.AIM_TEST_PASSKEY_PYTHON || '/usr/bin/python3' },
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
async function session(person, device) {
  fixture.stdin.write(JSON.stringify({ operation: 'return_session', person, device }) + '\n');
  return (await receive()).value;
}

let browser;
try {
  const { origin, local } = await receive();
  const owner = await session('owner');
  await session('alice', 'first');
  await session('alice', 'second');
  const bob = await session('bob');
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  const laptop = await browser.newContext({ viewport: { width: 1280, height: 1050 }, colorScheme: 'light',
    permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await laptop.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const shot = async (side, name, options = {}) => {
    if (AIM_PEOPLE_PREVIEWS) await side.screenshot({ path: resolve(AIM_PEOPLE_PREVIEWS, name + '.png'), fullPage: true, ...options });
  };
  const people = side => side.getByRole('heading', { name: 'People', exact: true }).waitFor();
  const card = (side, name) => side.locator('.people-card').filter({ has: side.getByRole('heading', { name, exact: true }) });
  await page.goto(local + '/?health');
  await page.getByRole('link', { name: 'People', exact: true }).waitFor();
  assert.deepEqual(await page.locator('.health-ways').locator('a, button').filter({ visible: true }).allTextContents(),
    ['Work through Theseus', 'Team', 'People']);
  await shot(page, 'people-1280-light-health');
  await page.getByRole('link', { name: 'People', exact: true }).click();
  await people(page);
  const a = card(page, 'Fixture Alice');
  await a.waitFor();
  assert.deepEqual(await page.locator('.people-card h2').allTextContents(), ['Fixture Owner', 'Fixture Alice', 'Fixture Bob']);
  assert.equal(await card(page, 'Fixture Owner').getByRole('button', { name: 'Switch off…' }).count(), 0);
  assert.deepEqual(await a.locator('.people-key').evaluateAll(keys => keys.map(key => key.querySelectorAll('li').length)), [1, 1]);
  await shot(page, 'people-1280-light-list');
  const bobCard = card(page, 'Fixture Bob');
  await bobCard.getByRole('button', { name: 'Switch off…' }).click();
  await shot(page, 'people-1280-light-off');
  await bobCard.getByRole('button', { name: 'Cancel' }).click();

  const phone = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, colorScheme: 'dark',
    isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await phone.addCookies([{ name: '__Host-theseus-session', value: owner, url: origin, httpOnly: true, secure: true }]);
  const mobile = await phone.newPage();
  mobile.on('pageerror', error => errors.push(String(error)));
  await mobile.goto(origin + '/?people');
  await people(mobile);
  const person = card(mobile, 'Fixture Alice');
  await person.waitFor();
  await shot(mobile, 'people-390-dark-list');
  const revoke = person.getByRole('button', { name: 'Revoke…' }).first();
  await revoke.tap();
  const strip = person.locator('.people-key .people-confirm');
  const confirm = strip.getByRole('button', { name: 'Revoke passkey' });
  assert.equal(await confirm.evaluate(node => node === document.activeElement), true);
  await shot(mobile, 'people-390-dark-revoke');
  await mobile.keyboard.press('Escape');
  await strip.waitFor({ state: 'detached' });
  assert.equal(await revoke.evaluate(node => node === document.activeElement), true);
  await revoke.tap();
  await confirm.tap();
  await person.getByText(/Revoked the passkey added.*1 session ended/).waitFor();
  assert.equal(await person.locator('.people-sessions li').count(), 1);
  await person.getByRole('button', { name: 'Sign out everywhere…' }).tap();
  await person.getByRole('button', { name: 'Sign out everywhere', exact: true }).tap();
  await person.getByText('✓ Signed Fixture Alice out of 1 session.').waitFor();
  assert.equal(await person.locator('.people-sessions li').count(), 0);
  await person.getByRole('button', { name: 'Switch off…' }).tap();
  await person.getByRole('button', { name: 'Switch off', exact: true }).tap();
  await person.getByText('✓ Switched Fixture Alice off.', { exact: true }).waitFor();
  assert.equal(await person.getByRole('button', { name: 'New setup link…' }).count(), 0);
  await shot(mobile, 'people-390-dark-isoff');
  await person.getByRole('button', { name: 'Switch back on…' }).tap();
  await person.getByRole('button', { name: 'Switch back on', exact: true }).tap();
  await person.getByText('✓ Switched Fixture Alice back on.').waitFor();
  await person.getByRole('button', { name: 'Revoke…' }).tap();
  await person.getByRole('button', { name: 'Revoke passkey' }).tap();
  await person.getByText(/^✓ Revoked the passkey added [^.]+\.$/).waitFor();


  await page.getByRole('button', { name: '+ Add a person' }).click();
  const name = page.getByRole('textbox', { name: /^Name/ });
  assert.equal(await name.evaluate(node => node === document.activeElement), true);
  assert.equal(await page.getByRole('button', { name: 'Add and make a setup link' }).isEnabled(), false);
  await name.fill('fixture alice');
  await page.getByRole('button', { name: 'Add and make a setup link' }).click();
  await page.getByText("There's already someone called fixture alice.").waitFor();
  await name.fill('Fixture New Person');
  await page.getByRole('button', { name: 'Add and make a setup link' }).click();
  const added = card(page, 'Fixture New Person');
  const linkBox = added.locator('.people-link-address');
  await linkBox.waitFor();
  assert.equal(await page.locator('.people-card h2').first().textContent(), 'Fixture New Person');
  const setup = await linkBox.textContent();
  assert.equal(new URL(setup).origin, origin);
  assert.equal(new URL(setup).pathname, '/setup');
  await shot(page, 'people-1280-light-link', { mask: [linkBox] });
  await added.getByRole('button', { name: 'Copy link' }).click();
  await added.getByRole('button', { name: 'Copied ✓' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), setup);
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await added.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await linkBox.count(), 0);

  const guest = await browser.newContext({ ignoreHTTPSErrors: true });
  const fresh = await guest.newPage();
  await fresh.goto(setup);
  await fresh.getByRole('heading', { name: 'Make a passkey for Fixture New Person' }).waitFor();
  await added.getByRole('button', { name: 'New setup link…' }).click();
  await added.getByRole('button', { name: 'Make setup link' }).click();
  await linkBox.waitFor();
  assert.notEqual(await linkBox.textContent(), setup);
  await page.reload();
  await added.waitFor();
  assert.equal(await linkBox.count(), 0);

  const lostAttempts = [];
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind === 'people.setup_link') {
      lostAttempts.push(request.operation_id);
      if (lostAttempts.length === 1) {
        const answer = await route.fetch();
        assert.equal((await answer.json()).status, 'committed');
        await route.abort();
        return;
      }
    }
    await route.continue();
  });
  await added.getByRole('button', { name: 'New setup link…' }).click();
  const makeAgain = added.getByRole('button', { name: 'Make setup link' });
  await makeAgain.click();
  await added.locator('.people-confirm .people-error:not(:empty)').waitFor();
  await makeAgain.click();
  await added.getByText(/the link is unavailable/).waitFor();
  assert.equal(await linkBox.count(), 0);
  assert.equal(lostAttempts.length, 2);
  assert.equal(lostAttempts[0], lostAttempts[1]);
  await added.getByRole('button', { name: 'Done', exact: true }).click();

  await page.unroute('**/api/command');
  const lostAdds = [], receiptReads = [];
  let interrupt;
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind === 'people.register') {
      lostAdds.push(request);
      if (interrupt) {
        if (interrupt !== 'undispatched') {
          const answer = await route.fetch();
          assert.equal((await answer.json()).status, interrupt);
        }
        interrupt = null;
        await route.abort();
        return;
      }
    }
    await route.continue();
  });
  page.on('request', req => {
    if (req.url().endsWith('/api/view') && req.postDataJSON()?.name === 'operation') receiptReads.push(req.postDataJSON().args.operation_id);
  });
  const openAdd = page.getByRole('button', { name: '+ Add a person' });
  const addAndLink = page.getByRole('button', { name: 'Add and make a setup link' });
  const uncertain = page.getByText('Could not confirm the add. Try the same name again to recover its result.');
  for (const [suffix, dismiss] of [
    ['Cancel', () => page.locator('.people-add').getByRole('button', { name: 'Cancel' }).click()],
    ['Escape', () => page.keyboard.press('Escape')],
    ['Other Action', async () => {
      await added.getByRole('button', { name: 'Switch off…' }).click();
      await added.getByRole('button', { name: 'Switch off', exact: true }).click();
      await added.getByText('✓ Switched Fixture New Person off.').waitFor();
    }],
  ]) {
    const words = 'Fixture Interrupted Add ' + suffix;
    interrupt = 'committed';
    await openAdd.click();
    await name.fill(words);
    await addAndLink.click();
    await uncertain.waitFor();
    assert.equal(await name.isEditable(), false);
    const recovered = card(page, words);
    assert.equal(await recovered.count(), 0);
    await dismiss();
    await name.waitFor({ state: 'detached' });
    await openAdd.click();
    await recovered.getByText(/the link is unavailable/).waitFor({ timeout: 5000 });
    assert.equal(receiptReads.at(-1), lostAdds.at(-1).operation_id);
    assert.equal(lostAdds.filter(request => request.args.name === words).length, 1);
    assert.equal(await recovered.count(), 1);
    await recovered.getByRole('button', { name: 'Done', exact: true }).click();
  }
  assert.equal(receiptReads.length, 3);
  process.stdout.write('PASS committed Add reconciles by exact receipt after Cancel, Escape and another completed action\n');

  interrupt = 'undispatched';
  await openAdd.click();
  const retryName = 'Fixture Add To Retry';
  await name.fill(retryName);
  await addAndLink.click();
  await uncertain.waitFor();
  const original = lostAdds.at(-1);
  await page.keyboard.press('Escape');
  await openAdd.click();
  await uncertain.waitFor();
  assert.equal(receiptReads.at(-1), original.operation_id);
  assert.equal(await name.inputValue(), retryName);
  assert.equal(await name.isEditable(), false);
  assert.equal(lostAdds.at(-1), original);
  await addAndLink.click();
  const retried = card(page, retryName);
  await retried.locator('.people-link-address').waitFor();
  assert.deepEqual(lostAdds.at(-1), original);
  await retried.getByRole('button', { name: 'Done', exact: true }).click();

  interrupt = 'rejected';
  await openAdd.click();
  await name.fill('Fixture Alice');
  await addAndLink.click();
  await uncertain.waitFor();
  const rejected = lostAdds.at(-1).operation_id;
  await page.keyboard.press('Escape');
  await openAdd.click();
  await page.getByText("There's already someone called Fixture Alice.").waitFor();
  assert.equal(await name.isEditable(), true);
  assert.equal(receiptReads.at(-1), rejected);
  await name.fill('Fixture Corrected Name');
  await addAndLink.click();
  const corrected = card(page, 'Fixture Corrected Name');
  await corrected.locator('.people-link-address').waitFor();
  assert.notEqual(lostAdds.at(-1).operation_id, rejected);
  await corrected.getByRole('button', { name: 'Done', exact: true }).click();
  process.stdout.write('PASS unknown Add retains its exact retry and a recorded refusal allows a corrected name\n');

  // Confirm remote session loss while a one-time address is still on screen.
  await person.getByRole('button', { name: 'New setup link…' }).tap();
  await person.getByRole('button', { name: 'Make setup link' }).tap();
  await person.locator('.people-link-address').waitFor();
  await page.reload();
  const ownerCard = card(page, 'Fixture Owner');
  await ownerCard.getByRole('button', { name: 'Sign out everywhere…' }).click();
  await ownerCard.getByRole('button', { name: 'Sign out everywhere', exact: true }).click();
  await ownerCard.getByText(/Signed Fixture Owner out/).waitFor();
  await mobile.bringToFront();
  await mobile.locator('#people-signed-out').waitFor({ timeout: 12000 });
  assert.equal(await mobile.locator('.people-link-address, .people-card').count(), 0);

  const regular = await browser.newContext({ ignoreHTTPSErrors: true });
  // Use Bob's live session so the no-access case cannot pass by being signed out.
  await regular.addCookies([{ name: '__Host-theseus-session', value: bob, url: origin, httpOnly: true, secure: true }]);
  const denied = await regular.newPage();
  const requested = [];
  denied.on('request', req => { if (req.url().endsWith('/api/view')) requested.push(req.postDataJSON()?.name); });
  await denied.goto(origin + '/?people');
  await denied.locator('body[data-ready=true]').waitFor();
  assert.equal(await denied.getByRole('link', { name: 'People', exact: true }).count(), 0);
  assert.equal(await denied.getByRole('heading', { name: 'Health', exact: true }).count(), 1);
  assert.equal(requested.some(name => name?.startsWith('people_')), false);
  assert.deepEqual(errors, []);
  assert.equal(await mobile.locator('body').evaluate(node => node.scrollWidth <= document.documentElement.clientWidth), true);
  process.stdout.write('PASS People page on both doors, nonoperator route, native activations, focus, session receipts, setup copy and one-time display\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await closed;
}
