// AIM_PLAYWRIGHT_CORE and AIM_CHROME point to Playwright and Chrome for Testing.
// Run with an output directory, optionally followed by a case-name pattern.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, filter = '.'] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const original = 'Meet me at the garden gate.\nBring [the map](https://example.org) and a picnic.';
await mkdir(out, { recursive: true });
try {
  const { origin } = await control({ method: 'ready' });
  for (const engine of ['chromium', 'webkit']) {
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const mode of ['card', 'reader']) {
        const key = [engine, width, look, mode].join('-');
        if (!new RegExp(filter).test(key)) continue;
        const phone = width === 390, reader = mode === 'reader';
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 940 }, hasTouch: phone,
          isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        page.setDefaultTimeout(8000);
        const problems = [];
        page.on('pageerror', error => problems.push(error.message));
        const press = (node, position) => phone ? node.tap({ position }) : node.click({ position });
        const frame = suffix => page.screenshot({ path: join(out, key + '-' + suffix + '.png'), caret: 'initial' });
        try {
          const topic = 'garden-' + key;
          await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden plans' }] });
          const receipt = await control({ method: 'agent_message', sender: 'person', topic_id: topic, join: true,
            source: 'topic', read: true, operation_id: topic, body: original,
            attachments: [{ name: 'Garden.png', png: [96, 50] }] });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          const id = receipt.result.message_id;
          await page.goto(origin + '/?topic=' + topic + (reader ? '&message=' + id : ''));
          await page.locator('body[data-ready=true]').waitFor();
          const card = page.locator(reader ? '#reader[open]' : '#messages .message-card[data-id="' + id + '"]');
          const words = card.locator(':scope > .message-preview');
          const edit = async () => {
            if (reader) {
              await card.locator('#source-body').getByText('Meet me', { exact: false }).first().waitFor();
              await press(card.locator('#reader-menu'));
            } else if (phone) return words.tap({ position: { x: 16, y: 10 } });
            else await words.click({ button: 'right' });
            await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
          };
          await edit();
          const field = card.locator('.message-edit-field');
          await field.waitFor();
          const state = () => field.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd, el.value]);
          const checkLastLine = async () => {
            if (!reader) return;
            const remaining = await field.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
            assert.ok(remaining <= 1, key + ' last line below the Reader field by ' + remaining + 'px');
          };
          const byline = card.locator(reader ? '#reader-origin' : ':scope > .message-author .author-name').first();
          const pad = reader ? card.locator('#message-edit') : card;
          const cursor = node => node.evaluate(el => getComputedStyle(el).cursor);
          if (reader) {
            for (const selector of ['#reader-cover', '#source-changes', '#source-attachments', '.source-actions']) {
              assert.notEqual(await cursor(card.locator(selector)), 'text', selector);
            }
          } else {
            assert.notEqual(await cursor(card.locator('.card-image').first()), 'text');
          }
          let value = original;
          assert.deepEqual(await state(), [true, value.length, value.length, value]);
          // The native caret must stay inside the first line. Drag on desktop
          // using the mouse, with a separate click to finish the selection.
          await press(field, { x: 43, y: 10 });
          const [focused, start, end] = await state();
          assert.ok(focused && start > 0 && start === end && start < original.indexOf('\n'), JSON.stringify(await state()));
          if (!phone) {
            const box = await field.boundingBox();
            await page.mouse.move(box.x + 10, box.y + 10);
            await page.mouse.down();
            await page.mouse.move(box.x + 104, box.y + 10, { steps: 8 });
            await page.mouse.up();
            const [, from, to] = await state();
            assert.ok(from < to && to < original.length, JSON.stringify(await state()));
            await press(field, { x: 43, y: 10 });
            await page.mouse.move(box.x + 100, box.y + 10);
            await page.mouse.down();
            await page.mouse.move(box.x - 3, box.y + 10, { steps: 8 });
            await page.mouse.up();
            const [, left, right] = await state();
            assert.ok(left < right && right < original.length, 'drag ending outside the text preserves selection');
            await press(field, { x: 43, y: 10 });
          }
          if (!reader) {
            const link = field.locator('.words-link');
            await press(link, { x: 7, y: 8 });
            assert.ok((await state())[1] < value.length, 'a rendered link keeps its own caret placement');
            assert.equal(new URL(page.url()).origin, origin);
          }
          for (const part of ['byline', 'padding']) {
            // Begin blurred with a nonterminal caret. Inject text through
            // the keyboard without refocusing the field from the test.
            await press(field, { x: 35, y: 10 });
            await field.evaluate(el => el.blur());
            assert.equal((await state())[0], false);
            const target = part === 'padding' ? pad : byline;
            const position = part === 'padding' ? await target.evaluate((el, reader) => {
              const box = el.getBoundingClientRect();
              return reader ? { x: 14, y: box.height - 12 } : { x: 6, y: box.height / 2 };
            }, reader) : reader ? { x: 30, y: 8 } : undefined;
            const hit = await target.evaluate((el, at) => {
              const box = el.getBoundingClientRect();
              const node = document.elementFromPoint(box.left + (at?.x ?? box.width / 2), box.top + (at?.y ?? box.height / 2));
              return { name: node.className, cursor: getComputedStyle(node).cursor, top: box.top, own: node === el };
            }, position);
            if (part === 'padding') assert.ok(hit.own, JSON.stringify(hit));
            await frame(part + '-before');
            await press(target, position);
            assert.deepEqual(await state(), [true, value.length, value.length, value], key + ' ' + part);
            await checkLastLine();
            assert.equal(hit.cursor, 'text', JSON.stringify(hit));
            assert.ok(Math.abs((await target.boundingBox()).y - hit.top) < 2, 'no jump on focus');
            const addition = part === 'byline' ? ' At noon.' : ' See you there.';
            await page.keyboard.insertText(addition);
            value += addition;
            assert.deepEqual(await state(), [true, value.length, value.length, value]);
            await checkLastLine();
            await frame(part + '-after');
            if (!reader) {
              await press(card.getByRole('button', { name: 'Undo', exact: true }));
              assert.equal((await state())[3], value.slice(0, -addition.length));
              await press(card.getByRole('button', { name: 'Redo', exact: true }));
              assert.equal((await state())[3], value);
            }
          }
          // The edit's thumbnail opens its own choices. Removing the staged
          // image is independent of the picture already on the message.
          await field.evaluate(el => {
            const data = new DataTransfer();
            const pixels = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
            data.items.add(new File([Uint8Array.from(pixels, c => c.charCodeAt(0))], 'Seed.png', { type: 'image/png' }));
            el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
          });
          const image = card.locator('.message-edit-attachments .image-open[aria-label*="Ready"]');
          assert.notEqual(await cursor(card.locator('.message-edit-attachments .image-choice').first()), 'text');
          assert.equal(await cursor(image), 'pointer');
          await press(image);
          assert.equal(await image.getAttribute('aria-expanded'), 'true');
          assert.equal((await state())[0], false, 'the image retains its action');
          await press(card.getByRole('button', { name: 'Remove Seed.png', exact: true }));
          await image.waitFor({ state: 'detached' });
          assert.equal((await state())[3], value);
          let release;
          const saving = new Promise(resolve => { release = resolve; });
          await page.route('**/api/command', async route => {
            if (route.request().postDataJSON()?.kind === 'message.edit') await saving;
            await route.continue();
          });
          try {
            await press(card.locator('.message-edit-actions [data-act=save]'));
            await card.locator('.message-edit-status[data-state=saving]').waitFor();
            assert.equal(await field.evaluate(el => el.readOnly), true);
            await press(byline);
            assert.equal((await state())[0], false, 'saving bars refocus');
          } finally { release(); }
          await field.waitFor({ state: 'detached' });
          if (!reader) {
            await words.getByText('See you there.', { exact: false }).first().waitFor();
            await edit();
            await field.waitFor();
            assert.equal((await state())[3], value);
            const picture = card.locator('.card-image img').first();
            assert.match(await cursor(picture), /^(pointer|zoom-in)$/);
            await press(picture);
            await page.locator(phone ? '#image-page img' : '.image-window .floating-window-body img').first().waitFor();
          }
          assert.deepEqual(problems, []);
          console.log(key, 'passed');
        } catch (error) {
          await frame('failed');
          console.error(key, problems);
          throw error;
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
