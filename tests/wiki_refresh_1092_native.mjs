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
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, pageErrors: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { wiki, second_wiki: secondWiki } = await control({ method: 'wiki_frame_setup', second_wiki: true });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();

  let run = 0;
  const refresh = async (name, change = { method: 'wiki_proposed_refresh', wiki, run: ++run }) => {
    const read = page.waitForResponse(async response => {
      if (!response.url().endsWith('/api/view') || response.request().postDataJSON().name !== name) return false;
      if (!change.name) return true;
      const answer = await response.json();
      return answer.items?.some(item => item.name === change.name);
    });
    assert.equal((await control(change)).status, 'committed');
    await (await read).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  const pressThroughRefresh = async (row, name, change) => {
    await row.scrollIntoViewIfNeeded();
    const original = await row.elementHandle();
    const box = await row.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      await refresh(name, change);
      assert.equal(await row.evaluate((node, pressed) => node === pressed, original), true, name);
    } finally {
      await page.mouse.up();
      await original.dispose();
    }
  };

  const wikiRow = page.getByRole('button', { name: 'Harbor Field Guide Learns', exact: true });
  const frame = page.locator('.wiki-page-frame');
  const rail = frame.getByRole('complementary', { name: 'Wiki Contents' });
  await wikiRow.waitFor();
  await pressThroughRefresh(wikiRow, 'knowledge_wikis');
  const milo = rail.getByRole('button', { name: /^Milo/ });
  await milo.waitFor();
  report.wikisPressOpened = true;
  await pressThroughRefresh(milo, 'knowledge_wiki_contents');
  await frame.getByRole('heading', { name: 'Milo', exact: true }).waitFor();
  report.contentsPressOpened = true;

  await rail.getByRole('button', { name: '‹ Wikis', exact: true }).click();
  await pressThroughRefresh(wikiRow, 'knowledge_wikis', {
    method: 'wiki_frame_rename_wiki', wiki: secondWiki, name: 'Harbor Records',
  });
  await rail.getByRole('button', { name: /^Milo/ }).waitFor();
  await rail.getByRole('button', { name: '‹ Wikis', exact: true }).click();
  await page.getByRole('button', { name: 'Harbor Records', exact: true }).waitFor();
  report.wikisPressSurvivedRename = true;
  await wikiRow.click();
  await milo.waitFor();

  const contents = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  const westPage = contents.items.find(item => item.name === 'West Pier');
  await pressThroughRefresh(milo, 'knowledge_wiki_contents', {
    method: 'wiki_frame_rename', page: westPage.id, name: 'West Dock',
  });
  await frame.getByRole('heading', { name: 'Milo', exact: true }).waitFor();
  const west = rail.getByRole('button', { name: /^West Dock/ });
  await west.focus();
  report.contentsPressSurvivedRename = true;
  assert.equal((await control({ method: 'wiki_frame_rename', page: westPage.id, name: 'West Wharf' })).status, 'committed');
  const renamed = rail.getByRole('button', { name: /^West Wharf/ });
  await renamed.waitFor();
  assert.equal(await renamed.evaluate(node => node === node.ownerDocument.activeElement), true);
  await renamed.press('Enter');
  await frame.getByRole('heading', { name: 'West Wharf', exact: true }).waitFor();
  report.focusFollowedRename = true;

  await rail.getByRole('button', { name: 'Search this wiki', exact: true }).click();
  await rail.getByRole('searchbox', { name: 'Search this wiki' }).fill('Milo');
  const result = rail.getByRole('button', { name: 'Milo', exact: true });
  await result.waitFor();
  const searchRefresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
    response.request().postDataJSON().name === 'search');
  await pressThroughRefresh(result, 'knowledge_wiki_contents');
  await (await searchRefresh).finished();
  await frame.getByRole('heading', { name: 'Milo', exact: true }).waitFor();
  report.searchPressOpened = true;
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  assert.equal(status.code, 0, errors());
}
