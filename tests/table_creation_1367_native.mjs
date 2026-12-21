// Real editors and Core in both browser engines. Clipboard payloads are
// injected as paste events so the fixture can supply plain and HTML flavors.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseBlocks } from '../web/message-format.mjs';
import { parseTable } from '../web/pipe-table.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode] = process.argv.slice(2);
const baseline = mode === '--control';
const engine = process.env.AIM_BROWSER ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const toolbarProse = 'Plan | Owner | ETA';
const headerProse = 'Review | Person | Date';
const clipboardProse = 'Handoff | Team | Time';
const notes = [
  toolbarProse, 'Start of the notes.', headerProse, 'Header goes here.',
  clipboardProse, 'Clipboard goes here.',
  '- Parent item\n- Continue this list', 'Plain paste goes here.', 'Keep these final words.',
].join('\n\n');
const header = '| State | ETA | Lead |';
const clip = 'Name\tGroup\tTime\r\nA|B\tBlue\tNine\r\nC\tRed\t\r\n';
let browser;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    for (const surface of ['message', 'text', 'card']) {
      const key = [engine, width, look, surface].join('-');
      if (!new RegExp(process.env.AIM_FILTER ?? '').test(key)) continue;
      console.log(key);
      const phone = width === 390;
      const context = await browser.newContext({
        viewport: { width, height: phone ? 844 : 950 }, isMobile: phone, hasTouch: phone,
        reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark',
      });
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const page = await context.newPage(), problems = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => problems.push(error.message));
      const press = target => phone ? target.tap() : target.click();
      try {
        let field, toolbar, source, before;
        if (surface === 'message') {
          const topic = 'tables-' + key;
          await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
          const joined = await control({ method: 'agent_message', sender: agent, join: true,
            whole_topic: true, read: true, topic_id: topic, operation_id: topic + '-agent',
            body: 'The shipping notes are ready.', post_args: { divergence_reason: 'Fixture setup.' } });
          assert.equal(joined.status, 'committed', JSON.stringify(joined));
          const receipt = await control({ method: 'agent_message', sender: 'person', join: true,
            whole_topic: true, read: true, topic_id: topic, operation_id: topic, body: notes, post_args: { divergence_reason: 'Fixture setup.' } });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          const id = receipt.result.message_id;
          source = async () => (await control({ method: 'agent_view', actor: agent, name: 'source',
            args: { source_ref: { kind: 'message', id } } })).body;
          before = notes;
          assert.equal(await source(), before);
          await page.goto(origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          const card = page.locator('#messages .message-card[data-id="' + id + '"]');
          await card.locator(':scope > .message-preview').click({ button: 'right' });
          await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
          field = card.getByRole('textbox', { name: 'Your message' });
          toolbar = card.locator('.message-edit-toolbar');
        } else {
          const item = 'tables-' + key;
          before = '## Shipping notes\n\n' + notes;
          const receipt = await control({ method: 'outcome_reference', item_id: item, operation_id: item,
            title: 'Shipping notes', body: before });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          source = async () => (await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: item } })).body;
          await page.goto(origin + '/?cards=' + item + '&view=' + (surface === 'text' ? 'text' : 'cards'));
          const host = page.locator('#deck-page');
          if (surface === 'text') {
            field = host.locator('.notebook-text');
            await field.waitFor();
            await press(field);
          } else {
            await press(host.locator('.deck-card .deck-title').first());
            field = host.locator('.deck-editor');
          }
          toolbar = host.locator('.notebook-editor-bar:visible .message-edit-toolbar');
        }

        await field.waitFor();
        const value = () => field.evaluate(el => el.value);
        const selection = () => field.evaluate(el => [el.selectionStart, el.selectionEnd]);
        const initial = await value(), keys = page.keyboard;
        assert.equal(initial, surface === 'card' ? 'Shipping notes\n' + notes : before);
        if (surface !== 'message') assert.equal(await source(), before);
        const select = (words, replace = false) => field.evaluate((el, [words, replace]) => {
          const at = el.value.indexOf(words);
          if (at < 0) throw Error('Missing fixture text ' + words);
          el.focus();
          el.setSelectionRange(replace ? at : at + words.length, at + words.length);
        }, [words, replace]);
        const button = name => toolbar.getByRole('button', { name, exact: true });
        const undo = () => press(button('Undo'));
        const paste = text => field.evaluate((el, text) => {
          const data = new DataTransfer();
          data.setData('text/plain', text);
          data.setData('text/html', '<table><tr><td>Ignored HTML</td></tr></table>');
          const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
          return !el.dispatchEvent(event);
        }, text);
        const grids = field.locator('.edit-grid');
        const models = body => parseBlocks(body)
          .filter(block => block.kind === 'table' && block.aligns.length)
          .map(block => parseTable(body, block));
        const active = async (index, row = 0, column = 0) => {
          const grid = grids.nth(index), cell = grid.locator('tr').nth(row).locator('td,th').nth(column);
          await page.waitForFunction(el => el.hasAttribute('data-editing') &&
            el.contains(document.getSelection().focusNode) && getComputedStyle(el).outlineStyle === 'solid',
          await cell.elementHandle());
          assert.equal(await grid.evaluate(el => getComputedStyle(el).display), 'grid');
          assert.equal(await field.evaluate(el => el === document.activeElement), true);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        };
        async function twice(index, action, check, name) {
          const earlier = await value(), at = await selection();
          for (let i = 0; i < 2; i++) {
            await action();
            await active(index);
            await check(await value());
            if (!i) {
              await undo();
              assert.equal(await value(), earlier);
              assert.deepEqual(await selection(), at);
              assert.equal(await grids.count(), index);
            }
          }
          await grids.nth(index).scrollIntoViewIfNeeded();
          await page.screenshot({ path: join(output, key + '-' + name + '.png'), animations: 'disabled' });
        }

        await select('Continue this list');
        await keys.press('Enter');
        assert.equal(await value(), initial.replace('Continue this list', 'Continue this list\n- '));
        await undo();
        assert.equal(await value(), initial);
        await select('Continue this list');
        await keys.press('Tab');
        assert.equal(await value(), initial.replace('- Continue this list', '  - Continue this list'));
        await keys.press('Shift+Tab');
        assert.equal(await value(), initial);
        await select('Plain paste goes here.', true);
        assert.ok(await paste('Use ordinary words.\nKeep both lines.'));
        assert.equal(await value(), initial.replace('Plain paste goes here.', 'Use ordinary words.\nKeep both lines.'));
        await undo();
        assert.equal(await value(), initial);
        await select('Header goes here.', true);
        await keys.insertText(header);
        const typed = initial.replace('Header goes here.', header);

        if (baseline) {
          assert.equal(await button('Table').count(), 0);
          await keys.press('Enter');
          assert.equal(await value(), typed.replace(header, header + '\n'));
          await undo();
          await select('Clipboard goes here.', true);
          assert.ok(await paste(clip));
          assert.equal(models(await value()).length, 0);
          assert.equal(await grids.count(), 0);
          console.log(key, 'control preserves list Return and plain paste, and has no creation paths');
        } else {
          if (surface === 'card') {
            await select('Shipping notes');
            await press(button('Table'));
            await active(0);
            assert.ok((await value()).startsWith('Shipping notes\n\n|'));
            await undo();
            assert.equal(await value(), typed);
          }
          await select(toolbarProse);
          await twice(0, () => press(button('Table')), body => {
            const [table] = models(body);
            assert.ok(body.includes(toolbarProse + '\n\n\n|'));
            assert.equal(table.header, false);
            assert.equal(table.aligns.length, 3);
            assert.deepEqual(table.rows, Array.from({ length: 3 }, () => ['', '', '']));
          }, 'toolbar');
          await select(header);
          await twice(1, () => keys.press('Enter'), body => {
            assert.ok(body.includes(headerProse + '\n\n\n' + header));
            assert.deepEqual(models(body)[1].rows, [['State', 'ETA', 'Lead']]);
          }, 'return');
          await select('Clipboard goes here.', true);
          await twice(2, async () => assert.ok(await paste(clip)), body => {
            assert.deepEqual(models(body)[2].rows,
              [['Name', 'Group', 'Time'], ['A|B', 'Blue', 'Nine'], ['C', 'Red', '']]);
            assert.ok(body.includes(clipboardProse + '\n\n\n| Name | Group | Time |'));
            assert.ok(body.includes('A\\|B'));
            assert.ok(!body.includes('Ignored HTML'));
          }, 'paste');
          await keys.press('Tab');
          await keys.insertText('x');
          assert.equal(models(await value())[2].rows[0][1], 'Groupx');
          await undo();
          const final = await value();
          assert.equal(models(final).length, 3);
          assert.ok(final.includes('Keep these final words.'));
          await select('Name');
          await active(2);
          for (let i = 0; i < 8; i++) await keys.press('Tab');
          await active(2, 2, 2);
          await keys.press('Tab');
          assert.equal(await value(), final, 'Tab from the last cell keeps the source');
          assert.equal(await field.evaluate(el => el === document.activeElement), false,
            'Tab from the last cell leaves the editor');
          await select('Name');
          await active(2);
          await keys.press('Shift+Tab');
          assert.equal(await value(), final, 'Shift+Tab from the first cell keeps the source');
          assert.equal(await field.evaluate(el => el === document.activeElement), false,
            'Shift+Tab from the first cell leaves the editor');
          await undo();
          assert.equal(models(await value()).length, 2, 'Undo still reaches table creation');
          await press(button('Redo'));
          assert.equal(await value(), final, 'Redo restores the same table');
          await keys.press('Meta+Enter');
          const expected = surface === 'card' ? '## Shipping notes\n\n' + final.slice('Shipping notes\n'.length).trimStart() + '\n' : final;
          for (let n = 0; n < 80 && await source() !== expected; n++) await delay(100);
          assert.equal(await source(), expected);
          assert.deepEqual(problems, []);
          console.log(key, 'all three creation paths, focus, Undo, and Core readback passed');
          console.log(key, 'both table-edge Tab directions and list indentation passed');
          console.log(key, 'all three pipe-prose boundaries and first-cell focus passed');
        }
      } catch (error) {
        await page.screenshot({ path: join(output, key + '-failure.png') });
        throw error;
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
