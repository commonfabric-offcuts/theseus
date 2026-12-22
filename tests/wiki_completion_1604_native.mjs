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
const build = pencilBuild(['app.mjs', 'reader.mjs', 'menu-route.mjs', 'ask-choice-controls.mjs',
  'wiki-page-frame.mjs', 'wiki-proposed.mjs', ...(before ? [] : ['wiki-completion.mjs', 'question-withdrawal.mjs', 'whisper-choice.mjs'])]);
await mkdir(out, { recursive: true });
const report = { engine, before, cases: [], errors: [] };
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
report.version = browser.version();
async function exercise(width, look, entry, option, proposed, handoff = null) {
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-completion-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const sample = { width, look, entry, option, proposed, handoff, choices: [] };
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone,
    reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(9000);
  const label = [width, look, entry, option.split(' ')[0], handoff].filter(Boolean).join('-');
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
    const { wiki, ask, keeper, retired } = await control({ method: 'wiki_completion_setup', proposed, before, handoff });
    if (handoff === 'clear') assert.equal(keeper, null);
    else if (handoff) assert.equal(keeper, 'fixture-reviewing-agent');
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const url = entry === 'outcome' ? '/?workspace=w1' : '/?topic=t1' +
      (entry === 'reader' && ask ? '&message=' + ask : '');
    await page.goto(origin + url);
    await page.locator('body[data-ready=true]').waitFor();
    sample.served = await verifyPencilBuild(page, build);
    if (before) {
      assert.equal(ask, null);
      assert.equal(await page.locator('.wiki-done').count(), 0);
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
    if (entry !== 'outcome') {
      const chip = host.locator('.wiki-done').first();
      await chip.waitFor();
      sample.chip = await chip.textContent();
      assert.match(sample.chip, /Wiki · Harbor routes · 1 page/);
      assert.match(sample.chip, /0 of 1 answered/);
      assert.equal(sample.chip.includes('1 waiting in Proposed'), proposed);
    }
    if (retired) {
      const old = page.locator('#messages .message-card[data-id="' + retired + '"]');
      const note = old.locator('.question-withdrawn').first();
      await note.waitFor({ state: 'attached' });
      sample.withdrawal = await note.textContent();
      assert.match(sample.withdrawal, /Replaced by the newer run/);
      assert.equal(await old.locator('.message-ask-choices button[data-option]').count(), 0);
    }
    const buttons = entry === 'reader' ? page.locator('#reader-ask-choices') :
      entry === 'card' ? card.locator('.message-ask-choices') : host;
    const button = buttons.locator('button[data-option="' + option + '"]').first();
    await button.waitFor();
    await button.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, label + '-ask.png') });
    const result = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'message.choose');
    await press(button);
    const receipt = await (await result).json();
    assert.equal(receipt.status, 'committed');
    assert.equal(receipt.result.message_id, ask);
    assert.equal(sample.choices[0].revision, proposed ? 2 : 1);
    assert.equal(receipt.result.choice.option, option);
    assert.equal(sample.choices.length, 1);
    if (option === 'Needs changes') {
      const field = page.locator('#reader[open] #writing-body');
      await page.locator('#reader[open] #writing-body:focus').waitFor();
      sample.quote = await field.inputValue();
      assert.match(sample.quote, /^> \*\*Harbor routes is ready\.\*\* Ran 5:42–6:58 AM\./);
      if (handoff === 'clear') {
        const chip = page.locator('#reader[open] #who-chip');
        await chip.waitFor();
        sample.prompt = (await chip.innerText()).trim();
        assert.equal(sample.prompt, 'No keeper; choose who to tell');
        assert.equal(await page.locator('#reader[open] #writing-to').isVisible(), false);
        const action = chip.locator('.who-chip-action');
        assert.ok(await action.evaluate(text => {
          const box = text.closest('button').getBoundingClientRect();
          const label = text.getBoundingClientRect();
          return text.scrollWidth <= text.clientWidth && label.top >= box.top && label.bottom <= box.bottom;
        }), 'the entire recipient prompt fits the picker');
      } else {
        sample.keeper = await page.locator('#reader[open] #writing-to').innerText();
        assert.equal(sample.keeper, 'To ' + keeper);
      }
    } else if (option === 'Review proposals') {
      const proposal = page.locator('.wiki-proposal-row').filter({ hasText: 'The ferry moves to Pier 3.' });
      await proposal.first().waitFor();
      const all = page.locator('.wiki-page-frame').getByRole('button', { name: 'All', exact: true });
      assert.equal(await all.getAttribute('aria-pressed'), 'true');
      await page.waitForURL(url => url.searchParams.get('wiki') === wiki);
      sample.opened = wiki;
    } else {
      await page.locator('#reader[open]').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.wiki-proposal-row').count(), 0);
    }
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
    if (!before) {
      await exercise(width, 'black', 'reader', 'Review proposals', true, 'old');
      await exercise(width, 'black', 'reader', 'Review proposals', true, 'clear');
      await exercise(width, 'paper', 'card', 'Needs changes', false, 'clear');
      await exercise(width, 'paper', 'card', 'Needs changes', false, 'old');
      await exercise(width, 'black', 'card', 'Needs changes', false, 'new');
    }
    await exercise(width, 'paper', 'reader', 'Needs changes', false);
    await exercise(width, 'black', 'card', 'Review proposals', true);
    if (before) break;
    await exercise(width, 'paper', 'reader', 'Looks right', true);
    if (width === 1440) {
      await exercise(width, 'black', 'outcome', 'Review proposals', true);
      await exercise(width, 'paper', 'outcome', 'Needs changes', false);
    }
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
