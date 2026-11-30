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
const build = pencilBuild(['app.mjs', 'inline-composer.mjs', 'outcome-pencil.mjs', 'pencil-conversation.mjs', 'sheet-dossier.mjs', 'sheet-dense.css']);
const runs = [], captures = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority } = await api.bootstrap();
  const { workspace } = await api.view('workspace', { workspace_id: 'w1' });
  const command = (kind, operation_id, version, args) => api.command({ v: 1, instance_id: facts.instance_id,
    operation_id, kind, target: { workspace_id: 'w1' },
    expected: { authority: { authority_id: authority.authority_id, authority_epoch: authority.authority_epoch }, workspace_revision: version }, args });
  const member = await command('workspace.member_set', '153-member', workspace.version, { actor_id: facts.agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '153-coordinator', member.result.version, { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, topic: workspace.conversation_id };
}

const settle = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

async function verify(context, facts, run, route) {
  const page = await context.newPage();
  page.setDefaultTimeout(9500);
  const commands = [], reads = [];
  page.on('pageerror', error => run.errors.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/view')) return;
    const data = request.postDataJSON();
    if (data?.name === 'topic_messages' && data.args.dossier_id) reads.push(data.args);
  });
  await page.addInitScript(() => {
    const hasFocus = document.hasFocus.bind(document);
    document.hasFocus = () => window.dossierFocus ?? hasFocus();
    Object.defineProperty(document, 'visibilityState', { get: () => window.dossierVisibility ?? 'visible' });
  });
  const question = 'Could we check the instrument logs for Sunday morning?';
  const passage = 'the instrument logs for Sunday morning';
  const label = route === 'workspace=w1' ? 'Outcome' : 'Topic';
  const key = [label, run.width, run.theme].join('-');
  let rootId, expected, posts = 0;
  const oldest = 'The earliest extra reply was before this page.';
  const retryFirst = label === 'Topic' && run.width === 390 && run.theme === 'light';
  let refused = false;
  const expectedReads = retryFirst ? 2 : 1;
  if (retryFirst) await page.route('**/api/view', async intercepted => {
    const data = intercepted.request().postDataJSON();
    if (refused || data?.name !== 'topic_messages' || !data.args.dossier_id) return intercepted.continue();
    refused = true;
    return intercepted.fulfill({ json: { instance_id: facts.instance_id, error: { code: 'FORBIDDEN', message: 'Fixture refuses the first read.' } } });
  });
  await page.route('**/api/command', async intercepted => {
    const command = intercepted.request().postDataJSON();
    if (command?.kind === 'topic.read_through' && command.target.topic_id === facts.topic) commands.push(command.args);
    if (command?.kind !== 'message.post') return intercepted.continue();
    const response = await intercepted.fetch();
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    const posted = receipt.result.message_id;
    if (++posts === 2) {
      for (let i = 0; i < 12; i++) await control({ method: 'agent_message', operation_id: key + '-older-' + i,
        topic_id: facts.topic, reply_to: posted, addressees: [facts.actor],
        body: i === 0 ? oldest : 'An extra reply for the next page, number ' + (i + 1),
        reply_without_quote: 'These details add to the whole question.' });
      return intercepted.fulfill({ response });
    }
    rootId = posted;
    const send = async (name, body, extra = {}) => {
      const answer = await control({ method: 'agent_message', operation_id: key + '-' + name, topic_id: facts.topic,
        reply_to: rootId, addressees: [facts.actor], body, ...extra });
      return answer.result.message_id;
    };
    const first = await send('first', 'I checked the logs. **Sunday’s run** has the missing measurements.', { reply_passage: {
      source: { kind: 'message', id: rootId, revision: 1 }, start: question.indexOf(passage), end: question.indexOf(passage) + passage.length,
    } });
    const unrelated = await send('unrelated', 'This belongs to another dossier.', { whole_topic: true, sender: 'person', post_args: {} });
    const tall = await send('tall', Array.from({ length: 21 }, (_, i) => 'Measurement ' + (i + 1) + ' matched its expected range.').join('\n\n'), { reply_without_quote: 'The full comparison follows.' });
    const own = await send('own', 'My own note in the same dossier.', { sender: 'person', addressees: [] });
    const last = await send('last', 'I’ll file the last measurement this afternoon.', { reply_without_quote: 'A follow-up for the whole question.' });
    const attachment = await send('attachment', '', { reply_without_quote: 'The attached log is the answer.',
      attachments: [{ name: 'station-log.png', png: [24, 15] }] });
    const { items } = await facts.api.view('topic_messages', { topic_id: facts.topic, dossier_id: rootId, limit: 12 });
    const seq = id => items.find(item => item.id === id)?.seq;
    expected = { first: seq(first), tall: seq(tall), last: seq(last), own: seq(own), attachment: seq(attachment) };
    assert.equal(seq(unrelated), undefined);
    await intercepted.fulfill({ response });
  });
  await page.goto(facts.origin + '/?' + route);
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const view = sheet.getByRole('region', { name: 'Posted dossier' });
  const scroll = view.getByRole('region', { name: 'Dossier messages' });
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const field = sheet.locator('#inline-writing-body');
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await tab('Conversation').click();
  await field.fill(question);
  await page.evaluate(() => { window.dossierFocus = false; });
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  await field.press('Meta+Enter');
  const open = sheet.getByRole('link', { name: 'Open in Conversation', exact: true });
  await open.waitFor();
  if (retryFirst) {
    await view.getByText('The dossier could not be read.', { exact: true }).waitFor();
    await view.getByRole('button', { name: 'Try again', exact: true }).focus();
    await page.keyboard.press('Enter');
  }
  await scroll.getByText('Sunday’s run', { exact: true }).waitFor();
  assert.equal(await scroll.locator('strong').textContent(), 'Sunday’s run');
  assert.equal(await scroll.getByRole('article').count(), 6);
  assert.equal(await scroll.locator('.sheet-dossier-author time[datetime]').count(), 6);
  assert.ok((await scroll.locator('.sheet-dossier-author').allTextContents()).every(words => words.includes(' · ')));
  assert.equal(await scroll.getByText('This belongs to another dossier.').count(), 0);
  assert.equal(reads.length, expectedReads);
  for (const { topic_id, dossier_id, limit } of reads)
    assert.deepEqual({ topic_id, dossier_id, limit }, { topic_id: facts.topic, dossier_id: rootId, limit: 12 });
  assert.equal(new URL(await open.getAttribute('href'), facts.origin).searchParams.get('message'), rootId);
  await settle(page);
  assert.deepEqual(commands, [], 'an unfocused tab reads nothing');

  await tab('Search').click();
  await page.evaluate(() => { window.dossierFocus = true; window.dispatchEvent(new Event('focus')); });
  assert.equal(await view.isVisible(), false);
  await settle(page);
  assert.deepEqual(commands, [], 'another pencil mode reads nothing');

  await page.evaluate(() => { window.dossierVisibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
  await tab('Conversation').click();
  await view.waitFor();
  await settle(page);
  assert.deepEqual(commands, [], 'a hidden tab reads nothing');

  await page.evaluate(() => { window.dossierVisibility = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
  await settle(page);
  assert.equal(commands.some(command => command.seq === expected.first), true);
  assert.equal(commands.some(command => command.seq === expected.last), false, 'the first view leaves an off-screen reply unread');
  const capture = out + '/' + label + ' dossier ' + run.width + ' ' + run.theme + '.png';
  await page.screenshot({ path: capture, animations: 'disabled' });
  captures.push(capture);

  const articles = scroll.getByRole('article');
  await articles.nth(2).evaluate(node => {
    const scroll = node.closest('[data-dossier-scroll]');
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.clientHeight / 3;
  });
  await settle(page);
  assert.equal(commands.some(command => command.seq === expected.tall), true, 'the tall reply crosses the scroller midpoint');
  assert.equal(commands.some(command => command.seq === expected.last), false);
  await page.keyboard.press('Escape');
  await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
  await settle(page);
  assert.equal(commands.some(command => command.seq === expected.last), false, 'closing does not mark unseen replies');
  await page.keyboard.press('Alt+c');
  await view.waitFor();
  assert.equal(reads.length, expectedReads, 'reopening uses the hosted dossier already read');
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await settle(page);
  assert.equal(commands.some(command => command.seq === expected.last), true);
  assert.equal(commands.some(command => command.from_seq <= expected.own && expected.own <= command.seq), false);
  const attachment = scroll.getByText('Attachment in Conversation', { exact: true });
  assert.equal(await attachment.isVisible(), true);
  const attachmentShown = await attachment.evaluate(node => {
    const box = node.closest('article').getBoundingClientRect(), root = node.closest('[data-dossier-scroll]').getBoundingClientRect();
    return Math.min(box.bottom, root.bottom) - Math.max(box.top, root.top) >= box.height / 2;
  });
  assert.equal(attachmentShown, true, 'the attachment-only reply can be on screen');
  assert.equal(commands.some(command => command.from_seq <= expected.attachment && expected.attachment <= command.seq), false);
  assert.ok(commands.every(command => command.from_seq === command.seq));
  assert.deepEqual(new Set(commands.map(command => command.seq)), new Set([expected.first, expected.tall, expected.last]));

  if (run.theme === 'light') {
    await sheet.getByRole('button', { name: 'New question', exact: true }).click();
    assert.equal(await view.isVisible(), false);
    await field.waitFor();
    assert.equal(await field.inputValue(), '');
    if (retryFirst) {
      await field.fill('A second question with enough replies to page.');
      await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
      await field.press('Meta+Enter');
      const earlier = view.getByRole('button', { name: 'Earlier replies', exact: true });
      await earlier.waitFor();
      assert.equal(await scroll.getByText(oldest, { exact: true }).count(), 0);
      await earlier.focus();
      await page.keyboard.press('Enter');
      await scroll.getByText(oldest, { exact: true }).waitFor();
      assert.equal(Number.isSafeInteger(reads.at(-1).cursor), true);
    }
  } else {
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    await page.keyboard.press('Alt+c');
    await field.waitFor();
    assert.equal(await view.isVisible(), false);
    assert.equal(await open.isVisible(), false);
    assert.equal(reads.length, expectedReads, 'a reload clears the hosted dossier');
  }
  assert.deepEqual(run.errors, []);
  run.reads = reads;
  run.commands = commands;
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    for (const route of ['topic=t1', 'workspace=w1']) {
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
      const run = { width, theme, route, errors: [] };
      runs.push(run);
      try { await verify(context, facts, run, route); run.passed = true; }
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
console.log(runs.length + ' Chrome hosted dossier runs passed');
