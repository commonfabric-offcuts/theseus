import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { name, project_name: projectName, owner, health, page: pageId } = await control({ method: 'wiki_frame_setup' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(10000);
  const reads = [], resources = [], pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (/wiki-page-frame|topic-knowledge\.mjs/.test(path)) resources.push(path);
  });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const wikiModule = '**/wiki-page-frame.mjs';
  await page.route(wikiModule, async route => {
    await held;
    await route.continue();
  });
  const panel = page.locator('#topic-knowledge');
  const feed = page.getByRole('tab', { name: /^Feed/ });
  const agents = page.getByRole('tab', { name: /^Agents/ });
  const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const wiki = panel.getByRole('button', { name: 'Harbor Field Guide Learns' });
  const frame = panel.locator('.wiki-page-frame');
  const rail = frame.getByRole('complementary', { name: 'Wiki Contents' });
  const things = page.locator('#things');
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await things.waitFor();
  const initialRail = await page.locator('#rail').boundingBox();
  assert.ok(initialRail);
  assert.deepEqual(reads.filter(read => read.startsWith('knowledge') || read === 'search'), []);
  assert.deepEqual(resources, []);
  await knowledge.click();
  await wiki.waitFor().catch(async error => {
    console.error({ content: await panel.innerText(), reads, resources, pageErrors });
    throw error;
  });
  assert.deepEqual(resources.map(path => path.split('/').at(-1)), ['topic-knowledge.mjs']);
  assert.equal(reads.filter(read => read === 'knowledge_wikis').length, 1);
  assert.equal(reads.filter(read => read === 'knowledge_wiki_contents').length, 0);
  const pending = page.waitForRequest(wikiModule);
  await wiki.dblclick();
  const request = await pending;
  await feed.click();
  release();
  await page.evaluate(url => import(url).then(() => {}), request.url());
  assert.equal(await frame.count(), 0);
  assert.equal(reads.filter(read => read === 'knowledge_wiki_contents').length, 0);
  await things.waitFor();
  await knowledge.click();
  await wiki.click();
  await rail.getByRole('button', { name: projectName + ' New ✓ done' }).waitFor();
  const frameRequests = resources.filter(path => path.endsWith('/wiki-page-frame.mjs'));
  const modulePath = frameRequests[0];
  assert.ok(modulePath);
  if (engine === 'webkit') {
    // WebKit can fetch the same module again after the first Wiki navigation is abandoned.
    assert.ok(frameRequests.length <= 2 && frameRequests.every(path => path === modulePath), JSON.stringify(frameRequests));
  } else {
    assert.equal(frameRequests.length, 1);
  }
  assert.equal(reads.filter(read => read === 'knowledge_wiki_contents').length, 1);
  assert.equal(await frame.count(), 1);
  assert.ok(resources.includes(modulePath.replace(/\.mjs$/, '.css')));
  assert.equal(await frame.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(23, 29, 32)');
  assert.equal(await things.isVisible(), false);
  const wikiRail = await page.locator('#rail').boundingBox();
  assert.equal(wikiRail.width, initialRail.width, 'Wiki preserves the current left rail width');
  assert.equal(await page.locator('main#main').evaluate(node => Math.round(node.getBoundingClientRect().right)),
    1280, 'Wiki reclaims the hidden Things column');
  assert.deepEqual(await rail.locator('h3').allTextContents(), ['people', 'pets', 'places', 'projects', 'plant', 'constructor']);
  assert.equal(await rail.locator('.wiki-contents-count').textContent(), '6');
  assert.equal(await rail.getByRole('button', { name: /Proposed/ }).isVisible(), false);
  assert.equal(await rail.locator('.wiki-avatar').first().evaluate(node => node.getBoundingClientRect().width), 16);

  const overview = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { header: box('.topic-header-bar'), page: box('.wiki-page'), rail: box('.wiki-contents') };
  });
  assert.ok(overview.header.left <= overview.page.left + 5 && overview.header.right >= overview.rail.right - 5, JSON.stringify(overview));
  await rail.getByRole('button', { name: 'West Pier New' }).click();
  await frame.getByRole('heading', { name: 'West Pier' }).waitFor();
  const shortHeader = await frame.locator('.wiki-page-header').evaluate(header => {
    const title = header.querySelector('h2').getBoundingClientRect();
    const controls = header.querySelector('.wiki-page-actions').getBoundingClientRect();
    const subtitle = header.querySelector('.wiki-page-subtitle');
    return { title: title.toJSON(), controls: controls.toJSON(),
      subtitleClipped: subtitle.scrollWidth > subtitle.clientWidth };
  });
  assert.ok(shortHeader.controls.top < shortHeader.title.bottom &&
    shortHeader.controls.left >= shortHeader.title.right - 1 && shortHeader.subtitleClipped, JSON.stringify(shortHeader));
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: join(output, 'wiki-desktop-black.png') });
  await rail.getByRole('button', { name: name + ' New', exact: true }).click();
  const title = frame.getByRole('heading', { name, exact: true });
  await title.waitFor();
  const layout = await frame.locator('.wiki-page-header').evaluate(header => {
    const box = selector => header.querySelector(selector).getBoundingClientRect().toJSON();
    return { title: box('h2'), actions: box('.wiki-page-actions'), titleWidth: header.querySelector('h2').scrollWidth,
      available: header.getBoundingClientRect().right, long: header.hasAttribute('data-long-title') };
  });
  assert.equal(layout.long, true);
  assert.ok(layout.title.height > 90 && layout.title.bottom < layout.actions.top &&
    layout.actions.right <= layout.available + 1 && layout.titleWidth <= Math.ceil(layout.title.width), JSON.stringify(layout));
  assert.equal(await frame.getByRole('button', { name: /Tell keeper/ }).isDisabled(), true);
  const tabs = frame.getByRole('tablist', { name: 'Page sections' });
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['Health', 'About', 'Notes']);
  await frame.getByRole('button', { name: 'Harbor health facts' }).waitFor();
  await frame.getByRole('button', { name: 'Fields', exact: true }).click();
  await frame.getByRole('button', { name: 'Dr. Marlowe' }).waitFor();
  const modes = await frame.getByRole('group', { name: 'Page view' }).evaluate(group => {
    const [read, fields] = group.querySelectorAll('button');
    return { gap: fields.getBoundingClientRect().left - read.getBoundingClientRect().right,
      height: fields.getBoundingClientRect().height, on: getComputedStyle(fields).backgroundColor,
      off: getComputedStyle(read).backgroundColor };
  });
  assert.equal(modes.gap, 0);
  assert.equal(modes.height, 28);
  assert.notEqual(modes.on, modes.off);
  await tabs.getByRole('tab', { name: 'Health' }).press('ArrowRight');
  assert.equal(await tabs.getByRole('tab', { name: 'About' }).evaluate(tab => tab.matches(':focus-visible')), true);
  await frame.getByRole('button', { name: 'Survey lead' }).waitFor();
  assert.equal(await frame.getByRole('button', { name: 'Dr. Marlowe' }).count(), 0);
  const notesTab = tabs.getByRole('tab', { name: 'Notes' });
  await notesTab.click();
  await frame.getByRole('button', { name: 'December' }).waitFor();
  const selectedStyle = await notesTab.evaluate(tab => {
    const style = getComputedStyle(tab);
    return { line: style.borderBottomWidth, color: style.borderBottomColor, ring: style.outlineStyle };
  });
  assert.deepEqual(selectedStyle, { line: '2px', color: 'rgb(108, 195, 176)', ring: 'none' });
  assert.ok((await frame.getByRole('button', { name: /Tell keeper/ }).boundingBox()).height < 50);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: join(output, 'wiki-long-title-black.png'), fullPage: true });

  await rail.getByRole('button', { name: 'Search this wiki', exact: true }).click();
  await rail.getByRole('searchbox', { name: 'Search this wiki', exact: true }).fill('West Pier');
  await rail.getByRole('button', { name: 'West Pier', exact: true }).waitFor();
  assert.equal(await rail.getByRole('button', { name: /Harbor grass/ }).count(), 0);
  await agents.click();
  await things.waitFor();
  assert.equal(await frame.count(), 0);
  await knowledge.click();
  await wiki.click();
  await rail.waitFor();
  await feed.click();
  await things.waitFor();
  assert.equal(await frame.count(), 0);
  assert.deepEqual(pageErrors, []);
  const notebookId = 'wiki-frame-side-notebook';
  const made = await control({ method: 'agent_page', operation_id: notebookId, item_id: notebookId,
    topic_id: 't1', title: 'Side notebook', body: 'Notes beside the harbor Wiki.' });
  assert.equal(made.status, 'committed');
  const beside = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await beside.goto(origin + '/?topic=t1&page=' + notebookId);
  const notebook = beside.locator('#notebook-sheet-dialog[open]');
  const dock = notebook.getByRole('button', { name: 'Side by side', exact: true });
  await notebook.waitFor();
  if (await dock.getAttribute('aria-pressed') !== 'true') await dock.click();
  await beside.locator('body.notebook-docked').waitFor();
  await beside.getByRole('tab', { name: /^Knowledge/ }).click();
  await beside.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
  const dockedContents = beside.getByRole('complementary', { name: 'Wiki Contents' });
  await dockedContents.waitFor();
  await dockedContents.getByRole('button', { name: projectName + ' New ✓ done', exact: true }).click();
  await beside.getByRole('heading', { name: projectName, exact: true }).waitFor();
  const measureContents = () => dockedContents.evaluate(contents => {
    const frame = contents.closest('.wiki-page-frame');
    const body = frame.querySelector('.wiki-page');
    const title = body.querySelector('.wiki-page-title');
    return {
      contents: contents.getBoundingClientRect().width,
      body: body.getBoundingClientRect().width,
      titleFits: title.scrollWidth <= title.clientWidth + 1,
      overlap: frame.getBoundingClientRect().right -
        document.getElementById('notebook-sheet-dialog').getBoundingClientRect().left,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    };
  });
  const narrowDocked = await measureContents();
  assert.ok(narrowDocked.overlap <= 1, JSON.stringify(narrowDocked));
  assert.ok(narrowDocked.contents >= narrowDocked.rem * 13 - 1 &&
    narrowDocked.contents <= narrowDocked.rem * 14 &&
    narrowDocked.titleFits, JSON.stringify(narrowDocked));
  await beside.screenshot({ path: join(output, 'wiki-docked-1280.png') });
  await beside.setViewportSize({ width: 1440, height: 900 });
  const wideDocked = await measureContents();
  assert.ok(Math.abs(wideDocked.contents - wideDocked.rem * 18) <= 1 &&
    wideDocked.body >= narrowDocked.body - 1 && wideDocked.overlap <= 1 &&
    wideDocked.titleFits, JSON.stringify(wideDocked));
  await beside.screenshot({ path: join(output, 'wiki-docked-1440.png') });
  await beside.setViewportSize({ width: 1280, height: 900 });
  await dock.click();
  await beside.locator('body:not(.notebook-docked)').waitFor();
  await beside.keyboard.press('Escape');
  await notebook.waitFor({ state: 'hidden' });
  const undocked = await measureContents();
  assert.ok(Math.abs(undocked.contents - undocked.rem * 18) <= 1 &&
    undocked.body > narrowDocked.body && undocked.titleFits, JSON.stringify(undocked));
  await beside.screenshot({ path: join(output, 'wiki-undocked-1280.png') });
  await beside.close();
  const readerActor = 'fixture-new-person';
  await control({ method: 'people_directory_register_398' });
  const { origin: readerOrigin } = await control({ method: 'second_reader', actor_id: readerActor, workspace_id: 'w1' });
  let accessRevision = 0;
  const sourceAccess = present => control({
    method: 'outcome_change', sender: owner, workspace_id: 'wiki-frame-origin',
    member: readerActor, present, operation_id: 'wiki-frame-access-' + ++accessRevision,
  });
  assert.equal((await sourceAccess(true)).status, 'committed');
  const reader = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  reader.setDefaultTimeout(15000);
  await reader.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  await reader.goto(readerOrigin + '/?topic=t1');
  await reader.locator('body[data-ready=true]').waitFor();
  await reader.getByRole('tab', { name: /^Knowledge/ }).click();
  await reader.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
  const paper = reader.locator('.wiki-page-frame');
  await paper.getByRole('button', { name: name + ' New', exact: true }).click();
  assert.equal(await paper.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(247, 244, 238)');
  await paper.getByRole('button', { name: 'Fields', exact: true }).click();
  await paper.getByRole('button', { name: 'Dr. Marlowe' }).waitFor();
  assert.equal((await control({ method: 'wiki_frame_rename', page: pageId, name: 'Tidal survey lead' })).status, 'committed');
  await paper.getByRole('heading', { name: 'Tidal survey lead', exact: true }).waitFor();
  await reader.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await reader.screenshot({ path: join(output, 'wiki-desktop-paper.png') });
  await paper.getByRole('button', { name: 'Read', exact: true }).click();
  assert.equal((await control({ method: 'wiki_frame_correct', fact: health })).status, 'committed');
  await paper.getByRole('button', { name: 'Harbor health checked again' }).click();
  const card = paper.getByRole('complementary', { name: 'Fact card' });
  await card.getByRole('button', { name: 'Correct…', exact: true }).click();
  const dialog = reader.getByRole('dialog');
  await dialog.getByText('Correct fact', { exact: true }).waitFor();
  assert.equal((await sourceAccess(false)).status, 'committed');
  await paper.getByText('This page is no longer available.', { exact: true }).waitFor();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await paper.getByText('Tidal survey lead', { exact: true }).count(), 0);
  assert.equal(await paper.getByText('Harbor health facts', { exact: true }).count(), 0);
  await paper.getByRole('button', { name: 'West Pier New' }).click();
  await paper.getByRole('heading', { name: 'West Pier', exact: true }).waitFor();
  await reader.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  assert.equal((await sourceAccess(true)).status, 'committed');
  const sourceRow = paper.getByRole('button', { name: 'Tidal survey lead New', exact: true });
  await sourceRow.waitFor();
  let holdingSections, releaseSections;
  const holdSections = new Promise(resolve => { releaseSections = resolve; });
  const sectionsReady = new Promise(resolve => { holdingSections = resolve; });
  let heldSections = false;
  await reader.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (heldSections || request.name !== 'knowledge_wiki_sections' || request.args.page_id !== pageId) {
      return route.continue();
    }
    heldSections = true;
    const response = await route.fetch();
    assert.equal((await response.json()).page.id, pageId);
    holdingSections();
    await holdSections;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await sourceRow.click();
    await sectionsReady;
    assert.equal((await sourceAccess(false)).status, 'committed');
    await paper.getByText('This page is no longer available.', { exact: true }).waitFor();
  } finally {
    releaseSections();
  }
  await reader.unrouteAll({ behavior: 'wait' });
  assert.equal(await paper.getByText('Tidal survey lead', { exact: true }).count(), 0);
  assert.equal(await paper.getByText('Harbor health checked again', { exact: true }).count(), 0);

  await writeFile(join(output, 'browser.json'), JSON.stringify({
    reads, resources, overview, layout, narrowDocked, wideDocked, undocked,
  }, null, 2));
  console.log('Wiki frame: lazy navigation, 1280 header, grouped Contents, long title, fact sections and fields, scoped search, restored rails, live rename and fact edit, and access revocation passed.');
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.kill());
  await exit;
  if (errors()) process.stderr.write(errors());
}
