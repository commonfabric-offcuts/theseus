// Run from either checkout with OUT, chromium|webkit and --control for the old behavior.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode, filter = ''] = process.argv.slice(2);
const before = mode === '--control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-cover.mjs', 'reply-stacks.mjs', 'stack-feed.mjs', 'reader.mjs',
  'dossier-list-row.mjs', 'open-dossiers.mjs', 'for-you-window.mjs']);
const table = '| Check | Result |\n| --- | --- |\n| Signs | Replaced |\n| Bridge | Inspected |';
const report = { engine, before, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

async function commit(request) {
  const receipt = await control({ ...request, operation_id: crypto.randomUUID() });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function setup(field, actor, agent) {
  const topic = 'survey-' + field, title = field === 'stands' ? 'Coastal path' : 'Ridge path';
  const sentence = field === 'stands' ? 'The coast is open.' : 'The ridge is open.';
  const text = table + '\n\n' + sentence + ' Bring a map.';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: title + ' survey', participants: [agent] }] });
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id: topic, source: 'topic',
    sender, body, read: true, whole_topic: true, post_args: extra });
  const { message_id: root } = await post(actor, 'Please check the trail markers.', { divergence_reason: 'New survey.' });
  await post(agent, 'The survey is complete.', { reply_to: root, reply_without_quote: 'A general update.' });
  const act = (kind, sender, args) => commit({ method: 'stack_act', kind: 'stack.' + kind, sender, message_id: root, args });
  await act('name', actor, { name: title });
  const { cover_revision } = await act('cover', agent, { nature: 'Build', stands: field === 'stands' ? text : null,
    sections: field === 'settled' ? { settled: text } : { why: 'Visitors need current maps.' } });
  const question = 'Which map should we print for the ' + title.toLowerCase() + '?';
  const { message_id: reply } = await post(agent, question, {
    reply_to: root, reply_without_quote: 'This is about the whole survey.', intent: 'ask', addressees: [actor],
    ask_wait: { root_id: root, cover_revision, questions: [
      { actor_id: actor, text: question, options: ['Path', 'Region'], default: 'Path', reason: null },
    ] },
  });
  return { topic, root, reply, title, sentence };
}

async function check(origin, sample, key, width, look) {
  const { topic, root, reply, title, sentence } = sample;
  const expected = before ? 'Check, Result · 2 rows' : sentence;
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push({ key, message: error.message }));
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  const press = target => phone ? target.tap() : target.click();
  const url = origin + '/?topic=' + topic;
  const visit = async (suffix = '') => {
    await page.goto(url + suffix);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
  };
  const shot = async label => {
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: join(output, key + '-' + label + '.png'), animations: 'disabled' });
  };
  const result = { key };
  await visit();
  const card = page.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
  const heading = card.locator('.cover-heading .cover-brief');
  await heading.waitFor();
  report.served ??= await verifyPencilBuild(page, build);
  result.heading = await heading.textContent();
  assert.equal(result.heading, expected);
  // The phone feed can restore its initial position while the fonts load.
  await heading.evaluate(async element => {
    await document.fonts.ready;
    for (let attempt = 0; attempt < 30; attempt++) {
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const { top, bottom } = element.getBoundingClientRect();
      if (top >= 48 && bottom <= innerHeight) return;
    }
    throw new Error('Cover heading did not settle in the viewport');
  });
  await shot('cover');
  const toggle = card.locator('.cover-deep-toggle');
  await press(toggle);
  const body = card.locator('.cover-deep-body');
  const grid = body.locator('table').first();
  await grid.waitFor();
  result.cells = await grid.locator('th,td').allTextContents();
  assert.deepEqual(result.cells.map(cell => cell.trim()), ['Check', 'Result', 'Signs', 'Replaced', 'Bridge', 'Inspected']);
  assert.ok((await body.textContent()).includes(sentence + ' Bring a map.'));
  await grid.scrollIntoViewIfNeeded();
  await shot('body');
  await press(toggle);
  const row = container => container.locator('button[data-open-dossier="' + root + '"] .open-dossier-title');
  await press(page.locator('#open-dossiers-count'));
  const list = row(page.locator('#open-dossiers-popup[open]'));
  await list.waitFor();
  result.list = await list.textContent();
  assert.equal(result.list, title);
  await shot('list');
  await page.keyboard.press('Escape');
  await page.locator('#open-dossiers-popup').waitFor({ state: 'hidden' });
  if (phone) await press(page.locator('#things-open'));
  const rail = page.locator('#things .things-sec[data-key=dossiers]');
  if (!await rail.evaluate(el => el.open)) await press(rail.locator('.things-disclosure'));
  const entry = row(rail);
  await entry.waitFor();
  result.rail = await entry.textContent();
  assert.equal(result.rail, title);
  await entry.scrollIntoViewIfNeeded();
  await shot('rail');
  if (phone) await visit();
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
  if (phone) await press(page.locator('#phone-for-you[aria-haspopup=dialog]'));
  else {
    const header = panel.locator('.floating-window-title');
    if (await header.getAttribute('aria-expanded') !== 'true') await press(header);
  }
  const link = panel.locator('[data-dossier="' + root + '"] .for-you-dossier-name');
  await link.waitFor();
  result.forYou = await link.textContent();
  assert.equal(result.forYou, title);
  await link.scrollIntoViewIfNeeded();
  await shot('for-you');
  await visit('&message=' + reply);
  const reader = page.locator('#reader-cover');
  const summary = reader.locator(':scope > summary');
  await summary.waitFor();
  result.reader = await summary.locator('.reader-cover-words').textContent();
  assert.equal(result.reader, expected);
  await shot('reader');
  for (let i = 0; i < 2; i++) {
    await press(summary);
    const brief = reader.locator('.cover-brief');
    await brief.waitFor();
    assert.equal(await brief.textContent(), expected);
    await press(summary);
  }
  report.cases.push(result);
  console.log(engine, key, 'passed');
  await context.close();
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const field of ['stands', 'settled']) {
    const sample = await setup(field, actor, agent);
    for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
      const key = [field, width, look].join('-');
      if (key.includes(filter)) await check(origin, sample, key, width, look);
    }
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  report.status = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2) + '\n');
  assert.deepEqual(report.status, { code: 0, signal: null });
}
