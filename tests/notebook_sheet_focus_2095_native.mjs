// Run from either checkout with node /path/to/this/file OUT webkit|chromium.
// The keyboard is intentional: a touch phone can have a hardware keyboard.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'))[engine];
const report = { build: pencilBuild(['message-menu.mjs', 'notebook-menu.mjs', 'menu-palette.css']), cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const id = 'garden-notes';
  const receipt = await control({ method: 'agent_page', operation_id: 'create-notes', item_id: id,
    topic_id: 't1', title: 'Garden notes', body: '## First\n\nChoose a sunny spot.\n\n## Second\n\nPlant bulbs.\n' });
  assert.equal(receipt.status, 'committed');
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, look] of [[390, 'black'], [320, 'paper']]) {
    const page = await browser.newPage({ viewport: { width, height: 520 }, hasTouch: true, isMobile: true,
      reducedMotion: 'reduce' });
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => report.errors.push(error.message));
    const row = { width, look, steps: [] };
    report.cases.push(row);
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?cards=' + id + '&view=cards');
      await page.locator('#deck-page .deck-card').nth(1).waitFor();
      report.served ??= await verifyPencilBuild(page, report.build);
      const trigger = page.locator('#deck-page .notebook-menu');
      await trigger.tap();
      const menu = page.getByRole('menu', { name: 'This page', exact: true });
      await menu.waitFor();
      const top = (await trigger.boundingBox()).y;
      for (const [key, expected] of [['End', 'new'], ['Home', 'star'], ['ArrowLeft', 'new'], ['ArrowRight', 'star'], ['End', 'new']]) {
        await page.keyboard.press(key);
        const state = await menu.evaluate(el => {
          const box = el.getBoundingClientRect(), focus = document.activeElement.getBoundingClientRect();
          return { selected: document.activeElement.dataset.notebookAction, scroll: el.scrollTop,
            strip: box.top - visualViewport.offsetTop, start: focus.top - box.top, end: box.bottom - focus.bottom };
        });
        row.steps.push({ key, ...state });
        assert.equal(state.selected, expected);
        assert.ok(state.strip >= 48 && state.start >= 0 && state.end >= 0, JSON.stringify(state));
        assert.equal((await trigger.boundingBox()).y, top, 'only the menu should move');
      }
      assert.ok(row.steps.at(-1).scroll > 0);
      assert.equal(await menu.locator('[data-notebook-action=new]').innerText(), 'New card');
      await page.screenshot({ path: join(out, look + '-end.png') });
      await page.keyboard.press('Enter');
      await menu.waitFor({ state: 'hidden' });
      const editor = page.locator('#deck-page .deck-editor:visible');
      await editor.waitFor();
      assert.equal(await editor.count(), 1);
      console.log(width, look, 'passed');
    } catch (error) {
      row.error = String(error);
      console.error(width, look, row.error);
      await page.screenshot({ path: join(out, look + '-failure.png') });
    } finally { await page.close(); }
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.cases.filter(row => row.error), []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
