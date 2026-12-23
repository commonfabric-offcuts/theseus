import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const width = Number(process.env.W ?? 1280);
const look = process.env.LOOK ?? 'black';
const engine = process.env.AIM_ENGINE ?? 'chromium';
const full = process.env.AIM_1153_FULL === '1';
const records = process.env.AIM_1153_RECORDS === '1';
const tables = records || full || process.env.AIM_1153_TABLE === '1';
const accessEnabled = full || process.env.AIM_1153_ACCESS === '1';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-research-sections-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const reads = [], pageErrors = [];
const first = ['Findings', 'Dates', 'Sites', 'Next survey'];


async function appearance(button) {
  return button.evaluate(element => {
    const style = getComputedStyle(element);
    const paper = getComputedStyle(element.closest('.wiki-page-frame')).backgroundColor;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const measure = color => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
        const channel = value / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      });
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    measure(paper);
    const background = measure(style.backgroundColor);
    const foreground = measure(style.color);
    return { contrast: (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05),
      height: element.getBoundingClientRect().height };
  });
}

async function checkAppearance(button) {
  const rest = await appearance(button);
  await button.hover();
  const hover = await appearance(button);
  for (const state of [rest, hover]) assert.ok(state.contrast >= 4.5, JSON.stringify(state));
  if (width === 390) assert.ok(rest.height >= 44, JSON.stringify(rest));
  return { rest, hover };
}

let browser, page, releaseFindings, releaseExpansion;
try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_sections_setup', records });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({
    viewport: { width, height: 900 }, hasTouch: width < 600, isMobile: width < 600,
    colorScheme: process.env.SCHEME ?? 'dark', reducedMotion: 'reduce',
  });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
  });
  await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  const panel = page.locator('#topic-knowledge');
  assert.deepEqual(reads.filter(call => call.args?.page_id === seeded.home), []);
  await panel.getByRole('button', { name: 'Marsh Sound Learns', exact: true }).click();
  await panel.getByRole('heading', { name: 'Which shore should we survey?', exact: true }).waitFor();
  assert.equal(await panel.getByRole('heading', { name: 'Open questions', exact: true }).count(), 0);
  assert.equal(await panel.locator('.research-home-sections').isVisible(), false);
  assert.equal(await panel.getByRole('button', { name: 'Notes ›', exact: true }).isVisible(), false);
  await panel.getByRole('button', { name: '‹ Wikis' }).click();
  const holdFindings = new Promise(resolve => { releaseFindings = resolve; });
  const holdExpansion = new Promise(resolve => { releaseExpansion = resolve; });
  let firstFindings = engine === 'chromium' && width === 1280 && look === 'black';
  let firstExpansion = true;
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (firstFindings && name === 'knowledge_page' && args.page_id === seeded.home && args.section === 'Findings') {
      firstFindings = false;
      await holdFindings;
    }
    if (firstExpansion && name === 'knowledge_wiki_sections' && args.page_id === seeded.home && args.cursor) {
      firstExpansion = false;
      await holdExpansion;
    }
    await route.continue().catch(() => {});
  });
  // Each structured section shares one bounded page of prose with its
  // comment deadline. Wait for each request even on a slow browser.
  const structured = ['Dates', 'Next survey', 'Sites'];
  const background = call => call.name === 'knowledge_page' && call.args.page_id === seeded.home &&
    call.args.limit === 100 && structured.includes(call.args.section);
  const sectionsRead = Promise.all(structured.map(section => page.waitForRequest(request => {
    if (!request.url().endsWith('/api/view')) return false;
    const call = request.postDataJSON();
    return background(call) && call.args.section === section;
  })));
  await panel.getByRole('button', { name: 'Tidal ecology Learns', exact: true }).click();
  const overview = panel.locator('.research-home');
  const list = overview.locator('.research-home-sections');
  const sectionOrder = async () => {
    assert.deepEqual(await list.getByRole('heading', { level: 3 }).allTextContents(), ['Also found']);
    return list.locator('.research-home-section:not([data-section="Notes"])').evaluateAll(rows => rows.map(row => row.dataset.section));
  };
  const openQuestions = overview.getByRole('heading', { name: 'Open questions', exact: true });
  const notes = overview.getByRole('button', { name: 'Notes ›', exact: true });
  const more = overview.getByRole('button', { name: 'Show 2 more sections', exact: true });
  const access = overview.getByRole('button', { name: 'All facts and notes on this page ›', exact: true });
  const datedFact = overview.locator('.wiki-timeline').getByRole('button', { name: 'Survey the tidal channel.' });
  await datedFact.waitFor();
  await more.waitFor();
  await access.waitFor();
  const [moreBox, accessBox] = await Promise.all([more.boundingBox(), access.boundingBox()]);
  assert.ok(Math.abs(accessBox.y - moreBox.y - moreBox.height - 8) < 1, 'the two controls are 8 px apart');
  for (const name of first) await list.locator(`[data-section="${name}"]`).waitFor();
  assert.deepEqual(await sectionOrder(), first);
  assert.equal(await openQuestions.count(), 1);
  assert.ok(await list.evaluate(host => Boolean(host.compareDocumentPosition(
    host.parentElement.querySelector('.research-home-section:not([data-section]) h3')) & Node.DOCUMENT_POSITION_PRECEDING)));
  assert.equal(await notes.isVisible(), false);
  await sectionsRead;
  const initial = reads.filter(call => call.args?.page_id === seeded.home);
  assert.equal(initial.filter(call => call.name === 'knowledge_wiki_sections' && call.args.overview).length, 1);
  assert.deepEqual(initial.filter(background).map(call => call.args).sort((a, b) => a.section.localeCompare(b.section)),
    structured.map(section => ({ wiki_id: seeded.wiki, page_id: seeded.home, section, limit: 100 })));
  assert.deepEqual(initial.filter(call => call.args.section && !background(call))
    .map(call => call.args.section).sort(), [...first, 'Open questions'].sort());
  assert.equal(initial.filter(call => call.args.page_subject).length, 0);
  let checkRecordCard;
  if (records) {
    const sites = list.locator('[data-section="Sites"]');
    const sentence = sites.locator('.wiki-table-sentences').getByText('The outer flats are sandy.', { exact: true });
    const rows = sites.locator('.wiki-record-list');
    const pier = rows.getByRole('button', { name: /^North Pier/ });
    await pier.waitFor();
    await pier.getByText('Waiting for sample', { exact: true }).waitFor();
    await sentence.waitFor();
    assert.equal(await rows.getByRole('button', { name: /^Home/ }).count(), 0);
    assert.doesNotMatch(await sites.locator('.wiki-table-sentences').innerText(), /Sheltered|Waiting for sample/);
    checkRecordCard = async () => {
      const card = panel.locator('.wiki-fact-card-host .knowledge-card');
      if (width === 390) {
        await pier.tap();
      } else {
        await pier.click();
      }
      await card.getByRole('button', { name: 'Finding: Sheltered', exact: true }).waitFor();
      const updated = await control({ method: 'wiki_research_sections_update_site', site: seeded.site_status });
      assert.equal(updated.status, 'committed');
      await pier.getByText('Ready for survey', { exact: true }).waitFor();
      await card.waitFor({ state: 'hidden' });
      await sentence.waitFor();
    };
  }
  let taskInput;
  if (records) {
    await list.locator('.wiki-record-list').waitFor();
  } else if (tables) {
    await list.locator('.wiki-table-view table').getByRole('columnheader', { name: 'Page' }).waitFor();
  } else {
    await list.getByRole('button', { name: 'The outer flats are sandy.', exact: true }).waitFor();
    assert.equal(await list.locator('.wiki-table-view').count(), 0);
  }
  const survey = list.locator('[data-section="Next survey"]');
  await survey.getByRole('button', { name: 'Bring the depth gauge.', exact: true }).waitFor();
  if (full) {
    await survey.locator('.wiki-checklist').getByRole('button', { name: 'Check the pier marker' }).waitFor();
    assert.doesNotMatch(await survey.locator('.wiki-section-prose').innerText(), /Check the pier marker/);
  } else {
    assert.equal(await list.locator('.wiki-checklist').count(), 0);
  }
  const catalog = await control({ method: 'agent_view', actor: seeded.keeper, name: 'knowledge_wiki_sections',
    args: { wiki_id: seeded.wiki, page_id: seeded.home, overview: true, limit: 4 } });
  assert.deepEqual(catalog.items.map(item => item.kind), ['sentences', 'timeline', 'table', 'checklist']);
  await page.screenshot({ path: join(output, 'first-four.png') });
  if (full) {
    const concept = overview.locator('.research-home-link').getByRole('button', { name: 'Tidal flow', exact: true });
    await concept.waitFor();
    await survey.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    assert.equal(await concept.isVisible(), true);
    await page.screenshot({ path: join(output, 'mixed-survey.png'), animations: 'disabled' });
  }
  const moreAppearance = await checkAppearance(more);
  const expansionRequested = page.waitForRequest(request => {
    if (!request.url().endsWith('/api/view')) return false;
    const read = request.postDataJSON();
    return read.name === 'knowledge_wiki_sections' && read.args.page_id === seeded.home && Boolean(read.args.cursor);
  });
  if (width === 390) await more.tap();
  else {
    await more.focus();
    await more.press('Enter');
  }
  await expansionRequested;
  releaseFindings();
  await list.getByRole('button', { name: 'The shoal shelters young fish.', exact: true }).waitFor();
  assert.deepEqual(await sectionOrder(), first);
  const saved = await control({ method: 'wiki_research_sections_note', page: seeded.home });
  assert.equal(saved.status, 'committed');
  await notes.waitFor();
  assert.deepEqual(await sectionOrder(), [...first, 'Methods', 'Sources'],
    'The refresh paints the requested sections while the original expansion is held.');
  if (width > 390) assert.equal(await page.evaluate(() => document.activeElement.dataset.section), 'Methods');
  releaseExpansion();
  await list.getByRole('button', { name: 'Compare the two public surveys.', exact: true }).waitFor();
  assert.deepEqual(await sectionOrder(), [...first, 'Methods', 'Sources']);
  await checkRecordCard?.();

  const refresh = page.waitForResponse(response => {
    if (!response.url().endsWith('/api/view')) return false;
    const { name, args } = response.request().postDataJSON();
    return name === 'knowledge_research' && args.wiki_id === seeded.wiki && !args.section;
  });
  const sectionsRefresh = page.waitForResponse(response => {
    if (!response.url().endsWith('/api/view')) return false;
    const { name, args } = response.request().postDataJSON();
    return name === 'knowledge_wiki_sections' && args.overview && !args.cursor;
  });
  let pressed;
  if (width > 390) {
    await datedFact.scrollIntoViewIfNeeded();
    pressed = await datedFact.elementHandle();
    const bounds = await pressed.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
  }
  try {
    const added = await control({ method: 'wiki_research_sections_add', page: seeded.home, keeper: seeded.keeper });
    assert.ok(added.fact_revision > 0);
    await (await refresh).finished();
    if (pressed) assert.equal(await pressed.evaluate(button => button.isConnected), true);
  } finally {
    if (pressed) await page.mouse.up();
  }
  await (await sectionsRefresh).finished();
  if (pressed) {
    const card = panel.locator('.wiki-fact-card-host');
    await card.getByText('Survey the tidal channel.', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Close' }).click();
  }
  assert.deepEqual(await sectionOrder(), [...first, 'Methods', 'Sources']);
  if (full) {
    await list.getByRole('button', { name: '＋ Add task' }).click();
    taskInput = list.getByRole('textbox', { name: 'New task' });
    await taskInput.fill('Check the stilling well');
  }
  const again = overview.getByRole('button', { name: 'Show 1 more section', exact: true });
  await again.click();
  await list.getByRole('button', { name: 'The marker reads 34 cm at ebb.' }).waitFor();

  await notes.waitFor();
  const notesAppearance = await checkAppearance(notes);
  if (full) {
    assert.equal(await taskInput.inputValue(), 'Check the stilling well');
    const changed = list.getByRole('checkbox', { name: 'Check the pier marker' });
    const settled = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'knowledge.task_done_set');
    await changed.check();
    const receipt = await (await settled).json();
    assert.equal(receipt.status, 'committed');
    assert.equal(await changed.isChecked(), true);
  }
  const returnHome = async () => {
    const home = panel.locator('.wiki-contents-name').getByText('Tidal ecology', { exact: true });
    if (width === 390) {
      const contents = panel.getByRole('button', { name: /^Contents/ });
      if (await contents.getAttribute('aria-expanded') === 'false') await contents.tap();
      await home.tap();
    } else await home.click();
  };
  if (accessEnabled) {
    assert.ok(await access.evaluate(button => Boolean(button.previousElementSibling.matches('.research-home-sections'))));
    await access.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, 'full-page-button.png') });
    if (width === 390) await access.tap();
    else await access.click();
    await panel.locator('.wiki-section-prose').getByRole('button', { name: 'The shoal shelters young fish.' }).waitFor();
    const fields = panel.getByRole('button', { name: 'Fields', exact: true });
    if (width === 390) await fields.tap();
    else await fields.click();
    assert.equal(await fields.getAttribute('aria-pressed'), 'true');
    await panel.locator('.wiki-section-fields').getByRole('button', { name: 'The shoal shelters young fish.' }).waitFor();
    await returnHome();
  }
  await notes.click();
  const notesTab = panel.getByRole('tab', { name: 'Notes', exact: true });
  await panel.locator('.wiki-notes-editor').getByText('Survey season starts in autumn.', { exact: true }).waitFor();
  assert.equal(await notesTab.getAttribute('aria-selected'), 'true');
  if (accessEnabled) assert.equal(await panel.locator('.wiki-contents-row[aria-current=page] .wiki-contents-name')
    .textContent(), 'Tidal ecology');
  await returnHome();
  await notes.waitFor();
  await notes.click();
  await panel.locator('.wiki-notes-editor').getByText('Survey season starts in autumn.', { exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, width, look, scheme: process.env.SCHEME ?? 'dark', initial, moreAppearance, notesAppearance, pageErrors }, null, 2) + '\n');
  console.log(`${engine} ${width} ${look}: ordered sections, bounded initial reads, live updates and Notes passed.`);
} catch (error) {
  console.error(errors());
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  releaseFindings?.();
  releaseExpansion?.();
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
