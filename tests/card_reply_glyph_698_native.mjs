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

async function checkRow(card, phone) {
  const geometry = await card.evaluate(async node => {
    const row = node.querySelector(':scope > .message-reactions');
    const reply = row.querySelector('[data-reply-pill]');
    await Promise.all(reply.getAnimations().map(animation => animation.finished.catch(() => {})));
    const bounds = row.getBoundingClientRect();
    const box = reply.getBoundingClientRect();
    const chips = [...row.querySelectorAll('[data-react="thumb"], .emoji-add, .emoji-chip')].filter(chip => chip.getClientRects().length);
    const tools = row.querySelector('.message-card-tools');
    const overlapsRow = other => other.bottom > box.top + 1 && other.top < box.bottom - 1;
    const chipRects = chips.map(chip => chip.getBoundingClientRect()).filter(overlapsRow);
    const toolRect = tools?.getClientRects().length ? tools.getBoundingClientRect() : null;
    const toolsShareRow = toolRect && overlapsRow(toolRect);
    const chipsEnd = Math.max(bounds.left, ...chipRects.map(rect => rect.right));
    const toolsStart = toolsShareRow ? toolRect.left : bounds.right;
    return {
      centerGap: (chipsEnd + toolsStart) / 2 - box.left - box.width / 2,
      chipsEnd,
      start: box.left,
      end: box.right,
      toolsStart,
      toolsShareRow: Boolean(toolsShareRow),
      toolsEndGap: toolRect ? bounds.right - toolRect.right : null,
      separateLine: !chipRects.length && !toolsShareRow,
      thumb: chips.some(chip => chip.parentElement === row && chip.dataset.react === 'thumb'),
      add: chips.some(chip => chip.classList.contains('emoji-add')),
      clippedNames: [...row.querySelectorAll('.reaction-who, .emoji-chip')]
        .filter(chip => chip.getClientRects().length && chip.scrollWidth > chip.clientWidth)
        .map(chip => chip.textContent),
      width: box.width, height: box.height, border: getComputedStyle(reply).borderTopStyle,
    };
  });
  if (!phone || geometry.separateLine) assert.ok(Math.abs(geometry.centerGap) <= 1, JSON.stringify(geometry));
  assert.ok(geometry.chipsEnd <= geometry.start && geometry.end <= geometry.toolsStart, JSON.stringify(geometry));
  assert.equal(geometry.thumb, true, 'the direct thumb control remains visible');
  assert.equal(geometry.add, true, 'the Add emoji reaction control remains visible');
  assert.deepEqual(geometry.clippedNames, []);
  assert.equal(geometry.border, 'solid');
  if (phone) assert.ok(geometry.width >= 44 && geometry.height >= 44, JSON.stringify(geometry));
  return geometry;
}

const footerHeight = card => card.locator(':scope > .message-reactions').evaluate(foot => foot.getBoundingClientRect().height);
const hoverCue = pill => pill.evaluate(node => ({
  caret: getComputedStyle(node.querySelector('.message-reply-label'), '::after').content,
  shadow: getComputedStyle(node).boxShadow,
}));

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const colorScheme of ['light', 'dark']) {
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
    const unframedMessage = await post('-unframed-message', 'I left the sign by the door.', 'person');
    const feedMessage = await post('-feed-message', 'Please meet at the garden gate.', other);
    const reducedMotion = phone || colorScheme === 'light' ? 'reduce' : 'no-preference';
    const context = await browser.newContext({
      viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion,
    });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(5000);
      page.on('pageerror', error => errors.push(error.message));
      const press = control => phone ? control.tap() : control.click();
      const shownCard = id => page.locator(`#messages .message-card[data-id="${id}"]:visible`);
      const rowReply = card => card.locator(':scope > .message-reactions [data-reply-pill]');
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
      const unframed = shownCard(unframedMessage);
      await unframed.waitFor();
      assert.equal(await unframed.evaluate(node => node.closest('.reply-stack')?.dataset.unframed), 'true');
      assert.equal(await rowReply(unframed).count(), 0, 'a bare single-message dossier keeps its original reply tool');
      assert.equal(await unframed.evaluate(node => {
        const foot = node.querySelector(':scope > .message-reactions');
        return Boolean(foot && getComputedStyle(foot).display === 'grid');
      }), false, 'the bare dossier keeps its existing footer layout');
      assert.equal(await card.locator('.emoji-chip, .reaction-number').count(), 0);
      let idleEmptyHeight;
      if (phone) {
        await card.scrollIntoViewIfNeeded();
        assert.equal(await reply.isVisible(), false, 'the pill is hidden on the unlit phone card');
        const footPoint = await card.locator(':scope > .message-reactions').evaluate(foot => {
          const box = foot.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          return foot.ownerDocument.elementFromPoint(x, y) === foot ? { x, y } : null;
        });
        assert.ok(footPoint, 'the phone footer has an exposed blank hit target');
        await page.touchscreen.tap(footPoint.x, footPoint.y);
        await reply.waitFor();
        assert.equal(await card.locator('.card-reply-composer:visible').count(), 0, 'the first blank tap only lights the card');
      }
      if (!phone) {
        assert.equal(await reply.isVisible(), false, 'an idle card has no empty reply control showing');
        idleEmptyHeight = await footerHeight(card);
        assert.equal(idleEmptyHeight, 32, 'the empty desktop footer fits one 2rem row');
        await card.focus();
        await reply.waitFor();
        await page.locator('body').evaluate(node => node.ownerDocument.activeElement.blur());
        await card.locator('.message-preview').hover();
      }
      await reply.waitFor();
      if (!phone) assert.equal(await footerHeight(card), idleEmptyHeight, 'hover does not resize the empty desktop footer');
      const author = await card.locator(':scope > .message-author .author-name').innerText();
      assert.equal(await reply.getAttribute('aria-label'), 'Reply to ' + author);
      const empty = await checkRow(card, phone);
      await card.screenshot({ path: join(output, variant + '-empty.png') });
      let wrapped;
      if (!phone) {
        const footer = card.locator(':scope > .message-reactions');
        await footer.evaluate(node => { node.style.inlineSize = '190px'; });
        await page.mouse.move(4, 4);
        await page.locator('body').evaluate(node => node.ownerDocument.activeElement.blur());
        await reply.waitFor({ state: 'hidden' });
        const initialHeight = await footerHeight(card);
        await card.locator('.message-preview').hover();
        await reply.waitFor();
        wrapped = await checkRow(card, phone);
        assert.equal(wrapped.separateLine, true, 'the pill has its own line in the narrow desktop footer');
        assert.ok(wrapped.toolsEndGap !== null && Math.abs(wrapped.toolsEndGap) <= 1, JSON.stringify(wrapped));
        assert.equal(await footerHeight(card), initialHeight, 'hover does not move the wrapped tools');
        await card.screenshot({ path: join(output, variant + '-wrapped-tools.png') });
        await footer.evaluate(node => node.style.removeProperty('inline-size'));
      }
      await page.evaluate(() => {
        window.replyMorphs = 0;
        new MutationObserver(records => {
          window.replyMorphs += records.flatMap(record => Array.from(record.addedNodes))
            .filter(node => node.classList?.contains('reply-pill-transition')).length;
        }).observe(document.body, { childList: true });
      });
      await press(reply);
      const field = card.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true });
      await field.waitFor();
      assert.equal(await page.evaluate(() => window.replyMorphs), reducedMotion === 'reduce' ? 0 : 1);
      await field.fill('A draft kept exactly here.');
      await press(card.getByRole('button', { name: 'Close reply, keeping the writing' }));
      await field.waitFor({ state: 'hidden' });
      assert.match(await reply.getAttribute('aria-label'), /^Draft reply to /);
      await page.waitForFunction(() => !document.querySelector('.reply-pill-transition'));
      if (phone) await press(reply);
      else { await card.focus(); await page.keyboard.press('r'); }
      await field.waitFor();
      assert.equal(await field.inputValue(), 'A draft kept exactly here.');
      await field.fill('');
      if (!phone) await page.mouse.move(4, 4);
      await field.press('Escape');
      await field.waitFor({ state: 'hidden' });
      if (!phone) {
        await page.waitForFunction(node => document.activeElement === node, await reply.elementHandle());
        assert.equal(await reply.isVisible(), true, 'empty Escape returns focus to the visible pill');
      }
      const gap = await reply.evaluate(button => {
        const row = button.closest('.message-reactions');
        const { left, right, top, height } = row.getBoundingClientRect();
        const y = top + height / 2;
        for (let x = left + 12; x < right - 12; x += 4) {
          if ([-10, 0, 10].every(dx => document.elementFromPoint(x + dx, y) === row)) return { x, y };
        }
      });
      assert.ok(gap, 'there is empty space beside Reply');
      if (phone) await page.touchscreen.tap(gap.x, gap.y);
      else {
        await page.mouse.move(gap.x, gap.y);
        assert.equal((await hoverCue(reply)).caret, 'none', 'blank space does not advertise a reply');
        await page.mouse.click(gap.x, gap.y);
      }
      await frames();
      assert.equal(await field.isVisible(), false, 'only the Reply button opens a reply in the footer');
      await press(reply);
      await assertReplyFocus(card);

      await commit({ method: 'agent_thumb', sender: actor, message_id: feedMessage, operation_id: topic + '-thumb' });
      for (const emoji of ['🚀', '🎉', '😄', '✅']) await commit({ method: 'agent_react', sender: agent, message_id: feedMessage,
        operation_id: topic + '-' + emoji, emoji });
      await card.locator('.reaction-number').waitFor({ state: 'attached' });
      await card.locator('[data-emoji="✅"]').waitFor();
      if (phone) await page.touchscreen.tap(4, 4);
      else {
        await page.mouse.move(4, 4);
        await page.locator('body').evaluate(node => node.ownerDocument.activeElement.blur());
      }
      await reply.waitFor({ state: 'hidden' });
      assert.deepEqual(await reply.evaluate(node => {
        const { display, visibility } = getComputedStyle(node);
        return { display, visibility };
      }), { display: phone ? 'none' : 'flex', visibility: 'hidden' });
      const chipWidths = () => card.locator('.emoji-chip').evaluateAll(chips => chips.map(chip => chip.getBoundingClientRect().width));
      const idleChipWidths = await chipWidths();
      assert.equal(idleChipWidths.length, 4);
      const rest = await card.locator(':scope > .message-reactions').evaluate(foot => ({
        height: foot.getBoundingClientRect().height,
        chipWidths: [...foot.querySelectorAll('.emoji-chip')].map(chip => chip.getBoundingClientRect().width),
      }));
      await card.screenshot({ path: join(output, variant + '-rest.png') });
      if (phone) await card.locator('.message-author').tap();
      else await card.locator('.message-preview').hover();
      await reply.waitFor();
      assert.deepEqual(await chipWidths(), idleChipWidths, 'showing Reply keeps each emoji chip its full width');
      const reacted = await checkRow(card, phone);
      if (!phone) assert.equal(reacted.toolsShareRow, true, 'the four-reaction desktop case has tools beside Reply');
      await card.screenshot({ path: join(output, variant + '-reacted.png') });
      const addReaction = card.getByRole('button', { name: 'Add emoji reaction' });
      if (!phone) {
        await reply.scrollIntoViewIfNeeded();
        await reply.hover();
        const onPill = await hoverCue(reply);
        assert.notEqual(onPill.caret, 'none');
        await addReaction.hover();
        const onReaction = await hoverCue(reply);
        assert.equal(onReaction.caret, 'none', 'the reaction button does not show the Reply caret');
        assert.notEqual(onReaction.shadow, onPill.shadow, 'the reaction button does not show the Reply hover ring');
      }
      await press(addReaction);
      const picker = page.getByRole('dialog', { name: 'Add emoji reaction' });
      await picker.waitFor();
      if (phone) {
        await page.waitForFunction(node => node.getAttribute('aria-busy') === 'false', await picker.elementHandle());
        const point = await picker.evaluate(sheet => {
          const { left, width, top } = sheet.getBoundingClientRect();
          const x = left + width / 2, y = top / 2;
          return sheet.ownerDocument.elementFromPoint(x, y)?.classList.contains('emoji-picker-backdrop') ? { x, y } : null;
        });
        assert.ok(point, 'the phone picker leaves an exposed backdrop above its sheet');
        await page.touchscreen.tap(point.x, point.y);
      } else {
        const point = await reply.evaluate(button => {
          const strip = button.closest('.message-reactions');
          const bounds = strip.getBoundingClientRect();
          const y = bounds.top + bounds.height / 2;
          for (let x = bounds.left + 8; x < bounds.right; x += 8) {
            const target = button.ownerDocument.elementFromPoint(x, y);
            if (button.contains(target) || target === strip) {
              return { x, y };
            }
          }
          return null;
        });
        assert.ok(point, 'the reply strip has an exposed hit target outside the picker');
        await page.mouse.click(point.x, point.y);
      }
      await picker.waitFor({ state: 'hidden' });
      await frames();
      assert.equal(await card.locator('.card-reply-composer:visible').count(), 0, 'the dismissing gesture does not open a reply');
      if (phone) {
        if (!await reply.isVisible()) await card.locator('.message-author').tap();
        await press(reply);
      } else {
        await reply.press('Enter');
      }
      await assertReplyFocus(card);

      let coverFooter, dense;
      if (!phone) {
        for (const emoji of ['🔥', '🙌']) await commit({
          method: 'agent_react', sender: agent, message_id: feedMessage, operation_id: topic + '-' + emoji, emoji,
        });
        await card.locator('[data-emoji="🙌"]').waitFor();
        await page.mouse.move(4, 4);
        await page.locator('body').evaluate(node => node.ownerDocument.activeElement.blur());
        await reply.waitFor({ state: 'hidden' });
        const idleHeight = await footerHeight(card);
        const wraps = await reply.evaluate(pill => {
          const chips = [...pill.closest('.message-reactions').querySelectorAll('.emoji-chip, .emoji-add')];
          const lastChipBottom = Math.max(...chips.filter(chip => chip.getClientRects().length)
            .map(chip => chip.getBoundingClientRect().bottom));
          return pill.getBoundingClientRect().top >= lastChipBottom;
        });
        assert.equal(wraps, true, 'the packed desktop footer already reserves a separate Reply line while idle');
        const denseChipWidths = await chipWidths();
        await card.screenshot({ path: join(output, variant + '-dense-rest.png') });
        await card.locator('.message-preview').hover();
        await reply.waitFor();
        const hoverHeight = await footerHeight(card);
        assert.equal(hoverHeight, idleHeight, 'hover does not resize the packed desktop footer');
        assert.deepEqual(await chipWidths(), denseChipWidths, 'hover does not resize chips in the packed desktop footer');
        const denseRow = await checkRow(card, phone);
        assert.equal(denseRow.toolsShareRow, true, 'the packed desktop case centers Reply beside its tools on the last line');
        await card.screenshot({ path: join(output, variant + '-dense-hover.png') });
        dense = { idleHeight, hoverHeight, chipWidths: denseChipWidths, row: denseRow };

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
      else if (!await rowReply(dossierCard).isVisible()) await dossierCard.locator('.message-author').tap();
      await rowReply(dossierCard).waitFor();
      const dossierRow = await checkRow(dossierCard, phone);
      await press(rowReply(dossierCard));
      await assertReplyFocus(dossierCard);

      assert.equal(await page.locator('#reader').evaluate(node => node.open), false);
      if (!phone) {
        const askTopic = topic + '-permission';
        await control({ method: 'navigation_topics', topics: [{ id: askTopic, title: 'Room setup' }] });
        const question = 'May I set out the chairs?';
        const { message_id: askId } = await commit({
          method: 'agent_message', operation_id: askTopic + '-ask', whole_topic: true, topic_id: askTopic, sender: agent,
          join: true, read: true, body: question,
          post_args: {
            addressees: [actor], intent: 'ask', go_ahead: true, divergence_reason: 'Separate permission request.',
            ask_wait: {
              root_id: null, cover_revision: 0,
              questions: [{ actor_id: actor, text: question, options: [], default: null, reason: 'The organizer approves the room setup.' }],
            },
          },
        });
        const askPage = await context.newPage();
        askPage.setDefaultTimeout(5000);
        askPage.on('pageerror', error => errors.push(error.message));
        await askPage.goto(origin + '/?topic=' + askTopic);
        await askPage.locator('body[data-ready=true]').waitFor();
        const askCard = askPage.locator(`#messages .message-card[data-id="${askId}"]:visible`);
        const askReply = rowReply(askCard);
        const yes = askCard.locator('span.reaction-choice[data-react="yes"]');
        const toggle = askPage.locator('#messages .reply-stack[data-stack="' + askId + '"] > .stack-toggle');
        await toggle.waitFor();
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
        await yes.hover();
        await askReply.hover();
        const onPill = await hoverCue(askReply);
        assert.notEqual(onPill.caret, 'none');
        for (const choice of ['yes', 'no']) {
          await askCard.locator(`span.reaction-choice[data-react="${choice}"]`).hover();
          const onChoice = await hoverCue(askReply);
          assert.equal(onChoice.caret, 'none', 'the go-ahead choice does not show the Reply caret');
          assert.notEqual(onChoice.shadow, onPill.shadow, 'the go-ahead choice does not show the Reply hover ring');
        }
      }
      assert.deepEqual(errors, []);
      results.push({ variant, empty, idleEmptyHeight, wrapped, rest, reacted, dense, dossierRow, coverFooter });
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
