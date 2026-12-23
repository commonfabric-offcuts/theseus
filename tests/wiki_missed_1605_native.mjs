// Run in the checkout under test with OUT chromium|webkit [--before].
// The control overlay contains only the new synthetic fixture and harness.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['app.mjs', 'people.mjs', 'reader.mjs', 'ask-choice-controls.mjs', 'question-withdrawal.mjs']);
await mkdir(out, { recursive: true });
const report = { engine, before, cases: [], errors: [] };
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
report.version = browser.version();
async function exercise(width, look, entry, option) {
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-completion-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const sample = { width, look, entry, option, choices: [] };
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone,
    reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(9000);
  const label = [width, look, entry, option.split(' ')[0]].join('-');
  const press = el => phone ? el.tap() : el.click();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) {
      const { kind, args, target, expected } = request.postDataJSON();
      if (kind === 'message.choose') sample.choices.push({ args, target, revision: expected.message_revision });
    }
  });
  report.cases.push(sample);
  try {
    const { origin } = await control({ method: 'ready' });
    const { wiki, ask, tell } = await control({ method: 'wiki_missed_setup', before });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const url = entry === 'outcome' ? '/?workspace=w1' : '/?topic=t1' +
      (entry === 'reader' && ask ? '&message=' + ask : '');
    await page.goto(origin + url);
    await page.locator('body[data-ready=true]').waitFor();
    sample.served = await verifyPencilBuild(page, build);
    if (before) {
      assert.equal(ask, null);
      assert.equal(await page.locator('button[data-option="Skip this run"]').count(), 0);
      sample.absent = true;
      return;
    }
    const card = page.locator('#messages .message-card[data-id="' + ask + '"]');
    const host = entry === 'outcome' ? page.locator('.for-you-list-row[data-dossier="' + ask + '"]') :
      entry === 'reader' ? page.locator('#reader[open]') : card;
    if (entry === 'outcome') await press(page.locator('.for-you-window .floating-window-title'));
    else if (entry === 'card') {
      await card.waitFor();
      if (!await card.locator(':scope > .message-preview').isVisible()) await press(card.locator('.stack-head .stack-who'));
    }
    const buttons = entry === 'reader' ? page.locator('#reader-ask-choices') :
      entry === 'card' ? card.locator('.message-ask-choices') : host;
    const button = buttons.locator('button[data-option="' + option + '"]').first();
    await button.waitFor();
    for (const label of ['Retry', 'Skip this run']) {
      const chip = buttons.locator('button[data-option="' + label + '"]').first();
      assert.ok(await chip.isVisible());
      assert.ok(await chip.isEnabled());
      const box = await chip.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    }
    assert.match(await host.innerText(), /Harbor routes didn['’]t finish\./);
    assert.match(await host.innerText(), /Theseus/);
    assert.doesNotMatch(await host.innerText(), /Someone/);
    await button.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, label + '-ask.png') });
    const result = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'message.choose');
    await press(button);
    const receipt = await (await result).json();
    assert.equal(receipt.status, 'committed');
    assert.equal(receipt.result.message_id, ask);
    assert.equal(sample.choices[0].revision, 1);
    assert.equal(receipt.result.choice.option, option);
    assert.equal(sample.choices.length, 1);
    const after = await control({ method: 'wiki_missed_result', wiki, ask });
    assert.deepEqual(after.waiting, []);
    sample.newTell = after.tell !== tell;
    assert.equal(sample.newTell, option === 'Retry');
    await button.waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(out, label + '-result.png') });
    console.log(label, 'passed');
  } catch (error) {
    await page.screenshot({ path: join(out, label + '-failure.png') }).catch(() => {});
    sample.error = String(error);
    throw error;
  } finally {
    await page.close();
    fixture.stdin.end();
    const status = await exit;
    assert.equal(status.code, 0, errors());
  }
}
try {
  for (const width of [1440, 390]) {
    await exercise(width, 'paper', 'reader', 'Retry');
    await exercise(width, 'black', 'card', 'Skip this run');
    if (!before && width === 1440) {
      await exercise(width, 'black', 'outcome', 'Retry');
      await exercise(width, 'paper', 'outcome', 'Skip this run');
    }
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
