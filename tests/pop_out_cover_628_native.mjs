import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async args => {
  const receipt = await control(args);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const authorName = 'Alexandra Torres';
  await control({ method: 'actor_name', actor_id: agent, name: authorName });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const variant = `${width}-${colorScheme}`;
    if (!new RegExp(select).test(variant)) continue;
    const topic = `cover-window-${variant}`, north = topic + '-other';
    const quote = 'The workshop meets at nine.';
    await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Workshop plan' }, { id: north, title: 'Other workshop' },
    ] });
    const post = (suffix, body, args = {}) => commit({ method: 'agent_message', sender: agent, join: true,
      topic_id: topic, operation_id: topic + suffix, source: 'topic', body,
      divergence_reason: 'Isolated cover-window example.', ...args });
    const { message_id: root } = await post('-root', 'Workshop plan');
    const write = (suffix, args) => commit({ method: 'stack_act', sender: agent, kind: 'stack.cover',
      message_id: root, operation_id: topic + suffix, args });
    const initial = await write('-cover', {
      nature: 'Build', stands: quote, sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Check the agenda |\n| Next | Pick the room |' },
    });
    const ask = 'Which room should the workshop use?';
    await post('-ask', ask, { whole_topic: true, post_args: {
      reply_to: root, intent: 'ask', addressees: [actor], reply_without_quote: 'Choose a room for the workshop.',
      ask_wait: { root_id: root, cover_revision: initial.cover_revision,
        questions: [{ actor_id: actor, text: ask, options: ['Use Room A', 'Use Room B'], default: 'Use Room A', reason: null }] },
    } });
    const { message_id: other } = await post('-other', 'Leave this message alone.');
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage(), pageErrors = [], reads = [];
      page.setDefaultTimeout(10_000);
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', req => { if (req.url().endsWith('/api/view')) reads.push(req.postDataJSON()); });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const inline = section.locator(':scope > .dossier-cover');
      const popup = page.locator(`.message-window[data-window-cover="${root}"]`);
      const inside = popup.locator('.dossier-cover');
      const toggle = popup.locator('.message-window-title');
      const pop = inline.getByRole('button', { name: 'Pop out cover' });
      await inline.waitFor();
      await inline.evaluate(node => { window.originalCover = node; });
      assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
      assert.equal(await inline.locator('.cover-pop-out').count(), 1, 'the live cover has a pop-out control');
      if (width === 390) {
        assert.equal(await pop.isVisible(), false);
        const header = await inline.locator('[data-cover-window-handle]').first().boundingBox();
        await page.mouse.move(header.x + 10, header.y + 7);
        await page.mouse.down();
        await page.mouse.move(header.x + 60, header.y + 32, { steps: 5 });
        await page.mouse.up();
        assert.equal(await popup.count(), 0);
        await page.evaluate(() => getSelection()?.removeAllRanges());
        assert.deepEqual(pageErrors, []);
        await page.screenshot({ path: join(output, variant + '-feed.png') });
        console.log(variant + ' passed');
        continue;
      }
      await pop.focus();
      const startReads = reads.length;
      await pop.press('Enter');
      await popup.waitFor();
      assert.equal(await inline.count(), 0);
      assert.equal(await inside.evaluate(node => node === window.originalCover), true);
      assert.match(await popup.locator('.cover-window-newest').textContent(), /Newest: .+Which room/);
      assert.equal(Math.round((await popup.boundingBox()).width), 400);
      const sizes = await popup.evaluate(panel => {
        const controls = panel.querySelectorAll('.message-window-actions :is(.message-window-more,.message-window-close,.cover-refresh button), .cover-window-open');
        return [...controls].map(node => [getComputedStyle(node).fontSize, node.getBoundingClientRect().height]);
      });
      assert.equal(sizes.length, 4);
      assert.ok(sizes.every(([, height]) => height === 28));
      assert.deepEqual(sizes[1], sizes[2], 'Bring back and More use matching glyphs');
      assert.equal(await toggle.locator('.message-window-preview').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      assert.equal(reads.slice(startReads).filter(read => read?.args?.dossier_id === root || read?.name === 'dossier_cover').length, 0);

      const more = popup.locator('.message-window-actions > .message-window-more');
      const coverMenu = page.getByRole('menu', { name: 'This dossier' });
      const otherCard = page.locator(`#messages .message-card[data-id="${other}"]`);
      await more.click();
      await coverMenu.waitFor();
      await otherCard.locator('.message-preview').click();
      await coverMenu.waitFor({ state: 'hidden' });
      assert.equal(await otherCard.locator('.card-reply-composer').count(), 0, 'dismissing cover More leaves the message idle');
      assert.equal(await page.locator('#reader').evaluate(node => node.open), false);
      await page.screenshot({ path: join(output, variant + '-cover-more-dismissed.png') });
      await more.click();
      await coverMenu.waitFor();
      await page.keyboard.press('Escape');
      await coverMenu.waitFor({ state: 'hidden' });
      assert.ok(await more.evaluate(node => node === node.ownerDocument.activeElement));

      const answer = page.waitForResponse(response => response.request().postDataJSON()?.kind === 'message.choose');
      await inside.getByRole('button', { name: 'Use Room B' }).click();
      const answerReceipt = await (await answer).json();
      assert.equal(answerReceipt.status, 'committed', JSON.stringify(answerReceipt));
      await inside.locator('.ask-choice-chip[data-result=chosen]').filter({ hasText: 'Use Room B' }).waitFor();
      assert.equal(await inside.evaluate(node => node === window.originalCover), true);
      const currentCover = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
      await popup.locator(`.dossier-cover[data-cover-quote-revision="${currentCover.cover_revision}"]`).waitFor();
      const request = page.waitForResponse(response => response.request().postDataJSON()?.kind === 'stack.cover_refresh');
      const update = popup.locator('.message-window-actions .cover-refresh-glyph');
      const widthOf = async locator => (await locator.boundingBox()).width;
      const widthBefore = await widthOf(update);
      await update.click();
      const refreshResponse = await request;
      assert.equal(refreshResponse.request().postDataJSON().expected.cover_revision, currentCover.cover_revision);
      const refreshReceipt = await refreshResponse.json();
      assert.equal(refreshReceipt.status, 'committed', JSON.stringify(refreshReceipt));
      const pending = update.getByRole('status', { name: `Asked ${authorName} to update this cover` });
      await pending.waitFor();
      assert.equal(await widthOf(update), widthBefore);
      assert.equal(await pending.locator('span').first().evaluate(dot => getComputedStyle(dot).animationName), 'none');
      await popup.screenshot({ path: join(output, variant + '-cover-waiting.png') });
      const dive = inside.getByRole('button', { name: 'Deep dive', exact: true });
      assert.equal(await dive.getAttribute('aria-expanded'), 'false');
      await dive.click();
      await write('-refreshed', { stands: quote + ' The room is booked.' });
      await inside.getByText('The room is booked.', { exact: false }).first().waitFor();
      await popup.locator('.message-window-actions .cover-refresh-glyph[aria-label="Updated"]').waitFor();
      assert.equal(await widthOf(update), widthBefore);
      await popup.locator('.message-window-actions .cover-refresh-glyph[aria-label="Ask for update"]').waitFor();
      assert.equal(await inside.evaluate(node => node === window.originalCover), true);

      await dive.click();
      assert.equal(await dive.getAttribute('aria-expanded'), 'false');
      await page.clock.setFixedTime(new Date(Date.now() + 3 * 86_400_000));
      await post('-own-reply', 'My own workshop note.', { sender: 'person', reply_to: root,
        reply_without_quote: 'Adding a note to the workshop plan.' });
      await popup.getByText(/Newest: .*My own workshop note/).waitFor();
      assert.equal(await popup.locator('.message-window-new').textContent(), '');

      await toggle.press('Enter');
      const foldedMore = popup.getByRole('button', { name: 'More for this cover' });
      await foldedMore.click();
      const askForUpdate = page.locator('.message-menu-list').getByRole('menuitem', { name: 'Ask for update', exact: true });
      const foldedRequest = page.waitForResponse(response => response.request().postDataJSON()?.kind === 'stack.cover_refresh');
      await askForUpdate.click();
      assert.equal((await (await foldedRequest).json()).status, 'committed');
      const arriving = await post('-later', 'Bring the updated agenda.', {
        reply_to: root, reply_without_quote: 'The new agenda is part of this dossier.', addressees: [actor], intent: 'tell',
      });
      try { await popup.getByText('1 new', { exact: true }).waitFor(); }
      catch (error) {
        console.error(await popup.textContent(), await section.locator(`[data-id="${arriving.message_id}"]`).count(), pageErrors);
        throw error;
      }
      assert.equal(await popup.locator(`[data-floating-entry][data-id="${arriving.message_id}"]`).isVisible(), false);
      await page.screenshot({ path: join(output, variant + '-folded.png') });
      await toggle.press('Enter');
      await popup.getByText(/Newest: .*Bring the updated agenda/).waitFor();
      // Read the reply in the window. An unread arrival would reopen the
      // folded window on the later topic visit, hiding the restore behavior.
      const arrival = popup.locator(`[data-floating-entry][data-id="${arriving.message_id}"]`);
      await arrival.waitFor();
      await arrival.scrollIntoViewIfNeeded();
      await popup.getByRole('button', { name: 'Open dossier ›' }).click();
      await section.locator(`[data-id="${arriving.message_id}"]`).first().waitFor({ state: 'attached' });
      assert.equal(await popup.count(), 1);
      await page.screenshot({ path: join(output, variant + '-cover.png') });
      await dive.click();
      const coverWords = inside.locator('.cover-stands');
      await coverWords.click({ button: 'right' });
      const menu = page.locator('.message-menu-list');
      await menu.getByRole('menuitem', { name: 'Copy text', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await coverWords.evaluate((words, passage) => {
        const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const start = node.textContent.indexOf(passage);
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + passage.length);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return;
        }
        throw Error('The authored passage was not drawn.');
      }, quote);
      await page.keyboard.press('Enter');
      const writer = section.locator(`#reply-${root}-writing-body`);
      await writer.waitFor();
      assert.match(await writer.inputValue(), /> The workshop meets at nine\./);
      await writer.fill('');
      await writer.press('Escape');

      const box = await popup.locator('.message-window-header').boundingBox();
      await page.mouse.move(box.x + 18, box.y + 14);
      await page.mouse.down();
      await page.mouse.move(box.x - 31, box.y + 98, { steps: 6 });
      await page.mouse.up();
      const resizeTo = async (targetWidth, extraHeight = 0) => {
        const handle = await popup.locator('.message-window-resize').boundingBox();
        const dx = targetWidth - (await popup.boundingBox()).width;
        await page.mouse.move(handle.x + 10, handle.y + 10);
        await page.mouse.down();
        await page.mouse.move(handle.x + 10 + dx, handle.y + 10 + extraHeight, { steps: 6 });
        await page.mouse.up();
      };
      const newest = popup.locator('.cover-window-newest');
      assert.equal(await newest.locator('.cover-window-author').textContent(), authorName);
      assert.match(await newest.locator('time').textContent(), /[AP]M [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}$/);
      const minWidth = Math.round((await page.locator('#things').boundingBox()).width);
      const clipped = [];
      for (const targetWidth of [400, Math.max(320, minWidth), minWidth]) {
        if (targetWidth !== 400) await resizeTo(targetWidth);
        assert.equal(Math.round((await popup.boundingBox()).width), targetWidth);
        const hidden = await newest.evaluate(row => {
          const footer = row.closest('footer');
          const clippedByRow = node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return [...range.getClientRects()].some(rect => [node, row, footer].some(clip => {
              const bounds = clip.getBoundingClientRect();
              return rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5;
            }));
          };
          return [...row.querySelectorAll('.cover-window-author, time')].filter(clippedByRow).map(node => node.textContent);
        });
        if (hidden.length) clipped.push({ width: targetWidth, hidden });
        if (targetWidth === minWidth) await page.screenshot({ path: join(output, variant + '-minimum.png') });
      }
      assert.deepEqual(clipped, [], 'the author and older timestamp are both visible through the supported widths');
      const openDossier = await popup.getByRole('button', { name: 'Open dossier ›' }).boundingBox();
      const newestBox = await newest.boundingBox();
      assert.ok(openDossier.y >= newestBox.y + newestBox.height, 'Open dossier moves below Newest at the minimum width');
      await resizeTo(454, 50);
      const saved = await popup.boundingBox();
      assert.ok(saved.width > 400);
      await toggle.press('Enter');
      await page.reload();
      await popup.waitFor();
      assert.equal(await popup.getAttribute('data-folded'), 'true');
      assert.equal(Math.round((await popup.boundingBox()).width), Math.round(saved.width));
      const outline = id => page.locator(`#outline a[data-topic-id="${id}"]`);
      if (!await outline(north).isVisible())
        await page.locator('#outline button.ol-disclosure[aria-controls="ol-topics-w1"]').click();
      await outline(north).click();
      await page.waitForURL(url => url.searchParams.get('topic') === north);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await popup.count(), 0);
      await outline(topic).click();
      await page.waitForURL(url => url.searchParams.get('topic') === topic);
      await popup.waitFor();
      assert.equal(await popup.getAttribute('data-folded'), 'true');
      await toggle.press('Escape');
      await inline.waitFor();
      const header = await inline.locator('[data-cover-window-handle]').first().boundingBox();
      await page.mouse.move(header.x + 8, header.y + 8);
      await page.mouse.down();
      await page.mouse.move(header.x + 60, header.y + 35, { steps: 6 });
      await page.mouse.up();
      await popup.waitFor();
      await popup.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await inline.waitFor();
      assert.deepEqual(pageErrors, []);
      console.log(variant + ' passed');
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
