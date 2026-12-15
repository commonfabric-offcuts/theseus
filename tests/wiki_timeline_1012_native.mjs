import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-timeline-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const report = { engine, pageErrors: [], wikiReads: [], modules: [] };
try {
  const { origin, actor } = await control({ method: 'ready' });
  const day = Date.parse(new Date().toISOString().slice(0, 10));
  const { page: wikiPage, wiki, keeper } = await control({ method: 'wiki_timeline_setup', day });
  const wikiInfo = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  const keeperName = wikiInfo.wiki.keeper.name;
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: engine === 'webkit', colorScheme: 'dark', timezoneId: 'UTC' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') {
      const name = request.postDataJSON().name;
      if (name.startsWith('knowledge')) report.wikiReads.push(name);
    }
    if (path.includes('wiki-timeline-view') || path.includes('wiki-section-view')) report.modules.push(path);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(report.modules, []);
  assert.deepEqual(report.wikiReads, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Harbor Plan', exact: true }).click();
  assert.deepEqual(report.modules, []);
  const frame = page.locator('.wiki-page-frame');
  await frame.getByRole('button', { name: 'Pier renovation New' }).click();
  const timeline = frame.locator('.wiki-timeline');
  const rows = timeline.locator('li');
  const facts = timeline.locator('.wiki-timeline-fact');
  await timeline.getByRole('button', { name: 'Site survey' }).waitFor();
  assert.equal(await rows.count(), 20);
  assert.deepEqual((await facts.allTextContents()).slice(0, 4),
    ['Site survey', 'Collect keys', 'Prepare the pier', 'Open the pier']);
  for (const [name, kind] of [['Site survey', 'done'], ['Collect keys', 'task'],
    ['Prepare the pier', 'next'], ['Open the pier', 'later']]) {
    const row = rows.filter({ has: page.getByRole('button', { name, exact: true }) });
    assert.equal(await row.getAttribute('data-timeline-status'), kind);
  }
  assert.equal(await timeline.getByRole('link', { name: 'Survey plans' }).getAttribute('href'), 'https://example.com/survey');
  assert.equal(await timeline.getByText('Undated item').count(), 0);
  assert.equal(report.modules.length, 2);

  const localPage = await browser.newPage({ timezoneId: 'America/Los_Angeles', colorScheme: 'light' });
  try {
    // At 6 or 7 PM in Los Angeles, it is already the next UTC day.
    await localPage.clock.setFixedTime(new Date(day + 3 * 86_400_000 + 2 * 3_600_000));
    await localPage.goto(origin + '/?topic=t1');
    await localPage.locator('body[data-ready=true]').waitFor();
    await localPage.getByRole('tab', { name: /^Knowledge/ }).click();
    await localPage.getByRole('button', { name: 'Harbor Plan', exact: true }).click();
    await localPage.getByRole('button', { name: /^Pier renovation/ }).click();
    const marker = localPage.locator('.wiki-timeline li').filter({
      has: localPage.getByRole('button', { name: 'Prepare the pier', exact: true }),
    });
    await marker.waitFor();
    assert.equal(await marker.getAttribute('data-timeline-status'), 'next');
    report.losAngelesEveningKeepsToday = true;
    await localPage.evaluate(() => document.documentElement.removeAttribute('data-look'));
    await localPage.getByRole('button', { name: 'View settings', exact: true }).click();
    await localPage.getByRole('button', { name: 'Edit view…', exact: true }).click();
    assert.equal(await localPage.getByRole('combobox', { name: 'Order', exact: true })
      .evaluate(select => getComputedStyle(select).colorScheme), 'light dark');
  } finally {
    await localPage.close();
  }
  const more = frame.getByRole('button', { name: 'More rows', exact: true });
  const newFact = timeline.getByRole('button', { name: 'Permit signed' });
  const releasePage = Promise.withResolvers();
  let holdFirstPageTurn = true;
  const pagingRead = request => {
    if (!request.url().endsWith('/api/view')) return false;
    const body = request.postDataJSON();
    return body.name === 'knowledge_page_view' && Boolean(body.args.cursor);
  };
  const holdPaging = async route => {
    if (!holdFirstPageTurn || !pagingRead(route.request())) return route.fallback();
    holdFirstPageTurn = false;
    await releasePage.promise;
    await route.continue().catch(() => {});
  };
  const card = frame.locator('.wiki-fact-card-host .knowledge-card');
  await page.route('**/api/view', holdPaging);
  try {
    await Promise.all([page.waitForRequest(pagingRead), more.click()]);
    const survey = timeline.getByRole('button', { name: 'Site survey', exact: true });
    await survey.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await survey.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    try {
      const refresh = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/view')) return false;
        const { name, args } = response.request().postDataJSON();
        return name === 'knowledge_page_view' && args.section === 'Milestones' && !args.cursor;
      });
      await control({ method: 'wiki_timeline_add', page: wikiPage, day });
      await (await refresh).finished();
      assert.equal(await newFact.count(), 0, 'the Timeline waits for the held press before painting');
    } finally {
      await page.mouse.up();
    }
    await newFact.waitFor();
    await card.getByText('Site survey', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Close' }).click();
    report.heldFactOpenedAcrossRefresh = true;
    await frame.getByText('Loading facts…', { exact: true }).waitFor({ state: 'hidden' });
    await frame.getByText('Loading more rows…', { exact: true }).waitFor({ state: 'hidden' });
    assert.deepEqual((await facts.allTextContents()).slice(0, 5),
      ['Site survey', 'Permit signed', 'Collect keys', 'Prepare the pier', 'Open the pier']);
    await more.click();
    await timeline.getByRole('button', { name: 'Follow-up 19' }).waitFor();
    assert.equal(await rows.count(), 25);
    report.cancelledPagingRecovered = true;
  } finally {
    releasePage.resolve();
    await page.unroute('**/api/view', holdPaging);
  }
  await newFact.click();
  await card.getByRole('button', { name: 'Close' }).click();
  const renamePage = async (step, name) => {
    const result = await control({ method: 'wiki_timeline_rename', page: wikiPage, step, name });
    assert.equal(result.status, 'committed');
  };
  await renamePage('milestones', 'Pier redevelopment');
  await frame.getByRole('heading', { name: 'Pier redevelopment' }).waitFor();
  await newFact.waitFor();

  const notes = frame.getByRole('tab', { name: 'Notes', exact: true });
  await notes.click();
  await timeline.getByRole('button', { name: 'Notebook milestone 00' }).waitFor();
  const notesEditor = frame.locator('.wiki-notes-editor');
  await notesEditor.waitFor();
  const releaseNotes = Promise.withResolvers();
  let firstNotesRefresh = true;
  const holdNotes = async route => {
    if (!firstNotesRefresh || route.request().postDataJSON().name !== 'knowledge_page_note_facts') return route.fallback();
    firstNotesRefresh = false;
    await releaseNotes.promise;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/view', holdNotes);
  try {
    await Promise.all([
      page.waitForRequest(request => request.url().endsWith('/api/view') &&
        request.postDataJSON().name === 'knowledge_page_note_facts'),
      renamePage('notes', 'Pier notes and milestones'),
    ]);
    await frame.getByRole('heading', { name: 'Pier notes and milestones' }).waitFor();
    await Promise.all([page.waitForRequest(pagingRead), more.click()]);
    await timeline.getByRole('button', { name: 'Notebook milestone 20' }).waitFor();
    await notesEditor.waitFor();
    assert.equal(await rows.count(), 21);
    report.notesPagingSurvivedRename = true;
  } finally {
    releaseNotes.resolve();
    await page.unroute('**/api/view', holdNotes);
  }

  const milestones = frame.getByRole('tab', { name: 'Milestones', exact: true });
  await milestones.click();
  await newFact.waitFor();
  await frame.getByRole('button', { name: 'Fields', exact: true }).click();
  const fieldRows = frame.locator('.wiki-field-row');
  await fieldRows.filter({ hasText: 'Permit signed' }).waitFor();
  assert.equal(await timeline.count(), 0, 'Fields shows the facts instead of the configured Timeline');
  await frame.getByRole('button', { name: 'More facts', exact: true }).click();
  await fieldRows.filter({ hasText: 'Site survey' }).waitFor();
  await frame.getByRole('button', { name: 'Read', exact: true }).click();
  await newFact.waitFor();
  await notes.click();
  const today = rows.filter({ has: page.getByRole('button', { name: 'Notebook milestone 00', exact: true }) });
  const tomorrow = rows.filter({ has: page.getByRole('button', { name: 'Notebook milestone 01', exact: true }) });
  await today.waitFor();
  assert.equal(await today.getAttribute('data-timeline-status'), 'next');
  await page.clock.setFixedTime(new Date(day + 86_400_000));
  await renamePage('utc-rollover', 'Pier redevelopment');
  await frame.getByRole('heading', { name: 'Pier redevelopment' }).waitFor();
  await today.and(timeline.locator('li[data-timeline-status=done]')).waitFor();
  assert.equal(await tomorrow.getAttribute('data-timeline-status'), 'next');
  await page.clock.setFixedTime(new Date());
  await milestones.click();
  await newFact.waitFor();
  report.statusRecomputedAtMidnight = true;

  const gear = frame.getByRole('button', { name: 'View settings', exact: true });
  await gear.focus();
  await gear.press('Space');
  await frame.getByText('Earliest first', { exact: true }).waitFor();
  const editView = frame.getByRole('button', { name: 'Edit view…', exact: true });
  const viewForm = frame.locator('.wiki-view-edit');
  await editView.click();
  const order = frame.getByRole('combobox', { name: 'Order', exact: true });
  assert.equal(await order.evaluate(select => getComputedStyle(select).borderTopWidth), '1px');
  await page.screenshot({ path: join(output, 'timeline-edit-desktop.png') });
  await order.selectOption('reverse_date');
  await frame.getByRole('button', { name: 'Save view' }).click();
  await timeline.getByRole('button', { name: 'Follow-up 19' }).waitFor();
  assert.equal(await facts.first().textContent(), 'Follow-up 19');
  await gear.press('Escape');
  await page.screenshot({ path: join(output, 'timeline-desktop.png') });

  const press = button => engine === 'webkit' ? button.tap() : button.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await gear.scrollIntoViewIfNeeded();
  assert.equal(await gear.evaluate(node => getComputedStyle(node).opacity), '1');
  await gear.click();
  await frame.getByText('Latest first', { exact: true }).waitFor();
  const bounds = await frame.locator('.wiki-view-popover').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390, JSON.stringify(bounds));
  await page.screenshot({ path: join(output, 'timeline-phone.png') });

  await page.evaluate(() => { document.documentElement.dataset.look = 'paper'; });
  await press(editView);
  const phoneFields = await viewForm.locator('input, select').evaluateAll(fields => fields.map(field => {
    const style = getComputedStyle(field);
    return {
      name: field.name,
      height: field.getBoundingClientRect().height,
      fontSize: style.fontSize,
      colorScheme: style.colorScheme,
    };
  }));
  assert.deepEqual(phoneFields.map(field => field.name), ['order', 'field', 'from', 'through']);
  for (const { name, height, fontSize, colorScheme } of phoneFields) {
    assert.ok(height >= 44, `${name} touch target is ${height}px tall`);
    assert.equal(fontSize, '16px', name);
    assert.equal(colorScheme, 'light', name);
  }
  await page.screenshot({ path: join(output, 'timeline-edit-phone.png') });
  await press(viewForm.getByRole('button', { name: 'Cancel', exact: true }));
  const ask = frame.getByRole('button', { name: 'Ask ' + keeperName + ' to change it…', exact: true });
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body');
  const subject = sheet.getByRole('button', { name: 'Remove subject: Pier redevelopment' });
  await press(ask);
  await subject.waitFor();
  assert.equal(await field.inputValue(), 'Change the Milestones view: ');
  const draft = 'Change the Milestones view: move the permit dates to the top.';
  await field.fill(draft);
  await page.screenshot({ path: join(output, 'timeline-keeper-message.png') });
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await press(gear);
  await press(ask);
  await subject.waitFor();
  assert.equal(await field.inputValue(), draft, 'Opening the same Wiki subject keeps the edited draft');
  const [sent] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'message.send'),
    press(sheet.locator('#inline-send')),
  ]);
  const receipt = await sent.json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  await sheet.waitFor({ state: 'hidden' });
  const feed = await control({ method: 'agent_view', actor, name: 'topic_messages',
    args: { topic_id: 't1', message_ids: [receipt.result.message_id] } });
  const request = feed.items.find(item => item.id === receipt.result.message_id);
  assert.equal(request.body, draft);
  assert.deepEqual(request.addressees, [keeper]);
  assert.equal(request.intent, 'tell');
  assert.deepEqual(request.subjects.map(({ kind, ref }) => ({ kind, ref })),
    [{ kind: 'page', ref: wikiPage }, { kind: 'wiki', ref: wiki }]);
  report.checkedComposer = { keeper, page: wikiPage, preservedDraft: true };

  const showTimeline = async () => {
    if (await gear.isVisible()) return;
    const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
    if ((await knowledge.getAttribute('aria-selected')) !== 'true') await press(knowledge);
    if (!await frame.isVisible()) await press(page.getByRole('button', { name: 'Harbor Plan', exact: true }));
    if (!await gear.isVisible()) await press(frame.getByRole('button', { name: /^Pier redevelopment/ }));
    await gear.waitFor();
  };
  await showTimeline();
  await press(page.locator('#new-message'));
  await field.waitFor();
  const unrelatedDraft = 'Leave this ordinary topic draft as written.';
  await field.fill(unrelatedDraft);
  await press(sheet.locator('#new-message-close'));
  await sheet.waitFor({ state: 'hidden' });
  await showTimeline();
  await press(gear);
  await press(ask);
  await sheet.waitFor();
  assert.equal(await field.inputValue(), unrelatedDraft);
  assert.equal(await sheet.locator('#inline-wiki-subject').isVisible(), false);
  assert(!(await sheet.locator('#inline-who-chip').innerText()).includes(keeper));
  await field.fill('');
  await press(sheet.locator('#new-message-close'));
  await sheet.waitFor({ state: 'hidden' });
  report.checkedComposer.preservedUnrelatedDraft = true;
  await showTimeline();

  await press(frame.getByRole('button', { name: /^Shared quay(?: New)?$/ }));
  await timeline.getByRole('button', { name: 'Survey the quay', exact: true }).waitFor();
  await press(gear);
  await frame.locator('.wiki-view-popover').getByText('Tell is unavailable for pages from another topic.', { exact: true }).waitFor();
  assert.equal(await ask.isDisabled(), true);
  assert.equal(await frame.getByRole('button', { name: /about Shared quay…$/ }).isDisabled(), true);
  report.checkedComposer.sharedPageDisabled = true;
  await press(frame.getByRole('button', { name: /^Pier redevelopment(?: New)?$/ }));
  await gear.waitFor();

  const longKeeper = 'Alexandria' + 'Reference'.repeat(8);
  assert.equal((await control({ method: 'wiki_timeline_keeper_name', keeper, name: longKeeper })).name, longKeeper);
  await renamePage('keeper-layout', 'Pier and harbor milestones');
  await frame.getByRole('heading', { name: 'Pier and harbor milestones' }).waitFor();
  await press(gear);
  const longAsk = frame.getByRole('button', { name: 'Ask ' + longKeeper + ' to change it…', exact: true });
  await longAsk.waitFor();
  const longBox = await longAsk.boundingBox();
  const popoverBox = await frame.locator('.wiki-view-popover').boundingBox();
  assert.ok(longBox.x >= popoverBox.x && longBox.x + longBox.width <= popoverBox.x + popoverBox.width + 1);
  report.checkedComposer.longKeeperFitsPhone = true;

  await control({ method: 'wiki_timeline_remove_keeper', wiki });
  await frame.getByText('No one keeps this wiki yet', { exact: true }).waitFor();
  const noKeeperAsk = frame.getByRole('button', { name: 'Ask the keeper to change it…', exact: true });
  if (!await noKeeperAsk.isVisible()) await press(gear);
  assert.equal(await noKeeperAsk.isDisabled(), true);
  report.checkedComposer.noKeeperDisabled = true;

  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  assert.equal(status.code, 0, errors());
}
