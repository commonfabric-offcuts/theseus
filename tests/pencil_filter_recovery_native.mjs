import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const types = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['pencil-search.mjs', 'sheet-dense.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const topic = 't1';
  const post = async (operation_id, body) => {
    const receipt = await control({ method: 'agent_message', operation_id, topic_id: topic, sender: facts.actor, source: 'topic',
      body, divergence_reason: 'Independent synthetic garden dossier.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const spring = await post('177-spring', 'Spring greenhouse orders');
  await post('177-autumn', 'Autumn greenhouse orders');
  await post('192-word-match', 'Seed orders arrived');

  browser = await types[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage(), calls = [], errors = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const body = request.postDataJSON();
        if (body?.name === 'search') calls.push(body.args);
      });
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const served = await verifyPencilBuild(page, build);
      const activate = locator => phone ? locator.tap() : locator.click();
      await activate(page.locator(phone ? '#phone-note' : '#new-message'));
      const sheet = page.locator('#new-message-sheet');
      await activate(sheet.getByRole('tab', { name: 'Search' }));
      const input = sheet.locator('#inline-search-query');
      const status = sheet.locator('#inline-search-status');
      const options = sheet.getByRole('group', { name: /^Dossiers/ }).getByRole('option');
      await activate(sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }));
      await input.fill('tag:fern');
      await status.filter({ hasText: 'Choose Starred, Archived or Trash' }).waitFor();
      assert.equal(await options.count(), 0);
      await page.screenshot({ path: join(out, label + '-unused.png'), animations: 'disabled' });

      await input.fill('fern');
      await status.filter({ hasText: 'Nothing in Isolated wiring matches "fern".' }).waitFor();
      assert.equal(await options.count(), 0);
      await page.screenshot({ path: join(out, label + '-empty.png'), animations: 'disabled' });

      await input.fill('tag:"Seed orders" greenhouse');
      await status.filter({ hasText: 'Choose Starred, Archived or Trash' }).waitFor();
      assert.equal(await options.count(), 0);
      assert.equal(await sheet.locator('#inline-search-scope').isVisible(), false);
      await input.fill('spring greenhouse');
      const result = options.filter({ hasText: 'Spring greenhouse orders' });
      await result.waitFor();
      assert.equal(await options.count(), 1);
      assert.equal(await options.filter({ hasText: 'Autumn greenhouse orders' }).count(), 0);
      assert.equal(await result.locator('mark').textContent(), 'Spring');
      assert.deepEqual(calls.map(call => [call.query, call.workspace_id]), [
        ['tag:fern', 'w1'],
        ['fern', 'w1'],
        ['tag:"Seed orders" greenhouse', 'w1'],
        ['spring greenhouse', 'w1'],
      ]);
      await page.screenshot({ path: join(out, label + '-result.png'), animations: 'disabled' });
      await input.fill('seed or');
      const wordMatch = options.filter({ hasText: 'Seed orders arrived' });
      await wordMatch.waitFor();
      assert.equal(await options.count(), 1);
      assert.equal(await input.getAttribute('aria-activedescendant'), await wordMatch.getAttribute('id'));
      await input.fill('greenhouse');
      const autumn = options.filter({ hasText: 'Autumn greenhouse orders' });
      await autumn.waitFor();
      await result.waitFor();
      assert.equal(await options.count(), 2);
      assert.equal(await input.getAttribute('aria-activedescendant'), await autumn.getAttribute('id'));
      await input.press('ArrowDown');
      assert.equal(await input.getAttribute('aria-activedescendant'), await result.getAttribute('id'));
      await input.press('Enter');
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, spring);
      assert.deepEqual(errors, []);
      report.cases.push({ label, served, searches: calls.length });
      console.log('PASS', label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
