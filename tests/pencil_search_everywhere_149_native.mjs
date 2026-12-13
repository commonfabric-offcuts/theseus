// Browser checks for crossing outcomes and opening exact results in a new tab.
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
const build = pencilBuild(['pencil-search.mjs', 'inline-composer.mjs', 'topic-navigation.mjs', 'sheet-dense.css']);
const runs = [], captures = [];
const other = 'w-149-other', otherTopic = 't-149-other';
const card = { id: 'c-' + '3'.repeat(32), aliases: [], color: null };
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const receipt = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: '149-new-workspace',
    kind: 'workspace.create', target: {}, expected: { authority: { authority_id, authority_epoch } },
    args: { id: other, title: 'Beyond this outcome', team: [] } });
  assert.equal(receipt.status, 'committed');
  await control({ method: 'navigation_topics', topics: [{ id: otherTopic, workspace_id: other, title: 'Farharbor readings' },
    { id: 't-149-directory', workspace_id: other, title: 'Fixture-outside readings' }] });
  const { workspace } = await api.view('workspace', { workspace_id: 'w1' });
  const member = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: '149-current-team',
    kind: 'workspace.member_set', target: { workspace_id: 'w1' },
    expected: { authority: { authority_id, authority_epoch }, workspace_revision: workspace.version },
    args: { actor_id: 'fixture-notebook-agent', present: true } });
  assert.equal(member.status, 'committed');
  await control({ method: 'agent_message', sender: 'person', whole_topic: true,
    operation_id: '149-other-dossier', topic_id: otherTopic, body: 'A driftwatch datum beyond the harbor.' });
  await control({ method: 'agent_page', operation_id: '149-deck', item_id: 'n-149-deck', topic_id: 't1',
    title: 'Survey notebook', body: '## Tidal notes\n\nA saltmarsh reading.\n\n<!-- theseus-card: ' + JSON.stringify(card) + ' -->' });
  return facts.origin;
}

async function verify(context, origin, run) {
  const page = await context.newPage(), calls = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => run.errors.push(error.message));
  page.on('request', request => {
    if (!request.url().includes('/api/view')) return;
    const body = request.postDataJSON();
    if (body?.name === 'search') calls.push(body.args);
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  await page.locator('#new-message').click();
  const sheet = page.locator('#new-message-sheet');
  const field = sheet.locator('#inline-writing-body');
  await field.fill('A draft that must stay here.');
  await sheet.getByRole('tab', { name: 'Search' }).click();
  const query = sheet.locator('#inline-search-query');
  const scopeLine = sheet.locator('#inline-search-scope');
  const scope = name => sheet.getByRole('option', { name, exact: true });
  const result = words => sheet.getByRole('option').filter({ hasText: words });
  const selected = () => query.getAttribute('aria-activedescendant');
  const capture = async label => {
    await page.mouse.move(run.width - 3, 3);
    const path = out + '/' + label + ' ' + run.width + ' ' + run.theme + '.png';
    await page.screenshot({ path, animations: 'disabled' });
    captures.push({ label, path, width: run.width, theme: run.theme });
  };

  await sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }).click();
  await query.fill('farharbor');
  await sheet.locator('#inline-search-status').filter({ hasText: 'Nothing in Isolated wiring matches "farharbor".' }).waitFor();
  assert.equal(await scopeLine.isVisible(), false);
  const everywhere = scope('Search everywhere');
  assert.equal(await selected(), await everywhere.getAttribute('id'));
  await capture('Search everywhere from no matches');
  await query.press('Enter');
  const farharbor = result('Farharbor readings');
  await farharbor.waitFor();
  assert.equal(await sheet.getByRole('button', { name: /^All my outcomes/ }).getAttribute('aria-pressed'), 'true');
  assert.equal(await farharbor.locator(':scope > span').first().textContent(), 'Beyond this outcome');
  assert.equal(await query.inputValue(), 'farharbor');
  assert.equal(await query.getAttribute('aria-label'), 'Search everywhere');
  assert.equal(await selected(), await farharbor.getAttribute('id'));
  await capture('Results across outcomes');

  const opened = context.waitForEvent('page');
  await query.press('Meta+Enter');
  const topicTab = await opened;
  await topicTab.waitForURL(url => url.searchParams.get('topic') === otherTopic);
  await topicTab.locator('body[data-ready=true]').waitFor();
  assert.equal(await topicTab.evaluate(() => window.opener === null), true);
  assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');
  assert.equal(await sheet.evaluate(node => node.open), true);
  assert.equal(await field.inputValue(), 'A draft that must stay here.');
  await topicTab.close();

  await query.press('ArrowUp');
  assert.equal(await selected(), await scope('Search this outcome').getAttribute('id'));
  await query.press('Enter');
  await everywhere.waitFor();
  assert.equal(await scopeLine.isVisible(), false);
  assert.equal(await query.inputValue(), 'farharbor');
  assert.equal(await query.getAttribute('aria-label'), 'Search this outcome');
  assert.deepEqual(calls.slice(0, 3).map(call => [call.query, call.workspace_id ?? null, call.everywhere === true]),
    [['farharbor', 'w1', false], ['farharbor', null, true], ['farharbor', 'w1', false]]);

  const teamReads = [];
  await context.route('**/api/view', route => {
    const body = route.request().postDataJSON();
    if (body?.name === 'workspace_members' && body.args.workspace_id !== 'w1') {
      teamReads.push(body.args.workspace_id);
      return route.fulfill({ status: 503, json: { error: { code: 'FIXTURE_TEAM_TIMEOUT', message: 'Team lookup timed out.' } } });
    }
    return route.continue();
  });
  await query.fill('fixture-outside');
  await everywhere.waitFor();
  await query.press('Enter');
  const directory = result('fixture-outside-agent');
  await result('Fixture-outside readings').waitFor();
  await directory.waitFor();
  assert.equal(await directory.locator(':scope > span').first().textContent(), 'People directory');
  assert.deepEqual(teamReads, []);
  await capture('Directory result alongside topic');
  const openedDirectory = context.waitForEvent('page');
  await query.press('Meta+Enter');
  const directoryTab = await openedDirectory;
  await directoryTab.waitForURL(url => url.searchParams.get('workspace') === 'w1' &&
    url.searchParams.get('person') === 'fixture-outside-agent');
  await directoryTab.locator('body[data-ready=true]').waitFor();
  await directoryTab.locator('#app-status').filter({ hasText: 'No Team entry is available for this person.' }).waitFor();
  assert.deepEqual(teamReads, []);
  await directoryTab.close();

  await query.fill('fixture-notebook-agent');
  const person = result('fixture-notebook-agent');
  await person.waitFor();
  assert.equal(await person.locator(':scope > span').first().textContent(), 'Isolated wiring');
  const openedTeam = context.waitForEvent('page');
  await query.press('Meta+Enter');
  const teamTab = await openedTeam;
  await teamTab.waitForURL(url => url.searchParams.get('workspace') === 'w1' && url.searchParams.get('person') === 'fixture-notebook-agent');
  await teamTab.locator('.outcome-agent[data-actor-id="fixture-notebook-agent"]:focus').waitFor();
  await teamTab.close();

  await query.fill('saltmarsh');
  const notebookCard = result('Tidal notes');
  await notebookCard.waitFor();
  assert.equal(await notebookCard.locator(':scope > span').first().textContent(), 'Isolated wiring');
  const openedCard = context.waitForEvent('page');
  await query.press('Meta+Enter');
  const cardTab = await openedCard;
  await cardTab.waitForURL(url => url.searchParams.get('cards') === 'n-149-deck' && url.searchParams.get('card') === card.id);
  await cardTab.locator('.deck-card[aria-current=true]').filter({ hasText: 'Tidal notes' }).waitFor();
  await cardTab.close();

  await query.fill('driftwatch');
  const dossier = sheet.getByRole('group', { name: /^Dossiers/ }).getByRole('option');
  await dossier.waitFor();
  assert.match(await dossier.locator(':scope > span').first().textContent(), /^Beyond this outcome › Farharbor readings/);
  assert.deepEqual(run.errors, []);
  run.requests = calls;
}

try {
  const origin = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
      const run = { width, theme, errors: [] };
      runs.push(run);
      try { await verify(context, origin, run); run.passed = true; }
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
