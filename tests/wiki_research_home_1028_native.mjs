import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_home_setup' });
  const view = () => control({ method: 'agent_view', actor, name: 'knowledge_research', args: { wiki_id: seeded.wiki } });
  browser = process.env.AIM_ENGINE === 'webkit' ? await webkit.launch() :
    await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const pageErrors = [], views = [], modules = [], commands = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') views.push(request.postDataJSON().name);
    if (path === '/api/command') commands.push(request.postDataJSON());
    if (path.includes('/wiki-research-home.')) modules.push(path);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const panel = page.locator('#topic-knowledge');
  assert.ok(!views.includes('knowledge_research'));
  assert.deepEqual(modules, []);
  await knowledge.click();
  await panel.getByRole('button', { name: 'Harbor inventory', exact: true }).click();
  await panel.getByRole('heading', { name: 'Harbor inventory' }).waitFor();
  await panel.getByRole('button', { name: '‹ Wikis' }).click();
  assert.ok(!views.includes('knowledge_research'));
  assert.deepEqual(modules, []);
  await panel.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  const home = panel.locator('.research-home');
  const openQuestions = home.getByRole('heading', { name: 'Open questions', exact: true });
  await openQuestions.waitFor();
  const title = panel.getByRole('heading', { name: 'Tidal ecology', exact: true });
  assert.equal(await title.evaluate(el => getComputedStyle(el).color), 'rgb(235, 230, 222)');
  assert.equal(modules.filter(path => path.endsWith('.mjs')).length, 1);
  assert.equal(modules.filter(path => path.endsWith('.css')).length, 1);
  assert.equal(views.filter(name => name === 'knowledge_research').length, 1);
  assert.match(await home.locator('.research-home-meta').innerText(), /Researched weekly by Kiran.*last run.*0 facts this week/);
  assert.match(await home.getByRole('link', { name: 'Digest ›' }).getAttribute('href'), new RegExp(seeded.digest));
  await home.getByText('Answered · 4 sources').waitFor();
  const answered = home.locator('li[data-question-id]').filter({ hasText: 'Why did the eelgrass return?' });
  assert.deepEqual(await answered.locator('sup').allTextContents(), ['1', '2', '3']);
  await home.getByText('Contested', { exact: true }).waitFor();
  await home.getByRole('button', { name: 'Tidal flow', exact: true }).waitFor();
  await home.getByRole('button', { name: 'The early estuary survey · 2024' }).waitFor();
  await home.getByText('Maps the first eelgrass beds.').waitFor();
  await page.screenshot({ path: join(output, 'research-home-1280-black.png'), fullPage: true });

  const frontier = id => home.locator(`li[data-question-id="${id}"]`);
  const first = seeded.frontier['How did salinity change?'];
  await frontier(first).getByRole('button', { name: 'Keep' }).click();
  await frontier(first).getByRole('link', { name: 'Find out dossier ↗' }).waitFor();
  const recorded = (await view()).open_questions.find(item => item.id === first);
  assert.equal(recorded.status, 'in_progress');
  assert.equal(recorded.revision, 3);
  assert.match(await frontier(first).getByRole('link', { name: 'Find out dossier ↗' }).getAttribute('href'),
    new RegExp(recorded.find_out.id));

  const dropped = seeded.frontier['Was the old marker moved?'];
  await frontier(dropped).getByRole('button', { name: 'Drop' }).click();
  await frontier(dropped).waitFor({ state: 'detached' });
  const afterDrop = await view();
  assert.ok(!afterDrop.frontier.some(row => row.id === dropped));
  assert.ok(!afterDrop.open_questions.some(row => row.id === dropped));

  const recovery = seeded.frontier['Where should we sample next?'];
  let disposition = 'refuse';
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'knowledge.research' || request.args.question_id !== recovery) return route.continue();
    if (disposition === 'refuse') {
      return route.fulfill({ json: { instance_id: request.instance_id, operation_id: request.operation_id,
        kind: request.kind, status: 'rejected', recorded: true, result: null,
        error: { code: 'FORBIDDEN', message: 'The research agent is unavailable', retryable: false } } });
    }
    if (disposition === 'lose-receipt') {
      disposition = 'continue';
      const response = await route.fetch();
      assert.equal((await response.json()).status, 'committed');
      await route.abort('failed');
      return;
    }
    return route.continue();
  });
  await frontier(recovery).getByRole('button', { name: 'Keep' }).click();
  await home.getByText('Question kept. The research agent is unavailable.', { exact: true }).waitFor();
  await frontier(recovery).getByRole('button', { name: 'Find out' }).waitFor();
  const saved = (await view()).open_questions.find(item => item.id === recovery);
  assert.equal(saved.status, 'open');
  assert.equal(saved.find_out, null);
  disposition = 'lose-receipt';
  await frontier(recovery).getByRole('button', { name: 'Find out' }).click();
  await home.getByRole('button', { name: 'Retry', exact: true }).click();
  await frontier(recovery).getByRole('link', { name: 'Find out dossier ↗' }).waitFor();
  const recovered = (await view()).open_questions.find(item => item.id === recovery);
  assert.equal(recovered.status, 'in_progress');
  assert.equal(recovered.revision, 3);
  const attempts = commands.filter(value => value.kind === 'knowledge.research' && value.args.question_id === recovery);
  assert.equal(attempts.length, 3);
  assert.notEqual(attempts[0].operation_id, attempts[1].operation_id);
  assert.equal(attempts[1].operation_id, attempts[2].operation_id);

  await home.getByRole('button', { name: 'Tidal flow', exact: true }).click();
  await panel.getByRole('heading', { name: 'Tidal flow', exact: true }).waitFor();
  await panel.locator('.wiki-contents-name').getByText('Tidal ecology', { exact: true }).click();
  await panel.getByRole('heading', { name: 'Open questions', exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);

  if (process.env.AIM_1028_NEW_WIKI === '1') {
    await panel.getByRole('button', { name: '‹ Wikis' }).click();
    await panel.getByRole('button', { name: '＋ New wiki…' }).click();
    const dialog = page.getByRole('dialog', { name: 'New wiki' });
    await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
    await dialog.getByLabel('Name').fill('New marsh questions');
    await dialog.getByLabel('Question 1', { exact: true }).fill('When does the marsh flood?');
    await dialog.getByRole('button', { name: 'Create wiki' }).click();
    await panel.getByRole('heading', { name: 'New marsh questions', exact: true }).waitFor();
    await panel.locator('.research-home').getByRole('heading', { name: 'When does the marsh flood?' }).waitFor();
    assert.equal(await panel.locator('.wiki-page-body > .wiki-page-header').count(), 0,
      'New Wiki stays on the Research Home instead of opening its backing page');
  }

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  await phone.goto(origin + '/?topic=t1');
  await phone.locator('body[data-ready=true]').waitFor();
  await phone.getByRole('tab', { name: /^Knowledge/ }).click();
  await phone.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  await phone.getByRole('heading', { name: 'Open questions', exact: true }).waitFor();
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390);
  await phone.screenshot({ path: join(output, 'research-home-390-paper.png'), fullPage: true });
  process.stdout.write('Research Home lazy loading, sources, links, Frontier Keep and Drop, and retry passed.\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) throw Error(errors());
}
