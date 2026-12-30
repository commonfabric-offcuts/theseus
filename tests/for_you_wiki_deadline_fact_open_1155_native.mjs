import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const factWords = 'Send notes about the tide to the survey desk.';
const knowledgeModule = modulePattern('topic-knowledge.mjs');
const releaseImport = Promise.withResolvers();
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-comment-deadline-fixture']);
const { control, exit, errors } = fixtureControl(child);
let browser;

try {
  const { origin } = await control({ method: 'ready' });
  const now = new Date();
  const future = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 3);
  const { ordinary } = await control({ method: 'wiki_comment_deadline_setup', future, for_you: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  page.setDefaultTimeout(12000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  // A foreign Wiki's notice omits the Wiki ID but keeps the accessible fact ID.
  await page.route('**/api/view', async route => {
    if (route.request().postDataJSON()?.name !== 'for_you') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    const notice = body.items?.find(item => item.wiki_deadline?.fact_id === ordinary.fact_id);
    if (notice) notice.wiki_deadline.wiki_id = null;
    await route.fulfill({ response, json: body });
  });
  await page.route(knowledgeModule, async route => {
    await releaseImport.promise;
    if (!page.isClosed()) await route.continue();
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const panel = page.locator('.for-you-window');
  await panel.waitFor();
  const card = panel.locator('.for-you-deadline').filter({ hasText: 'Tidal flow' });
  if (!await card.isVisible()) await panel.locator('.floating-window-title').click();
  const open = card.getByRole('link', { name: 'Open', exact: true });
  const href = new URL(await open.getAttribute('href'), origin);
  const action = new URLSearchParams(href.hash.slice(1));
  assert.equal(action.get('act'), 'wiki-deadline-fact');
  assert.equal(action.get('choice'), ordinary.fact_id);

  await Promise.all([
    page.waitForRequest(knowledgeModule),
    page.getByRole('tab', { name: /^Knowledge/ }).click(),
  ]);
  await open.click();
  releaseImport.resolve();
  const fact = page.locator('.knowledge-card-words').filter({ hasText: factWords });
  await fact.waitFor({ timeout: 4500 }).catch(error => {
    throw Error('The newer deadline Open did not show its fact after the pending Knowledge import.\n' + error.message);
  });
  assert.equal(await fact.textContent(), factWords);
  assert.deepEqual(pageErrors, []);
  console.log(engine + ' deadline fact opened after the pending Knowledge import');
} finally {
  releaseImport.resolve();
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
