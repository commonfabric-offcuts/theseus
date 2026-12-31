import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-archivist-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { checks: [], pageErrors: [], commands: [], commandErrors: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { wiki, pages, keeper, passport } = await control({ method: 'wiki_archivist_setup' });
  const sharedTopic = 'archivist-shared-origin';
  const [originTopic] = await control({ method: 'navigation_topics',
    topics: [{ id: sharedTopic, title: 'Shared records', participants: [keeper] }] });
  assert.equal(originTopic.status, 'committed');
  const shared = await control({ method: 'wiki_archivist_share_page', wiki, topic_id: sharedTopic });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const wikiArgs = { wiki_id: wiki };
  const pageArgs = { wiki_id: wiki, page_id: pages['Sam Rivera'] };
  const contents = await view('knowledge_wiki_contents', wikiArgs);
  const sharedForKeeper = await control({ method: 'agent_view', actor: keeper, name: 'knowledge_wiki_sections',
    args: { ...wikiArgs, page_id: shared.page_id } });
  assert.equal(sharedForKeeper.page?.topic_id, sharedTopic);

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('response', async response => {
    if (new URL(response.url()).pathname !== '/api/command') return;
    const kind = response.request().postDataJSON()?.kind;
    const envelope = await response.json().catch(() => null);
    report.commands.push({ kind, status: envelope?.status });
    if (envelope?.status !== 'committed') report.commandErrors.push({ kind, envelope });
  });
  const coldReads = [], coldModules = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') coldReads.push(request.postDataJSON().name);
    if (modulePattern('wiki-proposed.mjs').test(path) || modulePattern('wiki-page-frame.mjs').test(path)) coldModules.push(path);
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(coldModules, []);
  assert(!coldReads.includes('knowledge_wiki_contents') && !coldReads.includes('knowledge_proposed'));
  report.checks.push('Topic opening makes no offer reads or Wiki module loads');

  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Unstaffed records', exact: true }).click();
  const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
  await rail.getByRole('link', { name: /^Alex Rivera/ }).click();
  const frame = page.locator('.wiki-page-body');
  await frame.getByText('No one keeps this wiki yet', { exact: true }).waitFor();
  assert(await frame.getByRole('button', { name: '✦ Tell keeper about Alex Rivera…' }).isDisabled());
  await rail.getByRole('button', { name: '‹ Wikis' }).click();
  await page.getByRole('button', { name: 'Rivera household', exact: true }).click();
  await rail.getByRole('link', { name: /^Morgan Rivera/ }).click();
  await frame.getByRole('heading', { name: 'Morgan Rivera', exact: true }).waitFor();
  const sharedTell = frame.getByRole('button', { name: / about Morgan Rivera…$/ });
  assert(await sharedTell.isDisabled(), 'a shared page cannot be sent as this topic’s subject');
  await frame.getByText('Tell is unavailable for pages from another topic.', { exact: true }).waitFor();
  report.checks.push('The reader and keeper can open the shared page, and Tell is disabled with an explanation');
  const goToSam = () => rail.getByRole('link', { name: /^Sam Rivera/ }).click();
  await goToSam();
  const tell = frame.getByRole('button', { name: '✦ Tell ' + contents.wiki.keeper.name + ' about Sam Rivera…', exact: true });
  const pressDuringRefresh = async (button, name) => {
    await button.scrollIntoViewIfNeeded();
    const words = await button.evaluateHandle(node => node.firstChild);
    const label = await button.innerText();
    const box = await button.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    let keptWords;
    try {
      const sectionRead = page.waitForResponse(response => {
        if (new URL(response.url()).pathname !== '/api/view') return false;
        const query = response.request().postDataJSON();
        return query.name === 'knowledge_page' && query.args.page_id === pageArgs.page_id;
      });
      await control({ method: 'wiki_archivist_refresh', wiki, name, operation_id: 'new-during-' + name });
      await rail.getByRole('link', { name: new RegExp('^' + name) }).waitFor();
      await sectionRead;
      keptWords = await button.evaluate((node, oldWords) => node.firstChild === oldWords, words);
    } finally {
      await page.mouse.up();
      await words.dispose();
    }
    assert(keptWords, label + ' replaced its unchanged words during a press');
  };
  await frame.locator('.wiki-section-prose').getByText('Passport ending 0123', { exact: true }).waitFor();
  await pressDuringRefresh(tell, 'Taylor Rivera');
  const sheet = page.locator('#new-message-sheet');
  const subject = sheet.getByRole('button', { name: 'Remove subject: Sam Rivera' });
  const field = sheet.locator('#inline-writing-body');
  await subject.waitFor();
  const subjectWords = await subject.evaluateHandle(node => node.firstChild);
  await field.fill('A draft about Sam');
  assert(await subject.evaluate((node, oldWords) => node.firstChild === oldWords, subjectWords));
  await subjectWords.dispose();
  await field.fill('');
  await subject.click();
  await subject.waitFor({ state: 'hidden' });
  assert(await field.evaluate(node => node === document.activeElement));
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await tell.click();
  await subject.waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await page.locator('#new-message').click();
  await field.waitFor();
  assert.equal(await field.inputValue(), '');
  assert.equal(await sheet.locator('#inline-wiki-subject').isVisible(), false);
  assert(!((await sheet.locator('#inline-who-chip').innerText()).includes(contents.wiki.keeper.name)));
  await sheet.locator('#new-message-close').click();
  await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
  if (!await rail.isVisible()) {
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.getByRole('button', { name: 'Rivera household', exact: true }).click();
  }
  await rail.getByRole('link', { name: /^Jordan Rivera/ }).click();
  await frame.getByRole('button', { name: / about Jordan Rivera…$/ }).click();
  await sheet.getByRole('button', { name: 'Remove subject: Jordan Rivera' }).waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  report.checks.push('An unused Tell leaves New message unaddressed and another page can start its own Tell');
  await goToSam();
  await tell.focus();
  await tell.press('Enter');
  await subject.waitFor();
  await field.fill('Give Sam a Travel tab with his passport, Global Entry and frequent-flyer numbers.');
  await page.screenshot({ path: join(output, 'page-subject.png'), animations: 'disabled' });
  const [sent] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'message.send'),
    sheet.locator('#inline-send').click({ timeout: 5000 }),
  ]).catch(async error => {
    report.sendState = await sheet.innerText().catch(() => '');
    await page.screenshot({ path: join(output, 'send-stopped.png') });
    throw error;
  });
  const sentReceipt = await sent.json();
  assert.equal(sentReceipt.status, 'committed', JSON.stringify(sentReceipt));
  const message_id = sentReceipt.result.message_id;
  await sheet.waitFor({ state: 'hidden' });
  const feed = await view('topic_messages', { topic_id: 't1', message_ids: [message_id] });
  const request = feed.items.find(item => item.id === message_id);
  assert.deepEqual(request.addressees, [keeper]);
  assert.equal(request.intent, 'tell');
  assert.deepEqual(request.subjects.map(({ kind, ref }) => ({ kind, ref })),
    [{ kind: 'page', ref: pages['Sam Rivera'] }, { kind: 'wiki', ref: wiki }]);
  report.checks.push('Keeper name and no-keeper state, removable subject, and durable addressed Tell');

  assert.equal((await control({ method: 'wiki_archivist_new_wiki', wiki, keeper, message_id })).status, 'committed');
  const suggestions = await view('knowledge_wiki_suggestions', { wiki_id: wiki });
  assert.equal(suggestions.items.length, 1);
  assert.equal(suggestions.items[0].name, 'Shorebirds');
  const proposed = await control({ method: 'wiki_archivist_offer', wiki, keeper, passport, message_id,
    page_id: pages['Sam Rivera'] });
  assert.equal(proposed.length, 3);
  const card = frame.locator('.wiki-page-offer');
  const rows = card.getByRole('checkbox');
  const travel = frame.getByRole('tab', { name: 'Travel', exact: true });
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await card.getByRole('region', { name: 'Possible new wikis' }).count(), 0);
  assert.equal(coldReads.filter(name => name === 'knowledge_wiki_suggestions').length, 0,
    'page-scoped offers make no banner reads even when a suggestion exists');
  assert.equal(await travel.count(), 0);
  await card.getByRole('button', { name: 'Not now', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
  const offerArgs = { ...wikiArgs, request_page_id: pages['Sam Rivera'] };
  assert.equal((await view('knowledge_proposed', offerArgs)).count, 3);
  await rail.getByRole('link', { name: 'Rivera household', exact: true }).click();
  await goToSam();
  await rows.nth(2).waitFor();
  for (const row of await rows.all()) assert(await row.isChecked());
  await rows.nth(0).uncheck();
  await card.getByRole('button', { name: 'Record 2', exact: true }).waitFor();
  await rows.nth(0).check();
  await page.screenshot({ path: join(output, 'offer.png'), animations: 'disabled' });
  const record = card.getByRole('button', { name: 'Record 3', exact: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await record.waitFor();
  for (const action of [record, card.getByRole('button', { name: 'Not now', exact: true })]) {
    assert((await action.boundingBox()).height >= 44);
  }
  await card.screenshot({ path: join(output, 'offer-phone.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await pressDuringRefresh(record, 'Casey Rivera');
  await travel.waitFor();
  report.checks.push('Tell and Record keep a held press when background refresh leaves their words unchanged');
  await travel.click();
  const travelPage = await view('knowledge_page', { ...pageArgs, section: 'Travel' });
  assert.deepEqual(travelPage.items.map(item => item.kind).sort(), ['fact', 'question', 'question']);
  assert.equal(travelPage.items.find(item => item.kind === 'fact').fact_id, passport);
  await page.getByText('Recorded 3 facts', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await travel.waitFor({ state: 'detached' });
  await rows.nth(2).waitFor();
  assert.equal((await view('knowledge_proposed', offerArgs)).count, 3);
  const afterUndo = await view('knowledge_page', { ...pageArgs, section: 'About' });
  assert.equal(afterUndo.items.find(item => item.fact_id === passport).section, 'About');
  report.checks.push('Not now preserves offers. Record and Undo move the passport, add or remove two questions, and show or remove Travel');
  const original = card.getByRole('checkbox', { name: 'Select What is Sam’s Global Entry number?', exact: true });
  const newOffer = card.getByRole('checkbox', { name: 'Select What is travel detail 1?', exact: true });
  for (const row of await rows.all()) await row.check();
  await original.scrollIntoViewIfNeeded();
  assert.equal(await original.isChecked(), true);
  const held = await original.elementHandle();
  const box = await original.boundingBox();
  const incoming = page.waitForResponse(async response => {
    if (new URL(response.url()).pathname !== '/api/view') return false;
    const { name, args } = response.request().postDataJSON();
    if (name !== 'knowledge_proposed' || args.request_page_id !== pageArgs.page_id) return false;
    return (await response.json()).count === 16;
  });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    const receipt = await control({ method: 'wiki_archivist_more_offers', wiki, keeper, message_id, page_id: pageArgs.page_id });
    assert.equal(receipt.count, 13);
    await incoming;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await newOffer.count(), 0);
    assert.deepEqual(await original.boundingBox(), box);
  } finally {
    await page.mouse.up();
  }
  await newOffer.waitFor();
  await card.getByRole('button', { name: 'Record 15', exact: true }).waitFor();
  assert.equal(await original.isChecked(), false);
  assert.equal(await original.evaluate((node, before) => node === before, held), true);
  assert.equal(await newOffer.evaluate((node, before) =>
    Boolean(node.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING), held), true);
  await held.dispose();
  report.checks.push('The shared page card keeps its checkbox under a held press as newer offers arrive');
  await page.screenshot({ path: join(output, 'page-offer-new-arrivals.png') });
  assert.deepEqual(report.pageErrors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
}
