import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const results = [];
await mkdir(output, { recursive: true });
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
    const { control, exit, errors } = fixtureControl(child);
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    const result = { width, look, pageErrors: [] };
    results.push(result);
    const press = target => width === 390 ? target.tap() : target.click();
    try {
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
      page.on('pageerror', error => result.pageErrors.push(error.message));
      page.setDefaultTimeout(9000);
      const { origin } = await control({ method: 'ready' });
      const seed = await control({ method: 'wiki_frame_setup', notes: true, mentions: true });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await press(page.getByRole('button', { name: 'Harbor Field Guide Learns' }));
      const frame = page.locator('.wiki-page-frame');
      const contents = frame.getByRole('button', { name: /^Contents · 6/ });
      if (width === 390) await press(contents);
      await press(frame.getByRole('link', { name: seed.project_name + ' New ✓ done' }));
      await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
      const notes = frame.locator('.wiki-notes-editor');
      // New openings default to Text. Enter Cards through the same view menu
      // that this test uses to return to Text after the card round trip.
      await notes.getByLabel('Notebook writing', { exact: true }).waitFor();
      await notes.getByRole('button', { name: 'This page', exact: true }).click();
      await page.locator('[data-notebook-action=cards]').click();
      await notes.locator('.deck-opening').getByText('The survey ends here.', { exact: true }).waitFor();
      const header = notes.locator('.notebook-sheet-head');
      const newCard = header.getByRole('button', { name: 'New card (Return)', exact: true });
      const more = header.getByRole('button', { name: 'This page', exact: true });
      const field = surface => surface.locator('.deck-writing .deck-editor');
      const assertShortcutLine = async () => {
        await notes.getByText(/^↑ ↓ pick · Return new card/).waitFor();
        assert.equal(await notes.locator('.deck-keys [title]').count(), 0, 'Wiki Notes shortcut lines have no native tooltip');
      };
      await newCard.waitFor({ timeout: 2500 });
      await more.waitFor();
      await header.getByRole('button', { name: 'Star', exact: true }).waitFor();
      assert.equal(await notes.getByRole('group', { name: 'Notebook view' }).isVisible(), false);
      assert.equal(await frame.getByText('Drop or paste images, links and files', { exact: false }).isVisible(), false);
      assert.equal(await notes.locator('[title]').count(), 0, 'inline Notes has no native hover titles');
      assert.equal(await frame.evaluate(node => node.scrollWidth <= node.clientWidth), true);
      if (width === 1440) await assertShortcutLine();
      result.sheet = true;
      await page.screenshot({ path: join(output, `notes-${width}-${look}.png`) });

      result.step = 'save two cards';
      for (const words of ['First card from Notes', 'Second card from Notes']) {
        await press(newCard);
        await field(notes).fill(words);
        await field(notes).press('Meta+Enter');
        await notes.locator('.deck-card').getByText(words, { exact: true }).waitFor();
        if (await field(notes).isVisible()) await field(notes).press('Escape');
      }
      const first = notes.locator('.deck-card').filter({ hasText: 'First card from Notes' });
      const second = notes.locator('.deck-card').filter({ hasText: 'Second card from Notes' });
      result.step = 'navigate and add with the keyboard';
      await page.keyboard.press('ArrowUp');
      assert.ok(await first.evaluate(node => node === document.activeElement || node.contains(document.activeElement)));
      await page.keyboard.press('ArrowDown');
      assert.ok(await second.evaluate(node => node === document.activeElement || node.contains(document.activeElement)));
      await page.keyboard.press('Enter');
      const draft = 'A draft travelling with the Notebook';
      await field(notes).fill(draft);
      result.shortcuts = true;

      if (width === 1440) {
        result.step = 'dock, pop out and return';
        await press(header.getByRole('button', { name: 'Side by side', exact: true }));
        const docked = page.locator('dialog.notebook-docked[open]');
        await field(docked).waitFor();
        assert.equal(await field(docked).evaluate(el => el.value), draft);
        assert.equal(await docked.locator('.notebook-sheet-close').getAttribute('aria-label'), 'Close, keeping your writing');
        assert.equal(await docked.locator('[title]').count(), 0, 'docked Notes keeps the accessible name without hover titles');
        const showHere = frame.getByRole('button', { name: 'Show Notebook here', exact: true });
        await press(showHere);
        assert.equal(await field(notes).evaluate(el => el.value), draft);
        assert.equal(await notes.locator('.deck-keys [title]').count(), 0);
        await press(header.getByRole('button', { name: 'Pop out into a window', exact: true }));
        const window = page.locator('.floating-window[data-notebook-page]');
        await field(window).waitFor();
        assert.equal(await field(window).evaluate(el => el.value), draft);
        assert.equal(await window.locator('[title]').count(), 0, 'floating Notes has no native hover titles');
        await press(frame.getByRole('tab', { name: 'About', exact: true }));
        await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
        await field(notes).waitFor();
        assert.equal(await field(notes).evaluate(el => el.value), draft);
        assert.equal(await notes.locator('.deck-keys [title]').count(), 0);
        result.transfers = true;
      }
      result.step = 'return to an unsent draft';
      await press(frame.getByRole('tab', { name: 'About', exact: true }));
      await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
      await field(notes).waitFor();
      assert.equal(await field(notes).evaluate(el => el.value), draft);
      result.returnedDraft = true;
      await field(notes).press('Meta+Enter');
      await notes.locator('.deck-card').getByText(draft, { exact: true }).waitFor();
      if (await field(notes).isVisible()) await field(notes).press('Escape');
      result.step = 'remember the view';
      await press(more);
      await press(page.locator('[data-notebook-action=text]'));
      await notes.getByLabel('Notebook writing', { exact: true }).waitFor();
      const repetitions = engine === 'webkit' && width === 1440 && look === 'paper' ? 10 : 1;
      result.menuReopens = 0;
      for (let round = 0; round < repetitions; round++) {
        await press(frame.getByRole('tab', { name: 'About', exact: true }));
        if (round === 0 && width === 1440 && look === 'paper') {
          const records = request => request.url().endsWith('/api/view') &&
            request.postDataJSON()?.name === 'knowledge_page_note_facts';
          const release = Promise.withResolvers();
          const delayRecords = async route => {
            if (records(route.request())) await release.promise;
            await route.continue();
          };
          await page.route('**/api/view', delayRecords);
          try {
            const requested = page.waitForRequest(records);
            await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
            await requested;
            await notes.getByLabel('Notebook writing', { exact: true }).waitFor();
            const loading = frame.getByText('Opening Notes…', { exact: true });
            await loading.waitFor();
            await more.scrollIntoViewIfNeeded();
            const box = await more.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            release.resolve();
            await loading.waitFor({ state: 'hidden' });
            await page.mouse.up();
            await page.getByRole('menu', { name: 'This page', exact: true }).waitFor({ timeout: 2500 });
            result.menuWhileRecordsLoad = true;
          } finally {
            release.resolve();
            await page.unroute('**/api/view', delayRecords);
          }
        } else {
          await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
          await notes.getByLabel('Notebook writing', { exact: true }).waitFor();
          await press(more);
        }
        const mode = round === repetitions - 1 ? 'cards' : 'text';
        await press(page.locator(`[data-notebook-action=${mode}]`));
        result.menuReopens++;
      }
      await notes.locator('.deck-card').getByText(draft, { exact: true }).waitFor();
      if (width === 1440) await assertShortcutLine();
      result.preferences = true;

      result.step = 'review extracted records';
      const offer = frame.getByRole('button', { name: '✦ Offer records (1)', exact: true });
      await offer.waitFor();
      const found = frame.locator('.wiki-notes-found');
      await found.getByRole('heading', { name: 'Found in these notes' }).waitFor();
      assert.ok(await notes.evaluate((sheet, section) => Boolean(sheet.compareDocumentPosition(
        sheet.closest('.wiki-page-frame').querySelector(section)) & Node.DOCUMENT_POSITION_FOLLOWING), '.wiki-notes-found'));
      await press(offer);
      const filing = page.getByRole('dialog', { name: 'Offer records' });
      await filing.getByRole('checkbox').check();
      await press(filing.getByRole('button', { name: 'Record 1', exact: true }));
      const mark = notes.locator('[data-wiki-recorded]');
      await mark.waitFor();
      assert.equal((await mark.textContent()).trim(), seed.line);
      assert.ok(await mark.evaluate(node => getComputedStyle(node, '::after').content.includes('→ fact')));
      const source = await control({ method: 'agent_view', actor: seed.owner, name: 'knowledge_page_note_facts',
        args: { page_id: seed.notes_page, include_source: true } });
      assert.equal(source.items.find(fact => fact.subject === 'Lantern')?.source.now?.line_start, 5);
      assert.ok(await mark.evaluate(node => {
        const prior = document.createRange();
        prior.selectNodeContents(node.closest('.deck-opening'));
        prior.setEndBefore(node);
        return prior.toString().includes('A second observation.');
      }));
      if (width === 1440 && look === 'black') {
        result.step = 'delete and undo';
        await press(more);
        await press(page.locator('[data-notebook-action=delete]'));
        const undo = notes.getByRole('button', { name: 'Undo delete', exact: true });
        await press(undo);
        await notes.locator('.deck-card').getByText(draft, { exact: true }).waitFor();
        result.deleteUndo = true;
      }
      assert.deepEqual(result.pageErrors.filter(message => message !== 'ResizeObserver loop completed with undelivered notifications.'), []);
      result.facts = true;
      delete result.step;
      result.passed = true;
    } catch (error) {
      result.failure = String(error);
      result.passed = false;
      await page.screenshot({ path: join(output, `failed-${width}-${look}.png`), timeout: 2000 }).catch(() => {});
    } finally {
      await page.close();
      child.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify({ head, engine, results }, null, 2) + '\n');
}
assert.ok(results.every(result => result.passed), JSON.stringify(results));
