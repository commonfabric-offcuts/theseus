// node tests/starred_note_1415_native.mjs OUTPUT chromium|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const build = pencilBuild(['outline-dossiers.mjs', 'notebook-windows.mjs', 'inline-composer.mjs', 'outcome-pencil.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [], report = { engine, build, passed: [], errors: [] };
let browser;

try {
  const { origin, token, actor, instance_id: instance } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: 'today', title: 'Today' }, { id: 'trails', title: 'Trail repairs' },
  ] });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const boot = await (await context.request.get(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = boot.authority;
  const notes = {
    inspection: { title: 'Inspection log', body: 'The north footbridge needs a new handrail.' },
    inventory: { title: 'Cabin inventory', body: 'Two spare lanterns.' },
    schedule: { title: 'Work schedule', body: 'Meet at the trailhead at noon.' },
  };
  for (const [id, { title, body }] of Object.entries(notes)) {
    const created = await control({ method: 'agent_page', operation_id: 'create-' + id,
      item_id: id, topic_id: 't1', title, body });
    assert.equal(created.status, 'committed', JSON.stringify(created.error));
    const response = await context.request.post(origin + '/api/command', { headers, data: {
      v: 1, instance_id: instance, operation_id: randomUUID(), kind: 'memory.star',
      target: { item_id: id }, expected: { star_revision: 0, authority: { authority_id, authority_epoch } },
      args: { starred: true },
    } });
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  }
  await context.addInitScript(({ instance, actor }) => {
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
  }, { instance, actor });
  const routes = {
    today: 'topic=today', outcome: 'workspace=w1', other: 'topic=trails', notebook: 'topic=t1&page=schedule',
    links: 'topic=trails', composer: 'topic=trails', outcomeComposer: 'workspace=w1',
    keyboard: 'topic=trails', folded: 'topic=trails', narrow: 'topic=trails',
  };
  for (const look of ['black', 'paper']) for (const [name, route] of Object.entries(routes)) {
    const label = look + '-' + name;
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push([label, error.message]));
    page.on('download', download => report.errors.push([label, download.suggestedFilename()]));
    const star = id => page.locator('#outline .ol-page[data-page-id="' + id + '"]');
    const panel = id => page.locator('.notebook-window[data-notebook-page="' + id + '"]');
    const sheet = page.locator('#notebook-sheet-dialog[open]');
    const focused = async id => {
      await panel(id).getByText(notes[id].body, { exact: true }).waitFor();
      await page.waitForFunction(id => document.activeElement.closest('.notebook-window')?.dataset.notebookPage === id, id);
      assert.equal(await panel(id).evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), true, 'the focused note is in front');
    };
    const option = id => star(id).click({ modifiers: ['Alt'] });
    try {
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      if (name === 'narrow') await page.setViewportSize({ width: 750, height: 900 });
      await page.goto(origin + '/?' + route);
      await page.locator('body[data-ready=true]').waitFor();
      if (name === 'today') await verifyPencilBuild(page, build);
      if (name === 'narrow') await page.locator('#rail-open').click();
      if (name === 'notebook') await sheet.getByText(notes.schedule.body).waitFor();
      const note = star('inspection');
      await note.waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const address = page.url();
      if (name === 'links') {
        const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 8000 }), note.click({ modifiers: ['Meta'] })]);
        await tab.locator('#notebook-sheet-dialog[open]').getByText(notes.inspection.body).waitFor();
        await tab.close();
        assert.equal(page.url(), address);
        await note.click();
        await sheet.getByText(notes.inspection.body).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');
        assert.equal(await panel('inspection').count(), 0);
      } else {
        if (name === 'narrow') {
          await option('inspection');
          const notice = page.locator('.press-note[role=status]').filter({ hasText: 'Widen this page to open note windows.' });
          await notice.waitFor();
          const box = await notice.boundingBox();
          assert.ok(box.y >= 0 && box.y + box.height <= 900);
          assert.equal(await page.locator('.notebook-window').count(), 0);
        } else if (name === 'folded') {
          await option('inspection');
          await focused('inspection');
          const window = panel('inspection');
          const first = await window.elementHandle();
          await window.locator('.floating-window-header').click();
          assert.equal(await window.getAttribute('data-folded'), 'true');
          await option('inspection');
          await focused('inspection');
          assert.equal(await window.getAttribute('data-folded'), 'false');
          assert.ok(await first.evaluate(node => node.contains(document.activeElement)));
        } else if (['composer', 'outcomeComposer', 'keyboard'].includes(name)) {
          if (name === 'keyboard') {
            await note.focus();
            await page.keyboard.press('Alt+m');
          } else await page.locator('#new-message').click();
          const dialog = page.locator('#new-message-sheet[open]');
          await dialog.waitFor();
          const field = page.locator('#inline-writing-body');
          const draft = 'Check the east trail too.';
          if (name !== 'outcomeComposer') await field.fill(draft);
          // Hold the note read until the dialog's queued close event has
          // finished. Its opener is the same rail link in the keyboard case.
          let release;
          const ready = new Promise(resolve => { release = resolve; });
          const noteRead = request => {
            if (!request.url().endsWith('/api/view')) return false;
            const query = request.postDataJSON();
            return query.name === 'memory_current' && query.args.item_id === 'inspection';
          };
          if (name === 'keyboard') {
            await page.route('**/api/view', async route => {
              if (noteRead(route.request())) await ready;
              await route.continue();
            });
            await dialog.evaluate(node => {
              node.addEventListener('close', () => { window.pencilClosed = true; }, { once: true });
            });
          }
          const box = await note.boundingBox();
          try {
            await page.keyboard.down('Alt');
            try {
              await Promise.all([
                name === 'keyboard' && page.waitForRequest(noteRead),
                page.mouse.click(box.x + box.width / 2, box.y + box.height / 2),
              ]);
            } finally { await page.keyboard.up('Alt'); }
            await dialog.waitFor({ state: 'hidden' });
            if (name === 'keyboard') {
              await page.waitForFunction(() => window.pencilClosed);
              assert.ok(await note.evaluate(node => node === document.activeElement), 'close keeps focus on the star');
            }
          } finally { release(); }
          await focused('inspection');
          if (name !== 'outcomeComposer') assert.equal(await field.inputValue(), draft);
          if (name === 'composer') await page.locator('#new-message[aria-expanded="false"]').waitFor();
        } else {
          await option('inspection');
          await focused('inspection');
          const first = await panel('inspection').elementHandle();
          const box = await first.boundingBox();
          assert.ok(Math.abs(1440 - box.x - box.width) <= 32 && Math.abs(960 - box.y - box.height) <= 32);
          await option('inventory');
          await focused('inventory');
          await option('inspection');
          await focused('inspection');
          assert.equal(await first.evaluate(node => node.contains(document.activeElement)), true, 'original window reused');
          assert.equal(await page.locator('.notebook-window').count(), 2);
          if (name === 'notebook') assert.equal(await sheet.getByText(notes.schedule.body).isVisible(), true);
        }
        assert.equal(page.url(), address);
        await page.screenshot({ path: join(output, label + '.png') });
      }
      report.passed.push(label);
      console.log(engine, label, 'passed');
    } catch (error) {
      failures.push(error);
      console.error(label, error.message.slice(0, 300));
      await page.screenshot({ path: join(output, label + '-failure.png') });
    } finally { await page.close(); }
  }
  assert.deepEqual(report.errors, []);
  if (failures.length) throw new AggregateError(failures, 'Starred note checks failed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}
