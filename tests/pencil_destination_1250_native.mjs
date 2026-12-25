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
  'pencil-keys.mjs', 'aim.css', 'sheet-dense.css', 'one-dossier-workflow.css']);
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
  return { ...facts, api, archive, commit, conversation: workspace.conversation_id };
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
    await page.keyboard.press('Alt+KeyD');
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
  assert.equal(await destination.getAttribute('title'), 'Isolated wiring › ' + long);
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
    await fresh.keyboard.press('Alt+KeyD');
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
    document.querySelector('#inline-writing-body:focus:not([readonly])') && document.getElementById('inline-post-destination').hidden)]);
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
      await fresh.keyboard.press('Alt+KeyD');
      await fresh.locator('#new-message-sheet[open]').waitFor();
      await fresh.getByRole('link', { name: 'Open dossier', exact: true }).waitFor({ timeout: 8000 });
      assert.match(await fresh.locator('#inline-save-state').textContent(), /Sent to Isolated wiring › Copper trail · Open dossier/);
      assert.equal(await fresh.locator('#inline-post-destination').isVisible(), false);
      assert.equal(await fresh.getByRole('tab', { name: 'Conversation', exact: true }).count(), 0);
      assert.equal(await fresh.locator('#inline-writing-body').inputValue(), '');
      assert.ok(confirmations.some(args => args.operation_id === posted().at(-1).operation_id));
      assert.deepEqual(sentAgain, []);
      await fresh.locator('#inline-writing-body:focus:not([readonly])').waitFor();
      const review = fresh.locator('#inline-review-versions');
      if (await review.isVisible()) {
        const detail = fresh.locator('#inline-recovery-warning');
        assert.ok(await detail.isVisible());
        assert.match(await detail.textContent(), /review|differs/);
        const receiptBox = await fresh.locator('#inline-post-destination-open').boundingBox();
        assert.ok(receiptBox.y + receiptBox.height <= (await review.boundingBox()).y);
      }
      await fresh.locator('#inline-writing-body').fill('Another draft is writable.');
      assert.equal(await fresh.locator('#inline-post-destination-open').isVisible(), false);
      const { items } = await facts.api.view('topic_messages', { topic_id: 'source-1250', limit: 30 });
      assert.deepEqual(items.filter(item => item.body === lost + ' ').map(item => item.id), [run.lostReceipt]);
    } finally { await fresh.close(); }
  }
  assert.deepEqual(run.errors, []);
}

const report = 'Review the updated delivery schedule for the December launch';
assert.equal(report.length, 60);

async function seedReplyPicker(facts) {
  await facts.commit('dossier_order.set', '1294-order', {}, { enabled: true }, { order_revision: 0 });
  for (const id of ['source-1250', 'other-1250']) await facts.archive(id, true);
  const workspace_id = 'build-1294';
  const workspaces = await control({ method: 'navigation_workspaces',
    workspaces: [{ id: workspace_id, title: 'Theseus Build', team: [facts.agent], purpose: '' },
      { id: 'field-1294', title: 'Station notes', team: [facts.agent], purpose: '' }] });
  for (const workspace of workspaces) assert.equal(workspace.status, 'committed', JSON.stringify(workspace.error));
  const pipeline = async (kind, args) => {
    const answer = await control({ method: 'pipeline', kind, operation_id: crypto.randomUUID(),
      workspace_id, target: { workspace_id }, args });
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    return answer.result;
  };
  await pipeline('pipeline.configure', { enabled: true });
  await pipeline('pipeline.stages_set', { stages: [{ stage_id: 'build', name: 'Build' }] });
  const titles = ['Review field notes', 'Record a new observation for every station in the valley',
    'Reopen a saved note without changing its place in the list', 'Read the full account of a late delivery',
    'Restore position after switching between long conversations', report];
  for (const [i, title] of titles.entries()) {
    const topic_id = 'report-' + i;
    const [created] = await control({ method: 'navigation_topics',
      topics: [{ id: topic_id, title, workspace_id, sender: facts.agent, participants: [facts.actor] }] });
    assert.equal(created.status, 'committed', JSON.stringify(created.error));
    const { number } = await pipeline('pipeline.item_add', { title, section: 'now', size: 'small', sources: [{ note: title }] });
    await pipeline('pipeline.piece_start', { numbers: [number], topic_id, stage_id: 'build' });
  }
}

async function verifyReplyPicker(page, facts, run) {
  const { width, look } = run, phone = width === 390, label = width + '-' + look;
  const topic_id = 'field-' + label, title = 'Field notes';
  const [created] = await control({ method: 'navigation_topics',
    topics: [{ id: topic_id, title, workspace_id: 'field-1294', sender: facts.agent, participants: [facts.actor] }] });
  assert.equal(created.status, 'committed', JSON.stringify(created.error));
  const root = created.result.message_id;
  const arrival = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
    topic_id, body: 'The field report is ready.', sender: facts.agent, whole_topic: true,
    post_args: { intent: 'tell', addressees: [facts.actor], reply_to: root, reply_without_quote: 'Fixture update.' } });
  assert.equal(arrival.status, 'committed', JSON.stringify(arrival.error));
  page.on('pageerror', error => run.errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  await page.goto(facts.origin + '/?topic=' + topic_id);
  await page.locator(`[data-single-dossier-view] [data-center-dossier][data-dossier="${root}"]`).waitFor();
  const sheet = page.locator('#new-message-sheet[open]');
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const reply = sheet.locator('#inline-center-dossier-reply .card-reply-composer');
  const field = reply.locator('textarea[id$="-writing-body"]');
  const main = sheet.locator('#inline-writing-body');
  const list = reply.getByRole('listbox', { name: 'Topics and outcomes' });
  const options = list.getByRole('option');
  const shot = name => page.screenshot({ path: `${out}/${name}-${label}.png`, animations: 'disabled' });
  if (phone) {
    await page.locator('#things-open').tap();
    await page.locator('#things #new-message').tap();
    await tab('Reply').tap();
  } else {
    await page.locator('#new-message').click();
    await tab('Reply').click();
  }
  await field.waitFor();
  for (const text of ['#31533', '# Heading', '#img']) {
    await field.fill(text);
    if (text === '#img') await reply.getByRole('listbox', { name: 'Images to add' }).waitFor();
    assert.equal(await list.isVisible(), false);
    assert.equal(await field.inputValue(), text);
  }
  await field.fill('Please check #r');
  await options.nth(5).waitFor();
  const longOption = list.getByRole('option', { name: report + ' in Theseus Build', exact: true });
  await longOption.waitFor();
  assert.equal(await list.locator('[title]').count(), 0);
  run.geometry = await list.evaluate(menu => {
    const rect = element => {
      const { top, bottom, height, left, right } = element.getBoundingClientRect();
      return { top, bottom, height, left, right };
    };
    const composer = menu.closest('.card-reply-composer');
    return { list: rect(menu), extra: menu.scrollWidth - menu.clientWidth,
      who: rect(composer.querySelector(':scope > .compose-head .who-chip')),
      status: rect(composer.querySelector(':scope > .compose-head .save-status')),
      add: rect(composer.querySelector(':scope > .plus-button')),
      rows: [...menu.children].map(row => ({
        ...rect(row), title: rect(row.firstChild), outcome: rect(row.lastChild),
        name: row.getAttribute('aria-label'), overflow: getComputedStyle(row.firstChild).textOverflow,
      })) };
  });
  const { rows, add, list: bounds, extra, who, status } = run.geometry;
  assert.ok(who.right <= status.left, JSON.stringify({ who, status }));
  assert.ok(extra <= 1 && bounds.height > 80 && bounds.bottom <= add.top + 1, JSON.stringify(run.geometry));
  for (const [i, row] of rows.entries()) {
    assert.ok(!i || rows[i - 1].bottom <= row.top);
    assert.ok(row.title.top >= row.top && row.outcome.bottom <= row.bottom);
    assert.ok(phone ? row.height >= 44 && row.title.bottom <= row.outcome.top :
      row.title.right <= row.outcome.left && row.overflow === 'ellipsis');
  }
  await longOption.scrollIntoViewIfNeeded();
  await shot('letter');
  await field.press('Escape');
  assert.equal(await tab('Reply').getAttribute('aria-selected'), 'true');
  assert.equal(await list.isVisible(), false);
  assert.equal(await field.inputValue(), 'Please check #r');

  // The outer Dossier field and the hosted Reply field use different grids.
  await tab('Dossier').click();
  await main.fill('Review #r');
  const mainList = sheet.locator('#inline-writing-body-destinations');
  await mainList.getByRole('option').nth(5).waitFor();
  const docked = await mainList.evaluate(menu => {
    const box = menu.getBoundingClientRect(), field = document.getElementById('inline-writing-body').getBoundingClientRect();
    const add = document.getElementById('inline-plus-button').getBoundingClientRect();
    return { gap: box.top - field.top, height: box.height, clear: box.left >= add.right || box.bottom <= add.top + 1 };
  });
  assert.ok(docked.height > 80 && docked.gap >= 0 && docked.gap < 60 && docked.clear, JSON.stringify(docked));
  await shot('dossier');
  await main.press('Escape');
  await main.fill('');
  await tab('Reply').click();
  assert.equal(await field.inputValue(), 'Please check #r');
  await field.fill('Notes from the station\n'.repeat(24) + '#r');
  await field.press('End');
  await options.nth(5).waitFor();
  await reply.locator('.pencil-post-options[data-above]').waitFor();
  await shot('above');
  await field.press('Escape');

  await field.fill('Please check  before lunch.');
  await field.evaluate(node => node.setSelectionRange(13, 13));
  await page.keyboard.type('#r');
  await options.nth(5).waitFor();
  // A real saved draft must be cleared, even after changing tabs or devices.
  await page.waitForFunction(() => document.querySelector(
    '#inline-center-dossier-reply .card-reply-composer [id$="-save-state"]').textContent === 'Saved to Theseus');
  const replyRef = { topic_id, source_ref: { kind: 'message', id: root } };
  assert.equal((await facts.api.view('editor_state', replyRef)).draft?.body, 'Please check #r before lunch.');
  const chosen = rows.findIndex(row => row.name === report + ' in Theseus Build');
  if (phone) await longOption.tap();
  else if (look === 'paper') await longOption.click();
  else {
    for (let i = 0; i < chosen; i++) await field.press('ArrowDown');
    await field.press('Enter');
  }
  await main.waitFor();
  assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
  assert.equal(await main.inputValue(), 'Please check  before lunch.');
  assert.deepEqual(await main.evaluate(node => [node === document.activeElement, node.selectionStart, node.selectionEnd]),
    [true, 13, 13]);
  assert.ok((await sheet.locator('#inline-post-destination').textContent()).includes('Theseus Build › ' + report));
  // The field receives focus before the Reply and Dossier journals finish the move.
  await sheet.locator('#inline-writing-body:focus:not([readonly])').waitFor();
  await main.pressSequentially('the numbers');
  assert.equal(await main.inputValue(), 'Please check the numbers before lunch.');
  await page.waitForFunction(() => document.querySelector('#inline-save-state').textContent === 'Saved to Theseus');
  await shot('moved');
  await tab('Reply').click();
  assert.equal(await field.inputValue(), '');
  const replyState = await facts.api.view('editor_state', replyRef);
  assert.equal(replyState.error, undefined);
  assert.equal(replyState.draft?.body ?? '', '');
  await field.fill('Separate reply #r');
  await options.nth(5).waitFor();
  await field.press('Enter');
  await reply.getByText('Dossier already has a draft. Open it ⌥D', { exact: true }).waitFor();
  assert.equal(await field.inputValue(), 'Separate reply #r');
  assert.deepEqual(await field.evaluate(node => [node === document.activeElement, node.selectionStart]),
    [true, 'Separate reply #r'.length]);
  await tab('Dossier').click();
  assert.equal(await main.inputValue(), 'Please check the numbers before lunch.');
  await main.press('Meta+Enter');
  const link = sheet.getByRole('link', { name: 'Open dossier', exact: true });
  await link.waitFor();
  const posted = new URL(await link.getAttribute('href'), facts.origin).searchParams;
  assert.equal(posted.get('topic'), 'report-5');
  const messages = await facts.api.view('topic_messages', { topic_id: 'report-5', limit: 30 });
  const item = messages.items.find(row => row.id === posted.get('message'));
  assert.equal(item.body, 'Please check the numbers before lunch.');
  assert.deepEqual(item.addressees, [], 'the original reply author is not a recipient by default');
  assert.equal(item.reply_to ?? null, null);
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
  await seedReplyPicker(facts);
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const run = { width, look, errors: [] };
    runs.push(run);
    try { await verifyReplyPicker(page, facts, run); run.passed = true; }
    catch (error) {
      run.failure = error.stack;
      await page.screenshot({ path: `${out}/failure-${width}-${look}.png` }).catch(() => {});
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
