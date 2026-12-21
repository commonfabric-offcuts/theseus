// Run with AIM_PLAYWRIGHT_CORE, AIM_CHROME and AIM_EDIT_ENGINE=chromium|webkit.
// A real card and real Core session, including the view seen by the agent.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { parseTable } from '../web/pipe-table.mjs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, filter = '.'] = process.argv.slice(2);
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_EDIT_ENGINE === 'webkit' ? webkit : chromium;
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const long = 'Northwestern'.repeat(5);
const intro = '**Weekend on the trail**\n\n';
const original = intro + [
  '| Trail | Miles | Guide | Start | End | Group | Water | Notes |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| ' + long + ' | 12 | **Mira** | Grove | Peak | 4 | Spring | Ready |',
  '| Lake | 8 | Alex | Beach | Bay | 2 | Stream | Check |',
].join('\n');
let browser;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    const key = width + '-' + look, topic = 'edit-card-' + key;
    if (!new RegExp(filter).test(key)) continue;
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 950 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const page = await context.newPage(), problems = [], acts = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', e => problems.push(e.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/command') return;
      const command = request.postDataJSON();
      if (command.kind.startsWith('message.edit')) acts.push(command.kind);
    });
    try {
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trip planning' }] });
      const message = async (sender, body) => (await commit({ method: 'agent_message', sender,
        topic_id: topic, operation_id: topic + '-' + sender, join: true, whole_topic: true, read: true,
        body, post_args: { divergence_reason: 'Two independent notes for this trip.' } })).message_id;
      await message(agent, 'The station opens early.');
      const id = await message('person', original);
      const source = who => control({ method: 'agent_view', actor: who, name: 'source',
        args: { source_ref: { kind: 'message', id } } });
      assert.equal((await source(agent)).body, original);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator('#messages .message-card[data-id="' + id + '"]');
      const words = card.locator(':scope > .message-preview');
      const field = card.getByRole('textbox', { name: 'Your message' });
      const value = () => field.evaluate(el => el.value);
      const select = (start, end = start) => field.evaluate((el, [a, b]) => {
        el.focus();
        el.setSelectionRange(a, b);
      }, [start, end]);
      const button = name => card.getByRole('button', { name, exact: true });
      const press = target => phone ? target.tap() : target.click();
      const undo = button('Undo'), redo = button('Redo');
      const open = async () => {
        await words.click({ button: 'right' });
        await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
        await field.waitFor();
        assert.equal(await field.evaluate(el => el.isContentEditable && document.activeElement === el), true);
        assert.equal(await page.locator('#reader[open]').count(), 0);
      };
      await open();
      const grid = field.locator('.md-table'), port = field.locator('.md-table-wrap');
      const cell = (row, col) => grid.locator('tr').nth(row).locator('td,th').nth(col);
      const active = async (row, col) => {
        const target = cell(row, col);
        await page.waitForFunction(el => el.hasAttribute('data-editing') &&
          el.contains(document.getSelection().focusNode), await target.elementHandle());
        assert.equal(await target.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
      };
      const table = async () => parseTable((await value()).slice(intro.length));
      const keys = page.keyboard;
      const history = [original];
      const record = async () => {
        const body = await value();
        assert.notEqual(body, history.at(-1));
        history.push(body);
      };
      assert.equal((await table()).rows[1][0].length, 60);
      assert.ok(await cell(1, 0).evaluate(el => el.offsetHeight > 2 * parseFloat(getComputedStyle(el).lineHeight)));
      assert.ok(await port.evaluate(el => el.scrollWidth > el.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      // Edit from the menu starts at the source end, past the outer bar.
      await keys.type('!');
      assert.equal((await table()).rows[2][7], 'Check!');
      assert.equal((await table()).aligns.length, 8);
      await press(undo);
      assert.equal(await value(), original);
      await select(4);
      await keys.press('Enter');
      assert.equal(await value(), original.slice(0, 4) + '\n' + original.slice(4));
      await press(undo);
      await keys.press('Tab');
      assert.equal(await field.evaluate(el => document.activeElement === el), false);
      assert.equal(await value(), original);
      await press(cell(1, 0));
      await active(1, 0);
      await field.evaluate(el => el.scrollIntoView({block: 'center', inline: 'nearest'}));
      await page.screenshot({ path: join(output, key + '-wrap.png'), animations: 'disabled' });
      // Check the flags during the native key event itself. Waiting for the
      // resulting scroll event misses a stale mask on the first paint.
      const checkEdges = async (left, right) => {
        const state = await port.evaluate(el => {
          const css = getComputedStyle(el);
          return [el.classList.contains('md-more-left'), el.classList.contains('md-more-right'),
            (css.maskImage || css.webkitMaskImage).includes('linear-gradient')];
        });
        assert.deepEqual(state, [left, right, left || right]);
      };
      await checkEdges(false, true);
      await field.evaluate(el => {
        const samples = [];
        el.addEventListener('keydown', function observeTab(event) {
          if (event.key !== 'Tab') return;
          const wrap = el.querySelector('.md-table-wrap');
          const x = wrap.scrollLeft, max = wrap.scrollWidth - wrap.clientWidth;
          samples.push([x > 1, x < max - 1, wrap.classList.contains('md-more-left'),
            wrap.classList.contains('md-more-right')]);
          if (samples.length === 14) el.removeEventListener('keydown', observeTab);
        });
        el.edgeSamples = samples;
      });
      for (let col = 1; col < 8; col++) {
        await keys.press('Tab');
        await active(1, col);
      }
      await checkEdges(true, false);
      for (let col = 6; col >= 3; col--) await keys.press('Shift+Tab');
      await active(1, 3);
      // Scroll independently of selection, including back from the right
      // end. Both edges must fade when the viewport is between columns.
      const scrollTo = fraction => port.evaluate(async (el, fraction) => {
        el.scrollLeft = fraction * (el.scrollWidth - el.clientWidth);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, fraction);
      await scrollTo(1);
      await checkEdges(true, false);
      await scrollTo(0.5);
      await checkEdges(true, true);
      await field.evaluate(el => el.scrollIntoView({block: 'center', inline: 'nearest'}));
      await page.screenshot({ path: join(output, key + '-middle.png'), animations: 'disabled' });
      await scrollTo(0);
      await checkEdges(false, true);
      for (let col = 2; col >= 0; col--) await keys.press('Shift+Tab');
      await active(1, 0);
      const samples = await field.evaluate(el => el.edgeSamples);
      assert.equal(samples.length, 14);
      for (const [left, right, fadedLeft, fadedRight] of samples)
        assert.deepEqual([fadedLeft, fadedRight], [left, right], 'painted edges must match scroll position on Tab');
      await keys.press('Tab');
      await active(1, 1);
      await keys.press('Shift+Tab');
      await active(1, 0);
      await keys.press('End');
      await keys.insertText('s');
      assert.equal((await table()).rows[1][0].length, 61);
      await press(undo);
      assert.equal(await value(), original);
      await keys.press('Tab');
      await active(1, 1);
      assert.ok(await cell(1, 1).evaluate(td => {
        const box = td.getBoundingClientRect(), words = td.firstElementChild.getBoundingClientRect();
        return box.right - words.right < words.left - box.left;
      }));
      await page.screenshot({ path: join(output, key + '-grid.png'), animations: 'disabled' });
      await keys.press('Tab');
      await active(1, 2);
      assert.equal(await cell(1, 2).locator('strong').textContent(), 'Mira');
      await keys.press('Shift+Tab');
      await keys.press('Enter');
      await active(2, 1);
      assert.equal(await value(), original);
      await keys.press('Enter');
      await active(3, 0);
      assert.equal((await table()).rows.length, 4);
      await record();
      await keys.type('Lake ');
      await keys.press('Backspace');
      await keys.type('view Road');
      assert.equal((await table()).rows[3][0], 'Lakeview Road');
      while (await value() !== history.at(-1)) {
        assert.equal(await undo.isEnabled(), true);
        await press(undo);
      }
      await keys.type('Ridge');
      assert.equal((await table()).rows[3][0], 'Ridge');
      await record();
      await press(button('Add column'));
      await active(3, 8);
      assert.equal((await table()).aligns.length, 9);
      await record();
      await keys.insertText('Map | compass');
      await active(3, 8);
      assert.equal((await table()).rows[3][8], 'Map | compass');
      await record();
      assert.ok(await port.evaluate(el => el.scrollLeft > 0));
      await checkEdges(true, false);
      await page.screenshot({ path: join(output, key + '-scrolled.png'), animations: 'disabled' });
      await press(button('Add row'));
      await active(4, 0);
      assert.equal((await table()).rows.length, 5);
      await record();
      await keys.press('Shift+Tab');
      await active(3, 8);
      await keys.press('Tab');
      await active(4, 0);
      for (const body of history.slice(0, -1).reverse()) {
        await press(undo);
        assert.equal(await value(), body);
      }
      assert.equal(await undo.isDisabled(), true);
      for (const body of history.slice(1)) {
        await press(redo);
        assert.equal(await value(), body);
      }
      await active(4, 0);
      await keys.press('Enter');
      await active(5, 0);
      await keys.press('Control+z');
      assert.equal(await value(), history.at(-1));
      // Both the final written word and the implicit cell share the
      // same source boundary. Keyboard traversal must still distinguish them.
      const short = 'A | B | C\n--- | --- | ---\nX | Y';
      await select(0, history.at(-1).length);
      await keys.insertText(short);
      await select(short.length);
      await active(1, 1);
      await keys.press('Tab');
      await active(1, 2);
      await keys.press('Shift+Tab');
      await active(1, 1);
      await keys.press('Tab');
      await keys.type('Z');
      assert.deepEqual(parseTable(await value()).rows[1], ['X', 'Y', 'Z']);
      await press(undo);
      assert.equal(await value(), short);
      await active(1, 2);
      await keys.type('Q');
      assert.deepEqual(parseTable(await value()).rows[1], ['X', 'Y', 'Q']);
      await press(undo);
      await select(0, 5);
      await keys.press('Backspace');
      assert.equal(await value(), short);
      await press(undo);
      assert.equal(await value(), history.at(-1));
      // A single escaped pipe can be the only marker keeping a short
      // row and everything below it inside the table.
      const sparse = 'Name | Count\n--- | ---\nA\\|B\nKeep | 2';
      await select(0, history.at(-1).length);
      await keys.insertText(sparse);
      const at = sparse.indexOf('A\\|B');
      for (const replace of [true, false]) {
        if (replace) {
          await select(at, at + 4);
          await keys.insertText('New');
        } else {
          await select(at + 3);
          await keys.press('Backspace');
        }
        const expected = replace ? 'New' : 'AB';
        assert.equal(await grid.locator('tr').count(), 3);
        assert.deepEqual(parseTable(await value()).rows.slice(1), [[expected], ['Keep', '2']]);
        await active(1, 0);
        assert.equal(await field.evaluate(el => el.selectionStart),
          (await value()).indexOf(expected) + (replace ? 3 : 1));
        await field.evaluate(el => el.scrollIntoView({block: 'center', inline: 'nearest'}));
        await page.screenshot({ path: join(output, key + (replace ? '-replace.png' : '-delete.png')), animations: 'disabled' });
        await press(undo);
        assert.equal(await value(), sparse);
      }
      await press(undo);
      assert.equal(await value(), history.at(-1));
      // Removing the first bar exposes a trimmed space. The caret must
      // still land in the cell so that the next key can edit its text.
      const leading = sparse.replace('A\\|B', '\\| B');
      await select(0, history.at(-1).length);
      await keys.insertText(leading);
      await select(at + 2);
      await keys.press('Backspace');
      assert.equal(await field.evaluate(el => el.selectionStart), (await value()).indexOf('B'));
      await active(1, 0);
      await keys.type('X');
      assert.deepEqual(parseTable(await value()).rows.slice(1), [['XB'], ['Keep', '2']]);
      await press(undo);
      await press(undo);
      assert.equal(await value(), leading);
      await press(undo);
      assert.equal(await value(), history.at(-1));
      // An empty body ends in a separator that has no drawn row.
      for (const heading of ['| Name | Miles |', '| | |']) {
        await select(0, history.at(-1).length);
        const blank = heading + '\n| --- | --- |';
        await keys.insertText(blank);
        await select(blank.length);
        assert.ok(await port.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await checkEdges(false, false);
        await keys.type('!');
        assert.deepEqual(parseTable(await value()).rows,
          heading.includes('Name') ? [['Name', 'Miles!']] : [['!', '']]);
        await press(undo);
        assert.equal(await value(), blank);
        await press(undo);
        assert.equal(await value(), history.at(-1));
      }
      const italic = '| Name | Count |\n| --- | --- |\n| _A `p\\|q` B_ | 2 |';
      await select(0, history.at(-1).length);
      await keys.insertText(italic);
      await press(cell(0, 1));
      await keys.press('Tab');
      await active(1, 0);
      await keys.type('x');
      const changed = italic.replace('_A', '*A').replace('B_', 'B*x');
      assert.equal(await value(), changed);
      assert.equal(await cell(1, 0).locator('code').textContent(), 'p|q');
      await press(undo);
      assert.equal(await value(), italic);
      await active(1, 0);

      // A bar in the new input needs a source escape. The copied code already
      // has one, and the caret must land after the newly inserted source.
      await keys.insertText('x|y');
      const saved = changed.replace('B*x', 'B*x\\|y');
      assert.equal(await value(), saved);
      assert.equal(await field.evaluate(el => el.selectionStart), saved.indexOf('x\\|y') + 4);
      assert.equal(await cell(1, 0).locator('code').textContent(), 'p|q');
      await press(undo);
      assert.equal(await value(), italic);
      await press(redo);
      assert.equal(await value(), saved);
      await keys.press('Meta+Enter');
      await field.waitFor({ state: 'detached' });
      assert.equal((await source(agent)).body, saved);
      assert.equal(await words.locator('code').textContent(), 'p|q');
      assert.deepEqual(problems, []);
      console.log(key, 'passed', history.length - 1, 'undo/redo steps and save');
    } catch (error) {
      await page.screenshot({ path: join(output, key + '-failure.png') });
      console.error(key, problems, acts);
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
