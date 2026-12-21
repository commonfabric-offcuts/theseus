import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, mode = 'candidate', only] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const candidate = mode !== 'control';
const { [engine]: launch } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const lines = 'Pack the station map\nBring a packed lunch';
const table = '| Station | Platform |\n| --- | --- |\n| North | 3 |';
const quote = 'Use the north entrance.';
const original = '**Trip notes** for Friday.\n\n' + lines + '\n\n' + table + '\n\n' + quote;
const bullets = '- Pack the station map\n- Bring a packed lunch';
const numbered = '1. Pack the station map\n2. Bring a packed lunch';
const tasks = '- [ ] Pack the station map\n- [ ] Bring a packed lunch';
const results = [];
let browser;

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  browser = await launch.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const key = width + '-' + look, topic = 'rendered-blocks-' + key;
    if (only && key !== only) continue;
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const page = await context.newPage(), faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(7000);
    const result = { key, phase: 'fixture' };
    results.push(result);
    try {
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trip planning' }] });
      const send = async (sender, body) => {
        const result = await control({ method: 'agent_message', sender, topic_id: topic,
          operation_id: topic + '-' + sender, join: true, whole_topic: true, read: true, body,
          post_args: { divergence_reason: 'Two independent station notes.' } });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      await send(agent, 'The station opens early.');
      const id = await send(actor, original);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      const preview = card.locator(':scope > .message-preview');
      const field = card.getByRole('textbox', { name: 'Your message' });
      const tools = card.getByRole('group', { name: 'Edit tools' });
      const press = locator => phone ? locator.tap() : locator.click();
      const tool = name => tools.getByRole('button', { name, exact: true });
      const focus = () => field.evaluate(el => document.activeElement === el);
      const snapshot = () => field.evaluate(el => ({ body: el.value, caret: [el.selectionStart, el.selectionEnd] }));
      const value = async expected => assert.equal((await snapshot()).body, expected);
      const select = (first, last = first) => field.evaluate((el, { first, last }) => {
        el.focus(); el.setSelectionRange(first, last);
      }, { first, last });
      const choose = async words => {
        const { body } = await snapshot(), at = body.indexOf(words);
        assert.ok(at >= 0, words);
        await select(at, at + words.length);
      };
      const toEnd = async words => {
        const { body } = await snapshot(), at = body.indexOf(words);
        assert.ok(at >= 0, words);
        await select(at + words.length);
        return at + words.length;
      };
      const shot = name => card.screenshot({ path: join(out, key + '-' + name + '.png') });
      const checklistRows = list => list.locator('.md-task').evaluateAll(rows => rows.map(row => {
        const rectOfFirstCharacter = element => {
          const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, 1);
          return range.getBoundingClientRect();
        };
        const marker = row.querySelector('.md-marker');
        const glyph = rectOfFirstCharacter(marker);
        const words = rectOfFirstCharacter(row.querySelector('.md-item-words'));
        const target = marker.getBoundingClientRect();
        return {
          textTop: words.top,
          glyphOffset: glyph.top + glyph.height / 2 - words.top - words.height / 2,
          targetTop: target.top, targetBottom: target.bottom,
        };
      }));
      await preview.click({ button: 'right' });
      await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
      await field.waitFor();
      assert.equal(await focus(), true);
      await value(original);
      await choose(lines);
      await shot('opening');

      result.phase = 'block toolbar';
      const inlineTools = ['Bold', 'Italic', 'Link', 'Inline code'];
      const blockTools = ['Bulleted list', 'Numbered list', 'Checklist', 'Quote', 'Table'];
      assert.deepEqual(await tools.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
        [...inlineTools, 'Undo', 'Redo', ...(candidate ? blockTools : [])]);
      if (!candidate) continue;
      const firstRow = await tool('Bold').boundingBox();
      const blockBounds = await Promise.all(blockTools.map(name => tool(name).boundingBox()));
      assert.ok(blockBounds.every(box => Math.abs(box.y - blockBounds[0].y) < 1));
      if (phone) assert.ok(blockBounds[0].y >= firstRow.y + firstRow.height);
      else assert.ok(Math.abs(blockBounds[0].y - firstRow.y) < 1);
      await field.evaluate(el => {
        el.editInputs = 0;
        el.addEventListener('input', () => el.editInputs++);
      });
      const inputCount = () => field.evaluate(el => el.editInputs);
      const step = async (act, expected) => {
        const before = await snapshot(), count = await inputCount();
        await act();
        await value(expected);
        const after = await snapshot();
        assert.equal(await inputCount(), count + 1, 'one edit event');
        assert.equal(await focus(), true);
        await press(tool('Undo'));
        assert.deepEqual(await snapshot(), before, 'one Undo restores source and selection');
        await press(tool('Redo'));
        assert.deepEqual(await snapshot(), after, 'one Redo restores the edit');
      };

      const withItems = text => original.replace(lines, text);
      await step(() => press(tool('Bulleted list')), withItems(bullets));
      assert.equal(await field.locator('.md-item').count(), 2);

      result.phase = 'mention Tab in a list item';
      await toEnd('Bring a packed lunch');
      await page.keyboard.insertText(' @fixture-not');
      const mention = card.getByRole('listbox', { name: 'People to mention' });
      await mention.getByRole('option', { name: /fixture-notebook-agent/ }).waitFor();
      await step(() => field.press('Tab'), withItems(bullets + ' @' + agent));
      if (mode === 'mention') continue;
      await press(tool('Undo'));
      await press(tool('Undo'));
      await value(withItems(bullets));
      result.phase = 'block toolbar after mention';
      await choose(bullets);
      await step(() => press(tool('Numbered list')), withItems(numbered));
      assert.deepEqual(await field.locator('.md-item .md-marker').allTextContents(), ['1.', '2.']);
      await step(() => press(tool('Numbered list')), original);
      await step(() => press(tool('Bulleted list')), withItems(bullets));

      result.phase = 'list indentation';
      const endOfSecond = await toEnd('Bring a packed lunch');
      const nested = withItems(bullets.replace('\n-', '\n  -'));
      await step(() => field.press('Tab'), nested);
      assert.equal(await field.locator('.md-item').last().evaluate(el => el.style.getPropertyValue('--md-depth')), '1');
      assert.deepEqual((await snapshot()).caret, [endOfSecond + 2, endOfSecond + 2]);
      await step(() => field.press('Shift+Tab'), withItems(bullets));
      const continuation = '\n  by the ticket desk\n  - First stop\n  - Second stop';
      await toEnd('Bring a packed lunch');
      await page.keyboard.insertText(continuation);
      const expanded = withItems(bullets + continuation);
      await value(expanded);
      result.phase = 'continuation and mixed subtree selection';
      const parent = expanded.indexOf('Bring'), child = expanded.indexOf('First stop');
      await select(parent, child + 3);
      const entireSubtree = withItems('- Pack the station map\n  - Bring a packed lunch' +
        '\n    by the ticket desk\n    - First stop\n    - Second stop');
      await step(() => field.press('Tab'), entireSubtree);
      await press(tool('Undo'));
      await step(() => field.press('Shift+Tab'), withItems(bullets + continuation.replaceAll('\n  - ', '\n- ')));
      await press(tool('Undo'));
      await toEnd('by the ticket desk');
      await step(() => press(tool('Numbered list')), withItems(bullets.replace('- Bring', '1. Bring') + continuation));
      await press(tool('Undo'));
      await press(tool('Undo'));
      await value(withItems(bullets));
      result.phase = 'quoted subtree indent and outdent';
      const quotedList = '\n\n>- Quoted parent\n>- Quoted child\n>  carried text\n>   - Quoted grandchild';
      await toEnd('Bring a packed lunch');
      await page.keyboard.insertText(quotedList);
      await value(withItems(bullets + quotedList));
      await toEnd('Quoted child');
      const movedQuote = quotedList.replace('>- Quoted child', '>   - Quoted child')
        .replace('>  carried text', '>    carried text')
        .replace('>   - Quoted grandchild', '>     - Quoted grandchild');
      await step(() => field.press('Tab'), withItems(bullets + movedQuote));
      const quoteItems = field.locator('.md-quote .md-item');
      assert.deepEqual(await quoteItems.evaluateAll(items => items.map(item => [
        item.style.getPropertyValue('--md-depth'), item.querySelector('.md-item-words').textContent,
      ])), [['0', 'Quoted parent'], ['1', 'Quoted child\ncarried text'], ['2', 'Quoted grandchild']]);
      await step(() => field.press('Shift+Tab'),
        withItems(bullets + quotedList.replace('>- Quoted child', '> - Quoted child')));
      await press(tool('Undo'));
      await press(tool('Undo'));
      await press(tool('Undo'));
      await value(withItems(bullets));
      await choose(bullets);
      await step(() => press(tool('Numbered list')), withItems(numbered));

      result.phase = 'Return continuation and exit';
      const listEnd = await toEnd('Bring a packed lunch');
      await step(() => field.press('Enter'), withItems(numbered + '\n3. '));
      assert.deepEqual((await snapshot()).caret, [listEnd + 4, listEnd + 4]);
      assert.equal(await field.locator('.md-item').count(), 3);
      await step(() => field.press('Enter'), withItems(numbered + '\n'));
      assert.equal(await field.locator('.md-item').count(), 2);
      await press(tool('Undo'));
      await press(tool('Undo'));
      await value(withItems(numbered));
      await choose(numbered);
      await step(() => press(tool('Checklist')), withItems(tasks));

      result.phase = 'check state and undo';
      const boxes = field.getByRole('checkbox', { name: 'Complete checklist item' });
      assert.equal(await boxes.count(), 2);
      const open = boxes.first();
      assert.equal(await open.getAttribute('aria-checked'), 'false');
      const firstLine = async () => {
        const rows = await checklistRows(field);
        result.checklistAlignment = rows.map(row => row.glyphOffset);
        assert.ok(rows.every(row => Math.abs(row.glyphOffset) <= 2),
          'checkbox glyphs center on their first text line: ' + JSON.stringify(result.checklistAlignment));
        assert.ok(rows[0].targetBottom <= rows[1].targetTop + 1, 'checkbox targets do not overlap');
        return rows;
      };
      await firstLine();
      await toEnd('Pack the station map');
      await page.keyboard.insertText('\n  before boarding');
      assert.match(await field.locator('.md-task').first().textContent(), /before boarding/);
      await firstLine();
      await press(tool('Undo'));
      await value(withItems(tasks));
      if (phone) {
        const size = await open.boundingBox();
        assert.ok(size.width >= 44 && size.height >= 44);
      }
      const complete = tasks.replace('[ ]', '[x]');
      await step(() => press(open), withItems(complete));
      assert.equal(await boxes.first().getAttribute('aria-checked'), 'true');
      await step(() => press(boxes.first()), withItems(tasks));
      await press(tool('Undo'));
      await value(withItems(complete));
      await toEnd('Bring a packed lunch');
      await step(() => field.press('Enter'), withItems(complete + '\n- [ ] '));
      assert.equal(await boxes.last().getAttribute('aria-checked'), 'false');
      await step(() => field.press('Enter'), withItems(complete + '\n'));
      await press(tool('Undo'));
      await press(tool('Undo'));
      await value(withItems(complete));

      result.phase = 'quote and unclaimed keys';
      await choose(quote);
      const formatted = withItems(complete).replace(quote, '> ' + quote);
      await step(() => press(tool('Quote')), formatted);
      assert.equal(await field.locator('.md-quote').textContent(), quote);
      await step(() => press(tool('Quote')), withItems(complete));
      await press(tool('Undo'));
      await value(formatted);
      const count = await inputCount();
      await toEnd('| North');
      await field.press('Tab');
      const grid = field.locator('.edit-grid');
      if (await grid.count()) {
        assert.equal(await focus(), true);
        assert.equal(await grid.locator('td[data-editing]').textContent(), '3');
        await field.press('Tab');
      }
      assert.equal(await focus(), false, 'the list Tab binding leaves table cells to the grid or focus navigation');
      await value(formatted);
      await toEnd('Trip notes');
      await field.press('Tab');
      assert.equal(await focus(), false, 'normal prose leaves Tab available for focus');
      await value(formatted);
      assert.equal(await inputCount(), count);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (phone) for (const size of await tools.getByRole('button').evaluateAll(nodes =>
        nodes.map(node => [node.getBoundingClientRect().width, node.getBoundingClientRect().height]))) {
        assert.ok(size[0] >= 44 && size[1] >= 44, JSON.stringify(size));
      }
      await toEnd(quote);
      const editing = await firstLine();
      await shot('formatted');
      await press(card.getByRole('button', { name: 'Done', exact: true }));
      await field.waitFor({ state: 'hidden' });
      const published = await control({ method: 'agent_view', actor: agent, name: 'source',
        args: { source_ref: { kind: 'message', id } } });
      assert.equal(published.body, formatted);
      assert.equal(await preview.locator('.md-task-toggle').count(), 0);
      await preview.locator('.md-task').nth(1).waitFor();
      const saved = await checklistRows(preview);
      const spacing = rows => rows[1].textTop - rows[0].textTop;
      result.checklistSpacing = { editing: spacing(editing), saved: spacing(saved) };
      if (!phone) assert.ok(Math.abs(spacing(editing) - spacing(saved)) <= 1,
        'desktop checklist spacing matches the saved card: ' + JSON.stringify(result.checklistSpacing));
      await shot('saved');
      assert.deepEqual(faults, []);
    } catch (error) {
      result.error = error.stack;
      result.faults = faults;
      await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
    } finally {
      if (!result.error) result.passed = true;
      await context.close();
    }
  }
  assert.ok(results.length && results.every(item => item.passed),
    results.filter(item => !item.passed).map(item => item.key + ' · ' + item.phase + '\n' + item.error).join('\n'));
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, mode, results, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
