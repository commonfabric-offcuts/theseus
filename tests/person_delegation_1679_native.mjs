// Run from the checkout under test with OUTPUT_DIR, chromium|webkit and optionally --before.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['operator-delegation.mjs', 'in-place-navigation.mjs']);
await mkdir(out, { recursive: true });
const browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });

async function check(width, look) {
  const phone = width === 390;
  const label = `${engine}-${width}-${look}`;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/operator_delegation_401.py']);
  const fixture = fixtureControl(child);
  const report = { label, before, browser: browser.version(), errors: [], states: {} };
  page.on('pageerror', error => report.errors.push(error.message));
  page.setDefaultTimeout(8000);
  const press = el => phone ? el.tap() : el.click();
  const trigger = page.locator('.operator-writing-button');
  const dialog = page.locator('.operator-writing');
  const message = page.locator('body[data-ready=true] .person-message:enabled');
  async function state(name, expected) {
    const counts = [await trigger.count(), await dialog.count()];
    report.states[name] = counts;
    await page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
    assert.deepEqual(counts, [expected, expected], name);
  }
  async function choosePerson() {
    if (phone) await press(page.locator('#rail-open'));
    await press(page.locator('.person-row[data-person-id="owner"]'));
    await message.waitFor();
    assert.equal(await page.locator('#topic-title').innerText(), 'Cynthia');
  }
  try {
    const { operator, topic } = await fixture.control({ method: 'ready' });
    await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
    const outcome = operator + '/?topic=' + topic;
    await page.goto(outcome);
    await trigger.waitFor();
    report.assets = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await state('outcome', 1);
    const initialDocument = await page.evaluateHandle(() => document);
    const title = await page.locator('#topic-title').innerText();
    async function waitForOutcome() {
      // The control also shows the trigger on the outgoing private page.
      await page.waitForURL(url => url.searchParams.get('topic') === topic);
      await page.waitForFunction(name => document.querySelector('#topic-title')?.innerText === name, title);
      await trigger.waitFor();
    }

    // Forward navigation while the outcome's delegation dialog is open must
    // leave the new person page usable even though it has no private topic.
    await choosePerson();
    assert.equal(new URL(page.url()).searchParams.get('person'), 'owner');
    await state('new', 0);
    await page.goBack();
    await waitForOutcome();
    // The header appears before writing recovery allows operator actions.
    await page.locator('body[data-ready=true] #inline-composer:not([inert]) #inline-writing-body:enabled').waitFor();
    await press(trigger);
    await page.locator('.operator-writing[open]').waitFor();
    await page.goForward();
    await message.waitFor();
    await state('after-open-dialog', 0);
    assert.equal(await initialDocument.evaluate(first => first === document), true);

    // Send through the real private composer, then revisit the existing pair.
    await press(message);
    const sheet = page.locator('#new-message-sheet[open]');
    await sheet.locator('#inline-writing-body').fill('A private note.');
    const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
      r.request().postDataJSON().kind === 'message.send');
    await press(sheet.locator('#inline-send:enabled'));
    const receipt = await (await sent).json();
    assert.equal(receipt.status, 'committed');
    await page.locator(`#messages .message-card[data-id="${receipt.result.message_id}"]`).waitFor();
    const dm = new URL(page.url()).searchParams.get('topic');
    assert.ok(dm && dm !== topic);
    await state('after-send', before ? 1 : 0);
    if (phone) await press(page.locator('#rail-open'));
    const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
    await press(page.locator(`#outline a[data-topic-id="${topic}"]:visible`).first());
    await waitForOutcome();
    await choosePerson();
    assert.equal(new URL(page.url()).searchParams.get('topic'), dm);
    await state('existing', before ? 1 : 0);
    await page.goBack();
    await waitForOutcome();
    await state('returned', 1);
    assert.deepEqual(report.errors, []);
  } catch (error) {
    report.failure = String(error.stack);
    await page.screenshot({ path: join(out, label + '-failed.png') });
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    report.exit = await fixture.exit;
    await writeFile(join(out, label + '.json'), JSON.stringify(report, null, 2));
    assert.deepEqual(report.exit, {code: 0, signal: null}, fixture.errors());
  }
}

try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) await check(width, look);
} finally { await browser.close(); }
