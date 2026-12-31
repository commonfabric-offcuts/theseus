import { servedNames } from './served_modules.mjs';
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
const fixture = spawn('/usr/bin/python3', [
  '-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-timeline-fixture', '--wiki-research-sections-fixture',
]);
const { control, exit, errors } = fixtureControl(fixture);
const day = Date.parse(new Date().toISOString().slice(0, 10));
const days = 86_400_000;
const report = { engine, pageErrors: [], wikiReads: [], modules: [], contrast: {}, phoneWidths: [] };
let browser;

function contrast(first, second) {
  const luminance = rgb => rgb.match(/[\d.]+/g).slice(0, 3).map(value => Number(value) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const levels = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (levels[0] + 0.05) / (levels[1] + 0.05);
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { page: wikiPage, wiki, keeper } = await control({ method: 'wiki_timeline_setup', day, long_rows: true });
  await control({ method: 'wiki_timeline_question', wiki, page: wikiPage, keeper });
  const wikiInfo = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  const keeperName = wikiInfo.wiki.keeper.name;
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 }, hasTouch: true, colorScheme: 'dark', timezoneId: 'UTC', locale: 'en-US',
  });
  page.setDefaultTimeout(12000);
  await page.clock.setFixedTime(new Date(day + days / 2));
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view' && request.postDataJSON().name.startsWith('knowledge')) {
      report.wikiReads.push(request.postDataJSON().name);
    }
    if (path.includes('wiki-timeline-view') || path.includes('wiki-section-view')) report.modules.push(path);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  const assetName = await servedNames(origin);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(report.modules, []);
  assert.deepEqual(report.wikiReads, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Harbor Plan', exact: true }).click();
  assert.deepEqual(report.modules, []);
  const frame = page.locator('.wiki-page-frame');
  await frame.getByRole('button', { name: /^Pier renovation/ }).click();

  const timeline = frame.locator('.wiki-timeline');
  const rows = timeline.locator(':scope > li');
  const facts = timeline.locator('.wiki-timeline-fact');
  const question = rows.filter({ has: page.getByRole('button', { name: 'When does the bridge open?', exact: true }) });
  const survey = rows.filter({ has: page.getByRole('button', { name: 'Site survey', exact: true }) });
  const prepare = timeline.getByRole('button', { name: 'Prepare the pier', exact: true });
  const answer = question.getByRole('button', { name: 'Answer', exact: true });
  const askKeeper = question.getByRole('button', { name: 'Ask ' + keeperName, exact: true });
  const surveySource = survey.getByRole('link', { name: 'Survey plans', exact: true });
  const disputed = rows.filter({ has: page.getByRole('button', { name: 'Open the pier', exact: true }) });
  const status = disputed.getByText('Disputed', { exact: true });
  await answer.waitFor();
  assert.equal(await rows.count(), 20);
  const firstEvents = ['Site survey', 'When does the bridge open?', 'Collect keys', 'Prepare the pier', 'Open the pier'];
  assert.deepEqual((await facts.allTextContents()).slice(0, 5), firstEvents);
  assert.equal(await question.locator('.wiki-timeline-when').textContent(), 'Not known yet');
  assert.equal(await question.getByText('Not known yet', { exact: true }).count(), 1);
  assert.equal(await askKeeper.isEnabled(), true);
  assert.equal(await question.locator('.wiki-timeline-marker').evaluate(dot => getComputedStyle(dot).borderWidth), '2px');
  assert.equal(await timeline.getByText('Not checked', { exact: true }).count(), 0);
  assert.equal(await disputed.locator('.wiki-timeline-sources').evaluate(node => node.firstElementChild.textContent), 'Disputed');
  assert.equal(await disputed.getByRole('link', { name: 'Opening notes', exact: true }).count(), 1);
  assert.equal(await disputed.locator('.wiki-timeline-marker').evaluate(dot => getComputedStyle(dot).borderWidth), '2px');
  assert.equal(await question.getByRole('button', { name: 'Message', exact: true }).count(), 1);
  const collect = rows.filter({ has: page.getByRole('button', { name: 'Collect keys', exact: true }) });
  assert.equal((await collect.locator('.wiki-timeline-marker').boundingBox()).width,
    (await disputed.locator('.wiki-timeline-marker').boundingBox()).width);
  assert.equal(await surveySource.evaluate(node => getComputedStyle(node).textDecorationStyle), 'dotted');
  assert.equal(await surveySource.evaluate(node => getComputedStyle(node).borderWidth), '0px');
  assert.equal(await prepare.evaluate(node => getComputedStyle(node).fontWeight), '700');
  assert.equal(await prepare.evaluate(node => getComputedStyle(node).fontSize), '16.5px');
  assert.equal(await rows.first().evaluate(row => getComputedStyle(row).borderBottomWidth), '0px');
  assert.equal(await rows.first().evaluate(row => getComputedStyle(row, '::before').width), '1px');
  assert.deepEqual(report.modules.map(path => assetName(path)).sort(),
    ['wiki-section-view.mjs', 'wiki-timeline-view.mjs']);
  const bounds = await question.locator('.wiki-timeline-when').boundingBox();
  assert.equal(bounds.width, 112);
  assert.ok(bounds.x < (await answer.boundingBox()).x);

  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    for (const look of ['black', 'paper']) {
      await page.evaluate(value => { document.documentElement.dataset.look = value; }, look);
      const background = await frame.evaluate(node => getComputedStyle(node).backgroundColor);
      const samples = [survey.locator('time'), question.locator('.wiki-timeline-when'), prepare, status, surveySource];
      const ratios = [];
      for (const sample of samples) {
        const color = await sample.evaluate(node => getComputedStyle(node).color);
        const ratio = contrast(color, background);
        assert.ok(ratio >= 4.5, JSON.stringify({ color, background, look, colorScheme, ratio }));
        ratios.push(Number(ratio.toFixed(2)));
      }
      report.contrast[look + '-' + colorScheme] = ratios;
      if (colorScheme === 'dark') {
        await survey.evaluate(row => row.scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: join(output, 'timeline-' + look + '-1280.png') });
      }
    }
  }

  await page.evaluate(() => { document.documentElement.dataset.look = 'black'; });
  await page.setViewportSize({ width: 390, height: 844 });
  await answer.scrollIntoViewIfNeeded();
  assert.ok((await question.locator('.wiki-timeline-when').boundingBox()).y < (await question.locator('.wiki-timeline-fact').boundingBox()).y);
  await page.screenshot({ path: join(output, 'timeline-black-390.png') });
  await frame.getByRole('button', { name: 'More rows', exact: true }).tap();
  await timeline.getByRole('button', { name: /^Follow-up 19/ }).waitFor();
  assert.equal(await rows.count(), 25);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const longRows = facts.filter({ hasText: /^Follow-up \d\d/ });
    assert.equal(await longRows.count(), 20);
    assert.equal(await longRows.evaluateAll(nodes => nodes.every(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && node.scrollWidth <= node.clientWidth;
    })), true);
    for (const target of [answer, askKeeper, surveySource, prepare]) {
      const hit = await target.boundingBox();
      assert.ok(hit.width >= 44 && hit.height >= 44, JSON.stringify(hit));
    }
    report.phoneWidths.push(width);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await answer.click({ trial: true });
  const hit = await answer.boundingBox();
  await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await page.mouse.down();
  try {
    const [refresh] = await Promise.all([
      page.waitForResponse(async response => response.url().endsWith('/api/view') &&
        response.ok() && response.request().postDataJSON().name === 'knowledge_page_view' &&
        (await response.json()).items.some(item => item.words === 'Permit signed')),
      control({ method: 'wiki_timeline_add', page: wikiPage, day: day - 2 * days }),
    ]);
    await refresh.finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await timeline.getByRole('button', { name: 'Permit signed', exact: true }).count(), 0);
  } finally {
    await page.mouse.up();
  }
  await question.getByRole('textbox', { name: 'Answer value' }).fill('Bridge opens');
  await question.getByLabel('Date', { exact: true }).fill(new Date(day + 3 * days).toISOString().slice(0, 10));
  await timeline.getByRole('button', { name: 'Permit signed' }).waitFor();
  await question.getByRole('button', { name: 'Save answer', exact: true }).click();
  const replacement = rows.filter({ has: page.getByRole('button', { name: 'Bridge opens', exact: true }) });
  await replacement.waitFor();
  await question.waitFor({ state: 'detached' });
  assert.equal(await replacement.locator('time').getAttribute('datetime'), new Date(day + 3 * days).toISOString().slice(0, 10));
  const ordered = await facts.allTextContents();
  assert.equal(ordered.indexOf('Bridge opens'), ordered.indexOf('Prepare the pier') + 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await answer.waitFor();
  assert.equal(await replacement.count(), 0);
  assert.equal(await question.locator('.wiki-timeline-when').textContent(), 'Not known yet');

  const releaseHeader = Promise.withResolvers();
  const readsHeader = request => {
    if (!request.url().endsWith('/api/view')) return false;
    const { name, args } = request.postDataJSON();
    return name === 'knowledge_wiki_sections' && args.page_id === wikiPage && !args.cursor;
  };
  let holdHeader = true;
  const holdRename = async route => {
    if (!holdHeader || !readsHeader(route.request())) return route.fallback();
    holdHeader = false;
    await releaseHeader.promise;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/view', holdRename);
  try {
    const [request, rename] = await Promise.all([
      page.waitForRequest(readsHeader),
      control({ method: 'wiki_timeline_rename', page: wikiPage, step: 'held-press', name: 'Harbor restoration' }),
    ]);
    assert.equal(rename.status, 'committed');
    await answer.click({ trial: true });
    const secondHit = await answer.boundingBox();
    await page.mouse.move(secondHit.x + secondHit.width / 2, secondHit.y + secondHit.height / 2);
    await page.mouse.down();
    try {
      const received = page.waitForResponse(response => response.request() === request);
      releaseHeader.resolve();
      assert.equal((await (await received).json()).page.name, 'Harbor restoration');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await frame.getByRole('heading', { name: 'Harbor restoration' }).count(), 0);
    } finally {
      await page.mouse.up();
    }
  } finally {
    releaseHeader.resolve();
    await page.unroute('**/api/view', holdRename);
  }
  await frame.getByRole('heading', { name: 'Harbor restoration' }).waitFor();
  const editor = question.getByRole('textbox', { name: 'Answer value' });
  await editor.waitFor();
  assert.equal(await editor.evaluate(node => node.ownerDocument.activeElement === node), true);
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();
  const [sent] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'message.post'),
    askKeeper.click(),
  ]);
  assert.equal((await sent.json()).status, 'committed');
  assert.deepEqual(sent.request().postDataJSON().args.addressees, [keeper]);
  await question.getByText('Asked ' + keeperName + '.', { exact: true }).waitFor();
  await control({ method: 'wiki_timeline_remove_keeper', wiki });
  const missingKeeper = question.getByRole('button', { name: 'Ask keeper', exact: true });
  await missingKeeper.waitFor();
  assert.equal(await missingKeeper.isDisabled(), true);
  assert.equal(await askKeeper.count(), 0);
  report.keeperRemovalRefreshed = true;

  const research = await control({ method: 'wiki_research_sections_setup' });
  await control({ method: 'wiki_research_section_question', page: research.home, wiki: research.wiki,
    section: 'Dates', words: 'When can we sample the flats?' });
  const home = await browser.newPage({ timezoneId: 'UTC', locale: 'en-US' });
  home.setDefaultTimeout(12000);
  home.on('pageerror', error => report.pageErrors.push(error.message));
  await home.goto(origin + '/?topic=t1');
  await home.locator('body[data-ready=true]').waitFor();
  await home.getByRole('tab', { name: /^Knowledge/ }).click();
  await home.getByRole('button', { name: 'Tidal ecology Learns', exact: true }).click();
  const homeTimeline = home.locator('.research-home [data-section="Dates"] .wiki-timeline');
  const homeQuestion = homeTimeline.locator('li').filter({ hasText: 'When can we sample the flats?' });
  await homeQuestion.getByRole('button', { name: 'Answer', exact: true }).click();
  assert.equal(await homeQuestion.locator('.wiki-timeline-when').textContent(), 'Not known yet');
  assert.equal(await homeQuestion.getByRole('button', { name: 'Ask Kiran', exact: true }).isEnabled(), true);
  const homeDate = new Date(day - 2 * days).toISOString().slice(0, 10);
  await homeQuestion.getByRole('textbox', { name: 'Answer value' }).fill('The flats are ready to sample');
  await homeQuestion.getByLabel('Date', { exact: true }).fill(homeDate);
  await homeQuestion.getByRole('button', { name: 'Save answer', exact: true }).click();
  const homeAnswer = homeTimeline.locator('li').filter({ hasText: 'The flats are ready to sample' });
  await homeAnswer.waitFor();
  assert.equal(await homeAnswer.locator('time').getAttribute('datetime'), homeDate);
  await home.getByRole('button', { name: 'Undo', exact: true }).click();
  await homeQuestion.getByRole('button', { name: 'Answer', exact: true }).waitFor();
  assert.equal(await homeAnswer.count(), 0);
  report.researchHomeAnswerAndUndo = true;

  // WebKit can report undelivered ResizeObserver notifications while the viewport changes.
  const errors = engine === 'webkit' ? report.pageErrors.filter(message =>
    message !== 'ResizeObserver loop completed with undelivered notifications.') : report.pageErrors;
  assert.deepEqual(errors, []);
  report.answerAndUndo = true;
  report.heldPressSurvivedRefresh = true;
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
