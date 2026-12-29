import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;

try {
  const { origin, token, actor, instance_id: instance } = await control({ method: 'ready' });
  const topics = [
    { id: 'starred-page-second', title: 'Second topic' },
    { id: 'starred-page-third', title: 'Third topic' },
  ];
  await control({ method: 'navigation_topics', topics });
  const pages = Array.from({ length: 8 }, (_, index) => 'n868-' + index);
  for (const id of pages) {
    const created = await control({ method: 'agent_page', operation_id: 'create-' + id, item_id: id,
      topic_id: 't1', title: 'Starred page ' + id, body: '## First card\n\nFixture Notebook.\n\n## Second card\n\nKeep reading here.' });
    assert.equal(created.status, 'committed', JSON.stringify(created.error));
  }
  const [local, persistent, ...others] = pages;
  const source = await control({ method: 'agent_view', actor, name: 'topic', args: { topic_id: 't1' } });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const boot = await (await context.request.get(origin + '/api/bootstrap', { headers })).json();
  for (const id of pages) {
    const response = await context.request.post(origin + '/api/command', { headers, data: {
      v: 1, instance_id: instance, operation_id: randomUUID(), kind: 'memory.star',
      target: { item_id: id }, expected: { star_revision: 0, authority: {
        authority_id: boot.authority.authority_id, authority_epoch: boot.authority.authority_epoch,
      } }, args: { starred: true },
    } });
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  }

  await context.addInitScript(({ instance, actor }) => {
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
  }, { instance, actor });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const downloads = [], pageErrors = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  page.on('pageerror', error => pageErrors.push(error.message));
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const star = id => page.locator('#outline .ol-page[data-page-id="' + id + '"]');
  const panel = id => page.locator('.notebook-window[data-notebook-page="' + id + '"]');
  const sheet = page.locator('#notebook-sheet-dialog[open]');
  const card = id => panel(id).locator('.deck-card .deck-words').first();
  const picked = id => panel(id).locator('.deck-card[aria-current=true]');
  const option = id => star(id).click({ modifiers: ['Alt'] });

  await page.goto(origin + '/?topic=t1');
  await ready();
  await page.evaluate(() => { window.starredPageWindowDocument = true; });
  const moreStars = page.locator('#outline .ol-pages[data-parent-topic-id=t1] button').filter({ hasText: 'More starred pages' });
  const showStars = async () => {
    await Promise.race([star(local).waitFor(), moreStars.waitFor()]);
    if (!await star(local).isVisible()) await moreStars.click();
  };
  try {
    await showStars();
    await star(local).click();
  } catch (error) {
    await writeFile(join(output, 'outline-on-failure.txt'), await page.locator('#outline').innerText());
    await page.screenshot({ path: join(output, 'outline-on-failure.png') });
    throw error;
  }
  await sheet.waitFor();
  assert.equal(await panel(local).count(), 0);
  await sheet.getByRole('button', { name: 'Pop out into a window' }).click();
  await card(local).waitFor();
  await option(persistent);
  await card(persistent).waitFor();
  await picked(persistent).press('ArrowDown');
  await picked(persistent).getByText('Second card', { exact: true }).waitFor();
  await panel(persistent).locator('.notebook-window-topic').waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');
  await page.screenshot({ path: join(output, 'origin-topic.png') });

  for (const { id } of topics) {
    await page.locator('#outline a[data-topic-id="' + id + '"]').click();
    await page.waitForURL('**/?topic=' + id);
    await ready();
    await card(persistent).waitFor();
    await picked(persistent).getByText('Second card', { exact: true }).waitFor();
    await panel(local).waitFor({ state: 'detached' });
    const topic = panel(persistent).locator('.notebook-window-topic');
    await topic.waitFor();
    assert.equal((await topic.textContent()).trim(), '· in ' + source.topic.title);
    assert.equal(await page.evaluate(() => window.starredPageWindowDocument), true);
  }
  await page.screenshot({ path: join(output, 'other-topic.png') });

  await option(persistent);
  assert.equal(await panel(persistent).count(), 1);
  for (const id of others.slice(0, 5)) {
    await option(id);
    await card(id).waitFor();
  }
  await option(others[5]);
  assert.equal(await page.locator('.notebook-window').count(), 6);
  assert.equal(await panel(others[5]).count(), 0);
  assert.deepEqual(downloads, []);
  assert.deepEqual(pageErrors, []);
  let releaseRead;
  const release = new Promise(resolve => { releaseRead = resolve; });
  const slowPageRead = request => {
    if (!request.url().endsWith('/api/view')) return false;
    const query = request.postDataJSON();
    return query?.name === 'memory_current' && query.args?.item_id === others[0];
  };
  const delay = async route => {
    if (slowPageRead(route.request())) await release;
    await route.continue();
  };
  await page.route('**/api/view', delay);
  try {
    await Promise.all([page.waitForRequest(slowPageRead), page.reload()]);
    await ready();
    await panel(others[4]).locator('.deck-card').first().waitFor();
    await panel(others[4]).getByRole('button', { name: 'Close, keeping your writing' }).click();
    await panel(others[4]).waitFor({ state: 'detached' });
  } finally { releaseRead(); }
  await card(others[0]).waitFor();
  await page.unroute('**/api/view', delay);
  await page.reload();
  await ready();
  await card(persistent).waitFor();
  assert.equal(await page.locator('.notebook-window').count(), 5);
  assert.equal(await panel(local).count(), 0);
  assert.equal(await panel(others[4]).count(), 0);

  await writeFile(join(output, 'result.json'), JSON.stringify({
    ordinaryClick: 'sheet', optionClick: 'floating window', inPlaceSwitches: topics.length,
    restored: true, localDisposed: true, sourceTitle: source.topic.title,
    limit: 6, selectedCardKept: true, closeDuringRestoreStaysClosed: true, downloads, pageErrors,
  }, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  assert.equal(result.code, 0, errors());
}
