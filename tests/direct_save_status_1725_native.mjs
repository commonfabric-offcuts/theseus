// Run from the checkout to serve. Pass an output directory, chromium/webkit,
// and --before for the unchanged build with the original saving row.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['inline-composer.mjs', 'person-pages.css', 'app-session.mjs']);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const draftSave = req => req.url().endsWith('/api/command') && req.postDataJSON().kind === 'draft.save';
async function check(width, look) {
  const label = engine + '-' + width + '-' + look;
  const report = { label, before, browser: browser.version(), errors: [] };
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/person_pages.py', '--bubbles', '--preview']);
  const fixture = fixtureControl(child);
  const phone = width === 390;
  let page;
  async function visit(url) {
    await page?.close();
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#inline-writing-body').waitFor();
  }
  const shot = name => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
  const status = () => page.locator('#inline-save-state').evaluate(node => ({
    text: node.textContent, label: node.getAttribute('aria-label'), sign: node.dataset.save,
    time: !!node.parentElement.querySelector('time.save-time'), row: !!node.parentElement.getClientRects().length,
  }));
  const quiet = { text: '', label: null, sign: '', time: false, row: false };
  async function save(words, direct) {
    const held = Promise.withResolvers();
    await page.route('**/api/command', async route => {
      if (draftSave(route.request())) await held.promise;
      await route.continue();
    });
    const saving = page.waitForRequest(draftSave);
    const saved = page.waitForResponse(r => draftSave(r.request()));
    const result = {};
    try {
      await page.locator('#inline-writing-body').fill(words);
      await saving;
      result.pending = await status();
      if (direct && !before) assert.deepEqual(result.pending, quiet);
      else {
        assert.equal(result.pending.sign, 'saving');
        assert.ok(result.pending.row && result.pending.text.includes('saving to Theseus'));
      }
      if (direct && report.first) await shot('typing');
    } finally {
      held.resolve();
      await page.unrouteAll({ behavior: 'wait' });
    }
    result.receipt = (await (await saved).json()).status;
    assert.equal(result.receipt, 'committed');
    if (!direct || before) await page.locator('#inline-save-state[data-save=saved]').waitFor({ state: 'attached' });
    result.saved = await status();
    if (direct && !before) assert.deepEqual(result.saved, quiet);
    else {
      assert.equal(result.saved.text, 'Saved to Theseus');
      assert.equal(result.saved.time, true);
      if (!direct) assert.equal(result.saved.row, true);
    }
    return result;
  }
  try {
    const facts = await fixture.control({ method: 'ready' });
    const dm = facts.origin + '/?topic=' + facts.dm;
    await visit(dm);
    report.assets = await verifyPencilBuild(page, build);
    const words = 'I can bring the plans tomorrow.';
    await page.locator('#inline-save-state').evaluate(node => {
      window.draftFeedback = [];
      new MutationObserver(() => {
        if (node.parentElement.textContent.trim() || node.ariaLabel)
          window.draftFeedback.push(node.parentElement.textContent.trim() || node.ariaLabel);
      }).observe(node.parentElement, { childList: true, subtree: true, attributes: true });
    });
    report.first = await save('I can bring the plans.', true);
    report.direct = await save(words, true);
    await shot('saved');
    report.feedback = await page.evaluate(() => window.draftFeedback);
    if (!before) assert.deepEqual(report.feedback, []);
    // A separate context has no device journal. Only the server can restore it.
    await visit(dm);
    await page.waitForFunction(expected => document.querySelector('#inline-writing-body').value === expected, words);
    report.restored = await status();
    if (!before) assert.deepEqual(report.restored, quiet);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'editors' && this.transaction.db.name === 'aim-next-pending')
          throw new DOMException('Fixture full', 'QuotaExceededError');
        return put.apply(this, args);
      };
    });
    const field = page.locator('#inline-writing-body');
    await field.click();
    await field.press('End');
    await field.press('!');
    await page.locator('#inline-save-state').filter({ hasText: 'Recovery copy unavailable' }).waitFor();
    report.warning = await status();
    assert.ok(report.warning.row && report.warning.sign === 'attention');
    await shot('recovery');
    // Decline the browser's actual reload prompt and check the unsaved edit.
    const edited = await field.inputValue();
    assert.ok(edited.includes('!'));
    const dialog = page.waitForEvent('dialog');
    const reload = page.reload().catch(() => null);
    const prompt = await dialog;
    report.prompt = prompt.type();
    await prompt.dismiss();
    await reload;
    assert.equal(report.prompt, 'beforeunload');
    assert.equal(await field.inputValue(), edited);
    await visit(facts.origin + '/?topic=t1');
    report.topic = await save('The sign layout looks good.', false);
    assert.deepEqual(report.errors, []);
    console.log(label, 'PASS');
  } catch (error) {
    report.failure = String(error.stack || error);
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    await page?.close();
    child.stdin.end();
    await fixture.exit;
    await writeFile(join(out, label + '.json'), JSON.stringify(report, null, 2));
  }
}
try {
  await check(1440, 'black');
  await check(390, 'paper');
} finally { await browser.close(); }
