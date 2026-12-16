import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['pencil-destination.mjs', 'pencil-conversation.mjs', 'inline-composer.mjs',
  'pencil-keys.mjs', 'aim.css', 'sheet-dense.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const long = 'A'.repeat(60);
const runs = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const commit = async (kind, operation_id, target, args, expected) => {
    const answer = await api.command({ v: 1, instance_id: facts.instance_id, operation_id, kind, target,
      expected: { authority, ...expected }, args });
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    return answer.result;
  };
  const agent = 'fixture-notebook-agent';
  const workspaces = [{ id: 'orchard-1250', title: 'Orchard Operations', team: [agent], purpose: '' },
    { id: 'trellis-1250', title: 'Trellis Backstage', team: [], purpose: '' }];
  const created = await control({ method: 'navigation_workspaces', workspaces });
  for (const answer of created) assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
  const target = { workspace_id: 'orchard-1250' };
  const { workspace } = await api.view('workspace', target);
  await commit('workspace.coordinator_set', '1250-coordinator', target, { actor_id: agent }, { workspace_revision: workspace.version });

  const archive = async (id, archived) => {
    const target = { topic_id: id };
    const { topic } = await api.view('topic', target);
    await commit('topic.update', '1250-archive-' + crypto.randomUUID(), target, { archived }, { topic_revision: topic.version });
  };
  const topics = [
    { id: 'source-1250', title: 'Copper trail' },
    { id: 'old-1250', title: 'Copper archive' },
    { id: 'long-1250', title: long },
    { id: 'other-1250', title: 'Copper trail', workspace_id: 'orchard-1250' },
  ];
  const opened = await control({ method: 'navigation_topics', topics });
  for (const answer of opened) assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
  await archive('old-1250', true);
  return { ...facts, api, archive, conversation: workspace.conversation_id };
}

async function verify(page, facts, width, run) {
  const commands = [], requests = [];
  let archiveDuringPost = false, loseReceipt = false, changingDocument = false, watchClear = false;
  let sawEmptySave;
  const emptySave = new Promise(resolve => { sawEmptySave = resolve; });
  run.navigationCancellations = [];
  page.on('pageerror', error => {
    if (engine === 'webkit' && changingDocument && /\/api\/(?:bootstrap|view) due to access control checks\.$/.test(error.message))
      run.navigationCancellations.push(error.message);
    else run.errors.push(error.message);
  });
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) commands.push(request.postDataJSON());
    if (request.url().endsWith('/api/view')) requests.push(request.postDataJSON());
  });

  await page.route('**/api/command', async route => {
    const { kind, target, operation_id, args } = route.request().postDataJSON();
    if (watchClear && kind === 'draft.save' && args.body === '') {
      run.emptySuccessorSave = true;
      await route.fetch();
      sawEmptySave();
      return route.abort();
    }
    if (archiveDuringPost && kind === 'message.post' && target.topic_id === 'long-1250') {
      archiveDuringPost = false;
      await facts.archive('long-1250', true);
      const response = await route.fetch();
      run.archiveRace = (await response.json()).error?.code;
      return route.fulfill({ response });
    }
    if (loseReceipt && kind === 'message.post') {
      loseReceipt = false;
      const actual = await (await route.fetch()).json();
      assert.equal(actual.status, 'committed');
      run.lostReceipt = actual.result.message_id;
      return route.fulfill({ json: { instance_id: facts.instance_id, kind, operation_id, recorded: false,
        error: { message: 'Response lost after commit.' } } });
    }
    return route.continue();
  });

  const sheet = page.locator('#new-message-sheet');
  const field = sheet.locator('#inline-writing-body');
  const list = sheet.getByRole('listbox', { name: 'Topics and outcomes' });
  const options = list.getByRole('option');
  const destination = sheet.locator('#inline-post-destination');
  const send = sheet.locator('#inline-send');
  const link = sheet.getByRole('link', { name: 'Open dossier', exact: true });
  const open = async url => {
    changingDocument = true;
    try {
      await page.goto(facts.origin + url);
      await page.locator('body[data-ready=true]').waitFor();
    } finally { changingDocument = false; }
    await page.getByRole('button', { name: 'New message', exact: true }).click();
    await page.waitForFunction(() => !document.getElementById('inline-writing-body').readOnly);
  };
  const type = async words => {
    await page.waitForFunction(() => !document.getElementById('inline-writing-body').readOnly);
    await field.fill(words);
    await field.press('End');
  };
  const activate = locator => width === 390 ? locator.tap() : locator.click();
  const posted = () => commands.filter(command => command.kind === 'message.post');
  const verifyPost = async (id, body) => {
    await link.waitFor();
    const { searchParams } = new URL(await link.getAttribute('href'), facts.origin);
    assert.equal(searchParams.get('topic'), id);
    const { args, target } = posted().at(-1);
    assert.deepEqual(target, { topic_id: id });
    assert.equal(args.body, body);
    assert.equal(args.reply_to, undefined);
    const messages = await facts.api.view('topic_messages', { topic_id: id, limit: 30 });
    const item = messages.items.find(item => item.id === searchParams.get('message'));
    assert.equal(item.body, body);
    assert.equal(item.reply_to ?? null, null);
  };

  await open('/?topic=source-1250');
  run.served = await verifyPencilBuild(page, build);
  const mark = requests.length;
  for (const text of ['#29631', '# Heading', '#img']) {
    await type(text);
    if (text === '#img') await sheet.getByRole('listbox', { name: 'Images to add' }).waitFor();
    assert.equal(await list.isVisible(), false);
    assert.equal(await field.inputValue(), text);
  }
  assert.equal(requests.slice(mark).some(request => request.name === 'search'), false);

  await type('A return selection #Co');
  await options.nth(1).waitFor();
  await page.screenshot({ path: `${out}/matches-${width}.png`, animations: 'disabled' });
  assert.deepEqual(await options.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
    ['Copper trail in Isolated wiring', 'Copper trail in Orchard Operations']);
  await field.press('Escape');
  assert.equal(await sheet.isVisible(), true);
  assert.equal(await list.isVisible(), false);
  assert.equal(await field.inputValue(), 'A return selection #Co');
  await field.press('p');
  await options.first().waitFor();
  await field.press('Enter');
  assert.equal(await field.inputValue(), 'A return selection ');
  assert.match(await destination.textContent(), /New dossier in Isolated wiring › Copper trail/);
  await destination.press('Enter');
  assert.equal(await destination.isVisible(), false);
  assert.equal(posted().length, 0, 'Enter on Clear destination clears the choice');

  await type('Long title #AAA');
  await options.first().waitFor();
  assert.equal(await options.first().getAttribute('title'), null);
  await activate(options.first());
  assert.equal(await field.inputValue(), 'Long title ');
  assert.match(await destination.textContent(), new RegExp(long));
  assert.equal(await destination.getAttribute('title'), null);
  run.widths = await sheet.evaluate(dialog => {
    const chip = dialog.querySelector('#inline-post-destination').getBoundingClientRect();
    const send = dialog.querySelector('#inline-send').getBoundingClientRect();
    return { dialog: dialog.clientWidth, content: dialog.scrollWidth, viewport: innerWidth,
      chipLeft: chip.left, chipWidth: chip.width, chipHeight: chip.height, sendRight: send.right,
      actionAlignment: Math.abs(chip.top + chip.height / 2 - send.top - send.height / 2) };
  });
  assert.ok(run.widths.content <= run.widths.dialog + 1);
  assert.ok(run.widths.chipLeft >= 0 && run.widths.sendRight <= width);
  assert.ok(run.widths.chipWidth >= 150 && run.widths.chipHeight <= 80, JSON.stringify(run.widths));
  assert.ok(run.widths.actionAlignment <= 2, JSON.stringify(run.widths));
  await page.screenshot({ path: `${out}/long-title-${width}.png`, animations: 'disabled' });

  await page.waitForFunction(() => document.getElementById('inline-save-state').textContent === 'Saved to Theseus');
  const draft = await facts.api.view('editor_state', { topic_id: 'source-1250',
    source_ref: { kind: 'topic', id: 'source-1250' } });
  assert.equal(draft.draft?.body, 'Long title ', JSON.stringify(draft.error));
  assert.equal(draft.draft?.pencil_destination?.topicId, 'long-1250');
  const fresh = await page.context().newPage();
  try {
    await fresh.goto(facts.origin + '/?topic=source-1250');
    await fresh.locator('body[data-ready=true]').waitFor();
    await fresh.getByRole('button', { name: 'New message', exact: true }).click();
    await fresh.locator('#inline-post-destination').waitFor();
    assert.equal(await fresh.locator('#inline-writing-body').inputValue(), 'Long title ');
    assert.match(await fresh.locator('#inline-post-destination').textContent(), new RegExp(long));
  } finally { await fresh.close(); }

  await facts.archive('long-1250', true);
  try {
    await send.click();
    await sheet.getByText('This destination is unavailable. Your draft is kept.', { exact: true }).waitFor();
    assert.equal(await field.inputValue(), 'Long title ');
    assert.match(await destination.textContent(), new RegExp(long));
    const { items } = await facts.api.view('topic_messages', { topic_id: 'long-1250', limit: 30 });
    assert.ok(items.every(item => item.body !== 'Long title '));
  } finally { await facts.archive('long-1250', false); }

  archiveDuringPost = true;
  try {
    await send.click();
    await sheet.getByText('This destination is unavailable. Your draft is kept.', { exact: true }).waitFor();
    assert.equal(run.archiveRace, 'DESTINATION_UNAVAILABLE');
    assert.equal(await field.inputValue(), 'Long title ');
    const { items } = await facts.api.view('topic_messages', { topic_id: 'long-1250', limit: 30 });
    assert.ok(items.every(item => item.body !== 'Long title '));
  } finally { await facts.archive('long-1250', false); }
  await activate(destination);

  const topicBody = `A top-level dossier from ${engine} at ${width}`;
  await type(topicBody + ' #Copper');
  await options.nth(1).waitFor();
  await field.press('ArrowDown');
  await field.press('Enter');
  assert.match(await destination.textContent(), /New dossier in Orchard Operations › Copper trail/);
  watchClear = true;
  await field.press('Meta+Enter');
  await verifyPost('other-1250', topicBody + ' ');
  await Promise.race([emptySave, page.waitForFunction(() =>
    !document.getElementById('inline-conversation-new').disabled)]);
  await open('/?topic=source-1250');
  assert.equal(await field.inputValue(), '');
  assert.equal(await destination.isVisible(), false);
  assert.equal(await sheet.getByRole('button', { name: 'Retry send', exact: true }).count(), 0);
  await sheet.locator('#inline-review-versions').waitFor({ state: 'hidden' });
  await page.screenshot({ path: `${out}/reopened-${width}.png`, animations: 'disabled' });
  assert.equal(run.emptySuccessorSave, undefined, 'an acknowledged successor needs no second draft save');
  watchClear = false;

  await open('/?workspace=w1');
  const outcomeBody = `An outcome dossier from ${engine} at ${width}`;
  await type(outcomeBody + ' #Orch');
  await options.first().waitFor();
  await activate(options.first());
  assert.match(await destination.textContent(), /New dossier in Orchard Operations › Conversation/);
  assert.equal(await field.inputValue(), outcomeBody + ' ');
  await page.screenshot({ path: `${out}/outcome-${width}.png`, animations: 'disabled' });
  await send.click();
  await verifyPost(facts.conversation, outcomeBody + ' ');
  assert.equal(posted().length, 4);

  if (width === 1440) {
    await open('/?topic=source-1250');
    const lost = `A saved request from ${engine}`;
    await type(lost + ' #Copper');
    await options.first().waitFor();
    await field.press('Enter');
    loseReceipt = true;
    await send.click();
    await sheet.getByRole('button', { name: 'Retry send', exact: true }).waitFor();
    assert.ok(run.lostReceipt);
    assert.equal(await field.evaluate(node => node.readOnly), true);
    assert.equal(await field.inputValue(), lost + ' ');
    const fresh = await page.context().newPage();
    try {
      const sentAgain = [], confirmations = [];
      fresh.on('request', request => {
        const requestData = request.postDataJSON();
        if (request.url().endsWith('/api/command') && requestData?.kind === 'message.post') sentAgain.push(requestData);
        if (request.url().endsWith('/api/view') && requestData?.name === 'operation') confirmations.push(requestData.args);
      });
      await fresh.goto(facts.origin + '/?topic=source-1250');
      await fresh.locator('body[data-ready=true]').waitFor();
      await fresh.getByRole('button', { name: 'New message', exact: true }).click();
      await fresh.getByRole('link', { name: 'Open dossier', exact: true }).waitFor();
      assert.match(await fresh.locator('#inline-post-destination').textContent(), /Isolated wiring › Copper trail/);
      assert.equal(await fresh.locator('#inline-writing-body').inputValue(), '');
      assert.ok(confirmations.some(args => args.operation_id === posted().at(-1).operation_id));
      assert.deepEqual(sentAgain, []);
      await fresh.getByRole('button', { name: 'New dossier', exact: true }).click();
      await fresh.locator('#inline-writing-body').fill('Another draft is writable.');
      const { items } = await facts.api.view('topic_messages', { topic_id: 'source-1250', limit: 30 });
      assert.deepEqual(items.filter(item => item.body === lost + ' ').map(item => item.id), [run.lostReceipt]);
    } finally { await fresh.close(); }
  }
  assert.deepEqual(run.errors, []);
}

try {
  const facts = await seed();
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      hasTouch: width === 390, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const run = { width, errors: [] };
    runs.push(run);
    try { await verify(page, facts, width, run); run.passed = true; }
    catch (error) {
      run.failure = error.stack;
      await page.screenshot({ path: `${out}/failure-${width}.png` }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ engine, runs, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(`${engine} destination picker passed at 1440 and 390 px`);
