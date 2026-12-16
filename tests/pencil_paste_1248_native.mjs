import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as suspend } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'coordinator', operation_id: 'pencil-paste-coordinator', coordinator: agent });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const kind of ['message', 'conversation']) for (const height of [800, 480]) {
    const topic = `pencil-paste-${kind}-${height}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Pencil paste' }] });
    const reducedMotion = kind === 'conversation' && height === 480 ? 'no-preference' : 'reduce';
    const context = await browser.newContext({ viewport: { width: 1280, height }, reducedMotion });
    try {
      const page = await context.newPage();
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      await page.goto(`${origin}/?topic=${topic}`);
      await page.locator('body[data-ready=true]').waitFor();
      const field = page.locator('#inline-writing-body');
      const source = page.locator('#paste-source-1248');
      await page.evaluate(() => {
        const source = document.createElement('textarea');
        source.id = 'paste-source-1248';
        document.body.append(source);
        window.pencilPasteEvents = [];
        document.querySelector('#inline-writing-body').addEventListener('paste', event => {
          window.pencilPasteEvents.push(event.isTrusted);
        });
      });
      const short = 'One\nTwo\nThree\nFour\nFive\nSix';
      const long = Array.from({ length: 32 }, (_, i) => `Paragraph ${i + 1} of the draft.\nThe next line stays intact.`).join('\n\n');
      const shortConversation = kind === 'conversation' && height === 480;
      let delayedLongSave = false;
      if (shortConversation) {
        await page.route('**/api/command', async route => {
          const command = route.request().postDataJSON();
          if (['draft.start', 'draft.save'].includes(command.kind) && command.args?.body === long) {
            delayedLongSave = true;
            await suspend(1500);
          }
          await route.continue();
        });
      }
      const read = (settle = false) => page.evaluate(async settle => {
        const painted = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        await painted();
        if (settle) {
          const sheet = document.querySelector('#new-message-sheet');
          await Promise.allSettled(sheet.getAnimations().map(animation => animation.finished));
          await painted();
        }
        const field = document.querySelector('#inline-writing-body');
        const { height, offsetTop } = visualViewport;
        const controls = ['inline-send', 'new-message-close'].every(id => {
          const box = document.getElementById(id).getBoundingClientRect();
          return box.height > 0 && box.top >= offsetTop && box.bottom <= height + offsetTop &&
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button')?.id === id;
        });
        const composer = document.querySelector('#inline-composer');
        return { height: field.getBoundingClientRect().height, viewport: height, controls,
          scrollHeight: field.scrollHeight, clientHeight: field.clientHeight, scrollTop: field.scrollTop,
          paddingBottom: parseFloat(getComputedStyle(field).paddingBottom),
          outerScroll: composer.scrollHeight - composer.clientHeight,
          value: field.value, start: field.selectionStart, end: field.selectionEnd,
          focused: document.activeElement === field, paste: [...window.pencilPasteEvents] };
      }, settle);
      const copy = async words => {
        await source.fill(words);
        await source.press('Meta+a');
        await source.press('Meta+c');
        await source.blur();
      };
      const open = async () => {
        if (kind === 'message') {
          const outcome = page.locator('#rail .ol-outcome[data-workspace-id="w1"]');
          const topicLink = outcome.locator(`a[data-topic-id="${topic}"]:visible`).first();
          if (!await topicLink.isVisible()) await outcome.locator(':scope > .ol-row > .ol-name').press('ArrowRight');
          await topicLink.press('Meta+Enter');
        } else {
          await page.keyboard.press('Alt+KeyC');
        }
        await page.waitForFunction(kind => document.querySelector('#new-message-sheet').open &&
          document.querySelector('#inline-composer').dataset.kind === kind &&
          document.activeElement?.id === 'inline-writing-body', kind);
        if (kind === 'conversation') {
          await page.waitForFunction(() => !document.querySelector('#inline-conversation-status').textContent);
        }
      };

      await copy(short);
      await open();
      const empty = await read();
      await field.press('Meta+v');
      const shortDraft = await read(true);
      assert.equal(shortDraft.value, short);
      assert.deepEqual(shortDraft.paste, [true], 'the browser issued a trusted paste');
      assert.ok(shortDraft.height > empty.height, 'short paste grows beyond one line');
      assert.ok(shortDraft.scrollHeight <= shortDraft.clientHeight + 1, 'a short paste fits without scrolling');
      assert.ok(shortDraft.height < height * .65, 'a short paste leaves space above the pencil');
      assert.equal(shortDraft.start, short.length);
      assert.equal(shortDraft.end, short.length);
      assert.ok(shortDraft.controls);

      await page.locator('#new-message-close').click();
      await page.waitForFunction(() => !document.querySelector('#new-message-sheet').open);
      await copy(long);
      await open();
      await field.press('Meta+a');
      await field.press('Meta+v');
      const pasted = await read();
      const tall = await read(true);
      assert.equal(tall.value, long);
      assert.deepEqual(tall.paste, [true, true]);
      assert.equal(tall.start, long.length);
      assert.equal(tall.end, long.length);
      assert.ok(tall.focused);
      assert.ok(tall.height <= tall.viewport * .8 + 1, 'the body stays within 80% of the viewport');
      const minimum = height === 800 ? tall.viewport * .8 - 3 : tall.viewport * (kind === 'message' ? .7 : .62);
      assert.ok(tall.height >= minimum,
        `the long draft uses its available room: ${JSON.stringify({ height: tall.height, viewport: tall.viewport })}`);
      assert.ok(pasted.scrollTop >= pasted.scrollHeight - pasted.clientHeight - 2,
        `the end caret stays in view after paste: ${pasted.scrollTop} of ${pasted.scrollHeight - pasted.clientHeight}`);
      assert.ok(tall.controls, 'Send and Close stay in view and receive pointer hits');
      assert.ok(tall.outerScroll <= 1, `${kind} at ${height}px has ${tall.outerScroll}px of outer scroll`);
      assert.ok(tall.scrollHeight > tall.clientHeight);
      assert.ok(tall.scrollTop >= tall.scrollHeight - tall.clientHeight - 2,
        'the end caret stays visible after the pencil grows');
      if (shortConversation) {
        // Old WebKit restores its earlier scroll after the sheet has settled.
        await page.locator('#inline-save-state[data-save="saved"]').waitFor({ state: 'attached' });
        assert.ok(delayedLongSave, 'the full pasted draft went through the delayed save');
        await suspend(650);
        const late = await read();
        assert.ok(late.scrollTop >= late.scrollHeight - late.clientHeight - 2,
          'the entire pasted last line stays visible after the save repaint');
        await field.hover();
        await page.mouse.wheel(0, -200);
        await page.waitForFunction(() => {
          const field = document.querySelector('#inline-writing-body');
          return field.scrollTop < field.scrollHeight - field.clientHeight - 80;
        });
        await suspend(650);
        const scrolled = await read();
        assert.ok(scrolled.focused && scrolled.start === long.length);
        assert.ok(scrolled.scrollTop < scrolled.scrollHeight - scrolled.clientHeight - 80,
          'a wheel scroll can leave the pasted end while the textarea stays focused');
        await page.mouse.wheel(0, 260);
        await page.waitForFunction(() => {
          const field = document.querySelector('#inline-writing-body');
          return field.scrollTop >= field.scrollHeight - field.clientHeight - 2;
        });
        await field.press('Meta+a');
        await field.press('Meta+v');
        await read();
        await field.evaluate(el => { el.scrollTop -= el.clientHeight; });
        const paged = await read();
        assert.ok(paged.focused && paged.start === long.length);
        assert.ok(paged.scrollTop <= paged.scrollHeight - paged.clientHeight * 1.5,
          'a page-sized scroll can move back without a wheel or pointer event');
        await page.mouse.wheel(0, 480);
        await page.waitForFunction(() => {
          const field = document.querySelector('#inline-writing-body');
          return field.scrollTop >= field.scrollHeight - field.clientHeight - 2;
        });
      }
      await page.screenshot({ path: join(out, `pencil-${kind}-${height}.png`) });
      await field.press('ArrowLeft');
      await page.keyboard.insertText('x');
      const typed = await read();
      assert.equal(typed.value, long.slice(0, -1) + 'x' + long.slice(-1));
      assert.equal(typed.start, long.length);
      assert.equal(typed.end, long.length);
      assert.ok(typed.scrollTop >= typed.scrollHeight - typed.clientHeight - typed.paddingBottom - 2,
        'typing one character before the end keeps the last line visible');
      assert.ok(Math.abs(typed.height - tall.height) < 1, 'typing leaves the field at its cap');
      if (height === 480 && kind === 'message') {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForFunction(() => document.querySelector('#inline-writing-body').clientHeight >= 637);
        assert.deepEqual([await field.inputValue(), (await read()).start], [typed.value, typed.start],
          'a taller window grows the existing draft without another edit or moving the caret');
        await page.setViewportSize({ width: 1280, height });
        await page.locator('#inline-plus-button').click();
        const choose = page.waitForEvent('filechooser');
        await page.locator('#inline-choose-image').click();
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJioAAAAASUVORK5CYII=', 'base64');
        await (await choose).setFiles({ name: 'pencil.png', mimeType: 'image/png', buffer: png });
        await page.locator('#inline-attachments .image-choice').waitFor();
        const attachment = await read();
        assert.ok(attachment.controls, 'Send and Close remain reachable with an attachment');
        assert.ok(attachment.outerScroll <= 1, 'the attachment leaves the scrolling inside the text field');
        assert.ok(attachment.scrollHeight > attachment.clientHeight, 'the long draft still scrolls');
        assert.equal(attachment.value, typed.value);
        await page.screenshot({ path: join(out, 'pencil-short-window-with-attachment.png') });
      }
      await page.locator('#new-message-close').click();
      await page.waitForFunction(() => !document.querySelector('#new-message-sheet').open);
      await open();
      assert.equal(await field.inputValue(), typed.value, 'closing and reopening keeps the full draft');
      if (kind === 'conversation') {
        await page.locator('#inline-send:enabled').waitFor();
        const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
          response.request().postDataJSON()?.kind === 'message.post');
        await field.press('Meta+Enter');
        assert.equal((await (await sent).json()).status, 'committed', 'Command-Return still sends');
      }
      assert.deepEqual(faults, []);
      results.push({ kind, height, short: shortDraft.height, tall: tall.height, scrollTop: tall.scrollTop });
    } finally {
      await context.close();
    }
  }
} finally {
  await writeFile(join(out, 'native.json'), JSON.stringify({ engine, results }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
