// Real cursor reads and a deterministic partial answer in the isolated browser.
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
const build = pencilBuild(['pencil-search.mjs', 'sheet-dense.css']);
const runs = [], captures = [];
let browser;

const searchRequest = request => {
  if (!request.url().includes('/api/view')) return null;
  const value = request.postDataJSON();
  return value?.name === 'search' ? value.args : null;
};
const newTopics = Array.from({ length: 40 }, (_, at) => {
  const index = String(at + 1).padStart(2, '0');
  return { id: 't-148-' + index, title: 'Ridge survey ' + index };
});

async function verify(page, origin, run) {
  const calls = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => run.errors.push(error.message));
  page.on('request', request => {
    const args = searchRequest(request);
    if (args) calls.push(args);
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  await page.locator('#new-message').click();
  await page.getByRole('tab', { name: 'Search', exact: true }).click();
  await page.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }).click();
  const query = page.getByRole('combobox', { name: 'Search this outcome' });
  const group = page.getByRole('group', { name: 'Topics 40', exact: true });
  const options = group.getByRole('option');
  const status = page.locator('#inline-search-status');
  const capture = async label => {
    await page.mouse.move(run.width - 3, 3);
    const path = out + '/' + label + ' ' + run.width + ' ' + run.theme + '.png';
    await page.screenshot({ path, animations: 'disabled' });
    captures.push({ label, path, width: run.width, theme: run.theme });
  };

  await query.fill('ridge');
  const showAll = group.getByRole('option', { name: 'Show all 40', exact: true });
  await showAll.waitFor();
  assert.equal(await options.count(), 6);
  await capture('Counts and Show all');
  await query.press('ArrowUp');
  assert.equal(await query.getAttribute('aria-activedescendant'), await page.getByRole('option', { name: 'Search everywhere', exact: true }).getAttribute('id'));
  await query.press('ArrowUp');
  assert.equal(await query.getAttribute('aria-activedescendant'), await showAll.getAttribute('id'));
  await query.press('Enter');
  const showMore = group.getByRole('option', { name: 'Show more', exact: true });
  await showMore.waitFor();
  assert.equal(await options.count(), 36);
  assert.equal(await query.getAttribute('aria-activedescendant'), await options.nth(5).getAttribute('id'));

  await showMore.click();
  await options.nth(39).waitFor();
  assert.equal(await options.count(), 40);
  assert.equal(await showMore.count(), 0);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].limit, 5);
  for (const args of calls.slice(1)) {
    assert.equal(args.limit, 30);
    assert.equal(args.query, calls[0].query);
    assert.equal(args.workspace_id, calls[0].workspace_id);
    assert.deepEqual(args.kinds, calls[0].kinds);
    assert.equal(typeof args.more, 'string');
  }
  assert.notEqual(calls[1].more, calls[2].more);

  const partialRoute = async route => {
    const args = searchRequest(route.request());
    if (!args || args.query !== 'crosswind') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.partial = true;
    for (const group of body.groups) { group.total = null; group.more = null; }
    await route.fulfill({ response, json: body });
  };
  await page.route('**/api/view', partialRoute);
  await query.fill('crosswind');
  await status.filter({ hasText: 'Showing first matches; keep typing to narrow' }).waitFor();
  assert.equal(await group.count(), 0);
  assert.equal(await page.getByRole('group', { name: 'Dossiers', exact: true }).getByRole('option').count(), 1);
  assert.equal(await page.getByRole('group', { name: 'Topics', exact: true }).getByRole('option').count(), 1);
  assert.equal(await page.locator('.pencil-search-more').count(), 0);
  await capture('Partial results');
  await page.unroute('**/api/view', partialRoute);

  let release;
  let hold = new Promise(resolve => { release = resolve; });
  await page.route('**/api/view', async route => {
    if (searchRequest(route.request())?.more) await hold;
    await route.continue();
  });
  try {
    await query.fill('');
    await query.fill('ridge');
    await showAll.waitFor();
    const paging = page.waitForRequest(request => Boolean(searchRequest(request)?.more));
    await showAll.click();
    await paging;
    const before = calls.length;
    await query.fill('searchphrasewithnomatch');
    await page.waitForTimeout(190);
    assert.equal(calls.length, before);
    release();
    await status.filter({ hasText: 'Nothing in Isolated wiring matches "searchphrasewithnomatch".' }).waitFor();
    assert.equal(await options.count(), 0);

    hold = new Promise(resolve => { release = resolve; });
    await query.fill('ridge');
    await showAll.waitFor();
    await query.press('ArrowUp');
    await query.press('ArrowUp');
    const selectionPage = page.waitForRequest(request => Boolean(searchRequest(request)?.more));
    await query.press('Enter');
    await selectionPage;
    await query.press('ArrowUp');
    const fifth = await options.nth(4).getAttribute('id');
    assert.equal(await query.getAttribute('aria-activedescendant'), fifth);
    release();
    await showMore.waitFor();
    assert.equal(await query.getAttribute('aria-activedescendant'), fifth, 'the fifth topic stays selected when the next page arrives');
    await query.press('Enter');
    await page.waitForURL(url => url.searchParams.get('topic') === 't-148-36');
  } finally { release(); }

  run.requests = calls;
  assert.deepEqual(run.errors, []);
}

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [...newTopics, { id: 't-148-cross', title: 'Crosswind watch' }] });
  await control({ method: 'agent_message', sender: 'person', operation_id: 'search-148-dossier', whole_topic: true,
    body: 'Crosswind readings from the field station.' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
      const run = { width, theme, errors: [] };
      runs.push(run);
      try { await verify(await context.newPage(), origin, run); run.passed = true; }
      finally { await context.close(); }
    }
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
