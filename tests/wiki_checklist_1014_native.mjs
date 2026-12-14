import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-checklist-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, reads: [], modules: [], writes: [], pageErrors: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const data = await control({ method: 'wiki_checklist_setup' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const wiki = await view('knowledge_wiki_contents', { wiki_id: data.wiki });
  const agent = wiki.wiki.keeper.name;
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'UTC' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.includes('wiki-checklist-view')) report.modules.push(path);
    if (path === '/api/view' && request.postDataJSON().name.startsWith('knowledge')) report.reads.push(request.postDataJSON());
    if (path === '/api/command' && request.postDataJSON().kind.startsWith('knowledge.')) report.writes.push(request.postDataJSON());
  });
  const command = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === 'knowledge.' + kind);
  const accepted = async response => {
    const receipt = await (await response).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt;
  };

  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(report.modules, []);
  assert.deepEqual(report.reads, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Project log', exact: true }).click();
  await page.getByRole('button', { name: /^Harbor project/ }).click();
  const frame = page.locator('.wiki-page-frame');
  assert.deepEqual(report.modules, []);
  const tasks = frame.getByRole('tab', { name: 'Tasks', exact: true });
  const notes = frame.getByRole('tab', { name: 'Notes', exact: true });
  await tasks.press('Enter');
  const open = frame.getByRole('heading', { name: 'Tasks · 2 open' });
  await open.waitFor();
  await frame.getByRole('button', { name: 'View settings' }).waitFor();
  const checklist = frame.locator('.wiki-checklist');
  const permit = checklist.getByRole('checkbox', { name: 'Confirm the permit' });
  const permitRow = checklist.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: 'Confirm the permit' }) });
  assert.equal(await permit.isChecked(), false);
  assert.equal(await permitRow.locator('.wiki-task-owner').textContent(), agent);
  assert.equal(await permitRow.locator('time').getAttribute('datetime'), '2026-12-20');
  await permitRow.getByRole('button', { name: 'from this message ↗' }).waitFor();
  assert.equal(report.reads.some(read => read.name === 'knowledge_task_history'), false);

  const [ticking] = await Promise.all([command('task_done_set'), permit.press('Space')]);
  await accepted(ticking);
  await permitRow.getByText('done today', { exact: true }).waitFor();
  await frame.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
  assert.equal(await checklist.getByRole('listitem').last().getByRole('checkbox').getAttribute('aria-label'), 'Confirm the permit');
  const [restoring] = await Promise.all([command('task_done_set'), permit.press('Space')]);
  const restored = (await accepted(restoring)).result;
  await open.waitFor();

  const agentDone = await control({ method: 'wiki_checklist_agent_done', fact: data.task, revision: restored.fact_revision });
  assert.equal(agentDone.status, 'committed');
  await frame.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
  await permitRow.getByRole('button', { name: 'Confirm the permit', exact: true }).press('Enter');
  const card = frame.locator('.wiki-fact-card-host .knowledge-card');
  await card.getByRole('button', { name: 'Show history', exact: true }).press('Enter');
  await card.getByText(new RegExp('^Checked by ' + agent)).waitFor();
  assert.equal(await card.locator('.knowledge-task-history li').count(), 3);
  await card.getByRole('button', { name: 'Close', exact: true }).press('Enter');

  await frame.getByRole('button', { name: '＋ Add task', exact: true }).press('Enter');
  const field = frame.getByRole('textbox', { name: 'New task', exact: true });
  await field.fill('Send the application');
  const [posting] = await Promise.all([command('task_add'), field.press('Enter')]);
  const added = (await accepted(posting)).result;
  await checklist.getByRole('checkbox', { name: 'Send the application', exact: true }).waitFor();
  assert.equal(await field.inputValue(), '');
  assert.equal(report.writes.filter(write => write.kind === 'knowledge.task_add').length, 1);

  await notes.press('Enter');
  const offer = frame.getByRole('button', { name: '1 task found · Add to Tasks', exact: true });
  await offer.waitFor();
  await frame.getByRole('button', { name: '✦ Offer records (1)', exact: true }).waitFor();
  const [recording] = await Promise.all([command('record_proposed'), offer.press('Enter')]);
  const recorded = await accepted(recording);
  assert.deepEqual(recorded.result.facts.map(fact => fact.fact_id), [data.offer]);
  const taskFacts = await view('knowledge_page_view', { page_id: data.page, section: 'Tasks' });
  assert.equal(taskFacts.items.find(fact => fact.fact_id === data.offer).sources[0].ref, data.note);
  const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Added 1 task from Harbor project' })
    .getByRole('button', { name: 'Undo', exact: true });
  const [undoing] = await Promise.all([command('record_undo'), undo.press('Enter')]);
  await accepted(undoing);
  await offer.waitFor();
  const proposals = await view('knowledge_proposed', { wiki_id: data.wiki, notes_page_id: data.page });
  assert.equal(proposals.task_count, 1);
  assert.deepEqual(new Set(proposals.groups.flatMap(group => group.facts.map(fact => fact.fact_id))), new Set([data.other, data.offer]));
  await tasks.press('Enter');
  await checklist.getByRole('checkbox', { name: 'Send the application', exact: true }).waitFor();
  assert.ok(added.fact_id);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(output, 'checklist-phone.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  const changedView = await control({ method: 'wiki_checklist_timeline', page: data.page });
  assert.equal(changedView.status, 'committed');
  const timeline = frame.locator('.wiki-timeline');
  await timeline.getByRole('button', { name: 'Confirm the permit', exact: true }).waitFor();
  assert.equal(await timeline.locator('time').first().getAttribute('datetime'), '2026-12-20');
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error.stack || String(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
