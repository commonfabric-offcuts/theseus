import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const openingContested = process.env.OPENING_CONTESTED === '1';
  const seeded = await control({ method: 'wiki_research_home_setup', concept_details: true, opening_contested: openingContested });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const width = Number(process.env.W ?? 1280);
  const look = process.env.LOOK ?? 'black';
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 600,
    hasTouch: width < 600, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  await context.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  const page = await context.newPage();
  const reads = [], faults = [];
  page.on('pageerror', error => faults.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
  });
  const press = control => width < 600 ? control.tap() : control.click();
  const frame = page.locator('.wiki-page-frame');
  await page.goto(origin + '/?topic=' + seeded.find_out_topic);
  await page.locator('body[data-ready=true]').waitFor();
  assert.ok(!reads.some(name => name === 'knowledge_wiki_sections' || name === 'knowledge_page_sources'));
  const update = page.locator('.message-preview').filter({ hasText: 'Updated 2 pages' });
  const link = update.getByRole('link', { name: 'Tidal flow', exact: true });
  await link.waitFor();
  await page.screenshot({ path: join(output, 'find-out-update.png') });
  await press(link);
  const heading = frame.getByRole('heading', { name: 'Tidal flow', exact: true });
  await heading.waitFor();
  const tablist = frame.getByRole('tablist', { name: 'Page sections' });
  const tabs = tablist.getByRole('tab');
  const sectionTab = name => tablist.getByRole('tab', { name, exact: true });
  assert.deepEqual(await tabs.allTextContents(), ['What it is', 'Evidence', 'Sources', 'Notes']);
  const panel = frame.getByRole('tabpanel');
  const definition = panel.locator('.wiki-section-prose').getByText('Tidal flow is the movement of water with the tides.');
  await definition.waitFor();
  let intro = seeded.intro;
  for (const section of ['What it is', 'About']) {
    const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
      response.request().postDataJSON().name === 'knowledge_page' &&
      response.request().postDataJSON().args.section === section);
    void read.catch(() => {});
    intro = await control({ method: 'wiki_concept_move_intro', page: seeded.concept, section, intro });
    await read;
    await definition.waitFor();
    assert.equal(await sectionTab('What it is').getAttribute('aria-selected'), 'true');
  }
  await press(sectionTab('Evidence'));
  const evidence = panel.getByRole('table');
  await evidence.waitFor();
  assert.deepEqual(await evidence.getByRole('columnheader').allTextContents(), ['Claim', 'Strength', 'Source']);
  const claim = evidence.getByRole('button', { name: 'The spring tide reached the restored beds.' });
  await claim.waitFor();
  await evidence.getByText('Checked', { exact: true }).waitFor();
  await evidence.getByText('Disputed', { exact: true }).waitFor();
  const strengthOf = words => evidence.getByRole('row').filter({ hasText: words }).getByRole('cell').nth(1).textContent();
  assert.equal(await strengthOf('Tides bring the seeds'), 'Strong', 'the agent’s own strength shows');
  assert.equal(await strengthOf('The flats drain'), '—', 'a claim nobody has judged says nothing');
  await evidence.getByRole('row').filter({ hasText: 'The flats drain' })
    .getByText('This estimate needs another survey.', { exact: true }).waitFor();
  assert.deepEqual(await evidence.getByRole('link', { name: 'Tide survey' }).evaluateAll(links => [...new Set(links.map(link => link.href))]),
    ['https://example.org/tides']);
  await evidence.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'concept-evidence.png') });
  await press(frame.getByRole('button', { name: 'Fields', exact: true }));
  const fields = panel.locator('.wiki-section-fields');
  await fields.getByText('The western inlet always floods at noon.').waitFor();
  const firstField = fields.getByRole('button', { name: 'The flats drain within two hours.', exact: true });
  const fieldBox = await firstField.boundingBox();
  const tabBox = await tablist.boundingBox();
  assert.ok(fieldBox && tabBox && fieldBox.y >= tabBox.y + tabBox.height,
    'the first Fields value stays below the section tabs');
  await page.screenshot({ path: join(output, 'concept-fields.png') });
  await press(sectionTab('Sources'));
  await panel.getByText('Cited by 4 claims').waitFor();
  assert.equal(await panel.getByRole('link', { name: 'Tide survey' }).count(), 1);
  await panel.getByText('Cited by 4 claims').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'concept-sources.png') });
  await press(sectionTab('Notes'));
  await panel.locator('.wiki-notes-editor').waitFor({ state: 'attached' });
  await press(sectionTab('Evidence'));
  await press(frame.getByRole('button', { name: 'Read', exact: true }));
  await claim.waitFor();

  await press(page.getByRole('tab', { name: 'Feed', exact: true }));
  await page.getByRole('tab', { name: 'Feed', exact: true, selected: true }).waitFor();
  const digest = page.locator('.message-card').filter({ hasText: '2 facts recorded' });
  const review = digest.getByRole('button', { name: 'Review contested', exact: true });
  await review.waitFor();
  assert.equal(await digest.getByRole('button', { name: 'Pause research', exact: true }).count(), 1);
  await page.screenshot({ path: join(output, 'digest-ask.png') });
  await press(review);
  const disputed = frame.locator(`[data-question-id="${seeded.contested}"]`);
  if (openingContested) {
    await disputed.getByText('Sources disagree', { exact: true }).waitFor();
    await disputed.getByRole('heading', { level: 2 }).waitFor();
  } else {
    await disputed.getByRole('heading', { name: 'Did the inlet change?' }).waitFor();
  }
  await page.waitForFunction(id => document.activeElement.closest('[data-question-id]')?.dataset.questionId === id,
    seeded.contested);
  await page.waitForURL(url => url.searchParams.get('wiki') === seeded.wiki);
  assert.deepEqual(faults, []);
  await page.screenshot({ path: join(output, 'digest-contested.png') });
  console.log(`Concept links, four tabs and digest choice passed in ${engine} at ${width} ${look}.`);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) throw Error(errors());
}
