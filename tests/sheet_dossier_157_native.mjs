import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'sheet-dossier.mjs', 'ask-choice-controls.mjs', 'reactions.mjs', 'sheet-dense.css']);
const runs = [], captures = [];
let browser;

const questionText = 'Which route should we check first?';
const options = ['Check the north route', 'Keep the usual route'];
const goAheadText = 'May I share the route report?';
const other = 'fixture-other-person';

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, target, args, expected = {}) =>
    api.command({ v: 1, instance_id: facts.instance_id, operation_id, kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected } });
  const member = await command('workspace.member_set', '157-member', target, { actor_id: facts.agent, present: true },
    { workspace_revision: workspace.version });
  assert.equal(member.status, 'committed');
  const second = await command('workspace.member_set', '157-other', target, { actor_id: other, present: true },
    { workspace_revision: member.result.version });
  assert.equal(second.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '157-coordinator', target, { actor_id: facts.agent },
    { workspace_revision: second.result.version });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, command, topic: workspace.conversation_id };
}

async function ask(facts, key, root, goAhead, recipient) {
  const cover = await facts.command('stack.cover', key + '-cover', { message_id: root },
    { nature: 'Decision', stands: 'The route review is ready.', waiting: [] }, { cover_revision: 0 });
  assert.equal(cover.status, 'committed');
  const words = goAhead ? goAheadText : questionText;
  const result = await control({ method: 'agent_message', operation_id: key + '-ask', topic_id: facts.topic, whole_topic: true,
    body: words, post_args: { reply_to: root, reply_without_quote: 'This follows up on the whole dossier.',
      addressees: [recipient], intent: 'ask', go_ahead: goAhead,
      ask_wait: { root_id: root, cover_revision: cover.result.cover_revision,
        questions: [{ actor_id: recipient, text: words, options: goAhead ? [] : options,
          default: goAhead ? null : options[1], reason: goAhead ? 'Sharing needs approval.' : null }] } } });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result.message_id;
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => run.errors.push(error.message));
  const label = run.route === 'workspace=w1' ? 'Outcome' : run.route === 'topic=archived-157' ? 'Archived source' : 'Topic';
  const key = ['157', label, run.width, run.theme, run.mode ?? 'active'].join('-');
  const commands = [];
  let askId = null, change = null, lostReceipt = null;
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    commands.push(command);
    if (run.mode === 'lost-go-ahead' && command.kind === 'message.answer' && !lostReceipt) {
      const response = await route.fetch();
      lostReceipt = await response.json();
      assert.equal(lostReceipt.status, 'committed');
      return route.abort('connectionreset');
    }
    if (run.mode === 'stale' && command.kind === 'message.choose' && !change) {
      change = await control({ method: 'agent_edit', sender: facts.agent, operation_id: key + '-edit', message_id: askId,
        body: '> This follows up on the whole dossier.\n\nWhich route should we walk together?' });
      assert.equal(change.status, 'committed', JSON.stringify(change));
    }
    return route.continue();
  });
  await page.goto(facts.origin + '/?' + run.route);
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const view = sheet.getByRole('region', { name: 'Posted dossier' });
  const field = sheet.locator('#inline-writing-body');
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  await field.fill('Can you finish the route review?');
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const posted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === 'message.post');
  await field.press('Meta+Enter');
  const post = await (await posted).json();
  assert.equal(post.status, 'committed');
  const root = post.result.message_id;
  askId = await ask(facts, key, root, run.goAhead, run.mode === 'ineligible' ? other : facts.actor);
  const panel = view.getByRole('region', { name: 'Ask', exact: true });
  await panel.waitFor();
  const cover = view.getByRole('note', { name: 'Dossier cover' });
  assert.equal(await cover.getByRole('button').count(), run.mode === 'ineligible' ? 0 : run.goAhead ? 2 : 3);

  if (run.mode === 'ineligible') {
    assert.equal(await panel.getByRole('button').count(), 0);
    assert.ok(await panel.getByText(run.goAhead ? 'Asks for a go-ahead' : options[0], { exact: true }).isVisible());
    assert.ok(commands.every(command => !['message.choose', 'message.answer'].includes(command.kind)));
    assert.deepEqual(run.errors, []);
    return;
  }

  const choice = run.goAhead ? (run.theme === 'dark' ? "🚫 Don't" : '✅ Go ahead') : options[0];
  const button = panel.getByRole('button', { name: choice, exact: true });
  await button.waitFor();
  assert.equal(await panel.getByRole('link', { name: 'Answer in Conversation' }).count(), 0);
  await panel.getByText('Waiting on you', { exact: true }).waitFor();
  if (run.mode === 'other') {
    const url = page.url();
    await panel.getByRole('button', { name: 'Other…', exact: true }).press('Enter');
    await page.waitForFunction(() => document.querySelector('.sheet-dossier-reply textarea')?.readOnly === false);
    assert.match(await view.locator('#inline-dossier-reply-target').innerText(), /Which route should we check first/);
    assert.equal(page.url(), url);
    assert.ok(commands.every(command => !['message.choose', 'message.answer'].includes(command.kind)));
    assert.deepEqual(run.errors, []);
    return;
  }

  const capture = out + '/' + label + ' answer ask ' + run.width + ' ' + run.theme + '.png';
  if (!run.mode && run.theme === 'light') {
    await button.scrollIntoViewIfNeeded();
    await page.screenshot({ path: capture, animations: 'disabled' });
    captures.push(capture);
  }

  if (run.mode === 'lost-go-ahead') {
    await button.press('Enter');
    await panel.getByRole('button', { name: choice, exact: true, pressed: true }).waitFor();
    await panel.getByText('Waiting on you', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(lostReceipt?.result?.message_id, askId);
    assert.equal(commands.filter(command => command.kind === 'message.answer').length, 1);
    assert.equal(await panel.locator('.sheet-go-ahead [role=status]').textContent(), '');
    const reply = await facts.api.view('source', { kind: 'message', id: lostReceipt.result.reply_id });
    assert.equal(reply.reply_to, askId);
    assert.equal(reply.topic_id, facts.topic);
    assert.deepEqual(run.errors, []);
    return;
  }

  const kind = run.goAhead ? 'message.answer' : 'message.choose';
  const acted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === kind);
  if (run.width === 390) await button.tap();
  else await button.press('Enter');
  const response = await acted;
  const request = response.request().postDataJSON();
  const receipt = await response.json();
  assert.deepEqual(request.target, { message_id: askId });
  assert.equal(commands.filter(command => command.kind === kind).length, 1);

  if (run.mode === 'stale') {
    assert.equal(receipt.status, 'rejected');
    assert.ok(['QUESTION_NOT_WAITING', 'REVISION_CONFLICT', 'CHOICE_REVISION_STALE'].includes(receipt.error.code), JSON.stringify(receipt));
    const message = await facts.api.view('source', { kind: 'message', id: askId });
    assert.ok(message.question.choice_rows.every(row => row.answer === null));
    assert.deepEqual(run.errors, []);
    return;
  }

  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  assert.equal(receipt.result.message_id, askId);
  const replyId = run.goAhead ? receipt.result.reply_id : receipt.result.choice.reply_id;
  const reply = await facts.api.view('source', { kind: 'message', id: replyId });
  assert.equal(reply.reply_to, askId);
  assert.equal(reply.topic_id, facts.topic);
  if (run.goAhead) {
    assert.equal(request.expected.message_revision, 1);
    assert.equal(request.args.answer, run.theme === 'dark' ? 'no' : 'yes');
    await panel.getByRole('button', { name: choice, exact: true, pressed: true }).waitFor();
  } else {
    assert.equal(request.args.ordinal, 0);
    await panel.getByText('✓ ' + choice, { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: choice }).count(), 0);
  }
  await panel.getByText('Waiting on you', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await sheet.evaluate(node => node.open), true);
  if (!run.mode && run.theme === 'dark') {
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: capture, animations: 'disabled' });
    captures.push(capture);
  }
  assert.deepEqual(run.errors, []);
  run.answer = { kind, askId, replyId };
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const variants = [390, 1280].flatMap(width => ['light', 'dark'].flatMap(theme =>
    ['topic=t1', 'workspace=w1'].map((route, index) => ({ width, theme, route, goAhead: (theme === 'dark') === Boolean(index) }))));
  await control({ method: 'navigation_topics', topics: [{ id: 'archived-157', title: 'Archived source topic' }] });
  const archived = await control({ method: 'topic_state', operation_id: '157-archive', topic_id: 'archived-157', args: { archived: true } });
  assert.equal(archived.status, 'committed');
  const extras = [
    { width: 1280, theme: 'light', route: 'topic=archived-157', goAhead: true, mode: 'archived-source' },
    { width: 1280, theme: 'light', route: 'workspace=w1', goAhead: true, mode: 'ineligible' },
    { width: 1280, theme: 'light', route: 'topic=t1', goAhead: false, mode: 'stale' },
    { width: 1280, theme: 'dark', route: 'workspace=w1', goAhead: false, mode: 'other' },
    { width: 1280, theme: 'light', route: 'topic=t1', goAhead: true, mode: 'lost-go-ahead' },
  ];
  const cases = process.env.AIM_LOST_GO_AHEAD_ONLY ? extras.filter(test => test.mode === 'lost-go-ahead')
    : process.env.AIM_ONE_ASK_CASE ? variants.slice(0, 2) : [...variants, ...extras];
  for (const variant of cases) {
    const context = await browser.newContext({ viewport: { width: variant.width, height: variant.width === 390 ? 844 : 900 },
      colorScheme: variant.theme, hasTouch: variant.width === 390, reducedMotion: 'reduce' });
    const run = { ...variant, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    finally { await context.close(); }
  }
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
console.log(runs.length + ' Chrome hosted Ask cases passed');
