import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const long = Array.from({ length: 15 }, (_, index) => `Line ${index + 1} of the reply.`).join('\n');

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const post = async fields => {
    const receipt = await control({ method: 'agent_message', ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  for (const width of [390, 1280]) for (const look of ['bookends', 'paper']) {
    const name = `${width}-${look}`;
    if (!new RegExp(select).test(name)) continue;
    const topic = `reply-growth-${name}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Reply growth check' }] });
    const root = await post({
      sender: 'person', topic_id: topic, operation_id: topic + '-root', whole_topic: true, body: 'Workshop notes',
    });
    const parent = await post({
      sender: agent, join: true, topic_id: topic, operation_id: topic + '-source',
      reply_to: root, reply_without_quote: 'A full reply to the workshop notes.', body: 'Please review the schedule.',
      addressees: [actor],
    });
    const reloadRoot = width === 390 ? await post({
      sender: 'person', topic_id: topic, operation_id: topic + '-reload-root', whole_topic: true, body: 'Draft recovery notes',
    }) : null;
    const reloadSource = reloadRoot ? await post({
      sender: agent, topic_id: topic, operation_id: topic + '-reload-source',
      reply_to: reloadRoot, reply_without_quote: 'A reply to the draft recovery notes.', body: 'Keep a reply to this message through reload.',
      addressees: [actor],
    }) : null;
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce',
      hasTouch: width === 390, isMobile: width === 390, colorScheme: look === 'paper' ? 'light' : 'dark' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const faults = [];
      const navigationCancellations = [];
      let navigating = false;
      const newPage = async () => {
        const tab = await context.newPage();
        tab.setDefaultTimeout(9000);
        tab.on('pageerror', error => {
          const first = error.stack?.split('\n')[0];
          if (engine === 'webkit' && navigating && ['view', 'bootstrap'].some(read =>
            first === `Fetch API cannot load ${origin}/api/${read} due to access control checks.`)) {
            navigationCancellations.push(first);
          } else faults.push(error.message);
        });
        return tab;
      };
      const topicPage = await newPage();
      let page = topicPage;
      async function checkGeometry(composer, field) {
        const geometry = await field.evaluate(node => {
          const root = node.closest('.composer'), style = getComputedStyle(root), bounds = root.getBoundingClientRect();
          const plus = root.querySelector(':scope > .plus-button').getBoundingClientRect();
          const field = node.getBoundingClientRect();
          const send = root.querySelector(':scope > .compose-head .compose-send')?.getBoundingClientRect();
          return {
            widthLeft: field.left - plus.right,
            widthRight: bounds.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) - field.right,
            fieldWidth: field.width,
            wrapperWidth: node.closest('.field-box').getBoundingClientRect().width,
            columns: style.gridTemplateColumns,
            areas: style.gridTemplateAreas,
            children: [...root.children].filter(child => child.getClientRects().length).map(child => {
              const css = getComputedStyle(child);
              return [child.className, css.gridColumnStart, css.gridColumnEnd];
            }),
            sendAbove: send && send.bottom <= field.top + 1,
            attachmentAligned: root.closest('#reader[data-layout=wide]')
              ? Math.abs(plus.top - field.top) <= 4
              : Math.abs(plus.bottom - field.bottom) <= 4,
            horizontalOverflow: node.scrollWidth > node.clientWidth + 1,
          };
        });
        assert.ok(geometry.widthLeft >= -0.5 && geometry.widthLeft <= 8.5, JSON.stringify(geometry));
        assert.ok(Math.abs(geometry.widthRight) <= 1, JSON.stringify(geometry));
        assert.equal(geometry.sendAbove, true, JSON.stringify(geometry));
        assert.equal(geometry.attachmentAligned, true, JSON.stringify(geometry));
        assert.equal(geometry.horizontalOverflow, false, JSON.stringify(geometry));
        assert.equal(await composer.locator('.compose-head .taller-field').count(), 1);
        return geometry;
      }

      async function grow(composer, field, surface) {
        const toggle = composer.locator('.taller-field');
        await field.fill('One line.');
        await field.fill(long);
        assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'fifteen lines expand without a press');
        const taller = (await field.boundingBox()).height;
        await checkGeometry(composer, field);
        await field.fill(Array(4).fill(long).join('\n'));
        const capped = await field.evaluate(node => ({ height: node.clientHeight, scroll: node.scrollHeight }));
        assert.ok(capped.scroll > capped.height, 'long writing scrolls inside the field');
        await field.fill(Array(5).fill(long).join('\n'));
        assert.equal(await field.evaluate(node => node.clientHeight), capped.height, 'expanded height has a cap');
        await field.fill(long);
        await page.screenshot({ path: join(output, name + '-' + surface + '.png') });
        await toggle.press('Enter');
        assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
        const compact = (await field.boundingBox()).height;
        assert.ok(taller > compact + 10, JSON.stringify({ taller, compact }));
        await field.press('End');
        await page.keyboard.type(' Updated.');
        assert.equal((await field.boundingBox()).height, compact, 'manual compact height holds during editing');
        await field.fill('');
        await field.fill(long);
        assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'clearing resets automatic growth');
        assert.ok((await field.boundingBox()).height > compact + 10);
      }

      async function checkReaderHeader(composer) {
        const row = await composer.locator('.compose-head').evaluate(head => {
          const controls = ['.who-chip', '.save-status', '.taller-field', '.compose-send'].map(selector => {
            const { left, right, top, height } = head.querySelector(selector).getBoundingClientRect();
            return { left, right, middle: top + height / 2 };
          });
          return { controls, right: head.getBoundingClientRect().right };
        });
        const [who, save, toggle, ask] = row.controls;
        const aligned = row.controls.every(control => Math.abs(control.middle - ask.middle) <= 1);
        assert.ok(aligned && who.right <= save.left && save.right <= toggle.left && toggle.right <= ask.left &&
          Math.abs(row.right - ask.right) <= 1, 'the Reader keeps the chooser, save dot, height toggle, and Ask on one row ' + JSON.stringify(row));
      }

      const feedURL = origin + '/?topic=' + topic + '&message=' + root + '&land=dossier';
      await page.goto(reloadRoot ? origin + '/?topic=' + topic + '&message=' + reloadRoot + '&land=dossier' : feedURL);
      await page.locator('body[data-ready=true]').waitFor();
      if (reloadSource) {
        const from = page.locator(`#messages .message-card[data-id="${reloadSource}"]`);
        await from.locator(':scope > .message-preview').tap();
        const composer = page.locator(`[id="reply-${reloadSource}-composer"]`);
        const field = composer.locator(`[id="reply-${reloadSource}-writing-body"]`);
        const savedWords = long + '\nThese words are kept through reload.';
        const saved = page.waitForResponse(response => {
          const data = response.request().postData();
          return response.url().endsWith('/api/command') && response.ok() &&
            data?.includes('"draft.save"') && data.includes('These words are kept through reload.');
        });
        await field.fill(savedWords);
        await composer.locator('.taller-field').tap();
        assert.equal((await (await saved).json()).status, 'committed', 'the draft is saved before reload');
        // Reload into the full Reader of the same message, by its deep link.
        const readerURL = origin + '/?topic=' + topic + '&message=' + reloadSource;
        await page.evaluate(url => history.replaceState(history.state, '', url), readerURL);
        const readerComposer = page.locator('#reader[open] #reader-composer');
        const readerField = readerComposer.locator('#writing-body'), readerToggle = readerComposer.locator('#taller-field');
        navigating = true;
        try {
          await page.reload();
          await page.waitForFunction(words => document.querySelector('#reader[open] #writing-body')?.value === words, savedWords);
        } finally { navigating = false; }
        await readerField.tap();
        assert.equal(await readerComposer.getAttribute('data-compose'), 'writing');
        assert.equal(await readerToggle.getAttribute('aria-pressed'), 'false', 'the restored draft keeps its manual shrink');
        await readerField.fill('');
        await readerField.fill(long);
        assert.equal(await readerToggle.getAttribute('aria-pressed'), 'true', 'clearing the restored draft resets automatic growth');
        await readerField.fill('');
        navigating = true;
        try {
          await page.goto(feedURL);
          await page.locator('body[data-ready=true]').waitFor();
        } finally { navigating = false; }
      }
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator(`#messages .message-card[data-id="${parent}"]`);
      const cardWords = card.locator(':scope > .message-preview');
      await cardWords.click();
      const cardComposer = page.locator(`[id="reply-${parent}-composer"]`);
      const cardField = cardComposer.locator(`[id="reply-${parent}-writing-body"]`);
      await grow(cardComposer, cardField, 'card');
      if (width === 390) {
        const cardToggle = cardComposer.locator('.taller-field');
        const reader = page.locator('#reader[open][data-layout=stacked]');
        const readerField = reader.locator('#writing-body');
        const readerToggle = reader.locator('#taller-field');
        const expandedCard = (await cardField.boundingBox()).height;

        await cardToggle.tap();
        assert.equal(await cardToggle.getAttribute('aria-pressed'), 'false');
        const compactCard = (await cardField.boundingBox()).height;
        await cardWords.tap();
        await reader.waitFor();
        assert.equal(await readerField.inputValue(), long, 'the same draft opens in the Reader');
        await readerField.tap();
        assert.equal(await readerToggle.getAttribute('aria-pressed'), 'false', 'the Reader keeps the card’s manual shrink');
        const compactReader = (await readerField.boundingBox()).height;
        await readerToggle.tap();
        assert.ok((await readerField.boundingBox()).height > compactReader + 10, 'the Reader can expand to its own cap');
        await readerToggle.tap();
        await reader.locator('#reader-close').tap();
        await cardField.waitFor();
        assert.equal(await cardToggle.getAttribute('aria-pressed'), 'false', 'returning to the card keeps compact mode');
        assert.equal((await cardField.boundingBox()).height, compactCard);

        await cardWords.tap();
        await reader.waitFor();
        await readerField.fill('');
        await readerField.fill(long);
        assert.equal(await readerToggle.getAttribute('aria-pressed'), 'true', 'clearing in the Reader resets automatic growth');
        await reader.locator('#reader-close').tap();
        await cardField.waitFor();
        assert.equal((await cardField.boundingBox()).height, expandedCard, 'the card grows again after the Reader clears the draft');
        await page.screenshot({ path: join(output, name + '-returned-card.png') });

      }
      await cardField.fill('');
      await cardComposer.getByRole('button', { name: 'Close reply, keeping the writing' }).press('Enter');

      if (width === 1280) {
        await card.hover();
        await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
        const window = page.locator(`.message-window[data-window-message="${parent}"]`);
        await window.getByRole('button', { name: 'Reply', exact: true }).click();
        await grow(cardComposer, cardField, 'window');
        await cardField.fill('');
        await window.getByRole('button', { name: 'Close (Esc)', exact: true }).press('Enter');
      }

      page = await newPage();
      await page.goto(origin + '/?topic=' + topic + '&message=' + parent);
      const reader = page.locator('#reader[open]');
      const readerComposer = reader.locator('#reader-composer'), readerField = reader.locator('#writing-body');
      await readerField.waitFor();
      if (width === 390) {
        assert.equal(await readerComposer.locator('#who-chip').isVisible(), false, 'the reading line stays quiet');
        assert.equal(await readerComposer.locator('#send-reply').isVisible(), false, 'Send shows once writing starts');
      }
      if (width === 390) {
        await grow(readerComposer, readerField, 'reader');
        await checkReaderHeader(readerComposer);
      } else {
        await readerField.fill(long);
        await checkGeometry(readerComposer, readerField);
      }
      await readerField.fill('');
      await page.keyboard.press('Escape');
      await reader.waitFor({ state: 'hidden' });
      page = topicPage;

      await page.locator('#new-message').click();
      const pencil = page.locator('#new-message-sheet[open] #inline-composer'), pencilField = pencil.locator('#inline-writing-body');
      await grow(pencil, pencilField, 'pencil');
      await pencil.locator('#inline-who-chip').click();
      const whoPanel = pencil.locator('#inline-who-panel');
      assert.ok((await whoPanel.boundingBox()).width >= (await pencilField.boundingBox()).width,
        'the recipient panel spans the pencil sheet');
      await whoPanel.locator('#inline-who-done').click();
      if (engine === 'webkit' && width === 390) {
        await pencilField.fill('7ab3f64d4a51502b6f127ec3e7da9e32c795c563'.repeat(3));
        await checkGeometry(pencil, pencilField);
        await page.screenshot({ path: join(output, name + '-long-sha.png') });
      }

      // Supply image bytes to the platform's paste event. The real composer
      // publishes the upload and draws its strip and send controls.
      await pencilField.evaluate(async node => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 40;
        const brush = canvas.getContext('2d');
        brush.fillStyle = '#105e5d'; brush.fillRect(0, 0, 40, 40);
        const picture = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        const transfer = new DataTransfer();
        transfer.items.add(new File([picture], 'pasted.png', { type: 'image/png' }));
        node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
      });
      const strip = pencil.locator('#inline-attachments');
      await strip.getByRole('button', { name: 'Remove pasted.png' }).waitFor();
      await strip.getByText('pasted.png · Ready').waitFor();
      assert.ok((await strip.boundingBox()).y < (await pencilField.boundingBox()).y);
      await checkGeometry(pencil, pencilField);
      await page.screenshot({ path: join(output, name + '-attachment.png') });
      await pencilField.fill(long);
      const toggle = pencil.locator('.taller-field');
      await toggle.press('Enter');
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
      await pencilField.press('Meta+Enter');
      await pencil.waitFor({ state: 'hidden' });
      await page.locator('#messages .message-preview').filter({ hasText: 'Line 1 of the reply.' }).first().waitFor();
      await page.locator('#new-message').click();
      await pencilField.fill(long);
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'sending resets automatic growth');
      assert.deepEqual(faults, []);
      if (navigationCancellations.length) console.log(engine, name, 'WebKit reads cancelled during navigation', navigationCancellations.length);
      console.log(engine, name, 'passed');
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const { code, signal } = await exit;
  if (code || signal) console.error(`Fixture exited ${code ?? signal}: ${errors()}`);
}
