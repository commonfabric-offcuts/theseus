import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { watchWikiPageErrors } from './wiki_navigation_errors.mjs';

const output = process.argv[2], engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-new-wiki-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine,
  checks: [], pageErrors: [], navigationReadCancellations: [], shelfNotices: [] };
let browser;
async function waitForStorage(check, message) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(40);
  }
  assert.fail(message);
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await desktop.newPage();
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  const reads = [], modules = [], wikiCreates = [];
  let leaving = false;
  const trackErrors = target => watchWikiPageErrors(target, {
    engine, origin, leaving: () => leaving, errors: report.pageErrors,
    cancelledReads: report.navigationReadCancellations, shelfNotices: report.shelfNotices,
  });
  await trackErrors(page);
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path === '/api/command') {
      const command = request.postDataJSON();
      if (command?.kind === 'wiki.create') wikiCreates.push(command.args);
    }
    if (modulePattern('wiki-new-wiki.mjs').test(path)) modules.push(path);
  });
  const leave = async action => {
    leaving = true;
    try { return await action(); }
    finally { leaving = false; }
  };
  const site = async (target = page) => {
    await leave(async () => {
      await target.goto(origin + '/?topic=t1');
      await target.locator('body[data-ready=true]').waitFor();
    });
    await target.getByRole('tab', { name: /^Knowledge/ }).click();
    await target.getByRole('button', { name: /New wiki/ }).waitFor();
  };
  page.setDefaultTimeout(12000);
  await site();
  // Knowledge preloads the researcher for the topic bar. Opening the sheet
  // should read current settings once more and still load its module lazily.
  const setupReads = () => reads.filter(name => name === 'knowledge_wiki_setup').length;
  await waitForStorage(() => setupReads() > 0, 'Expected the topic bar setup read.');
  assert.equal(setupReads(), 1);
  assert.deepEqual(modules, []);
  const open = page.getByRole('button', { name: /New wiki/ });
  const dialog = page.getByRole('dialog', { name: 'New wiki' });
  const create = dialog.getByRole('button', { name: 'Create wiki' });
  const frame = page.locator('.wiki-page-frame');
  const openList = () => frame.getByRole('button', { name: '‹ Wikis' }).click();
  const list = async () => (await view('knowledge_wikis', { topic_id: 't1' })).items;

  await open.click();
  await dialog.waitFor();
  assert.equal(modules.length, 1);
  assert.equal(setupReads(), 2);
  assert.equal(await dialog.getByLabel('Name').evaluate(input => input === input.ownerDocument.activeElement), true);
  assert.equal(await dialog.getByRole('status').evaluate(el => getComputedStyle(el).display), 'block');
  assert.equal(await dialog.getByLabel('Who keeps it').inputValue(), '');
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  const discard = page.locator('.release-toast').filter({ hasText: 'Wiki draft discarded' });
  const discardNotice = page.locator('.release-toast').filter({ hasText: /(?:Page|Wiki) draft discarded/ });
  const restoreDraft = () => discard.getByRole('button', { name: 'Undo', exact: true }).click();
  await cancel.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await discardNotice.count(), 0);
  await open.click();
  await dialog.getByLabel('Name').fill('Nothing kept');
  await dialog.getByLabel('Name').fill('');
  await cancel.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await discardNotice.count(), 0);
  await open.click();
  await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
  assert.equal(await dialog.getByLabel('Who researches').inputValue(), '');
  await dialog.getByLabel('Name').fill('An expiring draft');
  await cancel.click();
  await discard.waitFor();
  await discard.waitFor({ state: 'hidden' });
  const setup = await control({ method: 'wiki_new_researcher' });
  assert.ok(setup.research_agent?.id);
  assert.deepEqual(setup.keepers, []);
  await open.click();
  assert.equal(await dialog.getByLabel('Name').inputValue(), '');
  assert.equal(await dialog.getByRole('radio', { name: /Keeps records/ }).isChecked(), true);
  const keeper = dialog.getByLabel('Who keeps it');
  assert.equal(await keeper.locator('option:checked').textContent(), 'No one yet');
  assert.deepEqual(await keeper.selectOption(setup.research_agent.id), [setup.research_agent.id]);
  await dialog.getByLabel('Name').fill('Household records');
  await dialog.getByLabel('Keeps', { exact: true }).fill('Service dates and repair notes');
  await page.screenshot({ path: join(output, 'keeps-1280.png') });
  await create.click();
  await frame.getByRole('heading', { name: 'Household records', exact: true }).waitFor();
  const keeps = (await list()).find(wiki => wiki.name === 'Household records');
  assert.equal(keeps.purpose, 'keeps');
  const settings = (await view('knowledge_wiki', { wiki_id: keeps.id })).wiki;
  assert.equal(settings.keeper_id, setup.research_agent.id);
  assert.equal(settings.keeps, 'Service dates and repair notes');
  assert.equal(wikiCreates.at(-1)?.cadence, 'nightly');
  assert.equal(settings.cadence, 'nightly');
  report.checks.push('The first Keeps Wiki starts with No one yet and can save a ready teammate as keeper');

  await openList();
  await open.click();
  assert.equal(await keeper.inputValue(), setup.research_agent.id);
  await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
  assert.equal(await dialog.getByLabel('Who researches').inputValue(), setup.research_agent.id);
  assert.equal(await dialog.getByLabel('Who researches').locator('option:checked').textContent(), setup.research_agent.name);
  assert.equal(await dialog.getByLabel('Who researches').locator('option[value=""]').count(), 0);
  assert.equal(await dialog.getByLabel('Question 1', { exact: true }).getAttribute('placeholder'), 'Ask a question');
  await dialog.getByLabel('Name').fill('Tidal habitats');
  await dialog.getByLabel('Question 1', { exact: true }).fill('Which grasses survive the spring tide?');
  await dialog.getByRole('button', { name: '＋ Add', exact: true }).click();
  await dialog.getByLabel('Question 2', { exact: true }).fill('When does the water reach the boardwalk?');
  await dialog.getByLabel('How often').selectOption('nightly');
  await dialog.getByLabel('Recording').selectOption('ask');
  const blockingPage = await desktop.newPage();
  await site(blockingPage);
  await page.bringToFront();
  await dialog.getByLabel(/^Tell .* what to look into/).fill('Start with last year’s survey.');
  await dialog.getByLabel(/^Tell .* what to look into/).press('Escape');
  await discard.waitFor();
  await page.screenshot({ path: join(output, 'learns-draft-undo.png') });
  await blockingPage.getByRole('button', { name: /New wiki/ }).click();
  await blockingPage.getByRole('dialog', { name: 'New wiki' }).waitFor();
  await page.bringToFront();
  await restoreDraft();
  const blockedUndo = page.locator('.release-toast').filter({ hasText: 'Couldn’t restore the draft.' });
  await blockedUndo.waitFor();
  assert.equal(await dialog.isVisible(), false);
  const retryUndo = blockedUndo.getByRole('button', { name: 'Undo', exact: true });
  await retryUndo.waitFor({ timeout: 1500 });
  await blockingPage.close();
  await page.waitForFunction(async () => (await navigator.locks.query()).held.every(
    lock => !lock.name.includes('"kind":"wiki-create"')));
  await retryUndo.click();
  assert.equal(await dialog.getByLabel('Name').inputValue(), 'Tidal habitats');
  assert.equal(await dialog.getByRole('radio', { name: /Learns a subject/ }).isChecked(), true);
  assert.equal(await dialog.getByLabel('Question 1', { exact: true }).inputValue(), 'Which grasses survive the spring tide?');
  assert.equal(await dialog.getByLabel('Question 2', { exact: true }).inputValue(), 'When does the water reach the boardwalk?');
  assert.equal(await dialog.getByLabel('How often').inputValue(), 'nightly');
  assert.equal(await dialog.getByLabel('Recording').inputValue(), 'ask');
  assert.equal(await dialog.getByLabel(/^Tell .* what to look into/).inputValue(), 'Start with last year’s survey.');
  report.checks.push('Untouched Cancel stays quiet and an expired Wiki draft clears. Undo retries after a second tab releases the New wiki journal and restores the complete Learns form.');
  assert.equal(await dialog.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(23, 29, 32)');
  assert.equal(await dialog.getByLabel('Who researches').evaluate(el => getComputedStyle(el).appearance), 'none');
  const actionBounds = await create.boundingBox();
  const sheetBounds = await dialog.boundingBox();
  assert.ok(actionBounds.y + actionBounds.height <= sheetBounds.y + sheetBounds.height);
  await page.screenshot({ path: join(output, 'learns-1280.png') });

  const creations = [], questionOps = [];
  let rejectFirst = true, loseCreate = false, loseQuestions = false, interruptQuestions = false;
  const lostReceipt = async (route, command) => {
    const forwarded = await route.fetch();
    const answer = await forwarded.json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    await route.fulfill({ response: forwarded, json: {
      instance_id: command.instance_id, operation_id: command.operation_id, kind: command.kind,
      status: 'unknown', recorded: false, error: { message: 'The confirmation was interrupted.' },
    } });
  };
  await page.route('**/api/command', async route => {
    const outgoing = route.request().postDataJSON();
    if (outgoing.kind === 'wiki.create') {
      creations.push(outgoing.operation_id);
      if (loseCreate) {
        loseCreate = false;
        return lostReceipt(route, outgoing);
      }
    }
    if (outgoing.kind !== 'knowledge.wiki_questions') return route.continue();
    questionOps.push(outgoing.operation_id);
    if (loseQuestions) {
      loseQuestions = false;
      return lostReceipt(route, outgoing);
    }
    if (interruptQuestions) {
      interruptQuestions = false;
      await route.fulfill({ json: { instance_id: outgoing.instance_id, operation_id: outgoing.operation_id,
        kind: outgoing.kind, status: 'unknown', recorded: false, error: { message: 'The questions did not reach Theseus.' } } });
      return;
    }
    if (!rejectFirst) return route.continue();
    rejectFirst = false;
    await route.fulfill({ json: { instance_id: outgoing.instance_id, operation_id: outgoing.operation_id,
      kind: outgoing.kind, status: 'rejected', recorded: true, error: { message: 'The questions need a correction.' } } });
  });
  await create.click();
  const retry = frame.getByRole('region', { name: 'Unsaved starting questions' });
  const retryHeading = retry.getByRole('heading', { name: 'The wiki is made. 2 questions didn’t save' });
  await retryHeading.waitFor();
  assert.equal(await retryHeading.evaluate(el => getComputedStyle(el).color), 'rgb(235, 230, 222)');
  await page.screenshot({ path: join(output, 'questions-retry-1280.png') });
  assert.equal(await retry.getByLabel('Question 2', { exact: true }).inputValue(), 'When does the water reach the boardwalk?');
  await retry.getByLabel('Question 2', { exact: true }).fill('At which tide is the boardwalk covered?');
  await leave(() => page.getByRole('tab', { name: /^Feed/ }).click());
  assert.equal(creations.length, 1);
  await site();
  await open.click();
  assert.equal(await retry.getByLabel('Question 2', { exact: true }).inputValue(), 'At which tide is the boardwalk covered?');
  const correctedQuestion = retry.getByLabel('Question 2', { exact: true });
  await correctedQuestion.evaluate(input => {
    input.addEventListener('input', () => {
      const key = Object.keys(sessionStorage).find(name => name.startsWith('theseus-wiki-draft:'));
      window.capturedWikiDraft = { key, value: sessionStorage.getItem(key) };
    }, { once: true });
  });
  await correctedQuestion.fill('Which tides reach the boardwalk?');
  const staleDraft = await page.evaluate(() => window.capturedWikiDraft);
  assert.ok(staleDraft?.value);
  await openList();
  await waitForStorage(() => page.evaluate(async key => {
    const lock = 'theseus-notebook-writing:' + key.slice('theseus-wiki-draft:'.length);
    return !(await navigator.locks.query()).held.some(entry => entry.name === lock);
  }, staleDraft.key), 'Expected the previous tab to release the editor lock.');

  const secondTab = await desktop.newPage();
  await trackErrors(secondTab);
  await site(secondTab);
  await secondTab.getByRole('button', { name: /New wiki/ }).click();
  const otherRetry = secondTab.getByRole('region', { name: 'Unsaved starting questions' });
  await otherRetry.getByLabel('Question 2', { exact: true }).fill('At which tide is the boardwalk covered?');
  await waitForStorage(() => secondTab.evaluate(key => sessionStorage.getItem(key) === null, staleDraft.key),
    'Expected the other tab to finish saving its draft.');
  await leave(() => secondTab.close());

  // Deliberately restore the tab backup that would survive an interrupted write.
  await page.evaluate(({ key, value }) => sessionStorage.setItem(key, value), staleDraft);
  await open.click();
  assert.equal(await correctedQuestion.inputValue(), 'At which tide is the boardwalk covered?');
  await retry.getByRole('button', { name: 'Try again' }).click();
  await retry.waitFor({ state: 'hidden' });
  await frame.locator('.wiki-page-title').filter({ hasText: /^Tidal habitats$/ }).waitFor();
  assert.equal(creations.length, 1);
  assert.equal(questionOps.length, 2);
  assert.notEqual(questionOps[0], questionOps[1]);
  const research = (await list()).find(wiki => wiki.name === 'Tidal habitats');
  assert.equal((await list()).filter(wiki => wiki.name === research.name).length, 1);
  const researchSettings = (await view('knowledge_wiki', { wiki_id: research.id })).wiki;
  assert.equal(researchSettings.keeper_id, setup.research_agent.id);
  assert.equal(researchSettings.cadence, 'daily');
  assert.equal(researchSettings.schedule.at, '03:00');
  assert.equal(researchSettings.schedule.aim, 'start');
  assert.equal(researchSettings.approve_first, true);
  assert.equal(researchSettings.keeps, 'Start with last year’s survey.');
  const answers = await view('knowledge_research', { wiki_id: research.id, section: 'open_questions' });
  assert.deepEqual(answers.open_questions.map(question => question.words).sort(),
    ['At which tide is the boardwalk covered?', 'Which grasses survive the spring tide?']);
  report.checks.push('Learns keeps corrected questions on reload, prefers a newer saved edit from another tab, and retries without a second Wiki');

  await openList();
  await open.click();
  await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
  await dialog.getByLabel('Name').fill('Estuary seasons');
  await dialog.getByLabel('Question 1', { exact: true }).fill('When do the plovers return?');
  loseCreate = true;
  loseQuestions = true;
  await create.click();
  const createFailure = dialog.getByRole('status').filter({ hasText: 'The confirmation was interrupted.' });
  await createFailure.waitFor();
  const failureBounds = await createFailure.boundingBox();
  const retryActionBounds = await dialog.getByRole('button', { name: 'Check wiki' }).boundingBox();
  assert.ok(failureBounds.y + failureBounds.height <= retryActionBounds.y);
  assert.ok(failureBounds.y >= (await dialog.locator('footer').boundingBox()).y - 48);
  await site();
  await open.click();
  await dialog.getByRole('button', { name: 'Check wiki' }).click();
  await retry.getByText('The wiki is made. Check whether the questions saved.').waitFor();
  assert.equal(await retry.getByLabel('Question 1', { exact: true }).isDisabled(), true);
  await retry.getByRole('button', { name: 'Try again' }).click();
  await retry.waitFor({ state: 'hidden' });
  await frame.locator('.wiki-page-title').filter({ hasText: /^Estuary seasons$/ }).waitFor();
  assert.equal(creations.length, 3);
  assert.equal(creations[1], creations[2]);
  assert.equal(questionOps.length, 4);
  assert.equal(questionOps[2], questionOps[3]);
  const season = (await list()).filter(wiki => wiki.name === 'Estuary seasons');
  assert.equal(season.length, 1);
  const seasonQuestions = await view('knowledge_research', { wiki_id: season[0].id, section: 'open_questions' });
  assert.deepEqual(seasonQuestions.open_questions.map(question => question.words), ['When do the plovers return?']);
  report.checks.push('Lost Create and question receipts replay the exact original IDs and write each record once');

  await openList();
  await open.click();
  await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
  await dialog.getByLabel('Name').fill('Marsh crossings');
  await dialog.getByLabel('Question 1', { exact: true }).fill('Which bridges flood first?');
  interruptQuestions = true;
  await create.click();
  await retry.getByText('The questions did not reach Theseus.').waitFor();
  await control({ method: 'epoch', epoch: 'wiki-1027-restored', complete: false });
  await site();
  await open.click();
  await retry.getByRole('button', { name: 'Try again' }).click();
  await retry.getByRole('button', { name: 'Set aside saved questions' }).click();
  const editable = retry.getByLabel('Question 1', { exact: true });
  await editable.fill('Which footbridges flood during winter?');
  await retry.getByRole('button', { name: 'Try again' }).click();
  await retry.waitFor({ state: 'hidden' });
  await frame.locator('.wiki-page-title').filter({ hasText: /^Marsh crossings$/ }).waitFor();
  assert.equal(creations.length, 4);
  assert.equal(questionOps.length, 6);
  assert.notEqual(questionOps[4], questionOps[5]);
  const marsh = (await list()).filter(wiki => wiki.name === 'Marsh crossings');
  assert.equal(marsh.length, 1);
  const marshQuestions = await view('knowledge_research', { wiki_id: marsh[0].id, section: 'open_questions' });
  assert.deepEqual(marshQuestions.open_questions.map(question => question.words), ['Which footbridges flood during winter?']);
  report.checks.push('After an authority change, setting aside an unrecorded question request keeps the Wiki and editable questions');

  await leave(() => page.close());
  const phone = await browser.newPage({ viewport: { width: 390, height: 750 }, hasTouch: true, reducedMotion: 'reduce' });
  await trackErrors(phone);
  await phone.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await leave(async () => {
    await phone.goto(origin + '/?topic=t1');
    await phone.locator('body[data-ready=true]').waitFor();
  });
  await phone.getByRole('tab', { name: /^Knowledge/ }).click();
  await phone.getByRole('button', { name: /New wiki/ }).click();
  const phoneDialog = phone.getByRole('dialog', { name: 'New wiki' });
  await phoneDialog.getByRole('radio', { name: /Learns a subject/ }).check();
  await phoneDialog.getByLabel('Name').fill('Tidal habitats');
  await phoneDialog.getByLabel('Question 1', { exact: true }).fill('Which grasses survive the spring tide?');
  const bounds = await phoneDialog.boundingBox();
  assert.ok(Math.abs(bounds.width - 390) < 1 && Math.abs(bounds.height - 750) < 1, JSON.stringify(bounds));
  assert.equal(await phoneDialog.locator('footer').evaluate(el => getComputedStyle(el).position), 'sticky');
  await phone.screenshot({ path: join(output, 'learns-390.png') });
  await phoneDialog.getByLabel('Name').press('Escape');
  await phoneDialog.waitFor({ state: 'hidden' });
  report.checks.push('The phone sheet fills the viewport with sticky actions and closes with Escape');
  const paper = await browser.newPage({ viewport: { width: 900, height: 700 }, colorScheme: 'dark' });
  await paper.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  await trackErrors(paper);
  await site(paper);
  await paper.getByRole('button', { name: /New wiki/ }).click();
  const paperDialog = paper.getByRole('dialog', { name: 'New wiki' });
  assert.equal(await paperDialog.evaluate(el => getComputedStyle(el).colorScheme), 'light');
  await paper.screenshot({ path: join(output, 'keeps-paper-900.png') });
  report.checks.push('The Paper sheet keeps its light controls with a dark system appearance');
  assert.ok(report.shelfNotices.length <= 1, JSON.stringify(report.shelfNotices));
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'native.json'), JSON.stringify(report, null, 2));
}
