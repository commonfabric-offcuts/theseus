// Chrome with an isolated Core. Captures the same files and cases sent to Designer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['pencil-search.mjs', 'inline-composer.mjs', 'pencil-keys.mjs', 'sheet-dense.css', 'look.css']);
const runs = [];
const captures = [];
let browser;

async function fresh(context, origin, errors) {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  return { page, served, sheet, field: sheet.locator('#inline-writing-body'),
    query: sheet.locator('#inline-search-query'),
    results: sheet.getByRole('option'),
    tab: name => sheet.getByRole('tab', { name, exact: true }) };
}

async function checkSheet({ page, sheet, field, query, results, tab }, { message, width, capture }) {
  const jump = 'aperture';
  const draft = 'Title of an unfinished message\nKeep these words.';
  assert.equal(await sheet.evaluate(node => node.open), false);
  await field.fill(draft);
  await field.evaluate(node => node.setSelectionRange(3, 8, 'backward'));
  await field.press('Alt+s');
  assert.equal(await sheet.evaluate(node => node.open), true);
  assert.equal(await query.evaluate(node => document.activeElement === node), true);
  await query.press('Tab');
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  await field.press('Tab');
  assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
  assert.deepEqual(await field.evaluate(node => [node.value, node.selectionStart, node.selectionEnd, node.selectionDirection]),
    [draft, 3, 8, 'backward'], 'Option-S preserves a selection in the resting composer');

  await field.press('Tab');
  assert.equal(await tab('Note').getAttribute('aria-selected'), 'true');
  await field.press('Tab');
  assert.equal(await tab('Search').getAttribute('aria-selected'), 'true');
  assert.equal(await query.evaluate(node => document.activeElement === node), true);
  assert.equal(await sheet.locator('#inline-mode-status').textContent(), 'Search mode');
  await sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }).click();
  await query.focus();
  await query.fill(jump);
  await results.nth(1).waitFor();
  assert.equal(await results.nth(0).locator('strong').textContent(), 'Instrument readings from the field station.');
  assert.match(await results.nth(0).locator('span').textContent(), /^Read here · An aperture reading/);
  assert.equal(await results.nth(0).locator('mark').textContent(), 'aperture');
  assert.match(await results.nth(1).textContent(), /Aperture workshop/);
  assert.equal(await results.nth(1).locator('strong mark').textContent(), 'Aperture');
  assert.notEqual(await results.first().locator('mark').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.equal(await query.getAttribute('aria-expanded'), 'true');
  assert.equal(await query.getAttribute('aria-activedescendant'), await results.first().getAttribute('id'));
  const tabRects = await sheet.getByRole('tab').evaluateAll(nodes => nodes.map(node => {
    const { x, y, right } = node.getBoundingClientRect();
    return { x, y, right };
  }));
  assert.equal(new Set(tabRects.map(rect => rect.y)).size, 1);
  assert.ok(tabRects.every(rect => rect.x >= 0 && rect.right <= width && rect.right > rect.x));
  await capture('Search results');

  await query.press('Tab');
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  await field.press('Tab');
  assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
  assert.equal(await field.evaluate(node => document.activeElement === node), true);
  assert.deepEqual(await field.evaluate(node => [node.value, node.selectionStart, node.selectionEnd, node.selectionDirection]),
    [draft, 3, 8, 'backward']);
  await field.press('Shift+Tab');
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  await field.press('Shift+Tab');
  assert.equal(await query.inputValue(), jump);
  await query.press('Shift+Tab');
  assert.equal(await tab('Note').getAttribute('aria-selected'), 'true');

  await field.press('Alt+s');
  assert.equal(await query.inputValue(), jump);
  // Simulate the exact text tail Mac input can emit after an Option chord.
  await page.keyboard.insertText('ß');
  assert.equal(await query.inputValue(), jump);
  await query.press('ArrowUp');
  await tab('Search').focus();
  await tab('Search').press('ArrowDown');
  assert.equal(await query.evaluate(node => document.activeElement === node), true);
  await query.fill('unfoundpencilsearch');
  const status = sheet.locator('#inline-search-status');
  await status.filter({ hasText: 'Nothing in Isolated wiring matches "unfoundpencilsearch".' }).waitFor();
  assert.equal(await query.getAttribute('aria-expanded'), 'true');
  const everywhere = sheet.getByRole('option', { name: 'Search everywhere', exact: true });
  assert.equal(await everywhere.count(), 1);
  assert.equal(await query.getAttribute('aria-activedescendant'), await everywhere.getAttribute('id'));
  await capture('No search results');

  await query.fill('"unfinished');
  await status.filter({ hasText: 'Keep typing to close the quote.' }).waitFor();
  await query.fill(jump);
  await results.nth(1).waitFor();
  await query.press('ArrowUp');
  assert.equal(await query.getAttribute('aria-activedescendant'), await everywhere.getAttribute('id'));
  await query.press('ArrowUp');
  assert.equal(await query.getAttribute('aria-activedescendant'), await results.nth(1).getAttribute('id'));
  await query.press('ArrowDown');
  await query.press('ArrowDown');
  assert.equal(await query.getAttribute('aria-activedescendant'), await results.first().getAttribute('id'));
  await query.press('Enter');
  await page.locator(`[data-id="${message}"]:focus`).waitFor();
  assert.equal(await sheet.evaluate(node => node.open), false);
  assert.equal(await field.inputValue(), draft);
  await page.locator('#new-message').click();
  await tab('Search').click();
  assert.equal(await query.inputValue(), jump);
  await results.nth(1).waitFor();
  await page.evaluate(() => { window.pencilSearchNavigationProbe = true; });
  await results.nth(1).click();
  await page.waitForURL(url => url.searchParams.get('topic') === 't-pencil-search');
  assert.equal(await page.evaluate(() => window.pencilSearchNavigationProbe), true);
}

async function checkRequests({ page, sheet, query, results, tab }) {
  const calls = [];
  let releaseOld;
  const oldHeld = new Promise(resolve => { releaseOld = resolve; });
  let releaseNew;
  const newHeld = new Promise(resolve => { releaseNew = resolve; });
  const waitForQuery = query => page.waitForRequest(request => {
    if (!request.url().endsWith('/api/view')) return false;
    const body = request.postDataJSON();
    return body?.name === 'search' && body.args.query === query;
  });
  await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (request?.name !== 'search') return route.continue();
    calls.push(request.args);
    await (request.args.query === 'aperture' ? oldHeld : newHeld);
    await route.continue();
  });
  try {
    await page.locator('#new-message').click();
    await tab('Search').click();
    await sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }).click();
    await query.fill('a');
    await page.waitForTimeout(200);
    assert.equal(calls.length, 0);
    await query.fill('ap');
    await page.waitForTimeout(50);
    assert.equal(calls.length, 0);
    const oldRequested = waitForQuery('aperture');
    await query.fill('aperture');
    await oldRequested;
    await query.fill('unfoundpencilsearch');
    await page.waitForTimeout(200);
    assert.equal(calls.length, 1);
    await tab('Dossier').click();
    await tab('Search').click();
    await page.waitForTimeout(200);
    assert.equal(calls.length, 1);
    const newRequested = waitForQuery('unfoundpencilsearch');
    releaseOld();
    await newRequested;
    assert.equal(await results.count(), 0, 'the obsolete result was never drawn');
    releaseNew();
    await sheet.locator('#inline-search-status').filter({ hasText: 'Nothing in Isolated wiring matches "unfoundpencilsearch".' }).waitFor();
    assert.deepEqual(await results.allTextContents(), ['Search everywhere']);
    assert.deepEqual(calls, ['aperture', 'unfoundpencilsearch'].map(query => ({
      query, workspace_id: 'w1', kinds: ['knowledge', 'dossier', 'page', 'file', 'person', 'link', 'topic'], limit: 5,
    })));
  } finally {
    releaseOld();
    releaseNew();
  }
  return calls;
}

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: 't-pencil-search', title: 'Aperture workshop' }] });
  const dossier = await control({ method: 'agent_message', operation_id: '146-fixture-dossier', whole_topic: true,
    sender: 'person', body: 'Instrument readings from the field station.' });
  const seeded = await control({ method: 'agent_message', operation_id: '146-fixture-message',
    sender: 'person', reply_to: dossier.result.message_id, reply_without_quote: 'This fixture adds a dated reading.',
    body: 'An aperture reading from the field station. Keep it with the instrument notes.' });
  const message = seeded.result.message_id;
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) {
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme, hasTouch: width === 390, reducedMotion: 'reduce' });
      const run = { width, colorScheme, errors: [] };
      runs.push(run);
      try {
        const opened = await fresh(context, origin, run.errors);
        run.served = opened.served;
        const capture = async label => {
          const path = out + '/' + label + ' ' + width + ' ' + colorScheme + '.png';
          await opened.page.screenshot({ path, animations: 'disabled' });
          captures.push({ path, label, width, colorScheme });
        };
        await checkSheet(opened, { message, width, capture });
        assert.deepEqual(run.errors, []);
        run.passed = true;
      } finally {
        await context.close();
      }
    }
  }
  const context = await browser.newContext();
  const run = { name: 'debounce, request bounds, one flight and stale answer', errors: [] };
  runs.push(run);
  try {
    run.calls = await checkRequests(await fresh(context, origin, run.errors));
    assert.deepEqual(run.errors, []);
    run.passed = true;
  } finally {
    await context.close();
  }
} finally {
  try {
    if (browser) await browser.close();
  } finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, captures, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(`${runs.length} Chrome runs passed, ${captures.length} previews written`);
