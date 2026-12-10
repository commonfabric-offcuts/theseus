import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;

const sheetSelector = '#notebook-sheet-dialog[open]';
const railSelector = '#things .things-sec[data-key="notebook"]';
const pop = 'Pop out into a window';
const dock = 'Dock beside the feed';
const close = 'Close, keeping your writing';
const longTitle = 'Docking notes from the winter workshop';

async function notebookRail(page) {
  const toggle = page.locator('#things-open');
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  const rail = page.locator(railSelector);
  await rail.waitFor();
  if (await rail.getAttribute('open') === null) await rail.locator('summary').click();
  return rail;
}

async function drag(page, row, x, y, beforeDrop) {
  await row.hover();
  const start = await row.boundingBox();
  assert.ok(start);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(x, y, { steps: 12 });
    await page.mouse.move(x + 1, y);
    await page.mouse.move(x, y);
    if (beforeDrop) await beforeDrop();
  } finally {
    await page.mouse.up();
  }
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const seed = await control({ method: 'seed', memory_items: 3 });
  const [pageId, movedId, narrowId] = seed.item_ids;
  for (const [id, title] of [[pageId, longTitle], [movedId, 'Move these notes'], [narrowId, 'Notes']]) {
    const cards = Array.from({ length: 16 }, (_, index) => `## Card ${index + 1}\n\nCard words ${index + 1}`).join('\n\n');
    const receipt = await control({ method: 'memory_revise', operation_id: '745-cards-' + id,
      item_id: id, expected_revision: 1, title, body: cards });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const outcomeId = 'outcome-notebook-745';
  const outcomePage = await control({ method: 'outcome_reference', operation_id: outcomeId,
    item_id: outcomeId, title: 'Outcome notebook', body: '## Outcome card\n\nNotebook on the outcome page.' });
  assert.equal(outcomePage.status, 'committed', JSON.stringify(outcomePage));
  const destination = 'notebook-drag-745';
  await control({ method: 'navigation_topics', topics: [{ id: destination, title: 'Notebook transfer destination' }] });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of [1280, 1100, 390]) {
    const mobile = width === 390;
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 950 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce', colorScheme: width === 1100 ? 'light' : 'dark' });
    const page = await context.newPage();
    const faults = [];
    page.on('pageerror', error => faults.push(error.stack));
    page.setDefaultTimeout(9_000);
    const id = width === 1280 ? pageId : narrowId;
    const windowFor = item => page.locator(`.notebook-window[data-notebook-page="${item}"]`);
    const rowFor = async item => (await notebookRail(page)).locator(`a[data-page-id="${item}"]`);
    const sheet = page.locator(sheetSelector);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (width === 1100) await page.getByRole('button', { name: 'Paper', exact: true }).click();
    await (await rowFor(id)).click();
    await sheet.getByText('Card words 1', { exact: true }).waitFor();
    const mode = await sheet.evaluate(node => ({
      docked: node.classList.contains('notebook-docked'), modal: node.matches(':modal'),
      full: node.classList.contains('notebook-full-screen'),
    }));
    assert.deepEqual(mode, { docked: width === 1280, modal: width !== 1280, full: mobile });
    assert.equal(await windowFor(id).count(), 0);
    if (width === 1280) {
      await sheet.getByRole('button', { name: 'Edit page title: ' + longTitle }).waitFor();
      await sheet.locator('.notebook-save-dot').waitFor();
      await sheet.locator('.notebook-sheet-saved time[hidden]').waitFor({ state: 'attached' });
      assert.ok(await sheet.locator('#notebook-sheet-title').evaluate(title =>
        title.clientWidth >= 8 * parseFloat(getComputedStyle(title).fontSize)));
    }
    await page.screenshot({ path: `${out}/${width}-sheet.png` });

    if (mobile) {
      assert.equal(await sheet.getByRole('button', { name: pop }).isVisible(), false);
      assert.ok((await sheet.getByRole('button', { name: 'Back, keeping your writing' }).boundingBox()).height >= 44);
      await sheet.getByRole('button', { name: 'Back, keeping your writing' }).click();
      await sheet.waitFor({ state: 'hidden' });
      assert.deepEqual(faults, []);
      report.push({ width, mode });
      await context.close();
      continue;
    }

    const words = 'A draft card\n\nWriting with the caret halfway through';
    await sheet.getByText('Card words 5', { exact: true }).click();
    const editing = sheet.locator('textarea.deck-editor');
    await editing.fill(words);
    await page.keyboard.press('ArrowLeft');
    const before = await editing.evaluate(async field => {
      // Set the reading place after the typed caret's own reveal has settled.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.dockingEditor = field;
      const scroller = field.closest('.notebook-sheet-page');
      scroller.scrollTop = 120;
      return { caret: field.selectionStart, scroll: scroller.scrollTop };
    });
    assert.ok(before.scroll > 0);
    await sheet.getByRole('button', { name: pop }).click();
    const floated = windowFor(id);
    const state = surface => surface.locator('textarea.deck-editor').evaluate(field => ({
      identity: field === window.dockingEditor, focused: field === document.activeElement, value: field.value,
      caret: field.selectionStart, scroll: field.closest('.notebook-sheet-page').scrollTop,
    }));
    assert.deepEqual(await state(floated), { identity: true, focused: true, value: words, ...before });
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(await floated.getByRole('button', { name: dock }).isVisible(), width === 1280);
    await page.screenshot({ path: `${out}/${width}-floating.png`, caret: 'initial' });

    if (width === 1280) {
      await floated.getByRole('button', { name: dock }).click();
      assert.deepEqual(await state(sheet), { identity: true, focused: true, value: words, ...before });
      await floated.waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');
      await sheet.locator('textarea.deck-editor').waitFor({ state: 'hidden' });
      await sheet.getByRole('button', { name: close }).click();
      await sheet.waitFor({ state: 'hidden' });
      const main = await page.locator('main').boundingBox();
      const x = Math.round(main.x + 64), y = 140;
      await drag(page, await rowFor(id), x, y, async () => {
        const outline = await page.locator('.notebook-float-outline').boundingBox();
        assert.ok(outline);
        assert.equal(Math.round(outline.x), x);
        assert.equal(Math.round(outline.y), y);
      });
      await floated.getByText('Card words 1', { exact: true }).waitFor();
      const floatedAt = await floated.boundingBox();
      assert.equal(Math.round(floatedAt.x), x);
      assert.equal(Math.round(floatedAt.y), y);
      await (await rowFor(id)).click();
      assert.equal(await floated.isVisible(), true);
      assert.equal(await sheet.count(), 0);

      // Quoting from this floating editor while a different page is docked
      // brings up its exact revision without setting that other page aside.
      await (await rowFor(narrowId)).click();
      await sheet.getByText('Card words 1', { exact: true }).waitFor();
      await sheet.locator('.notebook-sheet-saved time').waitFor();
      await floated.getByText('Card words 3', { exact: true }).click();
      const quoting = floated.locator('textarea.deck-editor');
      await quoting.evaluate(field => field.setSelectionRange(field.value.indexOf('Card words 3'), field.value.length));
      await page.keyboard.press('Enter');
      const reader = page.locator('#reader[open]');
      await reader.locator('#source-body').getByText('Card words 3', { exact: true }).waitFor();
      assert.equal(await sheet.isVisible(), true);
      assert.equal(await reader.locator('.notebook-back').isVisible(), false);
      await reader.locator('#reader-close').click();
      await sheet.getByRole('button', { name: close }).click();
      await floated.locator('textarea.deck-editor').focus();
      await page.keyboard.press('Escape');

      const save = Promise.withResolvers();
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON()?.kind === 'memory.revise') await save.promise;
        await route.continue();
      });
      const started = page.waitForRequest(request => request.url().endsWith('/api/command') &&
        request.postDataJSON()?.kind === 'memory.revise');
      const savedWords = 'A save held while the window closes.';
      try {
        await floated.getByText('Card words 1', { exact: true }).click();
        await floated.locator('textarea.deck-editor').fill(savedWords);
        await page.keyboard.press('Escape');
        await started;
        await floated.getByRole('button', { name: close }).click();
        await (await rowFor(id)).click();
        assert.equal(await sheet.count(), 0, 'the sheet waits for the closing writer');
      } finally {
        save.resolve();
      }
      await sheet.getByText(savedWords, { exact: true }).waitFor();
      await page.unroute('**/api/command');
      await sheet.getByRole('button', { name: close }).click();

      const target = page.locator(`#rail a[data-topic-id="${destination}"]`).first();
      if (!await target.isVisible()) await page.locator('.ol-outcome[data-workspace-id="w1"] .ol-disclosure').click();
      await target.hover();
      const box = await target.boundingBox();
      await drag(page, await rowFor(movedId), box.x + box.width / 2, box.y + box.height / 2, async () => {
        assert.equal(await page.locator('.notebook-float-outline').count(), 0);
        assert.equal(await target.evaluate(node => node.classList.contains('notebook-drop-target')), true);
      });
      await (await rowFor(movedId)).waitFor({ state: 'detached' });
      const moved = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: movedId } });
      assert.deepEqual(moved.owner_scope, { kind: 'topic', id: destination });
    } else {
      await floated.getByRole('button', { name: close }).click();
    }

    await (await notebookRail(page)).getByRole('button', { name: '+ New page' }).click();
    const draft = page.locator('.notebook-draft-sheet[open]');
    await draft.getByRole('textbox', { name: 'Page title' }).waitFor();
    assert.equal(await draft.evaluate(node => node.classList.contains('notebook-docked')), width === 1280);
    assert.equal(await draft.locator('.notebook-window-first textarea').count(), 1);
    await draft.getByRole('button', { name: close }).click();
    await draft.waitFor({ state: 'detached' });
    await (await rowFor(id)).click();
    await sheet.getByRole('button', { name: 'This page' }).click();
    await sheet.getByText('Open page ›', { exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('cards') === id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForLoadState('networkidle');

    await page.goto(origin + '/?workspace=w1');
    await page.locator(`#outcome-references-list .reference[data-id="${outcomeId}"]`).click();
    await sheet.getByText('Notebook on the outcome page.', { exact: true }).waitFor();
    assert.equal(await sheet.evaluate(node => node.matches(':modal')), width === 1100);
    assert.equal(await sheet.evaluate(node => node.classList.contains('notebook-docked')), width === 1280);
    await sheet.getByRole('button', { name: close }).click();
    await page.waitForLoadState('networkidle');
    await page.goto(origin + '/?workspace=w1&page=' + outcomeId);
    await sheet.getByText('Notebook on the outcome page.', { exact: true }).waitFor();
    assert.equal(await sheet.evaluate(node => node.matches(':modal')), width === 1100);
    await page.waitForLoadState('networkidle');
    assert.deepEqual(faults, []);
    report.push({ width, mode, firstHandoff: true, transfer: width === 1280, fullPage: true });
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  report.push({ cleanup: await exit, errors: errors() });
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
