import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out] = process.argv.slice(2);
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const topics = ['Alpha', 'Beta', 'Gamma'].map(title => ({ id: 'batch-' + title.toLowerCase(), title: title + ' batch topic' }));
let browser, page;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const result = await control({ method: 'navigation_topics', topics });
  for (const receipt of result) assert.equal(receipt.status, 'committed');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(12500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const outline = page.locator('#outline');
  const disclosure = outline.locator('.ol-outcome[data-workspace-id=w1] .ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  const row = topic => outline.locator(`a[data-topic-id="${topic.id}"]`);
  const modifier = await page.evaluate(() => /mac/i.test(navigator.platform) ? 'Meta' : 'Control');
  const choice = (menu, name) => page.getByRole('menu', { name, exact: true }).getByRole('menuitem', { name: menu, exact: true });
  const open = async selected => {
    await row(selected).click({ button: 'right' });
    await choice('Topic actions', 'Selected topics').click();
  };
  const pick = async () => {
    for (const topic of topics) {
      if (await row(topic).getAttribute('aria-selected') !== 'true') await row(topic).click({ modifiers: [modifier] });
    }
    for (const topic of topics) assert.equal(await row(topic).getAttribute('aria-selected'), 'true');
    await open(topics[0]);
  };
  const action = name => choice(name, 'Topic actions');
  const toast = page.locator('.kept-dossier-toast');
  const read = topic => control({ method: 'agent_view', actor, name: 'topic', args: { topic_id: topic.id } }).then(response => response.topic);

  await pick();
  await action('Dim · 3').waitFor();
  await page.getByRole('menu', { name: 'Topic actions', exact: true }).getByText('3 topics selected').waitFor();
  assert.equal(await action('Rename').count(), 0);
  if (engine === 'chromium') {
    for (const width of [1280, 390]) {
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width, height: 900 });
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        if (width === 390 && await page.locator('#rail-open').getAttribute('aria-expanded') !== 'true') {
          await page.locator('#rail-open').click();
        }
        await pick();
        await action('Dim · 3').waitFor();
        await page.screenshot({ path: out + '/menu-' + width + '-' + colorScheme + '.png' });
        await page.keyboard.press('Escape');
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await pick();
  }
  await action('Dim · 3').click();
  await toast.getByText('Dimmed 3 of 3.').waitFor();
  for (const topic of topics) assert.equal(await row(topic).getAttribute('data-dimmed'), 'true');
  await pick();
  await action('Undim · 3').click();
  await toast.getByText('Undimmed 3 of 3.').waitFor();

  const refuseBeta = async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'topic.update' || request.target.topic_id !== topics[1].id || request.args.archived !== true) {
      return route.fallback();
    }
    await route.fulfill({ json: { v: 1, instance_id: request.instance_id, operation_id: request.operation_id,
      kind: request.kind, recorded: true, status: 'rejected', error: { code: 'FORBIDDEN', message: 'Access changed.' } } });
  };
  await page.route('**/api/command', refuseBeta);
  await pick();
  await action('Archive · 3').click();
  await toast.getByText("Archived 2 of 3. 1 couldn't be archived and is still selected.", { exact: true }).waitFor();
  assert.equal(await row(topics[1]).getAttribute('aria-selected'), 'true');
  for (const [index, topic] of topics.entries()) assert.equal((await read(topic)).archived, index !== 1);
  await page.screenshot({ path: out + '/partial.png' });
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  await toast.getByText('Brought back 2 of 2.').waitFor();
  await page.unroute('**/api/command', refuseBeta);
  for (const topic of topics) assert.equal((await read(topic)).archived, false);

  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await row(topics[0]).click();
  await page.waitForURL(url => url.searchParams.get('topic') === topics[0].id);
  await page.locator('body[data-ready=true]').waitFor();
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  const archives = [];
  const recordArchives = request => {
    if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return;
    const command = request.postDataJSON();
    if (command.kind === 'topic.update' && command.args.archived === true) archives.push(command.target.topic_id);
  };
  page.on('request', recordArchives);
  await pick();
  await action('Archive · 3').click();
  await page.waitForURL(url => !url.searchParams.has('topic'));
  await toast.getByText('Archived 3 of 3.').waitFor();
  assert.deepEqual(archives, [topics[1].id, topics[2].id, topics[0].id]);
  page.off('request', recordArchives);
  for (const topic of topics) assert.equal((await read(topic)).archived, true);
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  await toast.getByText('Brought back 3 of 3.').waitFor();
  for (const topic of topics) assert.equal((await read(topic)).archived, false);

  await pick();
  await action('Mark done · 3').click();
  await toast.getByText('Marked done 3 of 3.').waitFor();
  for (const topic of topics) assert.equal((await read(topic)).state, 'done');
  assert.deepEqual(errors, []);
  console.log(`${engine}: three topics dimmed and undimmed, partial archive and Undo confirmed, open topic archived last, and all three marked done`);
} catch (error) {
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
