import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { readingSeed } from './topic_reading_native.mjs';

const output = process.argv[2];
assert.ok(output, 'Provide a directory for browser evidence');
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = [];
let browser;

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const dossier = body => ({ sender: agent, body, join: true, addressees: [actor], read: true,
    divergence_reason: 'A separate field observation.' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) for (const look of ['bookends', 'paper']) {
    const phone = width === 390;
    const topic = `hide-quiet-${width}-${look}`;
    const { kept, shown } = await readingSeed(control)(topic, [
      ['kept', dossier('Past trail survey')],
      ['shown', dossier('Current bridge inspection')],
    ]);
    const source = await control({ method: 'agent_view', actor, name: 'source',
      args: { source_ref: { kind: 'message', id: kept } } });
    const receipt = await control({ method: 'stack_act', sender: actor, kind: 'stack.aside',
      message_id: kept, args: { through: source.seq, keep: true }, operation_id: topic + '-seed-kept' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const context = await browser.newContext({
      viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [], reads = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator(`#messages [data-stack="${shown}"]`).waitFor();
      assert.equal(await page.locator(`#messages [data-stack="${kept}"]`).count(), 0);
      const end = page.getByRole('button', { name: '1 open dossier not in the feed · in Open dossiers →', exact: true });
      await end.waitFor();
      assert.equal(await end.evaluate(button => button.closest('nav').nextElementSibling?.id), 'new-message-sheet');
      const initialReads = [...reads];
      if (phone) {
        await end.tap();
        const popup = page.locator('#open-dossiers-popup');
        await popup.waitFor();
        assert.equal(await popup.evaluate(dialog => dialog.matches(':modal')), true);
        await popup.locator(`[data-open-dossier="${kept}"][data-kept]`).waitFor();
        await page.screenshot({ path: join(output, `end-${width}-${look}.png`) });
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
        assert.equal(await end.evaluate(button => document.activeElement === button), true);
      } else {
        await end.click();
        const row = page.locator(`#things [data-open-dossier="${kept}"][data-kept]`);
        await row.waitFor();
        await page.waitForFunction(() => document.activeElement?.matches('#things [data-open-dossier][data-kept]'));
        assert.equal(await row.evaluate(button => document.activeElement === button), true);
        await page.screenshot({ path: join(output, `end-${width}-${look}.png`) });
      }
      const press = locator => phone ? locator.tap() : locator.click();
      const popup = page.locator('#open-dossiers-popup');
      const roster = phone ? popup : page.locator('#things .things-sec[data-key=dossiers]');
      const row = id => roster.locator(`[data-open-dossier="${id}"]`);
      const section = id => page.locator(`#messages [data-stack="${id}"]`);
      const openRoster = async () => {
        if (phone && !await popup.isVisible()) await page.locator('#open-dossiers-count').tap();
        await row(shown).waitFor();
      };
      await openRoster();
      assert.match(await row(shown).getAttribute('aria-label'), /, in the feed$/);
      await press(row(shown));
      await row(shown).and(roster.locator('[data-kept]')).waitFor();
      assert.match(await row(shown).getAttribute('aria-label'), /not in the feed$/);
      await section(shown).waitFor({ state: 'hidden' });
      await press(row(shown));
      await section(shown).waitFor();
      await openRoster();
      await row(shown).and(roster.locator(':not([data-kept])')).waitFor();

      const hide = roster.getByRole('button', { name: 'Hide quiet', exact: true });
      const feedback = hide.locator('.open-dossiers-hide-answer');
      const expectedSize = phone ? 44 : 26;
      assert.deepEqual(await hide.evaluate(button => [button.offsetWidth, button.offsetHeight]), [expectedSize, expectedSize]);
      const quietReceipt = page.waitForResponse(response => {
        const request = response.request();
        if (new URL(request.url()).pathname !== '/api/command') return false;
        const envelope = request.postDataJSON();
        return envelope.kind === 'stack.hide' && envelope.args.quiet === true;
      });
      await press(hide);
      const hidden = await (await quietReceipt).json();
      assert.equal(hidden.result?.hidden, 2, JSON.stringify(hidden));
      assert.ok(hidden.result.changes.some(change => change.message_id === shown));
      await feedback.filter({ hasText: /^2 hidden$/ }).waitFor({ state: 'attached' });
      assert.equal(await feedback.textContent(), '2 hidden');
      assert.equal(await hide.getAttribute('data-answered'), '');
      await row(shown).and(roster.locator('[data-kept]')).waitFor();
      await section(shown).waitFor({ state: 'hidden' });
      await press(hide);
      await feedback.filter({ hasText: /^Nothing quiet$/ }).waitFor({ state: 'attached' });
      assert.equal(await page.locator('.dossier-set-notice, .kept-dossier-toast').count(), 0);
      await hide.focus();
      await page.keyboard.press('Meta+z');
      await section(shown).waitFor();
      await row(shown).and(roster.locator(':not([data-kept])')).waitFor();
      await page.screenshot({ path: join(output, `undo-${width}-${look}.png`) });
      assert.deepEqual(errors, []);
      report.push({ width, look, initialReads, openDossierReads: reads.filter(name => name === 'topic_open_dossiers').length });
    } finally {
      await context.close();
    }
  }
  console.log(JSON.stringify({ browser: browser.version(), cases: report }));
} finally {
  await writeFile(join(output, 'end-row-results.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
