import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDeck } from '../web/deck.mjs';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const observations = [];
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const device of ['phone', 'laptop']) for (const colorScheme of ['light', 'dark']) {
    const phone = device === 'phone';
    const viewport = { width: phone ? 390 : 1280, height: phone ? 844 : 900 };
    const name = `${device}-${colorScheme}`;
    const item = 'edit-actions-' + name;
    const body = '## North trail\n\nRecord the high-water marks.\n\n### Existing child\n\nKeep these notes.\n\n## Estuary\n\nPhotograph the rock pools.\n';
    const created = await control({ method: 'agent_page', operation_id: 'create-' + item, item_id: item,
      topic_id: 't1', title: 'Coastal survey notes', body });
    assert.equal(created.status, 'committed');
    const current = () => control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: item } });
    const context = await browser.newContext({ viewport, colorScheme, isMobile: phone, hasTouch: phone });
    try {
      if (colorScheme === 'light') {
        await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      }
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + (phone ? '/?topic=t1&page=' : '/?cards=') + item);
      await page.locator('body[data-ready=true]').waitFor();
      assert.deepEqual(await page.evaluate(() => ({
        look: document.documentElement.dataset.look ?? 'bookends',
        dark: matchMedia('(prefers-color-scheme: dark)').matches,
      })), { look: colorScheme === 'light' ? 'paper' : 'bookends', dark: colorScheme === 'dark' });
      const deck = page.locator(phone ? '#notebook-sheet-dialog[open] .notebook-sheet-page' : '#deck-page');
      const title = deck.locator('.notebook-title-words').getByText('North trail', { exact: true });
      if (phone) await title.tap();
      else await title.click();
      const editor = deck.locator('.deck-writing .deck-editor');
      await editor.waitFor();
      const row = deck.locator('.deck-writing');
      const copy = row.getByRole('button', { name: 'Copy card text' });
      const add = row.getByRole('button', { name: 'Add child card' });
      const menu = row.getByRole('button', { name: 'This card' });
      assert.equal(await copy.count(), 1, name + ' Copy in Edit');
      assert.equal(await add.count(), 1, name + ' Add child in Edit');
      const originalCopy = await copy.boundingBox();
      const addBounds = await add.boundingBox();
      assert.ok(originalCopy && addBounds);
      const layout = await row.evaluate(row => {
        const bounds = node => {
          const { left, right, top, bottom } = node.getBoundingClientRect();
          return { left, right, top, bottom };
        };
        const editor = row.querySelector('textarea');
        const editorBounds = bounds(editor);
        const buttons = [...row.querySelectorAll('.deck-menu, .notebook-card-action')];
        return { row: bounds(row), editor: editorBounds, buttons: buttons.map(bounds),
          fold: bounds(row.querySelector('.deck-fold')), titleLeft: editorBounds.left + parseFloat(getComputedStyle(editor).textIndent),
          opacity: buttons.map(button => getComputedStyle(button).opacity), pageWidth: document.documentElement.scrollWidth };
      });
      assert.ok(layout.fold.right <= layout.titleLeft, JSON.stringify(layout));
      for (const b of layout.buttons) {
        assert.ok(b.left >= layout.row.left && b.right <= layout.row.right, JSON.stringify(layout));
        assert.ok(b.right <= layout.editor.left || b.left >= layout.editor.right ||
          b.bottom <= layout.editor.top || b.top >= layout.editor.bottom, JSON.stringify(layout));
      }
      assert.deepEqual(layout.opacity, ['1', '1', '1']);
      assert.equal(layout.pageWidth, viewport.width);
      if (phone) for (const b of [originalCopy, addBounds]) assert.ok(b.width >= 44 && b.height >= 44);
      await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });

      await editor.fill('North trail revision\n\nRecord the **new** high-water marks.');
      const retainedEditor = await editor.evaluateHandle(field => field);
      const selection = await editor.evaluate(field => [field.selectionStart, field.selectionEnd]);
      if (phone) await copy.tap();
      else await copy.click();
      await row.getByRole('button', { name: 'Card text copied' }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(copied, 'North trail revision\n\nRecord the new high-water marks.');
      assert.equal(await retainedEditor.evaluate(field => field === document.activeElement), true);
      assert.deepEqual(await editor.evaluate(field => [field.selectionStart, field.selectionEnd]), selection);
      await retainedEditor.dispose();
      assert.equal(await menu.count(), 1);

      if (phone) await add.tap();
      else await add.click();
      const child = deck.locator('.deck-writing[data-index="2"] .deck-editor:focus');
      await child.waitFor();
      assert.equal(await child.inputValue(), '');
      assert.equal(await row.locator('.notebook-card-action').count(), 0);
      await child.fill('New child\n\nPreserve the new card.');
      await page.keyboard.press('Escape');
      await deck.getByText('New child', { exact: true }).waitFor();
      const expected = [['North trail revision', 0], ['Existing child', 1], ['New child', 1], ['Estuary', 0]];
      let final = [];
      for (let attempt = 0; attempt < 20; attempt++) {
        final = parseDeck((await current()).body).cards.map(({ title, depth }) => [title, depth]);
        if (final.some(([title]) => title === 'New child')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.deepEqual(final, expected);
      assert.deepEqual(errors, []);
      observations.push({ device, colorScheme, viewport, layout, copied, selection, final });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify({ observations, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
