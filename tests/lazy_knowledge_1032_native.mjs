import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--media', '--live', '--research-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
const secondTopic = 't-1032-next';
const words = ['Harborwatch records the first tide.', 'Harborwatch records the second tide.'];

async function seed() {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: secondTopic, title: 'Next harbor topic' }] });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const addFact = async (index, fact) => {
    const answer = await api.command({
      v: 1, instance_id, operation_id: 'lazy-knowledge-fact-' + index,
      kind: 'knowledge.add', target: { topic_id: 't1' },
      args: { subject: 'Tides', words: fact, sources: [{ kind: 'url', ref: 'https://example.test/tides', label: 'Tide notes' }] },
      expected: { authority: { authority_id, authority_epoch } },
    });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
  };
  for (const [index, fact] of words.entries()) await addFact(index, fact);
  return { origin, addFact };
}

async function verify(browser, origin, name, action) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const reads = [], requests = [], pageErrors = [];
  const result = { name, passed: false, reads };
  cases.push(result);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
  });
  let release;
  let fail = false;
  const held = new Promise(resolve => { release = resolve; });
  const moduleUrl = modulePattern('topic-knowledge.mjs');
  await page.route(moduleUrl, async route => {
    requests.push(route.request().url());
    await held;
    if (page.isClosed()) return;
    if (fail) await route.abort('failed').catch(() => {});
    else await route.continue().catch(() => {});
  });

  const knowledgeTab = () => page.getByRole('tab', { name: /^Knowledge/ });
  const panel = () => page.locator('#topic-knowledge');
  const sheet = () => page.locator('#new-message-sheet');
  const outstanding = () => page.waitForRequest(moduleUrl);
  const finishImport = async request => {
    release();
    await page.evaluate(url => import(url).then(() => {}), request.url());
  };
  const failImport = () => {
    fail = true;
    release();
  };
  const enterSearch = async () => {
    await page.locator('#new-message').click();
    await sheet().getByRole('tab', { name: 'Search' }).click();
    assert.equal(await sheet().locator('.pencil-search-scopes').count(), 1);
    assert.equal(await sheet().locator('.pencil-search-layout .pencil-search-detail').count(), 1);
    await sheet().getByRole('combobox', { name: 'Search everywhere' }).fill('Harborwatch');
  };
  const fact = index => sheet().getByRole('option').filter({ hasText: words[index] });

  try {
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.deepEqual(requests, []);
    assert.equal(reads.filter(read => read.startsWith('knowledge') || read === 'search').length, 0);
    assert.equal(await page.locator('#inline-search-results').evaluate(node => node.parentElement.id), 'inline-search-panel');
    assert.equal(await page.locator('.pencil-search-scopes, .pencil-search-layout, .pencil-search-detail').count(), 0);
    await action({ page, knowledgeTab, panel, sheet, outstanding, finishImport, failImport, enterSearch, fact, reads, requests });
    assert.deepEqual(pageErrors, []);
    result.passed = true;
  } finally {
    release();
    await context.close();
  }
}

let browser;
try {
  const { origin, addFact } = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  await verify(browser, origin, 'Close Knowledge before import resolves', async ({ page, knowledgeTab, panel,
    outstanding, finishImport, reads }) => {
    const request = outstanding();
    await knowledgeTab().click();
    const pending = await request;
    await panel().getByText('Opening Knowledge…', { exact: true }).waitFor();
    assert.equal(await knowledgeTab().getAttribute('aria-selected'), 'true');
    await panel().screenshot({ path: join(output, 'knowledge-opening.png'), animations: 'disabled' });
    const feed = page.getByRole('tab', { name: 'Feed' });
    await feed.click();
    await finishImport(pending);
    assert.equal(await panel().isVisible(), false);
    assert.equal(await feed.getAttribute('aria-selected'), 'true');
    assert.equal(reads.filter(read => read === 'knowledge').length, 0);
  });
  await verify(browser, origin, 'Switch topic before Knowledge import resolves', async ({ page, knowledgeTab, panel,
    outstanding, finishImport, reads }) => {
    const request = outstanding();
    await knowledgeTab().click();
    const pending = await request;
    const next = page.locator('#ol-topics-w1 a[data-topic-id="' + secondTopic + '"]');
    if (!await next.isVisible()) await page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]').click();
    await next.click();
    await page.getByRole('heading', { name: 'Next harbor topic', exact: true }).waitFor();
    await finishImport(pending);
    assert.equal(await panel().isVisible(), false);
    assert.equal(reads.filter(read => read === 'knowledge').length, 0);
  });
  await verify(browser, origin, 'Two Knowledge clicks share one pending open', async ({ knowledgeTab, panel,
    outstanding, finishImport, reads, requests }) => {
    const request = outstanding();
    await knowledgeTab().click();
    const pending = await request;
    await knowledgeTab().click();
    await finishImport(pending);
    await panel().getByText(words[0], { exact: true }).waitFor();
    assert.equal(await panel().locator('.knowledge-facts').count(), 1);
    assert.equal(reads.filter(read => read === 'knowledge').length, 1);
    assert.equal(requests.length, 1);
  });
  await verify(browser, origin, 'Failed Knowledge import offers a retry in its panel', async ({ page, knowledgeTab,
    panel, outstanding, failImport, reads }) => {
    const request = outstanding();
    await knowledgeTab().click();
    await request;
    failImport();
    await panel().getByText('Couldn’t open Knowledge. Try again.', { exact: true }).waitFor();
    await panel().getByRole('button', { name: 'Retry' }).waitFor();
    assert.equal(reads.filter(read => read === 'knowledge').length, 0);
    await page.getByRole('tab', { name: 'Feed' }).click();
    assert.equal(await panel().isVisible(), false);
  });
  await verify(browser, origin, 'Close Pencil Search before its fact card import resolves', async ({ sheet,
    outstanding, finishImport, enterSearch, fact, reads }) => {
    await enterSearch();
    const request = outstanding();
    await fact(0).click();
    const pending = await request;
    await sheet().getByRole('tab', { name: 'Dossier' }).click();
    await sheet().locator('#inline-search-panel').waitFor({ state: 'hidden' });
    await finishImport(pending);
    assert.equal(await sheet().locator('#pencil-fact-card').count(), 0);
    assert.equal(reads.filter(read => read === 'knowledge_fact').length, 0);
  });
  await verify(browser, origin, 'A newer Pencil Search fact supersedes the pending card', async ({ sheet, outstanding,
    finishImport, enterSearch, fact, reads }) => {
    await enterSearch();
    const request = outstanding();
    await fact(0).click();
    const pending = await request;
    await fact(1).click();
    await finishImport(pending);
    const card = sheet().getByRole('complementary', { name: 'Fact card' });
    await card.getByText(words[1], { exact: true }).waitFor();
    assert.equal(await card.getByText(words[0], { exact: true }).count(), 0);
    assert.equal(reads.filter(read => read === 'knowledge_fact').length, 1);
  });
  await verify(browser, origin, 'A live result refresh keeps an unchanged pending fact selection', async ({
    sheet, outstanding, finishImport, enterSearch, fact, reads,
  }) => {
    await enterSearch();
    const request = outstanding();
    await fact(0).click();
    const pending = await request;
    await addFact(2, 'Harborwatch records a third tide.');
    await sheet().getByRole('group', { name: 'Knowledge 3', exact: true }).waitFor();
    assert.equal(await fact(0).getAttribute('aria-selected'), 'true');
    const research = sheet().getByRole('option', { name: /✦ Research “Harborwatch”/ });
    assert.equal(await research.isVisible(), true);
    assert.equal(await research.getAttribute('aria-selected'), 'false');
    await finishImport(pending);
    const card = sheet().getByRole('complementary', { name: 'Fact card' });
    await card.getByText(words[0], { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(reads.filter(read => read === 'knowledge_fact').length, 1);
  });
  await verify(browser, origin, 'A live fact refresh preserves the in-flight Research action', async ({ page, sheet }) => {
    assert.equal((await control({ method: 'research_setup' })).status, 'committed');
    await page.goto(origin + '/?workspace=research-outcome');
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#new-message').click();
    await sheet().getByRole('tab', { name: 'Search' }).click();
    const query = 'Tern migration';
    await sheet().getByRole('combobox').fill(query);
    const research = sheet().getByRole('option').filter({ hasText: '✦ Research “' + query + '”' });
    const recovery = sheet().getByRole('option').filter({ hasText: 'Check Research “' + query + '”' });
    const opening = sheet().getByText('Opening the Find out dossier…', { exact: true });
    let releaseResponse;
    const held = new Promise(resolve => { releaseResponse = resolve; });
    await page.route('**/api/command', async route => {
      if (route.request().postDataJSON().kind !== 'knowledge.research') return route.continue();
      const receipt = await route.fetch();
      assert.equal((await receipt.json()).status, 'committed');
      await held;
      await route.abort('failed');
    });
    try {
      await research.click();
      await opening.waitFor();
      const words = 'Tern migration follows the coastline.';
      await addFact(3, words);
      await sheet().getByRole('group', { name: /^Knowledge/ }).getByRole('option').filter({ hasText: words }).waitFor();
      assert.equal(await opening.isVisible(), true);
      assert.equal(await research.getAttribute('aria-selected'), 'true');
      assert.equal(await recovery.count(), 0);
    } finally {
      releaseResponse();
    }
    await recovery.waitFor();
  });
} finally {
  try {
    await browser?.close();
  } finally {
    fixture.stdin.end();
    await writeFile(join(output, 'results.json'), JSON.stringify({ cases, fixtureExit: await exit, fixtureErrors: errors() }, null, 2));
  }
}
