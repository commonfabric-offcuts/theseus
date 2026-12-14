import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-proposed-fixture', '--wiki-reading-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, checks: [], errors: [] };
let browser;
let reviewPage;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const notebook = 'wiki-reading-notebook';
  const note = await control({ method: 'agent_page', operation_id: notebook, item_id: notebook, topic_id: 't1',
    title: 'Travel notes', body: 'Planning\nThe earlier trip took a train.' });
  assert.equal(note.status, 'committed');
  const { wiki, keeper, source } = await control({ method: 'wiki_proposed_setup', notebook });
  const settings = () => view('knowledge_wiki', { wiki_id: wiki });
  const keeperName = (await settings()).reachable_keeper_name;
  assert.equal((await settings()).wiki.keeper_name, keeperName);
  assert.ok(keeperName);
  const mode = () => view('knowledge_reading_mode', { topic_id: 't1', keeper_id: keeper });
  const nightly = (operation_id, body) => control({ method: 'wiki_nightly_ask', wiki, keeper, operation_id, body });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  await desktop.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  const page = await desktop.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(error.message));
  const reads = [], commands = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path === '/api/command') commands.push(request.postDataJSON().kind);
  });
  const landing = async target => {
    await target.goto(origin + '/?topic=t1');
    await target.locator('body[data-ready=true]').waitFor();
  };
  await landing(page);
  assert.equal(reads.filter(name => name === 'knowledge_wiki_setup' || name === 'knowledge_reading_mode').length, 0);
  const modeMenu = async (target = page) => {
    await target.locator('#topic-menu').click();
    await target.getByRole('menuitem', { name: 'Wiki reading mode…', exact: true }).click();
    const dialog = target.getByRole('dialog', { name: 'Topic settings' });
    await dialog.getByRole('heading', { name: `${keeperName} reads this topic` }).waitFor();
    return dialog;
  };
  let dialog = await modeMenu();
  await dialog.getByRole('button', { name: 'Off', exact: true, pressed: true }).waitFor();
  await dialog.getByRole('button', { name: 'As it happens' }).click();
  await dialog.getByRole('button', { name: 'As it happens', pressed: true }).waitFor();
  assert.equal((await mode()).mode, 'live');
  await dialog.getByRole('button', { name: 'Nightly', exact: true }).click();
  await dialog.getByRole('button', { name: 'Nightly', exact: true, pressed: true }).waitFor();
  assert.equal((await mode()).mode, 'nightly');
  await page.screenshot({ path: join(output, 'reading-1280.png') });
  await dialog.getByRole('button', { name: 'Close topic settings' }).click();

  const suggestions = await control({ method: 'wiki_reading_suggestions', wiki, keeper, source });
  assert.equal(suggestions.count, 6);
  assert.equal(suggestions.items.length, 5);
  const ask = await nightly('nightly-review', `${keeperName} · tonight\n\nOne new fact to review.`);
  assert.ok(ask);
  const askSource = (await view('topic_messages', { topic_id: 't1', message_ids: [ask] })).items[0];
  assert.equal(askSource.id, ask);
  assert.match(askSource.body, /\n6 possible new wikis$/);
  assert.equal(askSource.question.choice_rows[0].can_choose, true, JSON.stringify(askSource.question));
  reviewPage = await desktop.newPage();
  reviewPage.setDefaultTimeout(12000);
  reviewPage.on('pageerror', error => report.errors.push(error.message));
  reviewPage.on('request', request => { if (request.url().endsWith('/api/command')) commands.push(request.postDataJSON().kind); });
  await landing(reviewPage);
  const cover = reviewPage.locator(`#messages .reply-stack[data-stack="${ask}"] > .dossier-cover`);
  await cover.getByRole('button', { name: /^Review/ }).click();
  const queue = reviewPage.locator('.wiki-proposal-queue');
  await queue.getByRole('button', { name: 'Tonight', exact: true, pressed: true }).waitFor();
  await queue.getByRole('checkbox', { name: 'Select Sam drove to the coast.' }).waitFor();
  assert.equal(await queue.getByRole('checkbox', { name: 'Select The earlier trip took a train.' }).count(), 0);
  const banner = queue.getByRole('region', { name: 'Possible new wikis' });
  await banner.getByRole('heading', { level: 3 }).waitFor();
  await banner.getByRole('button', { name: '5 more possible wikis · show' }).waitFor();
  assert.equal(commands.filter(kind => kind === 'message.choose').length, 1);
  report.checks.push('Review opens the matched Wiki’s Tonight queue with the banner and total count of six suggestions');

  await reviewPage.getByRole('complementary', { name: 'Wiki Contents' }).getByRole('button', { name: 'Rivera household' }).click();
  const keeps = reviewPage.locator('.wiki-keeps');
  const edit = keeps.getByRole('button', { name: 'Edit Keeps' });
  await edit.click();
  const input = keeps.getByRole('textbox', { name: 'What this Wiki keeps' });
  await input.fill('Road trips and car service');
  await input.press('Enter');
  await keeps.getByText('Road trips and car service').waitFor();
  assert.equal((await settings()).wiki.keeps, 'Road trips and car service');
  await edit.click();
  await input.fill('A draft to cancel');
  await input.press('Escape');
  await input.waitFor({ state: 'detached' });
  assert.equal((await settings()).wiki.keeps, 'Road trips and car service');
  assert.equal(commands.filter(kind => kind === 'wiki.update').length, 1);
  await reviewPage.screenshot({ path: join(output, 'keeps-1280.png') });
  report.checks.push('Keeps saves on Enter, cancels on Escape, and names the reachable keeper');

  const readerAsk = await nightly('nightly-reader', `${keeperName} · tonight\n\nReview from the Reader.`);
  const readerPage = await desktop.newPage();
  readerPage.setDefaultTimeout(12000);
  readerPage.on('pageerror', error => report.errors.push(error.message));
  await readerPage.goto(`${origin}/?topic=t1&message=${readerAsk}`);
  const reader = readerPage.locator('#reader');
  await reader.getByRole('button', { name: /^Review/ }).click();
  await reader.waitFor({ state: 'hidden' });
  await readerPage.locator('.wiki-proposal-queue').getByRole('button', { name: 'Tonight', exact: true, pressed: true }).waitFor();
  report.checks.push('Review in the Reader closes that Reader and opens Tonight');

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'light' });
  phone.setDefaultTimeout(12000);
  phone.on('pageerror', error => report.errors.push(error.message));
  await phone.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  await landing(phone);
  dialog = await modeMenu(phone);
  await dialog.getByRole('button', { name: 'Nightly', exact: true, pressed: true }).waitFor();
  await dialog.getByRole('button', { name: 'Off', exact: true }).tap();
  await dialog.getByRole('button', { name: 'Off', exact: true, pressed: true }).waitFor();
  await phone.screenshot({ path: join(output, 'reading-390.png') });
  assert.equal((await mode()).mode, 'off');
  await dialog.getByRole('button', { name: 'Close topic settings' }).tap();
  await phone.getByRole('tab', { name: /^Knowledge/ }).tap();
  await phone.getByRole('button', { name: /Rivera household/ }).first().tap();
  const phoneKeeps = phone.locator('.wiki-keeps');
  await phoneKeeps.getByRole('button', { name: 'Edit Keeps' }).tap();
  await phoneKeeps.getByRole('textbox').fill('A draft to cancel');
  await phoneKeeps.getByRole('button', { name: 'Cancel' }).tap();
  await phoneKeeps.getByRole('textbox').waitFor({ state: 'detached' });
  assert.equal((await settings()).wiki.keeps, 'Road trips and car service');
  const topic = await view('topic', { topic_id: 't1' });
  assert.equal(topic.participants.some(entry => (entry.actor_id ?? entry) === keeper), false);
  assert.equal(await nightly('nightly-after-off', 'A second nightly card.'), null);
  report.checks.push('Off on phone removes the keeper and the next nightly run skips this topic');
  const keeperCaption = keeps.getByText(`${keeperName} uses this to judge what’s worth keeping.`);
  await keeperCaption.waitFor();
  await edit.click();
  await input.fill('A draft to preserve while changing the keeper');
  await reviewPage.locator('.wiki-keeper').getByRole('button', { name: `Kept by ${keeperName}` }).press('Enter');
  await reviewPage.getByRole('menu', { name: 'Choose Wiki keeper' })
    .getByRole('menuitemcheckbox', { name: 'No one' }).press('Enter');
  await keeperCaption.waitFor({ state: 'hidden' });
  assert.equal((await settings()).wiki.keeper_id, null);
  assert.equal(await reviewPage.locator('.wiki-keeper button:focus').count(), 1);
  assert.equal(await input.inputValue(), 'A draft to preserve while changing the keeper');
  await keeps.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await settings()).wiki.keeps, 'Road trips and car service');
  report.checks.push('Clearing the keeper updates the caption and preserves the picker focus and Keeps draft');
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (reviewPage) {
    report.controls = await reviewPage.locator('#messages .ask-choice-group').allTextContents();
    report.feed = (await reviewPage.locator('#messages').textContent())?.slice(0, 5000);
    await reviewPage.screenshot({ path: join(output, 'native-failure.png') });
  }
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    const ended = await exit;
    await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, ended, fixtureErrors: errors() }, null, 2));
  }
}
