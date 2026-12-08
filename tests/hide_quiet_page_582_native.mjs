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
const topic = 'hide-quiet-dossiers';
const report = [];
let browser;

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const dossier = body => ({ sender: agent, body, join: true, addressees: [actor], read: true,
    divergence_reason: 'A separate field observation.' });
  const { kept, shown } = await readingSeed(control)(topic, [
    ['kept', dossier('Past trail survey')],
    ['shown', dossier('Current bridge inspection')],
  ]);
  const source = await control({ method: 'agent_view', actor, name: 'source',
    args: { source_ref: { kind: 'message', id: kept } } });
  const receipt = await control({ method: 'stack_act', sender: actor, kind: 'stack.aside',
    message_id: kept, args: { through: source.seq, keep: true }, operation_id: 'hide-quiet-seed-kept' });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) for (const look of ['bookends', 'paper']) {
    const phone = width === 390;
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
