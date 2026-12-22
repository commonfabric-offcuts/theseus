import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--other-person', '--wiki-keeper-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
await mkdir(output, { recursive: true });

let browser;
try {
  const { origin, actor, token, instance_id } = await control({ method: 'ready' });
  const { keeps, learns } = await control({ method: 'wiki_keeper_setup' });
  const assigned = await control({ method: 'wiki_keeper_change', wiki_id: keeps, keeper_id: 'fixture-keeper-a' });
  assert.equal(assigned.status, 'committed');
  const readWiki = id => control({
    method: 'agent_view', actor, name: 'knowledge_wiki', args: { wiki_id: id },
  });
  const wiki = async id => (await readWiki(id)).wiki;
  const records = await readWiki(keeps);
  assert.equal(records.wiki.keeper_id, 'fixture-keeper-a');
  const headers = { Authorization: `Bearer ${token}`, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch } } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const legacy = await (await fetch(origin + '/api/command', {
    method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: '1197-legacy-records-cadence', kind: 'wiki.update',
      target: { wiki_id: keeps }, args: { cadence: null },
      expected: { topic_revision: records.topic_revision, authority: { authority_id, authority_epoch } },
    }),
  })).json();
  assert.equal(legacy.status, 'committed', JSON.stringify(legacy));
  assert.equal((await wiki(keeps)).cadence, null);
  assert.equal((await wiki(learns)).cadence, null);

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const commands = [];
  const pageErrors = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/command' && request.postDataJSON().kind === 'wiki.update') {
      commands.push(request.postDataJSON());
    }
  });
  let changingDocument = false;
  page.on('pageerror', error => {
    if (engine === 'webkit' && changingDocument && error.message.endsWith('/api/view due to access control checks.')) return;
    pageErrors.push(error.message);
  });

  const frame = page.locator('.wiki-page-frame');
  const settings = frame.getByRole('form', { name: 'Wiki settings', exact: true });
  const cadence = settings.getByLabel('How often');
  const options = cadence.locator('option');
  const selected = () => cadence.locator('option:checked').textContent();
  const openWiki = async id => {
    const route = new URL('/', origin);
    route.search = new URLSearchParams({ topic: 't1', wiki: id });
    // Let WebKit finish background writes before replacing the document.
    if (engine === 'webkit' && page.url() !== 'about:blank') await page.waitForLoadState('networkidle');
    changingDocument = true;
    try {
      await page.goto(route.href);
      await frame.getByRole('button', { name: 'Wiki actions', exact: true }).waitFor();
    } finally {
      changingDocument = false;
    }
  };
  const openSettings = async () => {
    await frame.getByRole('button', { name: 'Wiki actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Wiki settings…', exact: true }).click();
    await cadence.waitFor();
  };
  const save = async () => {
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await settings.waitFor({ state: 'detached' });
  };
  const saveCadence = async (id, label, savedValue) => {
    const before = commands.length;
    await cadence.selectOption({ label });
    await save();
    assert.equal(commands.length, before + 1);
    assert.equal(commands.at(-1).target.wiki_id, id);
    assert.equal(commands.at(-1).args.cadence, savedValue);
    assert.equal((await wiki(id)).cadence, savedValue);
    await openSettings();
    assert.equal(await selected(), label);
  };

  const choices = ['Nightly', 'Weekly', 'When I ask', 'Paused'];
  await openWiki(keeps);
  await openSettings();
  assert.equal(await selected(), 'Nightly');
  assert.deepEqual(await options.allTextContents(), choices);
  await settings.screenshot({ path: join(output, 'records-nightly.png') });
  await save();
  assert.equal(commands.length, 0);
  assert.equal((await wiki(keeps)).cadence, null);

  await openSettings();
  await saveCadence(keeps, 'When I ask', 'on_request');
  await saveCadence(keeps, 'Paused', 'paused');
  await saveCadence(keeps, 'Weekly', 'weekly');
  await saveCadence(keeps, 'Nightly', null);
  const saved = commands.length;
  await save();
  assert.equal(commands.length, saved);

  await openWiki(learns);
  await openSettings();
  assert.equal(await selected(), 'Unscheduled');
  assert.deepEqual(await options.allTextContents(), ['Unscheduled', 'Every morning', 'Nightly', 'Weekdays', 'Weekly', 'Custom days…', 'When I ask', 'Paused']);
  await settings.screenshot({ path: join(output, 'learns-unscheduled.png') });
  await save();
  assert.equal(commands.length, saved);
  await openSettings();
  await saveCadence(learns, 'Weekly', 'weekly');
  await saveCadence(learns, 'Unscheduled', null);
  // A CLI daily schedule can be restricted to custom days.
  // Changing only the description, then Undo, must leave that plan intact.
  const schedule = { at: '07:15', timezone: 'Asia/Tokyo', aim: 'ready', days: [1, 3, 5] };
  const daily = await (await fetch(origin + '/api/command', {
    method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id, operation_id: '1602-daily', kind: 'wiki.update',
      target: { wiki_id: learns }, args: { cadence: 'daily', schedule },
      expected: { topic_revision: (await readWiki(learns)).topic_revision, authority: { authority_id, authority_epoch } },
    }),
  })).json();
  assert.equal(daily.status, 'committed', JSON.stringify(daily));
  const original = await wiki(learns);
  const checkPlan = async description => {
    const current = await wiki(learns);
    assert.equal(current.keeps, description);
    assert.equal(current.cadence, 'daily');
    assert.deepEqual(current.schedule, schedule);
    assert.equal(current.next_due_ms, original.next_due_ms);
    assert.equal(current.ready_by_ms, original.ready_by_ms);
  };
  await openWiki(learns);
  await openSettings();
  assert.equal(await cadence.inputValue(), 'custom');
  await settings.screenshot({ path: join(output, 'daily.png') });
  await settings.getByLabel('What is this Wiki for?').fill('Coastal observations');
  await save();
  await checkPlan('Coastal observations');
  const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Wiki settings saved.' })
    .getByRole('button', { name: 'Undo', exact: true }).last();
  const undoSettings = () => Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'wiki.update'),
    undo.click(),
  ]);
  await undoSettings();
  assert.equal(commands.at(-1).args.restore_cadence_from, undefined);
  assert.equal(commands.at(-1).args.schedule, undefined);
  await checkPlan(original.keeps);
  await openSettings();
  assert.equal(await cadence.inputValue(), 'custom');
  await settings.screenshot({ path: join(output, 'daily-after-undo.png') });
  console.log(engine + ': daily cadence, schedule and both deadlines survived Save and Undo.');
  await cadence.selectOption({ label: 'When I ask' });
  await save();
  const manual = await wiki(learns);
  assert.equal(manual.cadence, 'on_request');
  assert.equal(manual.schedule, null);
  assert.equal(manual.next_due_ms, null);
  assert.equal(manual.ready_by_ms, null);
  await undoSettings();
  assert.equal(commands.at(-1).args.restore_cadence_from, commands.at(-2).operation_id);
  assert.equal(commands.at(-1).args.schedule, undefined);
  await checkPlan(original.keeps);
  await openSettings();
  assert.equal(await cadence.inputValue(), 'custom');
  await settings.screenshot({ path: join(output, 'daily-after-cadence-undo.png') });
  console.log(engine + ': Undo from When I ask restored the custom Daily schedule and both deadlines.');
  await saveCadence(learns, 'Paused', 'paused');
  const paused = await wiki(learns);
  assert.ok(paused.paused_ms);
  assert.deepEqual(paused.schedule, schedule);
  await cadence.selectOption({ label: 'When I ask' });
  await save();
  assert.equal((await wiki(learns)).schedule, null);
  await undoSettings();
  assert.equal(commands.at(-1).args.restore_cadence_from, commands.at(-2).operation_id);
  const restored = await wiki(learns);
  assert.equal(restored.cadence, 'paused');
  assert.deepEqual(restored.schedule, schedule);
  assert.equal(restored.paused_ms, paused.paused_ms);
  assert.equal(restored.next_due_ms, null);
  assert.equal(restored.ready_by_ms, null);
  const startAgain = page.getByRole('button', { name: 'Start again', exact: true });
  await startAgain.waitFor();
  await page.screenshot({ path: join(output, 'paused-after-undo.png') });
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().args.resume_cadence === true),
    startAgain.click(),
  ]);
  await checkPlan(original.keeps);
  await openSettings();
  assert.equal(await cadence.inputValue(), 'custom');
  await settings.screenshot({ path: join(output, 'daily-after-resume.png') });
  console.log(engine + ': Undo restored the paused plan and pause date. Start again restored Daily and both deadlines.');
  assert.deepEqual(pageErrors, []);
  console.log(engine + ': Records cadence display, quiet Save, all schedule changes, and Learns Unscheduled passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  assert.equal(ended.code, 0, errors());
}
