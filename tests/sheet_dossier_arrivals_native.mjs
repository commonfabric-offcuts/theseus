import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['sheet-dossier.mjs', 'sheet-dense.css']);
const question = 'Could you check the weather station notes?';
const passage = 'weather station notes';
const paragraphs = ['The north station reported clear skies.', 'The afternoon summary is ready.'];
const long = Array.from({ length: 22 }, (_, i) => 'Station reading number ' + (i + 1) + ' was recorded.');

function geometry(node) {
  const card = node.closest('article').getBoundingClientRect();
  const scroll = node.closest('[data-dossier-scroll]').getBoundingClientRect();
  return { top: card.top - scroll.top, bottom: card.bottom - scroll.bottom, height: card.height,
    viewport: scroll.height };
}

async function verify(page, facts, key) {
  page.setDefaultTimeout(10000);
  await page.goto(facts.origin + '/?workspace=w1');
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  const field = sheet.locator('#inline-writing-body');
  await field.fill(question);
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/command') &&
    reply.request().postDataJSON()?.kind === 'message.post');
  await field.press('Meta+Enter');
  const post = await (await response).json();
  assert.equal(post.status, 'committed');
  const root = post.result.message_id;
  const scroll = sheet.getByRole('region', { name: 'Dossier messages' });
  await scroll.getByText(question, { exact: true }).waitFor();

  async function reply(name, body) {
    const result = await control({ method: 'agent_message', operation_id: key + '-' + name, topic_id: facts.topic,
      reply_to: root, body, addressees: [facts.actor], reply_passage: {
        source: { kind: 'message', id: root, revision: 1 },
        start: question.indexOf(passage), end: question.indexOf(passage) + passage.length,
      } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  }

  const cue = sheet.getByRole('button', { name: 'New below', exact: true });
  const atBottom = () => scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await reply('initial', long.join('\n\n'));
  await scroll.getByText(long.at(-1), { exact: true }).waitFor();
  await atBottom();
  await reply('two-paragraphs', paragraphs.join('\n\n'));
  const short = scroll.getByText(paragraphs[1], { exact: true });
  await short.waitFor();
  const visible = await short.evaluate(geometry);
  assert.ok(visible.top >= -2 && visible.bottom <= 2, JSON.stringify(visible));
  assert.equal(await cue.isVisible(), false);

  await atBottom();
  await reply('tall', ['Long report starts here.', ...long].join('\n\n'));
  const tall = scroll.getByText('Long report starts here.', { exact: true });
  await tall.waitFor();
  const start = await tall.evaluate(geometry);
  assert.ok(Math.abs(start.top) <= 2 && start.height > start.viewport, JSON.stringify(start));

  await scroll.evaluate(node => { node.scrollTop = 60; });
  const top = await scroll.evaluate(node => node.scrollTop);
  await reply('cue', 'The report has been filed.');
  await cue.waitFor();
  assert.ok(Math.abs(await scroll.evaluate(node => node.scrollTop) - top) <= 2);
  await cue.click();
  const last = await scroll.getByText('The report has been filed.', { exact: true }).evaluate(geometry);
  assert.ok(last.top >= -2 && last.bottom <= 2, JSON.stringify(last));
  assert.equal(await cue.isVisible(), false);
}

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, version, args) => api.command({ v: 1,
    instance_id: facts.instance_id, operation_id, kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, workspace_revision: version } });
  const member = await command('workspace.member_set', '169-member', workspace.version,
    { actor_id: facts.agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '169-coordinator', member.result.version,
    { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  facts.topic = workspace.conversation_id;
  for (const [name, engine, executablePath] of [
    ['webkit', webkit, process.env.AIM_WEBKIT], ['chromium', chromium, process.env.AIM_CHROME],
  ]) {
    const browser = await engine.launch({ executablePath });
    try {
      for (const width of [390, 1280]) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width === 390 });
        try { await verify(await context.newPage(), facts, name + '-' + width); }
        finally { await context.close(); }
        console.log(name + ' ' + width + ' dossier arrivals passed');
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
