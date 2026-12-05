import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { QuestionStates } from '../web/question-state.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'sheet-dossier.mjs', 'dossier-cover.mjs', 'cover-answers.mjs',
  'ask-choice-controls.mjs', 'question-state.mjs', 'reactions.mjs', 'sheet-dense.css']);
const runs = [], captures = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, target, expected, args) => api.command({ v: 1, instance_id: facts.instance_id,
    operation_id, kind, target, expected: { authority: { authority_id, authority_epoch }, ...expected }, args });
  const member = await command('workspace.member_set', '154-member', target, { workspace_revision: workspace.version }, { actor_id: facts.agent, present: true });
  const coordinator = await command('workspace.coordinator_set', '154-coordinator', target, { workspace_revision: member.result.version }, { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, command, topic: workspace.conversation_id };
}

const stands = 'Weekend station logs are in. The calibration handoff is still open.';
const wait = { text: 'Confirm the calibration handoff.', default: 'Continue with the existing calibration' };
const question = 'Which logs should we check first?';
const choices = ['Compare the weekend logs', 'Keep the existing check'];
const goAhead = 'May I share the weekend report?';

async function addDetails(facts, key, root, permission) {
  const cover = await facts.command('stack.cover', key + '-cover', { message_id: root }, { cover_revision: 0 },
    { nature: 'Question', stands, waiting: [wait] });
  assert.equal(cover.status, 'committed', JSON.stringify(cover));
  const ask = (suffix, body, args) => control({ method: 'agent_message', operation_id: key + '-' + suffix,
    topic_id: facts.topic, whole_topic: true, body, post_args: { reply_to: root,
      reply_without_quote: 'This follows up on the whole dossier.', addressees: [facts.actor], intent: 'ask', ...args } });
  const text = permission ? goAhead : question;
  const reply = await ask(permission ? 'go-ahead' : 'choice', text, {
    go_ahead: permission,
    ask_wait: { root_id: root, cover_revision: cover.result.cover_revision,
      questions: [{ actor_id: facts.actor, text, options: permission ? [] : choices,
        default: permission ? null : choices[1], reason: permission ? 'A go-ahead is required.' : null }] },
  });
  assert.equal(reply.status, 'committed', JSON.stringify(reply));
  return { root, ask: reply.result.message_id };
}

function scopedArchive(facts, cover) {
  const states = new QuestionStates('t1');
  states.archived = true;
  assert.equal(states.cover(cover, 't1').waiting.length, 0);
  assert.equal(states.cover(cover, facts.topic).waiting.length, cover.waiting.length);
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => run.errors.push(error.message));
  const commands = [], reads = [];
  page.on('request', request => {
    if (!request.url().endsWith('/api/view')) return;
    const value = request.postDataJSON();
    if (value?.name === 'topic_messages' && value.args.dossier_id) reads.push(value.args);
  });
  let ids;
  const permission = run.theme === 'dark';
  const label = run.route === 'workspace=w1' ? 'Outcome' : run.route === 'topic=archived-154' ? 'Archived topic' : 'Topic';
  const key = '154-' + [label, run.width, run.theme].join('-');
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    commands.push(command.kind);
    if (command.kind !== 'message.post') return route.continue();
    const response = await route.fetch();
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    ids = await addDetails(facts, key, receipt.result.message_id, permission);
    const { items } = await facts.api.view('topic_messages', { topic_id: facts.topic, dossier_id: ids.root, limit: 12 });
    scopedArchive(facts, items.find(item => item.id === ids.root).acts.cover);
    await route.fulfill({ response });
  });
  await page.goto(facts.origin + '/?' + run.route);
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const view = sheet.getByRole('region', { name: 'Posted dossier' });
  const articles = view.getByRole('article');
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  const field = sheet.locator('#inline-writing-body');
  await field.fill('Can we finish reviewing the station logs?');
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  await field.press('Meta+Enter');

  const cover = view.getByRole('note', { name: 'Dossier cover' });
  await cover.getByText(stands, { exact: true }).waitFor();
  await cover.getByText(wait.text, { exact: true }).waitFor();
  await cover.getByText(wait.default, { exact: true }).waitFor();
  assert.equal(await cover.getByText('Waits on you', { exact: true }).count(), 2);
  const linkedWait = cover.locator('.cover-wait').filter({ hasText: permission ? goAhead : question });
  const manualWait = cover.locator('.cover-wait').filter({ hasText: wait.text });
  assert.equal(await manualWait.getByRole('button').count(), 0);
  assert.equal(await linkedWait.getByRole('button').count(), permission ? 2 : 3);
  assert.equal(await articles.count(), 2);
  const askCard = articles.nth(1);
  const ask = askCard.getByRole('region', { name: 'Ask' });
  await ask.getByText('Waiting on you', { exact: true }).waitFor();
  if (permission) {
    await ask.getByText('✅ Go ahead', { exact: true }).waitFor();
    await ask.getByText("🚫 Don't", { exact: true }).waitFor();
  } else {
    await ask.getByText(choices[0], { exact: true }).waitFor();
    await ask.getByText('· default', { exact: true }).waitFor();
  }
  assert.equal(await ask.getByRole('button').count(), permission ? 2 : 3);
  const presentation = await view.evaluate(node => {
    const quiet = getComputedStyle(node.querySelector('.sheet-dossier-author')).color;
    const accent = getComputedStyle(node.querySelector('.answer-in-conversation')).color;
    const choices = [...node.querySelectorAll('span:is(.cover-answer,.reaction-choice,.ask-choice-chip)')];
    const waits = [...node.querySelectorAll('.topic-state.mine')];
    return { options: node.querySelectorAll(':is(.cover-answer,.reaction-choice,.ask-choice-chip)').length, waits: waits.length,
      quiet: choices.every(choice => {
        const style = getComputedStyle(choice);
        return style.color === quiet && style.borderTopWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
      }),
      accent: waits.every(wait => getComputedStyle(wait).borderTopColor === accent) };
  });
  assert.ok(presentation.options > 0 && presentation.waits > 0);
  assert.equal(presentation.quiet, true);
  assert.equal(presentation.accent, true);
  assert.equal(reads.length, 1, 'cover and Ask rows arrive with the dossier page');
  assert.equal(reads[0].dossier_id, ids.root);

  const link = where => where.getByRole('link', { name: 'Answer in Conversation', exact: true });
  const dest = node => node.getAttribute('href').then(href => new URL(href, facts.origin).searchParams);
  const coverIds = await Promise.all((await link(cover).all()).map(async anchor => (await dest(anchor)).get('message')));
  assert.deepEqual(coverIds, [ids.root]);
  const params = await dest(ask.locator('a.answer-in-conversation'));
  assert.equal(params.get('topic'), facts.topic);
  assert.equal(params.get('message'), ids.ask);
  assert.equal(params.get('land'), 'waiting');

  const capture = out + '/' + label + ' cover and asks ' + run.width + ' ' + run.theme + '.png';
  if (permission) await askCard.evaluate(node => {
    const scroll = node.closest('[data-dossier-scroll]');
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  });
  await page.screenshot({ path: capture, animations: 'disabled' });
  captures.push(capture);
  assert.equal(commands.filter(kind => kind === 'message.post').length, 1);
  assert.equal(commands.some(kind => ['message.answer', 'message.choose', 'stack.cover'].includes(kind)), false);

  if (run.width === 1280 && run.theme === 'dark' && label === 'Outcome') {
    await link(manualWait).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url => url.searchParams.get('topic') === facts.topic && url.searchParams.get('message') === ids.root);
  }
  assert.deepEqual(run.errors, []);
  run.reads = reads;
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  await control({ method: 'navigation_topics', topics: [{ id: 'archived-154', title: 'Archived source topic' }] });
  const archived = await control({ method: 'topic_state', operation_id: '154-archive-source', topic_id: 'archived-154', args: { archived: true } });
  assert.equal(archived.status, 'committed');
  const archiveContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const archive = { width: 1280, theme: 'light', route: 'topic=archived-154', errors: [] };
  runs.push(archive);
  try { await verify(archiveContext, facts, archive); archive.passed = true; }
  finally { await archiveContext.close(); }
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    for (const route of ['topic=t1', 'workspace=w1']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
      const run = { width, theme, route, errors: [] };
      runs.push(run);
      try { await verify(context, facts, run); run.passed = true; }
      finally { await context.close(); }
    }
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
console.log(runs.length + ' Chrome dossier cover and Ask runs passed');
