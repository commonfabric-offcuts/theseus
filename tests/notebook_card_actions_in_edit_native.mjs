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
    const longWords = 'Record the high-water marks.\n\n' + 'Describe the latest measurements.\n\n'.repeat(260).trimEnd();
    const stops = Array.from({ length: 6 }, (_, index) => 'Survey stop ' + (index + 1));
    const body = '## North trail\n\n' + longWords + '\n\n### Existing child\n\nKeep these notes.\n\n## Estuary\n\nPhotograph the rock pools.\n'
      + stops.map(title => '\n## ' + title + '\n\nCheck the route.\n').join('');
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
      const press = button => phone ? button.tap() : button.click();
      const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
      const layoutAt = button => button.evaluate(node => {
        const card = node.closest('.deck-card');
        const { x, y, width, height } = card.getBoundingClientRect();
        const scroll = [];
        for (let parent = card; parent; parent = parent.parentElement) scroll.push(parent.scrollTop);
        return { url: location.href, x, y, width, height, scroll };
      });
      const receipt = button => button.locator('.notebook-card-copy-receipt.said');
      const notice = deck.locator('.notebook-page-notice');
      const feedback = async (button, words, before) => {
        await deck.locator('.deck-copy-status, .notebook-page-notice').filter({ hasText: words }).first().waitFor();
        const noticeSize = (await notice.textContent()).length;
        const after = await layoutAt(button);
        assert.equal(noticeSize, 0, `${name} page notice inserted ${noticeSize} characters and moved the card ${after.y - before.y}px`);
        const label = receipt(button);
        await label.waitFor();
        assert.equal(await label.textContent(), words);
        assert.deepEqual(after, before);
        const bounds = await label.boundingBox(), anchor = await button.boundingBox();
        assert.ok(bounds && anchor && bounds.x < anchor.x + anchor.width &&
          bounds.x + bounds.width > anchor.x && (Math.abs(bounds.y + bounds.height - anchor.y) < 12 ||
          Math.abs(bounds.y - anchor.y - anchor.height) < 12));
        assert.equal(await deck.locator('.deck-copy-status[role=status]').textContent(), words + '.');
      };
      const refuse = async (button, before, take = () => press(button)) => {
        const previous = await readClipboard();
        await page.evaluate(() => {
          window.refusedCardCopies = 0;
          Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: () => {
            window.refusedCardCopies++;
            return Promise.reject(new DOMException('Refused native clipboard write', 'NotAllowedError'));
          } });
        });
        try {
          await take();
          await feedback(button, 'Could not copy', before);
          assert.equal(await page.evaluate(() => window.refusedCardCopies), 1);
          assert.equal(await readClipboard(), previous);
        } finally {
          await page.evaluate(() => {
            delete navigator.clipboard.writeText;
            delete window.refusedCardCopies;
          });
        }
      };
      const displayed = deck.locator('.deck-card[data-index="0"]');
      const displayedCopy = displayed.getByRole('button', { name: 'Copy card text' });
      await displayedCopy.click({ trial: true });
      const selectedWords = await displayed.locator('.deck-words .md-p').first().evaluate(words => {
        const range = document.createRange();
        range.selectNodeContents(words);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return selection.toString();
      });
      assert.equal(selectedWords, 'Record the high-water marks.');
      const readSelection = () => page.evaluate(() => document.getSelection().toString());
      const displayedLayout = await layoutAt(displayedCopy);
      await page.evaluate(() => navigator.clipboard.writeText('The previous clipboard words.'));
      await refuse(displayedCopy, displayedLayout);
      assert.equal(await readSelection(), selectedWords);
      await page.screenshot({ path: join(output, name + '-copy-refused.png') });
      await press(displayedCopy);
      await feedback(displayedCopy, 'Text copied', displayedLayout);
      assert.equal(await readClipboard(), 'North trail\n\n' + longWords);
      assert.equal(await readSelection(), selectedWords);
      await page.screenshot({ path: join(output, name + '-copy-confirmed.png') });
      await page.keyboard.press('Shift');
      await receipt(displayedCopy).waitFor({ state: 'hidden' });
      assert.equal(await displayedCopy.getAttribute('aria-label'), 'Copy card text');
      if (phone && colorScheme === 'light') {
        const originalScroll = await displayedCopy.evaluate(button => {
          const sheet = button.closest('.notebook-sheet-page'), original = sheet.scrollTop;
          sheet.scrollTop += button.getBoundingClientRect().top - sheet.getBoundingClientRect().top - 3;
          return original;
        });
        const pane = await deck.boundingBox(), anchor = await displayedCopy.boundingBox();
        assert.ok(anchor.y - pane.y >= 0 && anchor.y - pane.y < 6);
        // Playwright's locator tap brings the button inside scroll-padding.
        // Tap the exposed button at this position to exercise the clipped edge.
        await refuse(displayedCopy, await layoutAt(displayedCopy),
          () => page.touchscreen.tap(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2));
        const label = await receipt(displayedCopy).boundingBox();
        assert.ok(label.y >= anchor.y + anchor.height);
        assert.ok(label.y + label.height <= pane.y + pane.height);
        await deck.evaluate((sheet, scroll) => { sheet.scrollTop = scroll; }, originalScroll);
      }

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
      const selection = await editor.evaluate(field => {
        field.setSelectionRange(24, 35);
        return [field.selectionStart, field.selectionEnd];
      });
      const editingLayout = await layoutAt(copy);
      await press(copy);
      await feedback(copy, 'Text copied', editingLayout);
      const copied = await readClipboard();
      assert.equal(copied, 'North trail revision\n\nRecord the new high-water marks.');
      assert.equal(await retainedEditor.evaluate(field => field === document.activeElement), true);
      assert.deepEqual(await editor.evaluate(field => [field.selectionStart, field.selectionEnd]), selection);
      await refuse(copy, editingLayout);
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
      const expected = [['North trail revision', 0], ['Existing child', 1], ['New child', 1], ['Estuary', 0],
        ...stops.map(title => [title, 0])];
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
