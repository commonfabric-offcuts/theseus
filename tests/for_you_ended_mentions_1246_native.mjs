// Exercise both mention paints with a real seat end in an isolated Core.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
const playwright = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-I', 'tests/fixtures/ended_seat_pills.py', '--for-you']);
const { control, exit, errors } = fixtureControl(fixture);
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, runs: [],
};
const opened = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });
    page.setDefaultTimeout(12000);
    const run = { width, checks: [], pageErrors: [] };
    report.runs.push(run);
    page.on('pageerror', error => run.pageErrors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=seat-check');
    await page.locator('body[data-ready=true]').waitFor();
    const forYou = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const bar = phone ? page.locator('#phone-for-you') : forYou.locator('.floating-window-title');
    await bar.waitFor();
    if (await bar.getAttribute('aria-expanded') !== 'true') await press(bar);
    try {
      await forYou.getByText('Which plan uses the research?', { exact: true }).first().waitFor();
      await press(forYou.getByRole('button', { name: 'Reply…', exact: true }));
    } catch (error) {
      run.panel = await forYou.ariaSnapshot();
      throw error;
    }
    const composer = forYou.locator('.card-reply-composer');
    const field = composer.getByRole('textbox', { name: 'Reply', exact: true });
    const list = composer.getByRole('listbox', { name: 'People to mention' });
    const option = list.getByRole('option', { name: /^@researcher\b/ });
    await field.pressSequentially('@researcher');
    await option.waitFor();
    assert.equal(await option.getAttribute('data-seat-ended'), null);
    opened.push({ page, run, field, list, option });
  }
  // Both pickers are open before the actual seat transition publishes its notice.
  await control({ method: 'end' });
  for (const { page, run, field, list, option } of opened) {
    const endedOption = option.and(page.locator('[data-seat-ended]'));
    async function verify(phase) {
      await endedOption.waitFor();
      const marker = {
        phase,
        title: await endedOption.getAttribute('title'),
        description: await endedOption.getAttribute('aria-description'),
        name: await endedOption.ariaSnapshot(),
      };
      run.checks.push(marker);
      assert.equal(marker.title, null, phase);
      assert.equal(marker.description, 'Seat ended', phase);
      assert.match(marker.name, /@researcher/i);
    }
    await verify('open suggestions refresh');
    assert.equal(await field.inputValue(), '@researcher');
    await field.press('Escape');
    await list.waitFor({ state: 'hidden' });
    await field.fill('');
    await field.pressSequentially('@researcher');
    await verify('reopened suggestions');
    assert.deepEqual(run.pageErrors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fixture.stdin.end();
  const ended = await exit;
  assert.equal(ended.code, 0, errors());
}
