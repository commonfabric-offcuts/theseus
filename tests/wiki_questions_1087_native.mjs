import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-questions-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser, page;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_questions_setup' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const fact = async fact_id => (await view('knowledge_fact', { fact_id })).fact;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const phone = engine === 'webkit';
  page = await browser.newPage({ viewport: { width: phone ? 390 : 1280, height: 844 },
    hasTouch: phone, isMobile: phone, colorScheme: phone ? 'light' : 'dark' });
  page.setDefaultTimeout(10000);
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
  const commands = [], modules = [], reads = [], pageErrors = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/command') commands.push(request.postDataJSON());
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path.endsWith('.mjs')) modules.push(path);
  });
  page.on('pageerror', error => pageErrors.push(error.message));
  const press = locator => phone ? locator.tap() : locator.click();
  const openWikiPage = async name => {
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name, exact: true }));
    await press(page.getByRole('complementary', { name: 'Wiki Contents' }).getByRole('link', { name: /^West Pier/ }));
    await press(page.getByRole('tab', { name: 'Details' }));
  };
  const responseTo = kind => page.waitForResponse(response => new URL(response.url()).pathname === '/api/command'
    && response.request().postDataJSON().kind === kind).then(async response => {
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  });
  const question = words => page.locator('.wiki-section-fact:visible').filter({ hasText: words });
  const button = (row, name) => row.getByRole('button', { name, exact: true });
  const undo = () => page.locator('.card-reply-undo-tray').getByRole('button', { name: 'Undo', exact: true });
  const known = question('Which berth does the ferry use?');
  const open = question('When is high tide?');
  const answerLine = 'Answers: Which way is the wind blowing?';

  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.ok(!reads.some(read => read.startsWith('knowledge')));
  assert.ok(!modules.some(path => /wiki-question-row|wiki-new-page/.test(path)));
  await openWikiPage('Harbor Answers');
  await button(open, 'Answer').waitFor();
  const discuss = open.locator('.wiki-discussion-button');
  assert.equal(await discuss.textContent(), '💬');
  if (phone) {
    const box = await discuss.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
    assert.equal(await discuss.evaluate(node => getComputedStyle(node).opacity), '1');
  }
  await press(discuss);
  const discussion = page.locator('.wiki-section-prose .wiki-discussion');
  const reply = discussion.getByRole('textbox', { name: /^Reply about/ });
  await reply.waitFor();
  assert.equal(await discussion.evaluate(node => node.parentElement.previousElementSibling?.matches('.wiki-prose-fact')), true);
  await reply.press('Escape');
  await discussion.waitFor({ state: 'detached' });
  assert.ok(!modules.some(path => modulePattern('wiki-new-page.mjs').test(path)));
  assert.equal(await button(known, 'Answer').count(), 0, 'the occupied one-value field has no inline Answer');
  await button(known, 'Answered by…').waitFor();
  await press(button(open, 'Question actions'));
  const empty = page.getByRole('menuitem', { name: /Answered by/ });
  assert.equal(await empty.isDisabled(), true);
  assert.equal(await empty.getAttribute('title'), 'No facts in this field yet');
  await page.keyboard.press('Escape');

  await press(button(open, 'Answer'));
  await open.getByRole('textbox', { name: 'Answer value' }).fill('At 4:30 pm.');
  const sent = responseTo('message.post');
  await press(button(open, 'Ask ' + seeded.keeper_name));
  assert.ok((await sent).message_id);
  await open.getByText('Asked ' + seeded.keeper_name + '.').waitFor();
  assert.equal(await open.getByRole('textbox', { name: 'Answer value' }).inputValue(), 'At 4:30 pm.');
  const ask = commands.find(command => command.kind === 'message.post');
  assert.equal(ask.args.intent, 'ask');
  assert.deepEqual(ask.args.addressees, [seeded.keeper]);
  assert.ok(ask.args.body.includes(seeded.questions.inline));
  assert.ok(ask.args.body.includes('“When is high tide?”'), 'a question from the Wiki’s own topic is named in words');
  assert.equal(ask.args.body.includes('\n'), false);
  await page.screenshot({ path: join(out, 'inline-answer.png') });

  const foreignAsk = responseTo('message.post');
  await press(button(question('Which gate opens at dawn?'), 'Ask ' + seeded.keeper_name));
  await foreignAsk;
  assert.equal(commands.findLast(command => command.kind === 'message.post').args.body,
    'Please find a sourced answer for Wiki question `' + seeded.questions.foreign + '`.');

  const afterSave = responseTo('knowledge.supersede');
  await press(button(open, 'Save answer'));
  const added = await afterSave;
  assert.equal((await fact(seeded.questions.inline)).state, 'superseded');
  await open.waitFor({ state: 'detached' });
  const retired = responseTo('knowledge.retire');
  await press(undo());
  await retired;
  await button(open, 'Answer').waitFor();
  assert.equal((await fact(added.fact_id)).state, 'retired');
  assert.equal((await fact(seeded.questions.inline)).state, 'current');

  const retryBodies = [];
  let dropped = false;
  let committed, disconnect;
  const committedWithoutReply = new Promise(resolve => { committed = resolve; });
  const disconnectReply = new Promise(resolve => { disconnect = resolve; });
  await page.route('**/api/command', async route => {
    const body = route.request().postDataJSON();
    if (body.kind !== 'knowledge.supersede') return route.continue();
    retryBodies.push(body);
    if (dropped) return route.continue();
    dropped = true;
    const result = await (await route.fetch()).json();
    assert.equal(result.status, 'committed', JSON.stringify(result));
    committed();
    await disconnectReply;
    await route.abort('failed');
  });
  await press(button(open, 'Answer'));
  await open.getByRole('textbox', { name: 'Answer value' }).fill('At 4:45 pm.');
  await press(button(open, 'Save answer'));
  await committedWithoutReply;
  await press(page.getByRole('tab', { name: /^Feed/ }));
  await openWikiPage('Harbor Answers');
  await press(page.getByRole('tab', { name: 'Notes' }));
  await page.getByRole('button', { name: 'Working…', exact: true }).waitFor();
  disconnect();
  await page.getByRole('button', { name: 'Retry answer', exact: true }).waitFor();
  await open.waitFor({ state: 'detached' });
  const retried = responseTo('knowledge.supersede');
  await press(page.getByRole('button', { name: 'Retry answer', exact: true }));
  await retried;
  await page.unroute('**/api/command');
  assert.equal(retryBodies.length, 2);
  assert.deepEqual(retryBodies[0], retryBodies[1]);
  await press(undo());
  await press(page.getByRole('tab', { name: 'Details' }));
  await button(open, 'Answer').waitFor();

  for (const useMenu of [true, false]) {
    if (useMenu) {
      await press(button(known, 'Question actions'));
      await press(page.getByRole('menuitem', { name: 'Answered by…', exact: true }));
    } else await press(button(known, 'Answered by…'));
    const choices = known.locator('.wiki-question-choices');
    await choices.getByRole('button', { name: 'Berth 4' }).waitFor();
    assert.deepEqual(await choices.getByRole('button').allTextContents(), ['Berth 4']);
    if (useMenu) await page.screenshot({ path: join(out, 'existing-answer.png') });
    const linked = responseTo('knowledge.link');
    await press(choices.getByRole('button', { name: 'Berth 4' }));
    assert.equal((await linked).fact_id, seeded.existing);
    await known.waitFor({ state: 'detached' });
    assert.equal((await fact(seeded.questions.existing)).state, 'superseded');
    const unlinked = responseTo('knowledge.link');
    await press(undo());
    await unlinked;
    await button(known, 'Answered by…').waitFor();
    assert.equal(commands.filter(command => command.kind === 'knowledge.link').at(-1).args.linked, false);
    assert.equal((await fact(seeded.questions.existing)).state, 'current');
    assert.equal((await fact(seeded.existing)).state, 'current');
  }

  await press(page.getByRole('button', { name: /^✦ Proposed/ }));
  await page.locator('.wiki-proposal-answer').getByText(answerLine, { exact: true }).waitFor();
  await page.screenshot({ path: join(out, 'proposed-answer.png') });
  await press(page.getByRole('tab', { name: /^Feed/ }));
  const sourceStack = page.locator(`#messages > [data-stack="${seeded.source}"]`);
  const filing = page.getByRole('menuitem', { name: 'File to wiki…', exact: true });
  if (phone) {
    const card = sourceStack.locator(`.message-card[data-id="${seeded.source}"]`);
    await card.scrollIntoViewIfNeeded();
    await card.focus();
    await page.getByRole('toolbar', { name: 'This message', exact: true })
      .getByRole('button', { name: 'More for this message', exact: true }).tap();
    await filing.tap();
  } else {
    await sourceStack.locator('.stack-head').first().click({ button: 'right' });
    await filing.press('Enter');
  }
  const sheet = page.getByRole('dialog', { name: 'File to wiki', exact: true });
  await sheet.getByRole('combobox', { name: 'Wiki', exact: true }).selectOption({ label: 'Harbor Answers' });
  await sheet.locator('.wiki-filing-answer').getByText(answerLine, { exact: true }).waitFor();
  await page.screenshot({ path: join(out, 'filing-answer.png') });
  await press(sheet.getByRole('button', { name: 'Close', exact: true }));

  await openWikiPage('Unkept Harbor');
  await button(open, 'Ask keeper').waitFor();
  assert.equal(await button(open, 'Ask keeper').isDisabled(), true);
  await press(page.getByRole('tab', { name: /^Feed/ }));
  await openWikiPage('Research Harbor Learns');
  const fallbackAsk = responseTo('message.post');
  await press(button(open, 'Ask ' + seeded.keeper_name));
  await fallbackAsk;
  assert.deepEqual(commands.findLast(command => command.kind === 'message.post').args.addressees, [seeded.keeper]);
  await open.getByText('Asked ' + seeded.keeper_name + '.').waitFor();
  assert.deepEqual(pageErrors, []);
  console.log(engine + ': both answers and Undo, lost response recovery, keeper Ask, Proposed and File to wiki passed.');
} catch (error) {
  console.error(errors());
  await page?.screenshot({ path: join(out, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
