// node tests/agent_replies_1647_native.mjs OUT chromium|webkit [--before] [WIDTH-LOOK]
// Two real saves and reloads per human. The first save is held and sent to the fixture with an invalid mode for a real Core refusal.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['person-account.mjs', 'rail-prefs.mjs', 'settings.css', 'command-checks.mjs']);
const report = { engine, before, cases: [], fixtures: [] };
const brief = 'A few lines. Details go in a cover or note.', detailed = 'Details can stay in the message.';
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
report.version = browser.version();

async function check({ origin }, width, look, agent) {
  const phone = width === 390, label = [engine, width, look, agent ? 'agent' : 'human'].join('-');
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  const page = await context.newPage(), run = { label, errors: [], modes: [], bootstraps: [] };
  report.cases.push(run);
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => run.errors.push(error.message));
  const press = target => phone ? target.tap() : target.click();
  const panel = page.locator('#settings-dialog'), you = panel.locator('#settings-you');
  const row = you.locator('[data-pref=prose]'), group = row.getByRole('group', { name: 'Agent replies' });
  const short = group.getByRole('button', { name: 'Brief' }), long = group.getByRole('button', { name: 'Detailed' });
  const shot = async phase => {
    if (phone) await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, label + '-' + phase + '.png'), animations: 'disabled' });
  };
  const checkMode = async mode => {
    await row.locator('[data-value=' + mode + '][aria-pressed=true]').waitFor();
    assert.equal(await group.locator('[aria-pressed=true]').count(), 1);
    assert.equal(await row.locator('#pref-prose').textContent(), mode === 'brief' ? brief : detailed);
    assert.ok(await row.evaluate(el => el.previousElementSibling.querySelector('.account-name') &&
      el.nextElementSibling.querySelector('.account-instance') && el.scrollWidth <= el.clientWidth + 1));
    if (phone) assert.ok(await group.locator('button').evaluateAll(buttons =>
      buttons.every(button => button.offsetHeight >= 44 && button.offsetWidth >= 44)));
  };
  const back = async () => { if (phone) await press(panel.locator('.settings-back')); };
  const open = async mode => {
    const read = page.waitForResponse(r => new URL(r.url()).pathname === '/api/bootstrap');
    if (run.bootstraps.length) await page.reload();
    else await page.goto(origin + '/');
    const result = await (await read).json();
    assert.equal(result.actor_kind, agent ? 'agent' : 'human');
    assert.equal(result.prose, mode);
    run.bootstraps.push(result.prose ?? 'absent');
    await page.locator('body[data-ready=true]').waitFor();
    if (phone && await page.locator('#rail-open').isVisible()) await press(page.locator('#rail-open'));
    await press(page.locator('#settings-open'));
    if (phone) await press(panel.locator('[data-section=You]'));
    await you.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served ??= await verifyPencilBuild(page, build);
    if (!before && !agent) await checkMode(mode);
    else assert.equal(await row.count(), 0);
  };
  const isSave = request => new URL(request.url()).pathname === '/api/command' &&
    request.postDataJSON().kind === 'person.prose_set';
  let resume;
  try {
    await open(agent ? undefined : 'brief');
    await shot('ready');
    await back();
    const search = panel.locator('input');
    await search.fill('Agent replies');
    const hit = panel.locator('.settings-results button').filter({ hasText: 'Agent replies' });
    if (before || agent) assert.equal(await hit.count(), 0);
    else {
      await press(hit);
      await row.locator('strong').waitFor();
      assert.equal(await row.locator('strong').textContent(), 'Agent replies');
      const held = new Promise(resolve => { resume = resolve; });
      let refusedId;
      await page.route('**/api/command', async route => {
        if (!isSave(route.request())) return route.continue();
        const envelope = route.request().postDataJSON();
        const { operation_id, args, target } = envelope;
        assert.deepEqual(target, {});
        run.modes.push(args.mode);
        if (run.modes.length === 1) {
          await held;
          refusedId = operation_id;
          const response = await route.fetch({ postData: { ...envelope, args: { mode: 'invalid' } } });
          const refusal = await response.json();
          assert.equal(refusal.operation_id, refusedId);
          assert.equal(refusal.status, 'rejected');
          assert.equal(refusal.error.code, 'INVALID_ARGUMENT');
          assert.equal(refusal.recorded, false);
          run.refusal = { code: refusal.error.code, recorded: refusal.recorded };
          return route.fulfill({ response });
        }
        assert.notEqual(operation_id, refusedId);
        await route.continue();
      });
      await press(short);
      await Promise.all([page.waitForRequest(isSave), press(long)]);
      assert.equal(await group.locator('button:disabled').count(), 2);
      await checkMode('brief');
      await shot('saving');
      resume();
      await row.getByText('Couldn’t save this preference. Try again.', { exact: true }).waitFor();
      await checkMode('brief');
      await shot('refused');
      const save = async (button, mode) => {
        const [response] = await Promise.all([page.waitForResponse(r => isSave(r.request())), press(button)]);
        const answer = await response.json();
        assert.equal(answer.status, 'committed');
        assert.equal(answer.result.prose, mode);
        await checkMode(mode);
        assert.equal(await row.getByRole('status').count(), 0);
      };
      await save(long, 'detailed');
      await open('detailed');
      await shot('detailed');
      await back();
      await press(panel.locator('.prefs-footer button'));
      if (phone) await press(panel.locator('[data-section=You]'));
      await checkMode('detailed');
      await save(short, 'brief');
      await open('brief');
      assert.deepEqual(run.modes, ['detailed', 'detailed', 'brief']);
    }
    assert.deepEqual(run.errors, []);
    run.passed = true;
    console.log(label, 'passed');
  } catch (error) {
    await shot('failure');
    throw error;
  } finally { resume?.(); await context.close(); }
}

try {
  for (const agent of [false, true]) {
    const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness',
      ...(agent ? ['--as-actor', 'fixture-notebook-agent'] : [])]);
    const { control, exit, errors } = fixtureControl(child);
    try {
      const ready = await control({ method: 'ready' });
      for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
        if (!only || only === width + '-' + look) await check(ready, width, look, agent);
      }
    } finally {
      child.stdin.end();
      const ended = await exit;
      report.fixtures.push(ended);
      assert.deepEqual(ended, { code: 0, signal: null }, errors());
    }
  }
  assert.ok(report.cases.length);
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2) + '\n');
}
