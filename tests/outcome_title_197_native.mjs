import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };

const title = page => page.locator('#topic-title');
const pencil = page => page.locator('#topic-title-rename');
const trigger = (page, width) => width === 390 ? title(page) : pencil(page);
const open = (page, width) => width === 390 ? trigger(page, width).tap() : trigger(page, width).click();
const input = page => page.getByRole('textbox', { name: 'Outcome title' });
const ready = page => page.locator('body[data-ready=true]').waitFor();
const outcomeTitle = (page, words) => title(page).filter({ hasText: words }).waitFor();
const receipt = page => page.waitForResponse(response => {
  if (!response.url().endsWith('/api/command')) return false;
  return response.request().postDataJSON()?.kind === 'workspace.update';
});
const save = async page => {
  const sent = receipt(page);
  await input(page).press('Enter');
  return (await sent).json();
};

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const view = async workspace => (await control({ method: 'agent_view', actor, name: 'workspace', args: { workspace_id: workspace } })).workspace;
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const key = width + '-' + colorScheme;
    const workspace = 'rename197-' + key, topic = 'rename197-topic-' + key;
    const token = 'fieldreport' + width + colorScheme;
    await control({ method: 'light_outcome', outcome: workspace, title: 'Survey committee', topic: { id: topic, title: 'Notes on ' + token } });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage(), faults = [];
      page.on('pageerror', error => faults.push(error.message));
      page.setDefaultTimeout(10000);
      await page.goto(origin + '/?workspace=' + workspace);
      await ready(page);
      await trigger(page, width).waitFor();
      assert.equal(await title(page).evaluate(el => el.nextElementSibling.id), 'topic-title-rename');
      if (width === 390) {
        assert.equal(await pencil(page).isVisible(), false);
        const box = await title(page).boundingBox();
        const light = page.getByRole('button', { name: 'Color for this outcome' });
        const lightBox = await light.boundingBox();
        assert.ok(box.height >= 44 && await title(page).getAttribute('tabindex') === '0');
        assert.ok(lightBox && lightBox.x >= box.x + box.width - 1 &&
          lightBox.y >= box.y - 1 && lightBox.y + lightBox.height <= box.y + box.height + 1,
        JSON.stringify({ title: box, light: lightBox }));
        await light.tap();
        const colors = page.getByRole('dialog', { name: 'Outcome color' });
        await colors.waitFor();
        assert.equal(await input(page).isVisible(), false);
        await colors.getByRole('button', { name: 'No color', exact: true }).press('Escape');
        await colors.waitFor({ state: 'hidden' });
      }
      await page.screenshot({ path: join(output, key + '-title.png') });

      await open(page, width);
      assert.equal(await input(page).inputValue(), 'Survey committee');
      await input(page).fill('Discard this title');
      await input(page).press('Escape');
      await outcomeTitle(page, 'Survey committee');
      assert.equal((await view(workspace)).title, 'Survey committee');
      assert.equal(await trigger(page, width).evaluate(el => el === document.activeElement), true);

      await trigger(page, width).press('Enter');
      await input(page).fill('');
      const empty = await save(page);
      assert.equal(empty.error?.code, 'EMPTY_TITLE');
      const notice = page.locator('#topic-title-edit .notice');
      await notice.filter({ hasText: 'An outcome needs a title' }).waitFor();
      assert.equal((await view(workspace)).title, 'Survey committee');
      await page.screenshot({ path: join(output, key + '-empty.png') });
      const renamed = 'River survey committee';
      await input(page).fill(renamed);
      await page.screenshot({ path: join(output, key + '-edit.png') });
      assert.equal((await save(page)).status, 'committed');
      await outcomeTitle(page, renamed);

      const other = await context.newPage();
      other.setDefaultTimeout(10000);
      await other.goto(origin + '/?workspace=' + workspace);
      await ready(other);
      await open(page, width);
      await input(page).fill('Refuse this older title');
      const latest = 'Harbor survey committee';
      await open(other, width);
      await input(other).fill(latest);
      assert.equal((await save(other)).status, 'committed');
      await outcomeTitle(other, latest);
      await other.close();
      const conflict = await save(page);
      assert.equal(conflict.error?.code, 'REVISION_CONFLICT');
      await notice.filter({ hasText: 'The outcome changed while you were editing.' }).waitFor();
      assert.equal(await input(page).inputValue(), 'Refuse this older title');
      await page.screenshot({ path: join(output, key + '-conflict.png') });
      await input(page).press('Escape');
      await outcomeTitle(page, latest);
      assert.equal((await view(workspace)).title, latest);
      const rowTitle = page.locator('.ol-outcome[data-workspace-id="' + workspace + '"] .ol-name');
      await page.waitForFunction(({ workspace, latest }) =>
        document.querySelector('.ol-outcome[data-workspace-id="' + workspace + '"] .ol-name .ol-title')?.textContent === latest,
      { workspace, latest });
      assert.equal(await rowTitle.getAttribute('title'), null);

      await page.locator('.outcome-topic-card[data-topic-id="' + topic + '"]').click();
      await page.waitForURL(url => url.searchParams.get('topic') === topic);
      await page.locator('#workspace-name').filter({ hasText: latest }).waitFor({ state: 'attached' });
      assert.equal(await page.locator('#workspace-name').textContent(), latest);

      const searchPage = await context.newPage();
      await searchPage.goto(origin + '/?topic=t1');
      await ready(searchPage);
      await searchPage.locator('#new-message').click();
      const sheet = searchPage.locator('#new-message-sheet');
      await sheet.getByRole('tab', { name: 'Search' }).click();
      await sheet.locator('#inline-search-query').fill(token);
      assert.equal(await sheet.getByRole('button', { name: /^All my outcomes/ }).getAttribute('aria-pressed'), 'true');
      const result = sheet.getByRole('option').filter({ hasText: 'Notes on ' + token });
      await result.waitFor();
      assert.equal(await result.locator(':scope > span').first().textContent(), latest);
      assert.deepEqual(faults, []);
      report.cases.push({ width, colorScheme, renameFrom: width === 390 ? 'title' : 'pencil', empty: empty.error.code, conflict: conflict.error.code, latest, rail: true, topic: true, search: true });
    } finally {
      await context.close();
    }
  }

  report.roles = [];
  for (const width of [1280, 390]) {
    const roles = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    try {
      const page = await roles.newPage();
      const reader = '197-reader-' + width, coordinator = '197-coordinator-' + width;
      await control({ method: 'agent_topic', operation_id: reader, team: true, title: 'Reader topic', body: 'Visible to the reader.' });
      await page.goto(origin + '/?workspace=' + reader + '-w');
      await ready(page);
      await outcomeTitle(page, "The agent's outcome");
      assert.equal(await pencil(page).isVisible(), false);
      if (width === 390) {
        assert.equal(await title(page).getAttribute('tabindex'), '-1');
        await title(page).tap();
        assert.equal(await input(page).isVisible(), false);
      }
      await control({ method: 'agent_topic', operation_id: coordinator, coordinator: true, title: 'Coordinator topic', body: 'Visible to the coordinator.' });
      await page.goto(origin + '/?workspace=' + coordinator + '-w');
      await ready(page);
      await open(page, width);
      await input(page).fill('Renamed by coordinator');
      assert.equal((await save(page)).status, 'committed');
      await outcomeTitle(page, 'Renamed by coordinator');
      report.roles.push({ width, readerCanRename: false, coordinatorSaved: true });
    } finally {
      await roles.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'outcome-title-results.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 4);
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
