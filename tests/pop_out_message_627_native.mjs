import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const variant = `${width}-${theme}`;
    if (!new RegExp(select).test(variant)) continue;
    const topic = 'pop-out-' + variant;
    const neighbor = 'neighbor-' + variant;
    await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Pop-out workshop' }, { id: neighbor, title: 'Other workshop' },
    ] });
    const sent = await control({ method: 'agent_message', sender: 'person', topic_id: topic, whole_topic: true,
      operation_id: topic + '-root', body: 'The workshop opens at nine. Please keep these words for the agenda.' });
    assert.equal(sent.status, 'committed');
    const id = sent.result.message_id;
    const context = await browser.newContext({
      viewport: { width, height: 900 }, colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce',
    });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), failures = [];
      page.setDefaultTimeout(8500);
      page.on('pageerror', error => { failures.push(error.message); console.error(error); });
      await page.goto(origin + '/?topic=' + topic);
      try { await page.locator('body[data-ready=true]').waitFor(); }
      catch (error) { console.error(await page.locator('#app-status').textContent()); throw error; }
      const feedCard = page.locator(`#messages .message-card[data-id="${id}"]`);
      const pop = feedCard.getByRole('button', { name: 'Pop out message', exact: true });
      const window = page.locator(`.message-window[data-window-message="${id}"]`);
      const title = window.locator('.message-window-title');
      const header = feedCard.locator(':scope > .message-author');
      await header.waitFor();
      await feedCard.evaluate(card => { globalThis.originalWindowCard = card; });
      if (width === 390) {
        await feedCard.focus();
        assert.equal(await pop.isVisible(), false);
        const box = await header.boundingBox();
        await page.mouse.move(box.x + box.width - 22, box.y + box.height / 2);
        await page.mouse.down(); await page.mouse.move(box.x + 24, box.y + 30, { steps: 6 }); await page.mouse.up();
        assert.equal(await window.count(), 0);
        await page.screenshot({ path: join(output, variant + '-feed.png') });
      } else {
        await feedCard.focus();
        await pop.focus();
        await pop.press('Enter');
        await window.waitFor();
        const card = window.locator(`.message-card[data-id="${id}"]`);
        assert.equal(await card.evaluate(card => card === globalThis.originalWindowCard), true);
        assert.equal(Math.round((await window.boundingBox()).width), 400);
        assert.equal(await feedCard.count(), 0);
        assert.equal(await title.locator('.message-window-byline').isVisible(), false);
        assert.equal(await title.locator('.message-window-cue').isVisible(), false);
        const returnChip = page.locator(`#messages [data-id="${id}"][data-window-reference] .choice-chip`);
        assert.equal((await returnChip.boundingBox()).height, 28);
        await title.press('Enter');
        const name = title.locator('.message-window-byline');
        assert.equal(await name.isVisible(), true);
        assert.equal(await title.locator('.message-window-cue').isVisible(), true);
        assert.equal(await name.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
        await title.press('Enter');
        const menu = page.locator('.message-menu-list');
        const edit = card.getByRole('group', { name: 'Edit your message' }).locator('textarea');
        const words = card.locator(':scope > .message-preview');
        const openEdit = async control => {
          await control.click();
          await edit.waitFor();
          await edit.press('Escape');
          await edit.waitFor({ state: 'detached' });
        };
        await words.hover();
        const toolbar = page.getByRole('toolbar', { name: 'This message' });
        const barBox = await toolbar.boundingBox(), cardBox = await card.boundingBox();
        assert.ok(barBox.y + barBox.height <= cardBox.y + 2, 'the toolbar sits above the floating card');
        const barX = barBox.x + barBox.width / 2, barY = barBox.y + barBox.height / 2;
        await page.mouse.move(barX, cardBox.y + 8);
        await page.mouse.move(barX, barY, { steps: Math.ceil(cardBox.y + 8 - barY) });
        assert.equal(await toolbar.isVisible(), true, 'the toolbar stays lit while the pointer crosses to it');
        await openEdit(toolbar.getByRole('button', { name: 'Edit', exact: true }));
        await window.getByRole('button', { name: 'More for this message', exact: true }).click();
        await openEdit(menu.getByRole('menuitem', { name: 'Edit', exact: true }));
        await words.click({ button: 'right' });
        await openEdit(menu.getByRole('menuitem', { name: 'Edit', exact: true }));
        await window.getByRole('button', { name: 'More for this message', exact: true }).click();
        await menu.getByRole('menuitem', { name: /^Tags…/ }).click();
        const picker = page.getByRole('dialog', { name: 'Tags', exact: true });
        const search = picker.getByRole('textbox', { name: 'Find or add a tag' });
        await search.click();
        await search.fill('Workshop');
        const tagging = page.waitForResponse(response => response.request().method() === 'POST' &&
          response.request().postDataJSON()?.kind === 'stack.tag');
        await picker.getByRole('button', { name: /Done/ }).click();
        assert.equal((await (await tagging).json()).status, 'committed');
        await picker.waitFor({ state: 'detached' });
        await page.locator('#messages .stack-head').filter({ hasText: /Workshop/ }).first().waitFor();
        await card.focus();
        const sentence = 'The workshop opens at nine.';
        const span = await words.evaluate((body, text) => {
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
            const start = leaf.textContent.indexOf(text);
            if (start < 0) continue;
            const range = document.createRange();
            range.setStart(leaf, start); range.setEnd(leaf, start + text.length);
            const box = range.getBoundingClientRect();
            return { left: box.left, right: box.right, y: box.top + box.height / 2 };
          }
          return null;
        }, sentence);
        assert.ok(span, 'the source sentence is drawn');
        await page.mouse.move(span.left, span.y); await page.mouse.down();
        await page.mouse.move(span.right, span.y, { steps: 8 }); await page.mouse.up();
        assert.equal(await page.evaluate(() => getSelection().toString()), sentence);
        await page.keyboard.press('Enter');
        const writer = window.locator(`.message-window-footer #reply-${id}-writing-body`);
        await writer.waitFor();
        assert.ok((await writer.inputValue()).includes('> ' + sentence), 'the existing in-card editor gets the selection');
        const replyWords = 'Please add the time to the agenda.';
        await writer.fill(replyWords);
        const submitted = page.waitForResponse(response => response.request().method() === 'POST' &&
          response.request().postDataJSON()?.kind === 'message.send');
        await window.locator(`#reply-${id}-send`).click();
        const receipt = await (await submitted).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        await window.locator(`[data-floating-entry][data-id="${receipt.result.message_id}"]`).getByText(replyWords, { exact: true }).waitFor();
        await title.press('Escape');
        await feedCard.waitFor();
        assert.equal(await feedCard.evaluate(card => card === globalThis.originalWindowCard), true);
        await header.scrollIntoViewIfNeeded();
        for (const side of ['left', 'right']) {
          const box = await header.boundingBox();
          const x = side === 'left' ? box.x + 14 : box.x + box.width - 36;
          const y = box.y + box.height - 3;
          await page.mouse.move(x, y);
          await page.mouse.down();
          const endX = x + (side === 'left' ? 36 : -46), endY = y + 36;
          await page.mouse.move(endX, endY, { steps: 7 });
          await page.mouse.up();
          await window.waitFor();
          const popped = await window.boundingBox();
          assert.ok(endX >= popped.x && endX <= popped.x + popped.width, 'the pointer remains over the window');
          if (side === 'left') await window.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
        }
        const resize = await window.locator('.message-window-resize').boundingBox();
        await page.mouse.move(resize.x + 10, resize.y + 10);
        await page.mouse.down();
        await page.mouse.move(resize.x + 72, resize.y + 105, { steps: 7 });
        await page.mouse.up();
        const before = await window.boundingBox();
        assert.ok(before.width > 400, 'the bottom-right handle resizes the window');
        await window.getByRole('button', { name: 'Reply', exact: true }).click();
        await window.locator(`.message-window-footer #reply-${id}-writing-body`).waitFor();
        await page.screenshot({ path: join(output, variant + '-window.png') });
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        await window.waitFor();
        assert.equal(Math.round((await window.boundingBox()).width), Math.round(before.width));
        const outline = topicId => page.locator(`#outline a[data-topic-id="${topicId}"]`);
        if (!await outline(neighbor).isVisible())
          await page.locator('#outline button.ol-disclosure[aria-controls="ol-topics-w1"]').click();
        await outline(neighbor).click();
        await page.waitForURL(url => url.searchParams.get('topic') === neighbor);
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await window.count(), 0);
        await outline(topic).click();
        await page.waitForURL(url => url.searchParams.get('topic') === topic);
        await window.waitFor();
        assert.equal(Math.round((await window.boundingBox()).width), Math.round(before.width));
        await window.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
        await feedCard.waitFor();
        const reported = await control({ method: 'agent_message', sender: agent, join: true, topic_id: topic,
          whole_topic: true, operation_id: topic + '-report', body: 'Registration is open.',
          post_args: { divergence_reason: 'The registration desk has its own report.' } });
        assert.equal(reported.status, 'committed');
        const reportId = reported.result.message_id;
        const agentCard = page.locator(`#messages .message-card[data-id="${reportId}"]`);
        const arrivals = page.locator('.new-above:visible');
        await arrivals.or(agentCard.filter({ visible: true })).first().waitFor();
        if (await arrivals.isVisible()) await arrivals.click();
        await agentCard.hover();
        await agentCard.getByRole('button', { name: 'Pop out message', exact: true }).click();
        const reportWindow = page.locator(`.message-window[data-window-message="${reportId}"]`);
        const request = page.waitForResponse(response => response.request().method() === 'POST' &&
          response.request().postDataJSON()?.kind === 'message.refresh');
        await reportWindow.locator('.message-window-update[aria-label="Ask for update"]').click();
        assert.equal((await (await request).json()).status, 'committed');
        await reportWindow.locator('.message-window-update .item-waiting[role="status"]').waitFor();
        const revision = await control({ method: 'agent_edit', sender: agent, message_id: reportId,
          operation_id: topic + '-updated', revision: 1, body: 'Registration opens at noon.' });
        assert.equal(revision.status, 'committed', JSON.stringify(revision));
        await reportWindow.locator('.message-preview').filter({ hasText: /opens at noon/ }).waitFor();
        await reportWindow.locator('.message-window-update[aria-label="Updated"]').waitFor();
      }
      assert.deepEqual(failures, []);
      console.log(variant + ' passed');
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
