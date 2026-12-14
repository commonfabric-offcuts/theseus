import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE || 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-proposed-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const receipts = [], reads = [], modules = [], pageErrors = [];
const report = { engine, receipts, reads, modules, pageErrors };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const notebook = 'wiki-proposed-notebook';
  const pageSource = await control({ method: 'agent_page', operation_id: notebook, item_id: notebook,
    topic_id: 't1', title: 'Travel notes', body: 'Planning\nThe earlier trip took a train.' });
  assert.equal(pageSource.status, 'committed');
  const { wiki, source, facts } = await control({ method: 'wiki_proposed_setup', notebook });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path.endsWith('/wiki-proposed.mjs')) modules.push(path);
  });
  page.on('response', async response => {
    if (!response.url().endsWith('/api/command')) return;
    const request = response.request().postDataJSON();
    if (/^knowledge\.(record|dismiss|keep)/.test(request.kind)) {
      const result = await response.json();
      receipts.push({ kind: request.kind, status: result.status, id: request.operation_id });
    }
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(reads.filter(name => name === 'knowledge_proposed').length, 0);
  assert.deepEqual(modules, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Rivera household', exact: true }).click();
  const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
  const badge = count => rail.getByRole('button', { name: '✦ Proposed · ' + count, exact: true });
  await badge(2).waitFor();
  assert.equal(reads.filter(name => name === 'knowledge_proposed').length, 0);
  assert.deepEqual(modules, []);
  await badge(2).click();
  const queue = page.locator('.wiki-proposal-queue');
  const select = text => queue.getByRole('checkbox', { name: 'Select ' + text, exact: true });
  const selectEarlier = select('The earlier trip took a train.');
  const selectRecord = select('Sam drove to the coast.');
  const selectAside = select('Sam stopped at the old bridge.');
  await selectRecord.waitFor();
  assert.equal(modules.length, 1);
  assert.equal(await selectEarlier.count(), 0, 'Tonight begins at the keeper’s last run');
  assert.equal(await queue.getByRole('link', { name: 'open dossier ↗' }).getAttribute('href'),
    '?topic=t1&message=' + source);
  await queue.getByRole('button', { name: 'All', exact: true }).click();
  await selectEarlier.waitFor();
  assert.equal(await queue.getByRole('link', { name: 'from this page ↗' }).getAttribute('href'),
    '?topic=t1&page=' + notebook + '&revision=1');
  await queue.getByRole('button', { name: '1 set aside · show', exact: true }).click();
  await queue.getByText('Outside Keeps', { exact: true }).waitFor();
  await queue.getByRole('button', { name: 'Keep this' }).click();
  await selectAside.waitFor();
  await badge(3).waitFor();
  await queue.getByRole('button', { name: /set aside ·/ }).waitFor({ state: 'hidden' });

  await selectRecord.check();
  await queue.getByRole('button', { name: 'Record selected', exact: true }).click();
  await badge(2).waitFor();
  await selectRecord.waitFor({ state: 'detached' });
  const pageName = rail.getByRole('button', { name: /^Sam Rivera/ });
  await pageName.click();
  const frame = page.locator('.wiki-page-body');
  await frame.getByRole('button', { name: 'Sam drove to the coast.', exact: true }).waitFor();
  const recorded = await control({ method: 'agent_view', actor, name: 'knowledge_proposed', args: { wiki_id: wiki } });
  assert.equal(recorded.count, 2);
  assert(!recorded.groups.some(group => group.facts.some(fact => fact.fact_id === facts.record)));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await badge(3).waitFor();
  await badge(3).click();
  await queue.getByRole('button', { name: 'All', exact: true }).click();
  await selectRecord.waitFor();
  await selectRecord.check();
  await queue.getByRole('button', { name: 'Record selected', exact: true }).click();
  await badge(2).waitFor();
  await selectRecord.waitFor({ state: 'detached' });

  await selectEarlier.check();
  await queue.getByRole('button', { name: 'Dismiss', exact: true }).click();
  const dismissal = 'Duplicate of the field notes. ' + 'The archived survey already records this observation. '.repeat(3).trim();
  const reason = queue.getByRole('textbox', { name: 'Reason for setting aside' });
  await reason.pressSequentially(dismissal);
  assert.equal(await reason.inputValue(), dismissal);
  await queue.getByRole('button', { name: 'Set aside', exact: true }).click();
  await badge(1).waitFor();
  await selectEarlier.waitFor({ state: 'detached' });
  await queue.getByRole('button', { name: '1 set aside · show', exact: true }).click();
  await queue.getByText(dismissal, { exact: true }).waitFor();

  await page.evaluate(() => window.scrollTo(0, 0));
  const layout = () => queue.evaluate(node => {
    const box = node.getBoundingClientRect();
    const wide = node.scrollWidth > node.clientWidth;
    return { x: box.x, width: box.width, wide };
  });
  const black = await layout();
  await page.screenshot({ path: join(output, 'proposed-black.png'), fullPage: true });
  await page.evaluate(() => { document.documentElement.dataset.look = 'paper'; });
  const paper = await layout();
  assert.deepEqual(paper, black);
  assert.equal(paper.wide, false);
  await page.screenshot({ path: join(output, 'proposed-paper.png'), fullPage: true });

  await selectAside.check();
  await queue.getByRole('button', { name: 'Record selected', exact: true }).click();
  const setAsideEntry = rail.getByRole('button', { name: 'Set-aside facts', exact: true });
  await setAsideEntry.waitFor();
  await pageName.click();
  await queue.waitFor({ state: 'detached' });
  await setAsideEntry.click();
  await queue.getByText(dismissal, { exact: true }).waitFor();
  await queue.getByRole('button', { name: 'Keep this' }).click();
  await selectEarlier.waitFor();
  await badge(1).waitFor();
  await setAsideEntry.waitFor({ state: 'hidden' });

  await page.getByRole('tab', { name: /^Feed/ }).click();
  await queue.waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  report.layout = { black, paper };
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  assert.equal(report.fixtureExit.code, 0, report.fixtureErrors);
}
