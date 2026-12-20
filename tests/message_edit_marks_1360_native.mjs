// Run with AIM_PLAYWRIGHT_CORE, AIM_CHROME and AIM_EDIT_ENGINE=chromium|webkit.
// A real card and real Core session, including the view seen by the agent.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, filter = '.'] = process.argv.slice(2);
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_EDIT_ENGINE === 'webkit' ? webkit : chromium;
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const original = 'Pack lunch for Friday.\n\n- Bring a map\n- Read the schedule';
const before = process.argv.includes('--before');
let browser;
try {
  const { agent, origin } = await control({ method: 'ready' });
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
    page.setDefaultNavigationTimeout(30000);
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
      const caret = () => field.evaluate(el => [el.selectionStart, el.selectionEnd]);
      const button = name => card.getByRole('button', { name, exact: true });
      const press = target => phone ? target.tap() : target.click();
      const undo = button('Undo'), redo = button('Redo'), done = button('Done');
      await words.click({button: 'right'});
      await press(page.getByRole('menuitem', {name: 'Edit', exact: true}));
      await field.waitFor();
      const shot = async stage => {
        await page.screenshot({path: join(output, key + '-' + stage + '.png'), caret: 'initial'});
      };
      const select = (start, end = start) => field.evaluate((el, [start, end]) => {
        el.focus();
        el.setSelectionRange(start, end);
      }, [start, end]);
      const check = async (body, start, end = start) => {
        assert.equal(await value(), body);
        assert.deepEqual(await caret(), [start, end]);
      };
      const command = key => page.keyboard.press('Meta+' + key);
      const bold = button('Bold'), italic = button('Italic'), code = button('Inline code');
      const link = card.locator('.message-edit-tools [data-act=link]');
      const active = async (tool, on) => assert.equal(await tool.getAttribute('aria-pressed'), String(on));
      await select(5, 10);
      if (before) {
        assert.equal(await bold.count(), 0);
        await shot('before');
        console.log(key, 'control has no inline formatting');
        continue;
      }
      const tools = [bold, italic, link, code, undo, redo];
      const bounds = await Promise.all(tools.map(button => button.boundingBox()));
      assert.ok(bounds.every(box => box && box.x >= 0 && box.x + box.width <= width &&
        Math.abs(box.y - bounds[0].y) < 1 && (!phone || (box.width >= 44 && box.height >= 44))), JSON.stringify(bounds));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await select(5);
      for (const tool of [bold, italic, link, code]) {
        assert.ok(await tool.isDisabled());
        assert.equal(await tool.getAttribute('title'), 'Select words first');
        await active(tool, false);
      }
      for (const key of ['b', 'i', 'e', 'k']) await command(key);
      assert.ok(await undo.isDisabled());
      await check(original, 5);
      // Start from a real keyboard selection, then replace the highlighted
      // word by typing several characters. The whole replacement stays bold.
      for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
      await check(original, 5, 10);
      await command('b');
      await check(original.replace('lunch', '**lunch**'), 7, 12);
      assert.equal(await page.evaluate(() => getSelection().toString()), 'lunch');
      await page.keyboard.type('dinner');
      await check(original.replace('lunch', '**dinner**'), 13);
      await command('z');
      await check(original.replace('lunch', '**lunch**'), 7, 12);
      await command('z');
      await check(original, 5, 10);
      // Typing inside an existing mark survives word boundaries. Undo of
      // the second word must leave valid emphasis, including its space.
      for (const phrase of ['hot lunch', "don't"]) {
        await command('b');
        await page.keyboard.type(phrase);
        await check(original.replace('lunch', '**' + phrase + '**'), 7 + phrase.length);
        if (phrase === 'hot lunch') {
          await command('z');
          await check(original.replace('lunch', '**hot** '), 13);
        }
        for (let n = 0; n < 6 && !await undo.isDisabled(); n++) await command('z');
        assert.ok(await undo.isDisabled());
        await check(original, 5, 10);
      }
      await select(5, 14);
      await press(bold);
      await command('i');
      const both = original.replace('lunch for', '**_lunch for_**');
      await check(both, 8, 17);
      await select(8, 13);
      await active(bold, true);
      await active(italic, true);
      await press(bold);
      await check(original.replace('lunch for', '_lunch_ **_for_**'), 6, 11);
      await active(bold, false);
      await active(italic, true);
      await press(undo);
      await check(both, 8, 13);
      await command('z');
      await command('z');
      await check(original, 5, 14);
      // A fresh caret after either nesting order types outside both marks,
      // even when the new word would invalidate an underscore delimiter.
      for (const keys of [['b', 'i'], ['i', 'b']]) {
        await select(5, 10);
        for (const key of keys) await command(key);
        const marked = await value();
        await select(13);
        await page.keyboard.type('box');
        const checkEdge = async () => {
          await check(original.replace('lunch', '***lunch***box'), 19);
          for (const tag of ['strong', 'em']) assert.equal(await field.locator(tag).innerText(), 'lunch');
          assert.ok((await field.innerText()).includes('Pack lunchbox for Friday.'));
        };
        await checkEdge();
        await command('z');
        await check(marked, 13);
        await press(redo);
        await checkEdge();
        for (let n = 0; n < 3; n++) await command('z');
        await check(original, 5, 10);
      }
      for (const [key, tag, delimiter] of [['i', 'em', '_'], ['b', 'strong', '__']]) {
        await select(5, 10);
        const authored = delimiter + 'foobar' + delimiter;
        await page.keyboard.insertText(authored);
        const start = 8 + delimiter.length;
        await select(start, start + 3);
        await command(key);
        const stars = '*'.repeat(delimiter.length), plain = 8 + 2 * stars.length;
        const checkSplit = async () => {
          await check(original.replace('lunch', stars + 'foo' + stars + 'bar'), plain, plain + 3);
          assert.equal(await field.locator(tag).innerText(), 'foo');
          assert.equal(await page.evaluate(() => getSelection().toString()), 'bar');
        };
        await checkSplit();
        await command('z');
        await check(original.replace('lunch', authored), start, start + 3);
        await press(redo);
        await checkSplit();
        await command('z');
        await command('z');
        await check(original, 5, 10);
      }
      for (const [tool, key, delimiter, tag] of [[bold, 'b', '**', 'strong'], [italic, 'i', '*', 'em'], [code, 'e', '`', 'code']]) {
        await select(5, 10);
        const marked = original.replace('lunch', delimiter + 'lunch' + delimiter);
        const left = 5 + delimiter.length, right = left + 5;
        await press(tool);
        await check(marked, left, right);
        assert.equal(await field.locator(tag).innerText(), 'lunch');
        await active(tool, true);
        if (tool === bold) await shot('bold');
        await press(undo);
        await check(original, 5, 10);
        await active(tool, false);
        if (tool === bold) await shot('undone');
        assert.ok(await undo.isDisabled());
        await press(redo);
        await check(marked, left, right);
        await command(key);
        await check(original, 5, 10);
        await command('z');
        await check(marked, left, right);
        await select(left + 2);
        await active(tool, true);
        await press(tool);
        await check(original, 7);
        await command('z');
        await check(marked, left + 2);
        await select(right);
        await page.keyboard.press('Backspace');
        await check(marked.replace('lunch', 'lunc'), right - 1);
        await page.keyboard.type('h');
        await check(marked, right);
        await command('z');
        await command('z');
        await check(marked, right);
        await select(left + 2);
        // Move a real browser caret to the final character of a text node.
        await field.locator(tag).evaluate(el => {
          getSelection().collapse(el.firstChild, el.firstChild.length);
        });
        await tool.and(page.locator(':disabled')).waitFor();
        await active(tool, false);
        await page.keyboard.insertText('box');
        await check(marked.replace(' for', 'box for'), right + delimiter.length + 3);
        assert.equal(await field.locator(tag).innerText(), 'lunch');
        if (tool === bold) await shot('plain-edge');
        await command('z');
        assert.equal(await value(), marked);
        await command('z');
        await check(original, 5, 10);
        await command(key);
        await check(marked, left, right);
        await press(tool);
        await check(original, 5, 10);
        await command('z');
        await command('z');
        assert.ok(await undo.isDisabled());
      }
      const address = card.getByRole('textbox', {name: 'Link address'});
      const status = card.locator('.message-edit-status');
      const warning = card.getByText('Enter a valid link address.');
      const highlight = () => field.evaluate(() => {
        const label = CSS.highlights.get('edit-link-label');
        return label ? [...label][0].toString() : null;
      });
      const position = () => field.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el.querySelector('.md-block'));
        const {x, y, width, height} = range.getBoundingClientRect();
        return {x, y, width, height};
      });
      const wordsBefore = await position(), toolsBefore = await card.locator('.message-edit-tools').boundingBox();
      async function linkRow(stage) {
        assert.deepEqual(await position(), wordsBefore);
        assert.equal(await highlight(), 'lunch');
        assert.ok(await link.isHidden());
        assert.equal(await link.getAttribute('aria-expanded'), 'true');
        assert.ok(await address.evaluate(el => el === document.activeElement));
        const row = await card.locator('.message-edit-link').boundingBox();
        assert.equal(row.y, toolsBefore.y);
        assert.equal(row.height, toolsBefore.height);
        const boxes = await Promise.all([address, button('Apply'), button('Cancel link')].map(el => el.boundingBox()));
        assert.ok(boxes.every((box, i) => box && box.x >= row.x && box.x + box.width <= row.x + row.width &&
          box.y >= row.y && box.y + box.height <= row.y + row.height &&
          (!i || box.x >= boxes[i-1].x + boxes[i-1].width) &&
          (!phone || (box.height >= 44 && box.width >= 44))), JSON.stringify(boxes));
        console.log(key, stage, JSON.stringify({wordsBefore, row, boxes}));
        await shot(stage);
      }
      const byline = card.locator(':scope > .message-author .author-name').first();
      const padding = async () => {
        const { height } = await card.boundingBox();
        const position = { x: 6, y: height / 2 };
        if (phone) await card.tap({ position });
        else await card.click({ position });
      };
      for (const [name, dismiss] of [
        ['shortcut', () => command('k')], ['cancel', () => press(button('Cancel link'))],
        ['status', () => press(status)], ['escape', () => address.press('Escape')],
        ['byline', () => press(byline)], ['padding', padding],
      ]) {
        await press(link);
        await address.fill('https://example.org/partial');
        await dismiss();
        await address.waitFor({state: 'hidden'});
        assert.equal(await link.getAttribute('aria-expanded'), 'false');
        assert.equal(await highlight(), null);
        assert.ok(await link.isVisible() && await undo.isDisabled());
        console.log(key, 'dismiss-' + name, await caret());
        await check(original, 5, 10);
        assert.deepEqual(await position(), wordsBefore);
        await field.and(page.locator(':focus')).waitFor();
        assert.equal(await page.evaluate(() => getSelection().toString()), 'lunch');
        await shot('dismiss-' + name);
      }
      // A plain surface press with a collapsed caret keeps its usual action.
      await select(5);
      await field.evaluate(el => el.blur());
      await press(byline);
      await check(original, original.length);
      await select(5, 10);
      await shot('form-before');
      await command('k');
      await linkRow('form-open');
      await address.fill('invalid');
      await address.press('Enter');
      await warning.waitFor();
      assert.ok(await status.isHidden());
      await linkRow('form-error');
      await check(original, 5, 10);
      await address.press('x');
      assert.ok(await warning.isHidden() && await status.isVisible());
      await address.fill('https://example.org/schedule');
      await press(button('Apply'));
      const unit = '[lunch](https://example.org/schedule)', linked = original.replace('lunch', unit);
      const end = 5 + unit.length;
      await check(linked, 5, end);
      await active(link, true);
      await press(undo);
      await check(original, 5, 10);
      assert.ok(await undo.isDisabled());
      await press(redo);
      await check(linked, 5, end);
      await select(6);
      await check(linked, 5);
      await page.keyboard.press('ArrowRight');
      await check(linked, end);
      await page.keyboard.press('ArrowLeft');
      await check(linked, 5);
      const label = field.locator('a');
      const selectionColor = () => label.evaluate(el => getComputedStyle(el.parentElement, '::selection').backgroundColor);
      const normal = await selectionColor();
      await press(label);
      await check(linked, 5, end);
      assert.ok(await label.evaluate(el => !el.hasAttribute('href') && !el.contains(getSelection().focusNode)));
      await active(link, true);
      assert.equal(await page.evaluate(() => getSelection().toString()), 'lunch');
      assert.ok(await label.evaluate(el => el.classList.contains('edit-link-selected')));
      // The noneditable label paints its own highlight. WebKit's native
      // highlight would also shade the preceding word in this paragraph.
      assert.equal(await selectionColor(), 'rgba(0, 0, 0, 0)');
      assert.notEqual(await label.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
      await shot('link');
      await select(0, 4);
      assert.equal(await page.evaluate(() => getSelection().toString()), 'Pack');
      assert.notEqual(normal, 'rgba(0, 0, 0, 0)');
      assert.equal(await selectionColor(), normal);
      await press(label);
      await page.keyboard.insertText('breakfast');
      await check(original.replace('lunch', 'breakfast'), 14);
      await command('z');
      await check(linked, 5, end);
      await command('k');
      await check(original, 5, 10);
      await command('z');
      await check(linked, 5, end);
      await press(link);
      await check(original, 5, 10);
      await command('z');
      await check(linked, 5, end);
      await command('k');
      await check(original, 5, 10);
      await command('k');
      await address.fill('https://example.org/schedule');
      await address.press('Enter');
      await check(linked, 5, end);
      await press(done);
      await field.waitFor({state: 'detached'});
      assert.equal((await source(agent)).body, linked);
      assert.deepEqual(problems, []);
      console.log(key, 'toolbar, shortcuts, selection, nested marks, replacement typing, history, edges, link dismissal, link unit and saved source passed');
    } catch (error) {
      await page.screenshot({path: join(output, key + '-failure.png')});
      console.error(key, problems, acts);
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, {code: 0, signal: null}, errors());
}
