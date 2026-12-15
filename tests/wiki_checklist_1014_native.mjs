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
  await page.getByRole('link', { name: /^Harbor project/ }).click();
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
  const source = permitRow.getByRole('button', { name: 'from this message ↗' });
  await source.waitFor();
  assert.equal(await source.evaluate(link => getComputedStyle(link).textDecorationStyle), 'dotted');
  assert.equal(Math.round((await permit.boundingBox()).width), 16);
  assert.ok((await permitRow.boundingBox()).height <= 49, 'desktop rows fit on one line');
  await checklist.getByText('no owner', { exact: true }).waitFor();
  assert.equal(report.reads.some(read => read.name === 'knowledge_task_history'), false);

  await page.clock.install();
  const otherRow = checklist.getByRole('checkbox', { name: 'Find backup keys', exact: true });
  const otherBefore = await otherRow.boundingBox();
  const [ticking] = await Promise.all([command('task_done_set'), permit.press('Space')]);
  await accepted(ticking);
  await permitRow.getByText('done today', { exact: true }).waitFor();
  await page.clock.fastForward(1350);
  const aim = await page.evaluate(({ x, y, width, height }) => document.elementFromPoint(x + width / 2, y + height / 2)
    ?.getAttribute('aria-label'), otherBefore);
  assert.equal(aim, 'Find backup keys', 'the next task stays under the original press point while ticks are in progress');
  await frame.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
  assert.equal(await checklist.getByRole('listitem').last().getByRole('checkbox').getAttribute('aria-label'), 'Confirm the permit');
  const [restoring] = await Promise.all([command('task_done_set'), permit.press('Space')]);
  const restored = (await accepted(restoring)).result;
  await open.waitFor();

  const permitName = permitRow.getByRole('button', { name: 'Confirm the permit', exact: true });
  await permitName.focus();
  const previousName = await permitName.elementHandle();
  const agentDone = await control({ method: 'wiki_checklist_agent_done', fact: data.task, revision: restored.fact_revision });
  assert.equal(agentDone.status, 'committed');
  await frame.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
  assert.equal(await previousName.evaluate(node => node.isConnected), false, 'the remote update repaints the task name');
  assert.equal(await permitName.evaluate(node => node.ownerDocument.activeElement === node), true,
    'keyboard focus stays on the task name after a remote repaint');
  await previousName.dispose();
  await permitName.press('Enter');
  const card = frame.locator('.wiki-fact-card-host .knowledge-card');
  await card.getByRole('button', { name: 'Show history', exact: true }).press('Enter');
  await card.getByText(new RegExp('^Checked by ' + agent)).waitFor();
  assert.equal(await card.locator('.knowledge-task-history li').count(), 3);
  await card.getByRole('button', { name: 'Close', exact: true }).press('Enter');

  const { fact: spareTask } = await view('knowledge_fact', { fact_id: await otherRow.getAttribute('data-fact-id') });
  await otherRow.focus();
  const previousCheckbox = await otherRow.elementHandle();
  const spareDone = await control({ method: 'wiki_checklist_agent_done', fact: spareTask.fact_id,
    revision: spareTask.fact_revision });
  assert.equal(spareDone.status, 'committed');
  await frame.getByRole('heading', { name: 'Tasks · 0 open' }).waitFor();
  assert.equal(await previousCheckbox.evaluate(node => node.isConnected), false, 'the remote update repaints the checkbox');
  assert.equal(await otherRow.evaluate(node => node.ownerDocument.activeElement === node), true,
    'keyboard focus stays on the checkbox after a remote repaint');
  await previousCheckbox.dispose();

  await permitName.press('Enter');
  const closeCard = card.getByRole('button', { name: 'Close', exact: true });
  await closeCard.waitFor();
  const previousOpener = await permitName.elementHandle();
  const agentRestored = await control({ method: 'wiki_checklist_agent_done', fact: spareTask.fact_id,
    revision: spareDone.result.fact_revision, done: false });
  assert.equal(agentRestored.status, 'committed');
  await frame.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
  assert.equal(await previousOpener.evaluate(node => node.isConnected), false, 'the card opener was repainted');
  await previousOpener.dispose();
  await closeCard.press('Enter');
  assert.equal(await permitName.evaluate(node => node.ownerDocument.activeElement === node), true,
    'closing the card returns focus to the task name after a remote repaint');

  await frame.getByRole('button', { name: '＋ Add task', exact: true }).press('Enter');
  const field = frame.getByRole('textbox', { name: 'New task', exact: true });
  await field.fill('Send the application');
  const lost = Promise.withResolvers();
  const dropReply = async route => {
    const input = route.request().postDataJSON();
    if (input.kind !== 'knowledge.task_add') return route.continue();
    const receipt = await (await route.fetch()).json();
    assert.equal(receipt.status, 'committed');
    await route.abort();
    lost.resolve(input.operation_id);
  };
  await page.route('**/api/command', dropReply);
  await field.press('Enter');
  const retryAdd = frame.getByRole('button', { name: 'Retry adding', exact: true });
  await retryAdd.waitFor();
  const originalAdd = await lost.promise;
  await page.unroute('**/api/command', dropReply);
  assert.equal(await field.isEditable(), false, 'an unconfirmed Add keeps the sent words locked');
  assert.equal(await field.inputValue(), 'Send the application');
  const [posting] = await Promise.all([command('task_add'), retryAdd.press('Enter')]);
  const receipt = await accepted(posting);
  assert.equal(receipt.operation_id, originalAdd);
  const added = receipt.result;
  const application = checklist.getByRole('checkbox', { name: 'Send the application', exact: true });
  await application.waitFor();
  assert.equal(await application.count(), 1);
  assert.equal(await field.inputValue(), '');
  const addIds = report.writes.filter(write => write.kind === 'knowledge.task_add').map(write => write.operation_id);
  assert.ok(addIds.length >= 2);
  assert.deepEqual([...new Set(addIds)], [originalAdd]);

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
  const keys = checklist.getByRole('checkbox', { name: 'Find backup keys', exact: true });
  const sent = checklist.getByRole('checkbox', { name: 'Send the application', exact: true });
  const checkboxes = await view('knowledge_page_view', { page_id: data.page, section: 'Tasks' });
  const keysId = checkboxes.items.find(task => task.words === 'Find backup keys').fact_id;
  const taskRequest = (request, id, done) => {
    if (!request.url().endsWith('/api/command')) return false;
    const input = request.postDataJSON();
    return input.kind === 'knowledge.task_done_set' && input.target.fact_id === id && input.args.done === done;
  };
  const holdWrite = async (id, done) => {
    const reached = Promise.withResolvers(), release = Promise.withResolvers();
    const handler = async route => {
      if (taskRequest(route.request(), id, done)) {
        reached.resolve();
        await release.promise;
      }
      await route.continue().catch(() => {});
    };
    await page.route('**/api/command', handler);
    return { reached: reached.promise, release: release.resolve,
      stop: () => page.unroute('**/api/command', handler) };
  };
  // Leave the first tick on the wire so a reordering or shared save lock cannot hide the race.
  const firstTick = await holdWrite(keysId, true);
  try {
    await keys.click();
    assert.equal(await keys.isChecked(), true, 'the tick shows immediately');
    await firstTick.reached;
    const [second] = await Promise.all([
      page.waitForResponse(response => taskRequest(response.request(), added.fact_id, true)),
      sent.click(),
    ]);
    await accepted(second);
    assert.deepEqual([await keys.isChecked(), await sent.isChecked()], [true, true]);
  } finally {
    firstTick.release();
    await firstTick.stop();
  }
  await frame.getByRole('heading', { name: 'Tasks · 0 open' }).waitFor();

  const turningOff = await holdWrite(keysId, false);
  try {
    await keys.press('Space');
    assert.equal(await keys.isChecked(), false);
    await turningOff.reached;
    await keys.press('Space');
    assert.equal(await keys.isChecked(), true, 'a second press changes the intended state while the first saves');
    const reversed = page.waitForResponse(response => taskRequest(response.request(), keysId, true));
    turningOff.release();
    const receipt = await accepted(reversed);
    const outgoing = report.writes.filter(write => write.target.fact_id === keysId);
    assert.deepEqual(outgoing.map(write => write.args.done), [true, false, true]);
    assert.deepEqual(outgoing.slice(1).map(write => write.expected.fact_revision),
      [receipt.result.fact_revision - 2, receipt.result.fact_revision - 1]);
  } finally {
    turningOff.release();
    await turningOff.stop();
  }

  // Core may commit the first tick before its receipt is lost. Keep the next intent
  // even when that commit's refresh replaces every row.
  const lostTick = Promise.withResolvers(), dropTick = Promise.withResolvers();
  const oldCheckbox = await keys.elementHandle();
  let firstTickId;
  const loseTickReply = async route => {
    if (!taskRequest(route.request(), keysId, false) || firstTickId) return route.continue();
    firstTickId = route.request().postDataJSON().operation_id;
    const receipt = await (await route.fetch()).json();
    assert.equal(receipt.status, 'committed');
    lostTick.resolve();
    await dropTick.promise;
    await route.abort();
  };
  await page.route('**/api/command', loseTickReply);
  try {
    await keys.press('Space');
    await lostTick.promise;
    await keys.press('Space');
    assert.equal(await keys.isChecked(), true, 'the queued reversal is visible');
    dropTick.resolve();
    await page.waitForFunction(node => !node.isConnected, oldCheckbox);
    const replacement = checklist.getByRole('listitem').filter({
      has: page.getByRole('checkbox', { name: 'Find backup keys', exact: true }),
    });
    const retry = replacement.getByRole('button', { name: 'Retry task change', exact: true });
    const [retryResponse, reversalResponse] = await Promise.all([
      page.waitForResponse(response => taskRequest(response.request(), keysId, false)),
      page.waitForResponse(response => taskRequest(response.request(), keysId, true)),
      retry.press('Enter'),
    ]);
    const retried = await accepted(retryResponse), reversed = await accepted(reversalResponse);
    assert.equal(retried.operation_id, firstTickId);
    const reversal = reversalResponse.request().postDataJSON();
    assert.equal(reversal.expected.fact_revision, retried.result.fact_revision);
    assert.notEqual(reversed.operation_id, firstTickId);
    await frame.getByRole('heading', { name: 'Tasks · 0 open' }).waitFor();
    assert.equal(await keys.isChecked(), true);
  } finally {
    dropTick.resolve();
    await page.unroute('**/api/command', loseTickReply);
  }

  const leaving = await holdWrite(keysId, false);
  let paused = false;
  try {
    const initial = await keys.elementHandle();
    await keys.press('Space');
    await leaving.reached;
    await keys.press('Space');
    await notes.press('Enter');
    await page.waitForFunction(node => !node.isConnected, initial);
    await tasks.press('Enter');
    await keys.waitFor();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    paused = true;
    const reversed = page.waitForResponse(response => taskRequest(response.request(), keysId, true));
    leaving.release();
    const receipt = await accepted(reversed);
    assert.equal(receipt.result.fact_id, keysId);
    assert.equal(await keys.isChecked(), true);
    assert.equal(await checklist.getByRole('button', { name: 'Retry task change' }).count(), 0);
    const [checkedAgain] = await Promise.all([
      page.waitForResponse(response => taskRequest(response.request(), keysId, false)),
      keys.press('Space'),
    ]);
    assert.equal(checkedAgain.request().postDataJSON().expected.fact_revision, receipt.result.fact_revision);
    await accepted(checkedAgain);
    const [restoredAgain] = await Promise.all([
      page.waitForResponse(response => taskRequest(response.request(), keysId, true)),
      keys.press('Space'),
    ]);
    await accepted(restoredAgain);
  } finally {
    if (paused) await page.clock.resume();
    leaving.release();
    await leaving.stop();
  }

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'UTC' });
  try {
    phone.on('pageerror', error => report.pageErrors.push(error.message));
    await phone.goto(origin + '/?topic=t1');
    await phone.locator('body[data-ready=true]').waitFor();
    await phone.getByRole('tab', { name: /^Knowledge/ }).click();
    await phone.getByRole('button', { name: 'Project log', exact: true }).click();
    await phone.getByRole('link', { name: /^Harbor project/ }).click();
    await phone.getByRole('tab', { name: 'Tasks', exact: true }).press('Enter');
    const box = phone.getByRole('checkbox', { name: 'Find backup keys', exact: true });
    const hit = box.locator('..');
    await hit.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await hit.boundingBox();
    assert.ok(width >= 44 && height >= 44, 'the phone checkbox has a 44 px press target');
    assert.equal(Math.round((await box.boundingBox()).width), 20);
    await phone.touchscreen.tap(x + 4, y + height / 2);
    await phone.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
    assert.equal(await box.isChecked(), false);
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390);
    await phone.getByRole('tabpanel', { name: 'Tasks', exact: true }).screenshot({ path: join(output, 'checklist-phone.png') });
  } finally {
    await phone.close();
  }

  const { fact: oldTask } = await view('knowledge_fact', { fact_id: data.task });
  const correction = await control({ method: 'wiki_checklist_correct', fact: data.task,
    revision: oldTask.fact_revision, source: data.source });
  assert.equal(correction.status, 'committed');
  const correctedRow = checklist.getByRole('checkbox', { name: 'Confirm the final permit', exact: true });
  await correctedRow.waitFor();
  assert.equal(await correctedRow.isChecked(), true);
  await checklist.getByRole('button', { name: 'Confirm the final permit', exact: true }).press('Enter');
  await card.getByRole('button', { name: 'Show history', exact: true }).press('Enter');
  await card.getByText(new RegExp('^Checked by ' + agent)).waitFor();
  assert.equal(await card.locator('.knowledge-task-history li').count(), 3);
  await card.getByRole('button', { name: 'Close', exact: true }).press('Enter');

  const filteredView = await control({ method: 'wiki_checklist_open_only', page: data.page });
  assert.equal(filteredView.status, 'committed');
  await correctedRow.waitFor({ state: 'detached' });
  const checked = Promise.withResolvers(), discard = Promise.withResolvers();
  let filteredTickId;
  const loseFilteredTick = async route => {
    if (!taskRequest(route.request(), keysId, true) || filteredTickId) return route.continue();
    filteredTickId = route.request().postDataJSON().operation_id;
    await accepted(await route.fetch());
    checked.resolve();
    await discard.promise;
    await route.abort();
  };
  await page.route('**/api/command', loseFilteredTick);
  try {
    await keys.press('Space');
    await checked.promise;
    await keys.press('Space');
    discard.resolve();
    const filtered = await view('knowledge_page_view', { page_id: data.page, section: 'Tasks' });
    assert.ok(!filtered.items.some(task => task.fact_id === keysId));
    await frame.getByRole('heading', { name: 'Tasks · 0 open' }).waitFor();
    const retry = checklist.getByRole('button', { name: 'Retry task change' });
    const [retried, reversed] = await Promise.all([
      page.waitForResponse(response => taskRequest(response.request(), keysId, true)),
      page.waitForResponse(response => taskRequest(response.request(), keysId, false)),
      retry.press('Enter'),
    ]);
    assert.equal((await accepted(retried)).operation_id, filteredTickId);
    await accepted(reversed);
    await frame.getByRole('heading', { name: 'Tasks · 1 open' }).waitFor();
    assert.equal(await keys.isChecked(), false);
  } finally {
    discard.resolve();
    await page.unroute('**/api/command', loseFilteredTick);
  }

  const changedView = await control({ method: 'wiki_checklist_timeline', page: data.page, revision: 2 });
  assert.equal(changedView.status, 'committed');
  const timeline = frame.locator('.wiki-timeline');
  await timeline.getByRole('button', { name: 'Confirm the final permit', exact: true }).waitFor();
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
