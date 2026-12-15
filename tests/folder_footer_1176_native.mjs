import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, checks: [], pageErrors: [] };
const result = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const createFolder = (name, args = {}) => control({
  method: 'folder', kind: 'folder.create', args: { name, ...args },
  target: { workspace_id: 'w1' }, operation_id: '1176-' + name,
}).then(result);
const gap = footer => footer.evaluate(element => (
  element.getBoundingClientRect().bottom - element.querySelector('.ol-footer-glyphs').getBoundingClientRect().bottom
));

let browser;
try {
  await mkdir(output, { recursive: true });
  const { origin } = await control({ method: 'ready' });
  const topics = ['unfiled', 'folder-done', 'folder-archived', 'outcome-done', 'outcome-archived'];
  for (const receipt of await control({ method: 'navigation_topics',
    topics: topics.map(title => ({ id: '1176-' + title, title })),
  })) result(receipt);
  const { folder: parent } = await createFolder('Projects');
  const { folder: nested } = await createFolder('Harbor', {
    parent_id: parent.id, topic_ids: ['1176-folder-done', '1176-folder-archived'],
  });
  for (const area of ['folder', 'outcome']) {
    for (const state of ['done', 'archived']) {
      const topicId = `1176-${area}-${state}`;
      result(await control({ method: 'topic_state', topic_id: topicId, operation_id: topicId,
        args: state === 'done' ? { state } : { archived: true },
      }));
    }
  }

  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [layout, spacing, width] of [['dense', 'compact', 1280], ['roomy', 'roomy', 1280], ['phone', 'regular', 390]]) {
    const phone = layout === 'phone';
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone });
    try {
      await context.addInitScript(value => localStorage.setItem('theseus-rail-spacing', value), spacing);
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => report.pageErrors.push(error.message));
      await page.goto(origin + '/?topic=1176-unfiled');
      await page.locator('body[data-ready=true]').waitFor();
      const press = target => phone ? target.tap() : target.click();
      if (phone) await press(page.locator('#rail-open[aria-expanded=false]'));
      const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const outcomeToggle = outcome.locator('.ol-disclosure');
      if (await outcomeToggle.getAttribute('aria-expanded') === 'false') await press(outcomeToggle);
      const folder = id => outcome.locator(`.ol-folder[data-folder-id="${id}"]`);
      await press(folder(parent.id).locator(':scope > .ol-folder-name'));
      await press(folder(nested.id).locator(':scope > .ol-folder-name'));
      const footer = folder(nested.id).locator(':scope > .ol-folder-body > .ol-folder-topics > .ol-folder-foot');
      const outcomeFooter = outcome.locator(':scope > .ol-topics > .ol-own > .ol-topic-foot');
      for (const label of ['Done', 'Archived']) {
        await outcomeFooter.getByRole('button', { name: `${label}, 1 topic`, exact: true }).waitFor();
      }
      const outcomeGap = await gap(outcomeFooter);
      const targets = {};
      for (const label of ['Done', 'Archived']) {
        const control = footer.getByRole('button', { name: `${label}, 1 topic`, exact: true });
        await control.waitFor();
        const { width, height } = await control.boundingBox();
        targets[label] = { width, height };
        const topic = footer.locator(`a[data-topic-id="1176-folder-${label.toLowerCase()}"]`);
        await press(control);
        await topic.waitFor();
        await control.and(footer.locator('[aria-expanded=true]')).waitFor();
        await press(control);
        await topic.waitFor({ state: 'hidden' });
        await control.and(footer.locator('[aria-expanded=false]')).waitFor();
      }
      const folderGap = await gap(footer);
      report.checks.push({ layout, folderGap, outcomeGap, targets });
      await footer.screenshot({ path: join(output, layout + '.png') });
      assert.equal(await gap(outcomeFooter), outcomeGap);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(report.pageErrors, []);
  for (const check of report.checks) {
    assert.ok(Math.abs(check.outcomeGap) < 1, JSON.stringify(check));
    assert.ok(Math.abs(check.folderGap) < 1, JSON.stringify(check));
    if (check.layout === 'phone') {
      for (const { width, height } of Object.values(check.targets)) assert.ok(width >= 44 && height >= 44, JSON.stringify(check));
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal((await exit).code, 0, errors());
}
