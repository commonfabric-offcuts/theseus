import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const out = process.argv[2], controlOnly = process.argv.includes('--control');
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = {
  engine, controlOnly, cases: [],
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim(),
};
let browser, failure;
try {
  const { actor, origin } = await control({ method: 'ready' });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const colorScheme of ['light', 'dark']) {
    const name = `Reading folder (${colorScheme}) ` + 'with a long title '.repeat(8).trimEnd();
    const topic = `1053-child-${colorScheme}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
    const made = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
      args: { name, topic_ids: [topic] }, operation_id: '1053-create-' + colorScheme });
    assert.equal(made.status, 'committed');
    const folderId = made.result.folder.id;
    const unread = await control({ method: 'agent_message', topic_id: topic, join: true, whole_topic: true,
      body: 'A new note in this folder.', operation_id: '1053-unread-' + colorScheme,
      post_args: { divergence_reason: 'A separate note for the unread badge fixture.' } });
    assert.equal(unread.status, 'committed');

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const faults = [], writes = [];
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'folder.rename') {
          writes.push(request.postDataJSON().operation_id);
        }
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const outline = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
      const disclosure = outline.locator('.ol-disclosure').first();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
      const folder = outline.locator(`.ol-folder[data-folder-id="${folderId}"]`);
      const button = folder.locator(':scope > .ol-folder-name');
      const title = button.locator('.ol-folder-title');
      const edit = folder.getByRole('textbox', { name: 'Folder name' });
      const child = folder.locator(`a[data-topic-id="${topic}"]`);
      const expanded = () => button.getAttribute('aria-expanded');
      const waitExpanded = state => page.waitForFunction(({ id, state }) =>
        document.querySelector(`[data-folder-id="${id}"] > .ol-folder-name`)?.getAttribute('aria-expanded') === state,
        { id: folderId, state });
      const open = await expanded();
      await title.click({ position: { x: 5, y: 7 } });
      await waitExpanded(String(open === 'false'));
      await title.click({ position: { x: 5, y: 7 } });
      await waitExpanded(open);

      for (const openBefore of [false, true]) {
        const state = String(openBefore);
        if (await expanded() !== state) await title.click({ position: { x: 5, y: 7 } });
        await waitExpanded(state);
        if (openBefore) await child.waitFor();
        await title.dblclick({ position: { x: 5, y: 7 } });
        assert.equal(await expanded(), state, 'the double-click preserves disclosure state');
        if (controlOnly) {
          assert.equal(await edit.count(), 0, 'the Release 814 control has no rename from a double-click');
          report.cases.push({ colorScheme, openBefore, controlDidNotRename: true });
          continue;
        }
        await edit.waitFor();
        const focus = await edit.evaluate(input => ({ active: document.activeElement === input, start: input.selectionStart,
          end: input.selectionEnd, name: input.value }));
        assert.deepEqual(focus, { active: true, start: 0, end: name.length, name });
        assert.equal(await child.isVisible(), openBefore);
        await page.screenshot({ path: `${out}/${colorScheme}-${openBefore ? 'open' : 'folded'}.png` });
        await edit.fill(openBefore ? '' : 'Unsaved title');
        await edit.press(openBefore ? 'Enter' : 'Escape');
        await edit.waitFor({ state: 'detached' });
        assert.equal(await title.textContent(), name);
        assert.equal(await expanded(), state);
        assert.equal(writes.length, 0, 'Escape and empty Return put no change on the board');
        report.cases.push({ colorScheme, openBefore, focus });
      }

      if (!controlOnly) {
        // The second click restores disclosure even if folding puts a badge under the pointer.
        if (await expanded() === 'true') await title.click({ position: { x: 5, y: 7 } });
        // Make the long-name and unread-badge boxes share a fixed pointer
        // position without the independent creation controls over that point.
        const fixtureStyle = await page.addStyleTag({ content: '#outline .ol-folder-title { flex:1 } #outline .ol-folder-create-buttons > .ol-pencil { pointer-events:none!important }' });
        const badge = button.locator('.unread-count');
        await badge.waitFor();
        const bounds = await badge.boundingBox();
        const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        await title.click({ position: { x: 5, y: 7 } });
        await waitExpanded('true');
        await badge.waitFor({ state: 'detached' });
        await button.evaluate(node => {
          node.dataset.renameHits = '';
          node.addEventListener('click', event => {
            node.dataset.renameHits += event.target.closest('.ol-folder-title') ? 'title ' :
              event.target.closest('.unread-count') ? 'badge ' : 'other ';
          }, { capture: true });
        });
        await page.mouse.dblclick(point.x, point.y);
        const hits = await button.getAttribute('data-rename-hits');
        assert.equal(hits, 'title badge ', 'the second click lands on the badge that replaced the name');
        assert.equal(await expanded(), 'true', 'the folder is open again after the double-click');
        assert.equal(await edit.count(), 1, 'a double-click starting on the clipped name opens rename');
        assert.equal(await edit.evaluate(input => input.selectionEnd - input.selectionStart), name.length);
        await edit.press('Escape');
        await edit.waitFor({ state: 'detached' });
        report.cases.push({ colorScheme, openBefore: true, hits });
        await fixtureStyle.evaluate(node => node.remove());
        const primary = await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta' : 'Control';
        for (const state of ['true', 'false']) {
          if (await expanded() !== state) await title.click({ position: { x: 5, y: 7 } });
          await waitExpanded(state);
          await title.click({ modifiers: [primary], position: { x: 5, y: 7 } });
          assert.equal(await button.getAttribute('aria-selected'), 'true');
          await title.dblclick({ position: { x: 5, y: 7 } });
          await edit.waitFor();
          assert.equal(await expanded(), state, 'clearing selection on the first press preserves disclosure');
          await edit.press('Escape');
          await edit.waitFor({ state: 'detached' });
          report.cases.push({ colorScheme, beforeSelectionClear: state });
        }
        await waitExpanded('false');
        await badge.dblclick();
        assert.equal(await expanded(), 'false', 'two clicks on the badge keep the folder folded');
        assert.equal(await edit.count(), 0, 'a gesture starting on a badge does not rename');

        const state = await expanded();
        await title.dblclick({ position: { x: 5, y: 7 } });
        await edit.fill('Survey reference');
        const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
          response.request().postDataJSON()?.kind === 'folder.rename');
        await edit.press('Enter');
        const answer = await (await receipt).json();
        assert.equal(answer.status, 'committed');
        await button.getByText('Survey reference', { exact: true }).waitFor();
        assert.equal(await expanded(), state);
        assert.equal(writes.length, 1);
        const view = await control({ method: 'agent_view', actor, name: 'workspace_topics',
          args: { workspace_id: 'w1', scope: 'root', limit: 30 } });
        assert.equal(view.folders.find(row => row.id === folderId)?.name, 'Survey reference');
      }
      assert.deepEqual(faults, []);
    } finally {
      await context.close();
    }
  }
} catch (error) {
  failure = error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  report.failure = failure?.stack ?? null;
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
if (failure) throw failure;
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
console.log(JSON.stringify({ head: report.head, engine, cases: report.cases.length, controlOnly }));
