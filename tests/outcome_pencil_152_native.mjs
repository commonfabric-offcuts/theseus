import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { watchPencilLanding } from './fixtures/pencil_landing.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['outcome-pencil.mjs', 'inline-composer.mjs', 'pencil-keys.mjs', 'aim.css']);
const runs = [], captures = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, version, args) => api.command({ v: 1, instance_id: facts.instance_id,
    operation_id, kind, target, expected: { authority, workspace_revision: version }, args });
  const agent = 'fixture-notebook-agent';
  const member = await command('workspace.member_set', '152-member', workspace.version, { actor_id: agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '152-coordinator', member.result.version, { actor_id: agent });
  assert.equal(coordinator.status, 'committed');
  await control({ method: 'navigation_topics', topics: [{ id: 't-152-copper', title: 'Copper trail report' }] });
  return { ...facts, api, topic: workspace.conversation_id };
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => run.errors.push(error.message));
  const requests = [], commands = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) requests.push(request.postDataJSON());
    if (request.url().endsWith('/api/command')) commands.push(request.postDataJSON());
  });
  await page.goto(facts.origin + '/?workspace=w1');
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const field = sheet.locator('#inline-writing-body');
  const query = sheet.getByRole('combobox');
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const capture = async label => {
    const path = out + '/' + label + ' ' + run.width + ' ' + run.theme + '.png';
    await page.mouse.move(run.width - 3, 3);
    await page.screenshot({ path, animations: 'disabled' });
    captures.push({ label, path, width: run.width, theme: run.theme });
  };
  const pencil = page.getByRole('button', { name: 'New message', exact: true });
  await pencil.waitFor();
  assert.equal(await pencil.getAttribute('aria-label'), 'New message');
  await page.keyboard.press('Alt+s');
  await query.waitFor();
  await page.keyboard.insertText('ß');
  assert.equal(await query.inputValue(), '', 'the first shortcut consumes the Mac input tail');
  assert.deepEqual(await sheet.getByRole('tab').allTextContents(), ['Search', 'Conversation']);
  assert.equal(await tab('Search').getAttribute('aria-selected'), 'true');
  await sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring' }).click();
  await query.fill('copper');
  await sheet.getByRole('option').locator('strong').filter({ hasText: /^Copper trail report$/ }).waitFor();
  assert.equal(requests.some(request => request.name === 'editor_state'), false);
  const search = requests.filter(request => request.name === 'search');
  assert.equal(search.at(-1).args.workspace_id, 'w1');
  await capture('Search on the outcome');

  await query.press('Alt+d');
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  await sheet.getByText('To Isolated wiring · Conversation', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.getElementById('inline-writing-body').readOnly);
  const writing = `A question from the outcome pencil at ${run.width} ${run.theme}.`;
  await field.fill(writing);
  await field.press('Shift+Tab');
  assert.equal(await tab('Search').getAttribute('aria-selected'), 'true');
  assert.equal(await query.inputValue(), 'copper');
  await query.press('Alt+m');
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  assert.equal(await field.inputValue(), writing);
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  await capture('Conversation on the outcome');
  const landed = watchPencilLanding(page);
  await field.press('Meta+Enter');
  const { route: url } = await landed();
  assert.equal(url.searchParams.get('topic'), facts.topic);
  assert.equal(url.searchParams.get('land'), 'dossier');
  const posted = commands.filter(command => command.kind === 'message.post');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].target.topic_id, facts.topic);
  assert.equal(posted[0].args.body, writing);
  const messages = await facts.api.view('topic_messages', { topic_id: facts.topic, limit: 30 });
  assert.equal(messages.items.find(item => item.id === url.searchParams.get('message')).body, writing);
  await page.locator('#messages .message-card').filter({ hasText: writing }).first().waitFor();
  await page.goBack();
  await page.waitForURL(url => url.searchParams.get('workspace') === 'w1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.keyboard.press('Alt+c');
  await sheet.locator('#inline-writing-body:not([readonly])').waitFor();
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  assert.equal(await field.inputValue(), '');
  assert.equal(await sheet.locator('#inline-send').isDisabled(), true);
  assert.deepEqual(run.errors, []);
}

async function missingConversation(facts) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const reads = [];
    await page.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      if (!request) return route.continue();
      reads.push(request.name);
      if (request.name === 'conversation') {
        return route.fulfill({ json: { instance_id: facts.instance_id, conversation: null } });
      }
      if (request.name !== 'workspace') return route.continue();
      const response = await route.fetch();
      const value = await response.json();
      if (value.workspace?.id === 'w1') value.workspace.conversation_id = null;
      await route.fulfill({ response, json: value });
    });
    await page.goto(facts.origin + '/?workspace=w1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('button', { name: 'New message', exact: true }).click();
    const sheet = page.locator('#new-message-sheet');
    await sheet.getByText('This outcome has no Conversation.', { exact: true }).waitFor();
    assert.equal(await sheet.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true);
    await sheet.getByRole('tab', { name: 'Search', exact: true }).click();
    await sheet.getByRole('combobox').fill('copper');
    await sheet.getByRole('option').locator('strong').filter({ hasText: /^Copper trail report$/ }).waitFor();
    assert.equal(reads.includes('editor_state'), false);
  } finally { await context.close(); }
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
    const run = { width, theme, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    finally { await context.close(); }
  }
  await missingConversation(facts);
  runs.push({ name: 'Search with no Conversation', passed: true });
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, captures, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(`${runs.length} Chrome outcome pencil runs passed, ${captures.length} previews written`);
