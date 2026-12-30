// Run the same script from each checkout: node PATH/folder_undo_name_1998_native.mjs ENGINE OUT [--control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out, mode] = process.argv.slice(2);
assert(out && ['chromium', 'webkit'].includes(engine));
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
await mkdir(out, { recursive: true });
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const rows = [];
try {
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
    const row = { width, commands: [], faults: [], steps: [] };
    rows.push(row);
    page.on('pageerror', error => row.faults.push(error.message));
    page.setDefaultTimeout(12000);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const gate = Promise.withResolvers();
    try {
      const { origin } = await control({ method: 'ready' });
      const [seed] = await control({ method: 'navigation_topics', topics: [{ id: 'folder-1998', title: 'Garden' }] });
      assert.equal(seed.status, 'committed');
      await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await page.goto(origin + '/?topic=folder-1998');
      await page.locator('body[data-ready=true]').waitFor();
      if (phone && !await page.locator('#outline').isVisible()) await page.locator('#rail-open').tap();
      const rail = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const press = target => phone ? target.tap() : target.click();
      const disclosure = rail.locator('.ol-disclosure').first();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
      let refuse = true;
      await page.route('**/api/command', async route => {
        const { kind, operation_id, target } = route.request().postDataJSON();
        if (kind.startsWith('folder.')) row.commands.push({ kind, operation_id, target });
        if (kind === 'folder.rename' && refuse) {
          refuse = false;
          await gate.promise;
          return route.fulfill({ json: { status: 'rejected', recorded: false,
            error: { code: 'FORBIDDEN', message: 'Folder rename refused.' } } });
        }
        return route.continue();
      });
      const response = kind => page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === kind);
      const toast = page.locator('.kept-dossier-toast').filter({ hasText: 'Made folder' });
      const undo = toast.getByRole('button', { name: 'Undo', exact: true });
      const record = async (phase, expected) => {
        const actual = await toast.evaluate(node => {
          const stored = Object.keys(sessionStorage).find(key => key.startsWith('aim-next.folder-action.v1:'));
          const { words, operationId, expires } = JSON.parse(sessionStorage.getItem(stored)).undo;
          return { words, operationId, expires, visible: node.querySelector('[role=status]').textContent,
            sameButton: node.querySelector('button') === window.creationUndo };
        });
        row.steps.push({ phase, ...actual });
        assert.equal(actual.words, expected);
        assert.equal(actual.visible, expected);
        assert.ok(actual.sameButton);
        return actual;
      };
      const initial = 'Made folder “New folder”';
      for (const name of ['Alder', 'Birch']) {
        if (!phone) await rail.locator('.ol-name').first().hover();
        const created = response('folder.create');
        await press(rail.locator('#ol-folder-plus-w1'));
        const field = rail.getByRole('textbox', { name: 'Folder name', exact: true });
        await field.fill(name);
        const { result } = await (await created).json();
        await undo.evaluate(button => { window.creationUndo = button; });
        const before = await record(name + ' created', initial);
        assert.equal(before.operationId, result.undo.operation_id);
        const sent = page.waitForRequest(r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'folder.rename');
        await field.press('Enter');
        await sent;
        if (name === 'Alder') {
          await record('held', initial);
          gate.resolve();
          const retry = rail.locator('.ol-folder-draft-retry:visible');
          await retry.waitFor();
          await record('refused', initial);
          await press(retry);
        }
        const label = rail.locator('[data-folder-id="' + result.folder.id + '"] > button > .ol-folder-title');
        await label.filter({ hasText: name }).waitFor();
        const saved = await record(name + ' saved', mode === '--control' ? initial : 'Made folder “' + name + '”');
        assert.equal(saved.expires, before.expires);
        assert.equal(saved.operationId, before.operationId);
        await page.screenshot({ path: join(out, width + '-' + name + '.png') });
      }
      const undone = response('folder.place_undo');
      await press(undo);
      assert.equal((await (await undone).json()).status, 'committed');
      await rail.locator('.ol-folder-title').filter({ hasText: 'Birch' }).waitFor({ state: 'detached' });
      await rail.locator('.ol-folder-title').filter({ hasText: 'Alder' }).waitFor();
      assert.deepEqual(row.commands.map(x => x.kind), ['folder.create', 'folder.rename', 'folder.rename',
        'folder.create', 'folder.rename', 'folder.place_undo']);
      assert.equal(row.commands.at(-1).target.operation_id, row.steps.at(-1).operationId);
      assert.deepEqual(row.faults, []);
      console.log(engine, width, row.steps.map(s => s.visible), 'Undo committed');
    } finally {
      gate.resolve();
      await page.close();
      fixture.stdin.end();
      assert.equal((await exit).code, 0);
      assert.equal(errors(), '');
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(rows, null, 2));
}
