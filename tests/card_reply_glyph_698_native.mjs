import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', variants = '.'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
const results = [];

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

async function checkRow(card, phone, allowWrap = false) {
  const geometry = await card.evaluate(node => {
    const bounds = node.getBoundingClientRect(), style = getComputedStyle(node);
    const row = node.querySelector(':scope > .message-reactions');
    const reply = row.querySelector('.message-card-reply');
    const box = reply.getBoundingClientRect();
    const chips = [...row.querySelectorAll('[data-react="thumb"], .emoji-add, .emoji-chip')];
    return {
      rightGap: bounds.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight) - box.right,
      centerGaps: chips.map(chip => {
        const rect = chip.getBoundingClientRect();
        return rect.top + rect.height / 2 - box.top - box.height / 2;
      }),
      clippedNames: [...row.querySelectorAll('.reaction-who, .emoji-chip')]
        .filter(chip => chip.getClientRects().length && chip.scrollWidth > chip.clientWidth)
        .map(chip => chip.textContent),
      width: box.width, height: box.height, border: getComputedStyle(reply).borderTopStyle,
    };
  });
  assert.ok(Math.abs(geometry.rightGap) <= 1, JSON.stringify(geometry));
  assert.ok(geometry.centerGaps.length >= 2, JSON.stringify(geometry));
  assert.ok(geometry.centerGaps.every(difference => allowWrap ? difference <= 1 : Math.abs(difference) <= 1), JSON.stringify(geometry));
  assert.deepEqual(geometry.clippedNames, []);
  assert.equal(geometry.border, 'solid');
  if (phone) assert.ok(geometry.width >= 44 && geometry.height >= 44, JSON.stringify(geometry));
  return geometry;
}

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, variant = `${width}-${colorScheme}`;
    if (!new RegExp(variants).test(variant)) continue;
    const topic = 'card-reply-' + variant, other = 'aim-ux';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
    const post = async (label, body, sender, parent) => (await commit({
      method: 'agent_message', operation_id: topic + label, source: 'topic', topic_id: topic, sender, join: true,
      body, addressees: [actor], ...(parent ? { reply_to: parent, reply_without_quote: 'Add to the plan.', intent: 'tell' }
        : { divergence_reason: 'Separate workshop note.' }),
    })).message_id;
    const root = await post('-root', 'The workshop will use the north room.', agent);
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Build', stands: 'North room workshop' } });
    const dossierMessage = await post('-dossier-message', 'I can bring the printed agenda.', agent, root);
    const feedMessage = await post('-feed-message', 'Please meet at the garden gate.', other);
    const context = await browser.newContext({
      viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: 'reduce',
    });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(5000);
      page.on('pageerror', error => errors.push(error.message));
      const press = control => phone ? control.tap() : control.click();
      const shownCard = id => page.locator(`#messages .message-card[data-id="${id}"]:visible`);
      const rowReply = card => card.locator(':scope > .message-reactions').getByRole('button', { name: /^Reply to / });
      const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const assertReplyFocus = async card => {
        const field = card.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true });
        await field.waitFor();
        await page.waitForFunction(node => document.activeElement === node, await field.elementHandle());
        await page.keyboard.insertText('I will be there.');
        assert.equal(await field.inputValue(), 'I will be there.');
        await field.fill('');
        await press(card.getByRole('button', { name: 'Close reply, keeping the writing' }));
        await field.waitFor({ state: 'hidden' });
      };

      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = shownCard(feedMessage), reply = rowReply(card);
      await card.waitFor();
      assert.equal(await card.locator('.emoji-chip, .reaction-number').count(), 0);
      if (!phone) {
        assert.equal(await reply.isVisible(), false, 'an idle card has no empty reply control showing');
        await card.focus();
        await reply.waitFor();
        await page.locator('body').evaluate(node => node.ownerDocument.activeElement.blur());
        await card.locator('.message-preview').hover();
      }
      await reply.waitFor();
      const author = await card.locator(':scope > .message-author .author-name').innerText();
      assert.equal(await reply.getAttribute('aria-label'), 'Reply to ' + author);
      const empty = await checkRow(card, phone);
      await card.screenshot({ path: join(output, variant + '-empty.png') });
      await press(reply);
      await assertReplyFocus(card);

      await commit({ method: 'agent_thumb', sender: actor, message_id: feedMessage, operation_id: topic + '-thumb' });
      for (const emoji of ['🚀', '🎉']) await commit({ method: 'agent_react', sender: agent, message_id: feedMessage,
        operation_id: topic + '-' + emoji, emoji });
      await card.locator('.reaction-number').waitFor({ state: 'attached' });
      await card.locator('[data-emoji="🎉"]').waitFor();
      const reacted = await checkRow(card, phone, phone);
      await card.screenshot({ path: join(output, variant + '-reacted.png') });
      await press(card.getByRole('button', { name: 'Add emoji reaction' }));
      const picker = page.getByRole('dialog', { name: 'Add emoji reaction' });
      await picker.waitFor();
      await press(reply);
      await picker.waitFor({ state: 'hidden' });
      await frames();
      assert.equal(await card.locator('.card-reply-composer:visible').count(), 0, 'the dismissing gesture does not open a reply');
      if (phone) await press(reply);
      else await reply.press('Enter');
      await assertReplyFocus(card);

      let coverFooter;
      if (!phone) {
        const cover = page.locator(`#messages [data-cover-window-source="${root}"]`);
        await cover.getByRole('button', { name: 'Pop out cover' }).press('Enter');
        const panel = page.locator(`[data-window-cover="${root}"]`);
        await panel.waitFor();
        const arrival = await post('-arrival', 'I have the room key.', agent, root);
        const entry = panel.locator(`[data-cover-window-entry][data-id="${arrival}"]`);
        const footer = entry.locator('.cover-window-message-footer').getByRole('button', { name: 'Reply', exact: true });
        await footer.waitFor();
        assert.equal(await entry.getByRole('button', { name: /^Reply(?: to .+)?$/ }).count(), 1);
        assert.equal(await footer.locator('svg').innerHTML(), await reply.locator('svg').innerHTML());
        await footer.scrollIntoViewIfNeeded();
        await panel.screenshot({ path: join(output, variant + '-cover.png') });
        coverFooter = await footer.count();
        await panel.locator('.message-window-close').click();
      }

      const stack = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const dossierCard = shownCard(dossierMessage);
      if (!await dossierCard.isVisible()) await press(stack.locator(':scope > .stack-toggle'));
      const dossierWords = dossierCard.locator(':scope > .message-preview');
      if (!await dossierWords.isVisible()) await press(dossierCard.locator(':scope > .message-folded'));
      if (!phone) await dossierWords.hover();
      await rowReply(dossierCard).waitFor();
      const dossierRow = await checkRow(dossierCard, phone);
      await press(rowReply(dossierCard));
      await assertReplyFocus(dossierCard);

      assert.equal(await page.locator('#reader').evaluate(node => node.open), false);
      assert.deepEqual(errors, []);
      results.push({ variant, empty, reacted, dossierRow, coverFooter });
      console.log(variant);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  await writeFile(join(output, 'observations.json'), JSON.stringify(results, null, 2) + '\n');
}
