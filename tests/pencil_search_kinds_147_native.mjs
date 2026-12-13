// Result destinations in the topic pencil, through an isolated Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['pencil-search.mjs', 'app.mjs', 'topic-navigation.mjs', 'outcome-page-layout.mjs']);
const runs = [];
const captures = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, init) => fetch(new URL(url, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const workspace_id = 'w1';
  const link = facts.origin + '/fixture-equipment-catalog';
  assert.equal((await api.command({
    v: 1, instance_id: facts.instance_id, operation_id: 'search-147-link', kind: 'workspace.link_set',
    target: { workspace_id }, expected: { authority: { authority_id, authority_epoch }, link_revision: 0 },
    args: { url: link, title: 'Outside equipment catalog', removed: false },
  })).status, 'committed');
  await control({ method: 'outcome_change', sender: 'fixture-person', operation_id: 'search-147-team',
    workspace_id, member: 'fixture-outside-agent', present: true });
  await control({ method: 'outcome_reference', operation_id: 'search-147-page', item_id: 'n-147-page',
    title: 'Outside instrument log', body: 'Overview of fieldwork.' });
  const card = { id: 'c-' + '2'.repeat(32), aliases: [], color: null };
  const earlier = { ...card, id: 'c-' + '1'.repeat(32) };
  await control({ method: 'agent_page', operation_id: 'search-147-card', item_id: 'n-147-card', topic_id: 't1',
    title: 'Trail register', body: [
      '## First samples', '', 'An earlier pass.', '', `<!-- theseus-card: ${JSON.stringify(earlier)} -->`, '',
      '## **Collected specimens**', '', 'The outside set includes **cobaltfern**.', '', `<!-- theseus-card: ${JSON.stringify(card)} -->`,
    ].join('\n') });
  const release = await control({ method: 'agent_message', sender: 'person', whole_topic: true,
    operation_id: 'search-147-protocol-dossier', body: 'Release checks for today.' });
  await control({ method: 'agent_message', sender: 'person', reply_to: release.result.message_id,
    operation_id: 'search-147-protocol-reply', reply_without_quote: 'This fixture adds a link to check.',
    body: 'Read the [release protocol](https://example.com/docs) first.' });
  await control({ method: 'outcome_reference', operation_id: 'search-147-capacity', item_id: 'n-147-capacity',
    title: 'Allocation settings', body: 'Run `MAX__CAPACITY` before the next batch.' });
  const file = await control({ method: 'agent_message', sender: 'person', source: 'topic',
    operation_id: 'search-147-file', body: 'A sheet from the expedition.',
    attachments: [{ name: 'outside-checklist.png', png: [32, 24] }] });
  assert.equal(file.status, 'committed');
  return { origin: facts.origin, link, fileMessage: file.result.message_id, workspace_id };
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => run.errors.push(error.message));
  await context.route(facts.link, route => route.fulfill({ contentType: 'text/html', body: '<title>Equipment catalog</title>' }));
  await page.goto(facts.origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const search = sheet.getByRole('combobox');
  const options = sheet.getByRole('option');
  const notebook = page.locator('#notebook-sheet-dialog');
  const searchFor = async words => {
    if (!await sheet.evaluate(node => node.open)) await page.locator('#new-message').click();
    await sheet.getByRole('tab', { name: 'Search', exact: true }).click();
    await sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }).click();
    await search.fill(words);
  };
  const capture = async label => {
    await page.mouse.move(run.width - 3, 3);
    const path = out + '/' + label + ' ' + run.width + ' ' + run.theme + '.png';
    await page.screenshot({ path, animations: 'disabled' });
    captures.push({ label, path, width: run.width, theme: run.theme });
  };
  await searchFor('outside');
  await options.filter({ hasText: 'Outside equipment catalog' }).waitFor();
  assert.ok((await options.allTextContents()).some(text => text.includes('Notebook page')));
  assert.ok((await options.allTextContents()).some(text => text.includes('Notebook card')));
  assert.ok((await options.allTextContents()).some(text => text.includes('outside-checklist.png')));
  assert.ok((await options.allTextContents()).some(text => text.includes('fixture-outside-agent')));
  await capture('More search results');

  await search.fill('instrument log');
  const pageResult = options.filter({ hasText: 'Outside instrument log' });
  await pageResult.waitFor();
  assert.equal(await pageResult.locator('span').textContent(), 'Overview of fieldwork.');
  await pageResult.click();
  await notebook.locator('#notebook-sheet-title').filter({ hasText: 'Outside instrument log' }).waitFor();
  await notebook.locator('.notebook-sheet-close').click();

  await searchFor('cobaltfern');
  const cardResult = options.filter({ hasText: 'Notebook card' });
  await cardResult.waitFor();
  assert.equal(await cardResult.locator('strong').textContent(), 'Collected specimens');
  assert.match(await cardResult.locator('span').textContent(), /^Trail register · .*includes cobaltfern/);
  assert.equal(await cardResult.locator('mark').textContent(), 'cobaltfern');
  assert.doesNotMatch(await cardResult.textContent(), /#{1,6}|\*\*/);
  await capture('Notebook card search result');
  await search.press('Enter');
  await notebook.locator('.deck-card[aria-current=true]').filter({ hasText: 'Collected specimens' }).waitFor();
  await notebook.locator('.notebook-sheet-close').click();

  await searchFor('checklist');
  await options.filter({ hasText: 'outside-checklist.png' }).click();
  await page.locator(`[data-id="${facts.fileMessage}"]:focus`).waitFor();

  await searchFor('equipment catalog');
  const linkResult = options.filter({ hasText: 'Outside equipment catalog' });
  await linkResult.waitFor();
  assert.equal(await linkResult.locator('span').textContent(), new URL(facts.link).host);
  const opened = context.waitForEvent('page');
  await search.press('Enter');
  const linked = await opened;
  await linked.waitForURL(facts.link);
  assert.equal(await linked.evaluate(() => window.opener === null), true);
  await linked.close();
  assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');

  await searchFor('protocol');
  const linkedWords = options.filter({ hasText: 'Release checks for today.' });
  await linkedWords.waitFor();
  const linkMarks = await linkedWords.locator('mark').allTextContents();
  await searchFor('capacity');
  const codeWords = options.filter({ hasText: 'Allocation settings' });
  await codeWords.waitFor();
  assert.deepEqual([linkMarks, await codeWords.locator('span').textContent(), await codeWords.locator('mark').allTextContents()],
    [['protocol'], 'Run MAX__CAPACITY before the next batch.', ['CAPACITY']]);

  await searchFor('fixture-outside');
  assert.equal(await page.locator('#participants').getByText('fixture-outside-agent', { exact: true }).count(), 0);
  await options.filter({ hasText: 'fixture-outside-agent' }).click();
  await page.waitForURL(url => url.searchParams.get('workspace') === facts.workspace_id &&
    url.searchParams.get('person') === 'fixture-outside-agent');
  await page.locator('.outcome-agent[data-actor-id="fixture-outside-agent"]:focus').waitFor();
  assert.deepEqual(run.errors, []);
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
      const run = { width, theme, errors: [] };
      runs.push(run);
      try { await verify(context, facts, run); run.passed = true; }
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
