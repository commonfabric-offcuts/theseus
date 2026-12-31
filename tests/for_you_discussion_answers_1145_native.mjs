import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine = 'chromium', look = 'black', width = '1280', evidence] = process.argv.slice(2);
const phone = Number(width) <= 760;
if (evidence) await mkdir(evidence, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser, releaseKnowledge;
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki, project_name: project } = await control({ method: 'wiki_frame_setup', discussions: true, records: true });
  const setup = await control({ method: 'wiki_frame_unread_start', wiki, questions: true });
  // Keep the header opener available while answers arrive and clear. The
  // answer-only rail and hidden opener are covered in for_you_topic_header_2064.
  await control({ method: 'wiki_for_you_waits' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: Number(width), height: 900 },
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  const chip = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
  const waitsOnly = () => chip.and(page.locator(phone ? '[aria-label="For you · 2"]' : '[aria-label="2 for you"]')).waitFor();
  const withAnswer = () => chip.and(page.locator('[aria-label="2 for you · 1 answer"]')).waitFor();
  const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
  const card = words => panel.locator('.for-you-answer').filter({ hasText: words });
  const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const wikiRow = page.locator('[data-wiki-id="' + wiki + '"]');
  const openProject = async () => {
    await wikiRow.click();
    await page.locator('[data-page-key="' + setup.page_id + '"]').click();
    await page.getByRole('heading', { name: project, exact: true }).waitFor();
  };
  const send = (parent, body) => control({ method: 'wiki_frame_cli_reply', parent, body });
  const isDestinationRead = request => request.url().endsWith('/api/view') && request.method() === 'POST' &&
    request.postDataJSON().name === 'knowledge_subject_destination';

  const knowledgeModule = modulePattern('topic-knowledge.mjs');
  const knowledgeHeld = new Promise(resolve => { releaseKnowledge = resolve; });
  const holdKnowledge = async route => {
    await knowledgeHeld;
    if (!page.isClosed()) await route.continue().catch(error => {
      if (!page.isClosed() && !error.message.includes('Route is already handled')) throw error;
    });
  };
  await page.route(knowledgeModule, holdKnowledge);
  await Promise.all([page.waitForRequest(knowledgeModule), knowledge.click()]);
  await send(setup.unrelated, 'The other person is the intended reader.');
  await waitsOnly();
  const first = 'The inventory sits in the archive.';
  await send(setup.fact_root, first);
  await withAnswer();
  await chip.click();
  assert.equal(await chip.locator(phone ? '.for-you-chip-mark' : '.topic-header-wait-mark').isVisible(), true);
  const answer = card(first);
  await answer.waitFor();
  await panel.getByRole('heading', { name: 'ANSWERS TO YOU' }).waitFor();
  await answer.getByText('You asked: What does the project say about the fact?').waitFor();
  await answer.locator('strong').filter({ hasText: first }).waitFor();
  assert.equal(await answer.locator('strong').textContent(), first);
  await answer.locator('footer').getByText(project, { exact: true }).waitFor();
  assert.equal(await answer.locator('footer svg').count(), 1);
  await answer.getByRole('button', { name: 'Reply…' }).waitFor();
  const clash = await answer.evaluate(card => {
    const close = card.querySelector('.for-you-answer-dismiss').getBoundingClientRect();
    const range = document.createRange();
    return [...card.querySelectorAll('.for-you-answer-meta, .for-you-answer-question, .for-you-answer-words')].some(line => {
      range.selectNodeContents(line);
      return [...range.getClientRects()].some(r => r.right > close.left && r.left < close.right && r.bottom > close.top && r.top < close.bottom);
    });
  });
  assert.equal(clash, false, 'no words run under the card\'s ✕');
  if (evidence) await page.screenshot({ path: join(evidence, engine + '-' + look + '-' + width + '-answer.png') });

  const destination = page.waitForResponse(response => isDestinationRead(response.request()));
  await answer.getByRole('button', { name: 'Open', exact: true }).click();
  await (await destination).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const knowledgeResponse = page.waitForResponse(knowledgeModule);
  releaseKnowledge();
  await (await knowledgeResponse).finished();
  await page.unroute(knowledgeModule, holdKnowledge);
  await page.locator('.wiki-discussion').getByText(first, { exact: true })
    .waitFor().catch(error => { throw Error('The newer answer did not open after the first Knowledge import.\n' + error.message); });
  await waitsOnly();
  await knowledge.locator('.discussion-unread').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '‹ Wikis', exact: true }).click();

  const file = 'The checklist is on the shared drive.';
  await send(setup.file_root, file);
  await withAnswer();
  if (!await panel.isVisible()) await chip.click();
  await card(file).locator('footer').getByText('Checklist.txt', { exact: true }).waitFor();
  await card(file).getByRole('button', { name: 'Give a thumbs-up' }).click();
  await card(file).waitFor({ state: 'detached' });
  await waitsOnly();

  const dismissed = 'The survey is due on Tuesday.';
  await send(setup.fact_root, dismissed);
  await withAnswer();
  if (!await panel.isVisible()) await chip.click();
  await card(dismissed).getByRole('button', { name: 'Dismiss answer from For you' }).click();
  await card(dismissed).waitFor({ state: 'detached' });
  await waitsOnly();
  if (await panel.isVisible()) {
    if (!phone) await panel.getByRole('button', { name: 'Minimize', exact: true }).click();
    await panel.getByRole('button', { name: phone ? 'Close For you' : 'Close window', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
  }
  await knowledge.locator('.discussion-unread').getByText('1 new').waitFor();
  await openProject();
  const discuss = page.locator('.wiki-section-prose [data-subject="fact:' + setup.fact_id + '"]');
  await discuss.click();
  await page.locator('.wiki-discussion').getByText(dismissed, { exact: true }).scrollIntoViewIfNeeded();
  await knowledge.locator('.discussion-unread').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '‹ Wikis', exact: true }).click();
  const standalone = 'The field notes are in the upper drawer.';
  await send(setup.loose_root, standalone);
  await withAnswer();
  if (!await panel.isVisible()) await chip.click();
  await card(standalone).locator('footer').getByText('Field notes.txt', { exact: true }).waitFor();
  await card(standalone).getByRole('button', { name: 'Open', exact: true }).click();
  const fileThread = page.locator('.knowledge-file-discussion');
  await fileThread.getByRole('heading', { name: 'Field notes.txt' }).waitFor();
  await fileThread.locator('.wiki-discussion').getByText(standalone, { exact: true }).waitFor();
  await waitsOnly();
  await fileThread.getByRole('button', { name: 'Back to Knowledge', exact: true }).click();
  const lateFile = 'The drawer also has the revised field notes.';
  await send(setup.loose_root, lateFile);
  await withAnswer();
  if (!await panel.isVisible()) await chip.click();

  let release, fulfilled;
  const blocked = new Promise(resolve => { release = resolve; });
  const returned = new Promise(resolve => { fulfilled = resolve; });
  const holdDestination = async route => {
    if (!isDestinationRead(route.request())) return route.fallback();
    await blocked;
    try { await route.fulfill({ response: await route.fetch() }); }
    finally { fulfilled(); }
  };
  await page.route('**/api/view', holdDestination);
  try {
    await Promise.all([
      page.waitForRequest(isDestinationRead),
      card(lateFile).getByRole('button', { name: 'Open', exact: true }).click(),
    ]);
    await openProject();
    release();
    await returned;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await fileThread.count(), 0, 'an older file notification cannot replace a Wiki page');
    assert.equal(new URL(page.url()).searchParams.get('page'), setup.page_id);
  } finally {
    release();
    await page.unroute('**/api/view', holdDestination);
  }
  await page.getByRole('button', { name: '‹ Wikis', exact: true }).click();
  if (!await panel.isVisible()) await chip.click();
  await card(lateFile).getByRole('button', { name: 'Open', exact: true }).click();
  await fileThread.locator('.wiki-discussion').getByText(lateFile, { exact: true }).waitFor();
  await waitsOnly();
  await fileThread.getByRole('button', { name: 'Back to Knowledge', exact: true }).click();
  const feed = 'The archive also holds an index.';
  await send(setup.fact_root, feed);
  await withAnswer();
  await page.getByRole('tab', { name: /^Feed/ }).click();
  await page.locator('#messages').getByText(feed, { exact: true }).scrollIntoViewIfNeeded();
  await waitsOnly();
  await knowledge.click();
  const mixed = 'Both survey entries are ready for review.';
  await send(setup.fact_root, mixed);
  await withAnswer();
  if (!await panel.isVisible()) await chip.click();
  await card(mixed).getByRole('button', { name: 'Reply…' }).click();
  await card(mixed).locator('.card-reply-composer').waitFor();
  await card(mixed).getByRole('button', { name: 'Close and clear the reply' }).click();
  await card(mixed).getByRole('button', { name: 'Give a thumbs-up' }).click();
  await waitsOnly();
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ engine, look, width, opening: true, thumb: true, dismissalLeavesWikiUnread: true, feedClears: true, waitingCountsStaySeparate: true }));
} finally {
  releaseKnowledge?.();
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) throw Error('Fixture stopped: ' + errors.join(''));
}
