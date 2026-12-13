import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const type = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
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
  const author = 'Bartholomew Alexander Catherine Montclair';
  assert.equal(author.length, 41);
  await control({ method: 'actor_name', actor_id: agent, name: author });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const variant = `${width}-${colorScheme}`;
    if (!new RegExp(select).test(variant)) continue;
    const topic = 'cover-messages-' + variant, other = topic + '-other';
    await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Workshop plan' }, { id: other, title: 'Other workshop' },
    ] });
    const post = (label, body, parent) => commit({
      method: 'agent_message', sender: agent, join: true, topic_id: topic, operation_id: topic + label,
      source: 'topic', body, ...(parent ? { reply_to: parent, reply_without_quote: 'Add to the workshop record.',
        addressees: [actor], intent: 'tell' } : { divergence_reason: 'Isolated workshop dossier.' }),
    });
    const { message_id: root } = await post('-root', 'Workshop plan');
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Build', stands: 'The workshop meets in the north room.' } });
    const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 1040 : 900 }, colorScheme,
      hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), pageErrors = [], reads = [];
      page.setDefaultTimeout(10_000);
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON());
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const inline = section.locator(':scope > .dossier-cover');
      const checkPrompt = async (surface, label) => {
        const field = surface.locator('.cover-ask-field');
        const placeholder = surface.locator('.cover-ask-placeholder');
        await field.waitFor();
        assert.equal(await field.getAttribute('aria-label'), 'Ask ' + author + ' about this…');
        const fit = await placeholder.evaluate(hint => {
          const scope = hint.getBoundingClientRect(), name = hint.querySelector('.cover-ask-placeholder-name');
          const suffix = document.createRange();
          suffix.selectNode(hint.lastChild);
          return { fits: suffix.getBoundingClientRect().right < scope.right, clipped: name.scrollWidth > name.clientWidth,
            ellipsis: getComputedStyle(name).textOverflow };
        });
        assert.deepEqual(fit, { fits: true, clipped: true, ellipsis: 'ellipsis' });
        await page.screenshot({ path: join(output, variant + '-' + label + '.png') });
      };
      if (width === 390) {
        await checkPrompt(inline, 'ask');
        assert.deepEqual(pageErrors, []);
        console.log(engine, variant, 'passed');
        continue;
      }
      const pop = inline.getByRole('button', { name: 'Pop out cover' });
      const popup = page.locator(`.message-window[data-window-cover="${root}"]`);
      const stream = popup.locator('.cover-window-messages');
      const fold = popup.locator('.message-window-title');
      const initialReads = reads.length;
      await pop.focus();
      await pop.press('Enter');
      await popup.waitFor();
      await fold.press('Enter');
      const first = await post('-first', 'Bring the printed agenda.', root);
      const second = await post('-second', 'The projector is ready.', root);
      await popup.getByText('2 new', { exact: true }).waitFor();
      assert.equal(await stream.locator('[data-floating-entry]').count(), 2);
      assert.equal(await stream.isVisible(), false, 'cards inside a folded cover stay off screen');
      await page.screenshot({ path: join(output, variant + '-folded.png') });
      await fold.press('Enter');
      const firstId = first.message_id, secondId = second.message_id;
      const row = id => stream.locator(`[data-floating-entry][data-id="${id}"]`);
      await row(secondId).waitFor();
      assert.equal(await row(firstId).locator('.message-reply-to').isVisible(), false);
      assert.equal(await row(firstId).locator('.reply-basis-mark').isVisible(), false);
      assert.equal(await row(firstId).getByText('Add to the workshop record.', { exact: true }).isVisible(), true);
      assert.deepEqual(await stream.locator(':scope > [data-floating-entry]').evaluateAll(rows =>
        rows.map(node => node.dataset.id)), [firstId, secondId]);
      assert.equal(await page.locator(`#messages [data-window-reference][data-id="${firstId}"]`).count(), 1);
      assert.equal(reads.slice(initialReads).filter(read => read?.args?.dossier_id === root || read?.name === 'dossier_cover').length, 0);
      const reactionFooter = id => row(id).locator('.cover-window-message-footer');
      const addEmoji = footer => footer.getByRole('button', { name: 'Add emoji reaction' });
      const drag = async (x, y, delta) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + delta, y, { steps: 7 });
        await page.mouse.up();
      };
      const resize = async targetWidth => {
        const size = await popup.boundingBox();
        if (Math.abs(size.width - targetWidth) < 1) return;
        if (size.x > 550) {
          const nature = await popup.locator('.message-window-header .cover-nature').boundingBox();
          await drag(nature.x + nature.width / 2, nature.y + nature.height / 2, 370 - size.x);
        }
        const handle = await popup.locator('.message-window-resize').boundingBox();
        await drag(handle.x + 8, handle.y + 8, targetWidth - size.width);
        assert.equal(Math.round((await popup.boundingBox()).width), targetWidth);
      };
      await addEmoji(reactionFooter(secondId)).waitFor();
      assert.equal(await reactionFooter(secondId).locator('.emoji-chip').count(), 0);
      await commit({ method: 'agent_thumb', sender: actor, message_id: firstId, operation_id: topic + '-thumb' });
      for (const emoji of ['🚀', '🎉']) {
        await commit({ method: 'agent_react', sender: actor, message_id: firstId, emoji,
          operation_id: topic + '-react-' + emoji });
      }
      const footer = reactionFooter(firstId);
      await footer.locator('[data-thumb-chip]').waitFor();
      await footer.locator('[data-emoji="🚀"]').waitFor();
      await footer.locator('[data-emoji="🎉"]').waitFor();
      assert.equal(await row(firstId).locator('.emoji-chip:visible').count(), 2);
      assert.equal(await footer.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
      await addEmoji(footer).click();
      const picker = page.getByRole('dialog', { name: 'Add emoji reaction' });
      await picker.waitFor();
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      await footer.screenshot({ path: join(output, variant + '-reaction-footer.png') });
      for (const panelWidth of [560, 288]) {
        await resize(panelWidth);
        assert.equal(await reactionFooter(secondId).locator('.emoji-chip:visible').count(), 0);
        assert.equal(await row(firstId).locator('.emoji-chip:visible').count(), 2);
        const thumbNames = footer.locator('[data-thumb-chip] .reaction-who');
        assert.equal(await thumbNames.textContent(), 'You');
        assert.equal(await thumbNames.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
        assert.equal(await footer.locator('.message-window-footer-actions').evaluate(node =>
          node.scrollWidth <= node.clientWidth + 1), true);
        await footer.screenshot({ path: join(output, variant + '-reaction-footer-' + panelWidth + '.png') });
      }
      const extraReactions = ['❤️', '🎈', '⭐', '🍀', '👋', '🧁', '💡', '🪴'];
      for (const emoji of extraReactions) {
        await commit({ method: 'agent_react', sender: actor, message_id: firstId, emoji,
          operation_id: topic + '-react-' + emoji });
      }
      await footer.locator('[data-emoji="🪴"]').waitFor();
      for (const panelWidth of [288, 560]) {
        await resize(panelWidth);
        assert.equal(await row(firstId).locator('.emoji-chip:visible').count(), 2 + extraReactions.length);
        const chipRows = await footer.locator('.emoji-chip').evaluateAll(chips =>
          new Set(chips.map(chip => Math.round(chip.getBoundingClientRect().top))).size);
        if (panelWidth === 288) assert.ok(chipRows > 1, 'the narrow reaction group wraps');
        assert.equal(await footer.locator('.message-window-footer-actions').evaluate(node => {
          const bottom = node.querySelector('.message-window-reply').getBoundingClientRect().bottom;
          return node.scrollWidth <= node.clientWidth + 1 &&
            Math.abs(bottom - node.getBoundingClientRect().bottom) <= 1;
        }), true);
        await footer.screenshot({ path: join(output, variant + '-wrapped-reactions-' + panelWidth + '.png') });
      }

      const replyWords = 'I’ll bring a spare printout.';
      await row(firstId).getByRole('button', { name: 'Reply', exact: true }).click();
      const writer = row(firstId).locator(`#reply-${firstId}-writing-body`);
      await writer.fill(replyWords);
      const response = page.waitForResponse(reply => reply.request().method() === 'POST' &&
        reply.request().postDataJSON()?.kind === 'message.send');
      await row(firstId).locator(`#reply-${firstId}-send`).click();
      const sent = await (await response).json();
      assert.equal(sent.status, 'committed', JSON.stringify(sent));
      const sentId = sent.result.message_id;
      await row(sentId).getByText(replyWords, { exact: true }).waitFor();
      assert.equal(await row(sentId).locator('.message-reply-to').isVisible(), true);
      assert.equal(await row(sentId).getByRole('button', { name: 'Reply', exact: true }).count(), 0);
      assert.equal(await row(sentId).locator('.cover-window-message-footer:visible').count(), 0);
      assert.deepEqual(await stream.locator(':scope > [data-floating-entry]').evaluateAll(rows =>
        rows.map(node => node.dataset.id)), [firstId, sentId, secondId]);
      await page.mouse.move(8, 8);
      await page.screenshot({ path: join(output, variant + '-replied.png') });
      const answer = await post('-answer', 'One spare copy will be enough.', sentId);
      await row(answer.message_id).waitFor();
      assert.equal(await row(answer.message_id).getAttribute('data-cover-window-reply'), '');
      await popup.getByText('Since you looked', { exact: true }).waitFor();

      await resize(288);
      await checkPrompt(popup, 'ask');

      await page.waitForLoadState('networkidle');
      await page.reload();
      // The cold opening admits only two recent dossier replies. The cover
      // restores from that page without asking for earlier rows.
      const latestId = answer.message_id;
      await row(latestId).waitFor();
      await row(sentId).waitFor();
      const next = page.locator(`#outline a[data-topic-id="${other}"]`);
      if (!await next.isVisible()) await page.locator('#outline button.ol-disclosure[aria-controls="ol-topics-w1"]').click();
      await next.click();
      await page.waitForURL(url => url.searchParams.get('topic') === other);
      assert.equal(await popup.count(), 0);
      await page.locator(`#outline a[data-topic-id="${topic}"]`).click();
      await row(latestId).waitFor();
      await popup.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await inline.waitFor();
      assert.equal(await popup.count(), 0);
      assert.equal(await page.locator(`#messages [data-window-reference][data-id="${latestId}"]`).count(), 0);
      assert.equal(await page.locator(`#messages .message-card[data-id="${latestId}"]`).count(), 1);
      assert.deepEqual(pageErrors, []);
      console.log(engine, variant, 'passed');
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
