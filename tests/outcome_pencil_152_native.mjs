import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', side = 'head', only] = process.argv.slice(2);
const baseline = side === 'control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['outcome-pencil.mjs', 'inline-composer.mjs', 'pencil-keys.mjs', 'aim.css']);
const runs = [], captures = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { actor, authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, version, args) => api.command({ v: 1, instance_id: facts.instance_id,
    operation_id, kind, target, expected: { authority, workspace_revision: version }, args });
  const agent = facts.agent;
  const member = await command('workspace.member_set', '152-member', workspace.version, { actor_id: agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '152-coordinator', member.result.version, { actor_id: agent });
  assert.equal(coordinator.status, 'committed');
  await control({ method: 'navigation_topics', topics: [{ id: 'station-1580', title: 'Station notes' }, { id: 't-152-copper', title: 'Copper trail report' }] });
  return { ...facts, api, actor, authority, topic: workspace.conversation_id };
}

const copperTitle = sheet => sheet.getByRole('option').locator('strong', { hasText: /^Copper trail report$/ });

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const { origin, topic, api, instance_id, actor, authority } = facts;
  const touch = run.width === 390;
  const activate = node => touch ? node.tap() : node.click();
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), run.look);
  let leaving = false;
  page.on('pageerror', error => {
    if (engine === 'webkit' && leaving && /\/api\/(?:bootstrap|view) due to access control checks\.$/.test(error.message))
      console.log('Read cancelled during navigation', error.message);
    else run.errors.push(error.message);
  });
  const requests = [], posts = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) requests.push(request.postDataJSON());
    if (request.url().endsWith('/api/command') && request.postDataJSON().kind === 'message.post')
      posts.push(request.postDataJSON());
  });
  const visit = async query => {
    leaving = true;
    try {
      await page.goto(origin + '/?' + query);
      await page.locator('body[data-ready=true]').waitFor();
    } finally { leaving = false; }
    assert.equal(await page.locator('html').getAttribute('data-look'), run.look);
    assert.deepEqual(run.errors, []);
  };
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body:not([readonly])');
  const query = sheet.getByRole('combobox');
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const chip = sheet.locator('#inline-post-destination');
  const pencil = page.locator('#new-message');
  const capture = async label => {
    const path = out + '/' + run.width + '-' + run.look + '-' + label + '.png';
    await page.mouse.move(run.width - 3, 3);
    await page.screenshot({ path, animations: 'disabled' });
    captures.push({ label, path, width: run.width, look: run.look });
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
  };
  const pick = async () => {
    await field.fill('#copper');
    await activate(page.getByRole('listbox', { name: 'Topics and outcomes' }).getByRole('option', { name: /Copper trail report/ }).first());
    await chip.waitFor();
    assert.equal(await chip.getAttribute('aria-label'), 'Clear destination Isolated wiring › Copper trail report');
  };
  const publish = async (id, stage, rail = false) => {
    const before = posts.length, words = [stage, run.width, run.look].join(' '), url = page.url();
    await field.fill(words);
    await sheet.locator('#inline-send:enabled').waitFor();
    const answer = page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === 'message.post');
    if (touch) await activate(sheet.locator('#inline-send'));
    else await field.press('Meta+Enter');
    const receipt = await (await answer).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    assert.equal(posts.length, before + 1);
    const post = posts.at(-1);
    assert.equal(post.args.body, words);
    assert.equal(post.target.topic_id, id);
    assert.equal(post.expected.open_destination, id === topic ? 'conversation' : 'topic');
    assert.ok(post.expected.pencil_draft.id);
    if (rail) await sheet.waitFor({ state: 'detached' });
    else {
      const link = sheet.locator('#inline-post-destination-open');
      await link.waitFor();
      const href = new URL(await link.getAttribute('href'), origin);
      assert.equal(href.searchParams.get('topic'), id);
      assert.equal(href.searchParams.get('message'), receipt.result.message_id);
      assert.equal(href.searchParams.get('land'), 'dossier');
      assert.equal(await sheet.locator('#inline-save-state').textContent(), 'Sent to Isolated wiring › ' +
        (id === topic ? 'Conversation' : 'Copper trail report') + ' · Open dossier');
      await capture(stage);
    }
    assert.equal(page.url(), url);
    const messages = await api.view('topic_messages', { topic_id: id, limit: 30 });
    assert.equal(messages.items.find(item => item.id === receipt.result.message_id).body, words);
    run.sent.push({ stage, id, message: receipt.result.message_id });
  };
  try {
    await visit(baseline ? 'workspace=w1' : 'workspace=w1&legacy=1');
    run.served = await verifyPencilBuild(page, build);
    await page.getByRole('button', { name: 'New message', exact: true })
      .and(page.locator('#new-message[data-outcome-pencil]')).waitFor();
    await page.keyboard.press('Alt+KeyS');
    await query.waitFor();
    await page.keyboard.insertText('ß');
    assert.equal(await query.inputValue(), '');
    assert.equal(await tab('Search').getAttribute('aria-selected'), 'true');
    await activate(sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: 'Isolated wiring', exact: true }));
    await query.fill('copper');
    await copperTitle(sheet).first().waitFor();
    assert.equal(requests.some(request => request.name === 'editor_state'), false);
    assert.equal(requests.filter(request => request.name === 'search').at(-1).args.workspace_id, 'w1');
    await capture('search');
    await query.press('Alt+KeyD');
    assert.equal(await tab(baseline ? 'Conversation' : 'Dossier').getAttribute('aria-selected'), 'true');
    await field.waitFor();
    if (!baseline) {
      assert.deepEqual(await sheet.getByRole('tab').allTextContents(), ['Dossier', 'Search']);
      await chip.waitFor();
      assert.equal(await chip.locator('span').first().textContent(), 'New dossier in Isolated wiring › Conversation');
      await capture('default');
      await field.fill('Preserved during Search');
      await field.press('Shift+Tab');
      assert.equal(await tab('Search').getAttribute('aria-selected'), 'true');
      assert.equal(await query.isVisible(), true);
      assert.equal(await query.inputValue(), 'copper');
      await query.press('Alt+KeyM');
      assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
      assert.equal(await field.isVisible(), true);
      assert.equal(await field.inputValue(), 'Preserved during Search');
      await close();
      await activate(pencil);
      await field.waitFor();
      assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
      assert.equal(await field.inputValue(), 'Preserved during Search');
      await publish(topic, 'outcome-sent');
      await close();
      await activate(pencil);
      await field.waitFor();
      await activate(chip);
      await chip.waitFor({ state: 'hidden' });
      await field.fill('Choose a destination');
      assert.equal(await sheet.locator('#inline-send').isDisabled(), true);
      await pick();
      await capture('changed');
      await publish('t-152-copper', 'changed-sent');
    }
    await close();

    await visit('topic=station-1580');
    if (touch) await page.locator('#things-open').tap();
    await activate(pencil);
    await field.waitFor();
    run.tabs = await sheet.getByRole('tab').allTextContents();
    await capture('topic');
    if (!baseline) {
      assert.deepEqual(run.tabs, ['Dossier', 'Note', 'Search']);
      await field.press('Alt+KeyC');
      assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
    } else assert.ok(run.tabs.includes('Conversation'));
    await activate(tab('Note'));
    assert.equal(await tab('Note').getAttribute('aria-selected'), 'true');
    await activate(tab('Search'));
    await query.fill('copper');
    await copperTitle(sheet).first().waitFor();
    await activate(tab('Dossier'));
    await pick();
    await publish('t-152-copper', 'topic-sent');
    await close();
    const scope = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    for (const method of ['click', 'return']) {
      const openRail = page.locator('#rail-open[aria-expanded=false]');
      if (await openRail.isVisible()) await activate(openRail);
      const disclosure = scope.locator('.ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') await activate(disclosure);
      const row = scope.locator('a[data-topic-id="t-152-copper"]');
      if (method === 'click') await row.click({ modifiers: ['Meta', 'Shift'] });
      else {
        await row.hover();
        await page.keyboard.press('Shift+Meta+Enter');
      }
      await field.waitFor();
      assert.equal(await chip.getAttribute('aria-label'), 'Clear destination Isolated wiring › Copper trail report');
      await publish('t-152-copper', 'rail-' + method, true);
    }

    if (!baseline) {
      const key = JSON.stringify(['pencil-conversation', instance_id, actor, 'station-1580']);
      const old = { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'message.post',
        target: { topic_id: topic }, expected: { authority }, args: { body: 'Earlier question', attachments: [], quotes: [] } };
      const before = posts.length;
      assert.equal((await api.command(old)).status, 'committed');
      for (const confirmed of [true, false]) {
        if (!confirmed) old.operation_id = crypto.randomUUID();
        await page.evaluate(([key, old]) => sessionStorage.setItem(key, JSON.stringify(old)), [key, old]);
        const read = page.waitForResponse(r => r.url().endsWith('/api/view') &&
          r.request().postDataJSON().args?.operation_id === old.operation_id);
        await visit('topic=station-1580');
        await (await read).finished();
        if (touch) await page.locator('#things-open').tap();
        await activate(pencil);
        await field.waitFor();
        const warning = sheet.locator('#inline-earlier-post');
        if (confirmed) assert.equal(await warning.isVisible(), false);
        else {
          await warning.waitFor();
          assert.equal(await warning.textContent(), 'An earlier Conversation post could not be confirmed; check the Conversation.');
          assert.equal(await warning.getByRole('link').getAttribute('href'), '?conversation=w1');
          await capture('recovery');
        }
        assert.equal(await page.evaluate(k => sessionStorage.getItem(k), key), confirmed ? null : JSON.stringify(old));
        assert.equal(requests.filter(r => r.args?.operation_id === old.operation_id).length, 1);
        assert.equal(posts.length, before);
        if (confirmed) await close();
        else {
          leaving = true;
          try {
            await activate(warning.getByRole('link'));
            await page.locator('body[data-ready=true][data-outcome-conversation]').waitFor();
          } finally { leaving = false; }
          assert.equal(new URL(page.url()).searchParams.get('topic'), topic);
          assert.equal(posts.length, before);
        }
      }
    } else await visit('conversation=w1');
    await page.locator('body[data-outcome-conversation]').waitFor();
    assert.deepEqual(run.errors, []);
    await capture('standalone');
  } catch (error) {
    console.error(page.url(), run.errors, run.sent, await sheet.count() ? await sheet.innerText() : 'Closed');
    await capture('failure');
    throw error;
  }
}

async function missingConversation(facts) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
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
    assert.equal(await sheet.locator('#inline-post-destination').isVisible(), false);
    assert.equal(await sheet.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true);
    await sheet.getByRole('tab', { name: 'Search', exact: true }).click();
    await sheet.getByRole('combobox').fill('copper');
    await copperTitle(sheet).first().waitFor();
    assert.equal(reads.includes('editor_state'), false);
  } finally { await context.close(); }
}

try {
  const facts = await seed();
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    if (only && only !== width + '-' + look) continue;
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: look === 'paper' ? 'light' : 'dark', isMobile: width === 390, hasTouch: width === 390, reducedMotion: 'reduce' });
    const run = { width, look, sent: [], errors: [] };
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
console.log(`${runs.length} ${engine} outcome pencil runs passed, ${captures.length} previews written`);
