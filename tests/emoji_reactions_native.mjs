import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
const completed = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = `${width}-${colorScheme}`;
    const topic = 'emoji-' + label, other = 'aim-ux';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden notes' }] });
    const post = async (sender, body) => {
      const receipt = await control({ method: 'agent_message', operation_id: topic + '-post-' + sender,
        topic_id: topic, sender, join: true, source: 'topic', divergence_reason: body, addressees: [actor], body });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const otherMessage = await post(other, 'I have the seedlings.');
    const message = await post(agent, 'Meet at the garden gate.');
    const react = async (emoji, suffix) => {
      const receipt = await control({ method: 'agent_react', sender: other, operation_id: topic + suffix, message_id: message, emoji });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    };
    await react('🚀', '-rocket');
    const person = await control({ method: 'emoji_reactor', topic_id: topic, register: label === '390-light' });
    for (const sender of [person, actor]) {
      const receipt = await control({ method: 'agent_thumb', sender, message_id: message, operation_id: topic + '-thumb-' + sender });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    }
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone, colorScheme });
    try {
      const page = await context.newPage(), errors = [], writes = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'message.react') writes.push(request.postDataJSON());
      });
      const press = locator => phone ? locator.tap() : locator.click();
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator(`.message-card[data-id="${message}"]`);
      const add = card.getByRole('button', { name: 'Add emoji reaction' });
      const rocket = card.locator('[data-emoji="🚀"]');
      await rocket.waitFor();
      assert.match(await rocket.textContent(), /^🚀 /);
      assert.equal(await card.locator('.reaction-number').textContent(), '2');
      assert.equal(await card.locator('.reaction-who').innerText(), 'Cynthia, You');
      assert.ok(!(await card.innerText()).includes(person));
      await card.screenshot({ path: join(output, label + '-card.png') });
      if (phone) {
        const box = await add.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
        if (engine === 'chromium') {
          const touch = await context.newCDPSession(page);
          await rocket.scrollIntoViewIfNeeded();
          const bounds = await rocket.boundingBox();
          const hit = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
          await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [hit] });
          try { await page.locator('.reaction-names-popover').waitFor(); }
          finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(writes.length, 0, 'holding shows names and does not react');
          await touch.detach();
        }
      }
      await press(add);
      const picker = page.getByRole('dialog', { name: 'Add emoji reaction' });
      const input = picker.getByRole('textbox', { name: 'Any emoji' });
      try { await picker.getByRole('button', { name: 'Add 🚀', exact: true }).waitFor(); }
      catch (error) {
        const detail = await page.evaluate(() => ({ focus: document.activeElement?.outerHTML.slice(0, 300),
          reader: document.querySelector('#reader')?.open,
          picker: document.querySelector('.emoji-picker')?.outerHTML,
          controls: [...document.querySelectorAll('.emoji-add')].map(button => button.getBoundingClientRect().toJSON()),
          status: document.querySelector('#app-status')?.textContent }));
        await page.screenshot({ path: join(output, label + '-picker-failure.png') });
        console.error({ label, errors, detail });
        throw error;
      }
      await picker.screenshot({ path: join(output, label + '-picker.png') });
      await page.keyboard.insertText('👩🏽‍💻');
      await page.keyboard.press('Enter');
      const authored = card.locator('[data-emoji="👩🏽‍💻"][aria-pressed="true"]');
      await authored.waitFor();
      assert.match(await authored.textContent(), /You$/);
      await picker.waitFor({ state: 'hidden' });
      await press(authored);
      await authored.waitFor({ state: 'detached' });
      assert.deepEqual(writes.map(command => [command.args.emoji, command.args.reacted, command.expected.emoji_revision]),
        [['👩🏽‍💻', true, 0], ['👩🏽‍💻', false, 1]]);
      await press(add);
      await input.waitFor();
      await page.keyboard.insertText('not emoji');
      await page.keyboard.press('Enter');
      await picker.getByText(/Choose one emoji/).waitFor();
      await rocket.focus();
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      assert.equal(await add.evaluate(node => node === node.ownerDocument.activeElement), true);
      const words = card.locator('.message-preview');
      await press(words);
      await card.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true }).waitFor();
      await press(words);
      const reader = page.locator('#reader[open]');
      await reader.waitFor();
      await reader.locator('#reader-emoji [data-emoji="🚀"]').waitFor();
      assert.equal(await reader.locator('#thumb-source').getAttribute('aria-pressed'), 'true');
      await press(reader.locator('#reader-emoji .emoji-add'));
      await press(picker.getByRole('button', { name: 'Add 🚀', exact: true }));
      await reader.locator('#reader-emoji [data-emoji="🚀"][aria-pressed="true"]').waitFor();
      await picker.waitFor({ state: 'hidden' });
      await press(reader.locator('#reader-close'));
      await reader.waitFor({ state: 'hidden' });
      if (!phone) {
        const toolbar = page.getByRole('toolbar', { name: 'This message' });
        const popOut = async (id, source) => {
          await source.locator(':scope > .message-author').hover();
          await toolbar.getByRole('button', { name: 'Pop out message' }).click();
          return page.locator(`[data-window-message="${id}"]`);
        };
        const drag = async (x, y, delta) => {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + delta, y, { steps: 7 });
          await page.mouse.up();
        };
        const resize = async (panel, targetWidth) => {
          const size = await panel.boundingBox();
          if (Math.abs(size.width - targetWidth) < 1) return;
          if (size.x > 550) {
            const time = await panel.locator('.message-window-header .message-time').boundingBox();
            await drag(time.x + time.width / 2, time.y + time.height / 2, 370 - size.x);
          }
          const handle = await panel.locator('.message-window-resize').boundingBox();
          await drag(handle.x + 8, handle.y + 8, targetWidth - size.width);
          assert.equal(Math.round((await panel.boundingBox()).width), targetWidth);
        };
        const otherSource = page.locator(`.message-card[data-id="${otherMessage}"]`);
        const empty = await popOut(otherMessage, otherSource);
        await empty.getByRole('button', { name: 'Add emoji reaction' }).waitFor();
        for (const panelWidth of [560, 288]) {
          await resize(empty, panelWidth);
          assert.equal(await empty.locator('.emoji-chip:visible').count(), 0);
          assert.equal(await empty.getByRole('button', { name: 'Reply', exact: true }).isVisible(), true);
          await empty.locator('.message-window-footer').screenshot({ path: join(output, label + '-empty-footer-' + panelWidth + '.png') });
        }
        await empty.locator('.message-window-close').click();
        await empty.waitFor({ state: 'detached' });
        const window = await popOut(message, card);
        const footer = window.locator('.message-window-footer');
        const windowRocket = footer.locator('[data-emoji="🚀"]');
        await footer.getByRole('button', { name: 'Add emoji reaction' }).waitFor();
        await footer.getByRole('button', { name: 'Reply', exact: true }).waitFor();
        await windowRocket.and(window.locator('[aria-pressed="true"]')).waitFor();
        assert.equal(await window.locator('[data-emoji="🚀"]:visible').count(), 1);
        await windowRocket.click();
        await windowRocket.and(window.locator('[aria-pressed="false"]')).waitFor();
        await react('🎉', '-window-party');
        await footer.locator('[data-emoji="🎉"]').waitFor();
        for (const panelWidth of [560, 288]) {
          await resize(window, panelWidth);
          assert.equal(await window.locator('.emoji-chip:visible').count(), 2);
          const thumbNames = footer.locator('[data-thumb-chip] .reaction-who');
          assert.equal(await thumbNames.textContent(), 'Cynthia, You');
          assert.equal(await thumbNames.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
          assert.equal(await footer.locator('.message-window-footer-actions').evaluate(node =>
            node.scrollWidth <= node.clientWidth + 1), true);
          await footer.screenshot({ path: join(output, label + '-footer-' + panelWidth + '.png') });
        }
        const extraReactions = ['❤️', '🎈', '⭐', '🍀', '👋', '🧁', '💡', '🪴'];
        for (const emoji of extraReactions) await react(emoji, '-window-react-' + emoji);
        await footer.locator('[data-emoji="🪴"]').waitFor();
        for (const panelWidth of [288, 560]) {
          await resize(window, panelWidth);
          assert.equal(await window.locator('.emoji-chip:visible').count(), 2 + extraReactions.length);
          const chipRows = await footer.locator('.emoji-chip').evaluateAll(chips =>
            new Set(chips.map(chip => Math.round(chip.getBoundingClientRect().top))).size);
          if (panelWidth === 288) assert.ok(chipRows > 1, 'the narrow reaction group wraps');
          assert.equal(await footer.locator('.message-window-footer-actions').evaluate(node => {
            const bottom = node.querySelector('.message-window-reply').getBoundingClientRect().bottom;
            return node.scrollWidth <= node.clientWidth + 1 &&
              Math.abs(bottom - node.getBoundingClientRect().bottom) <= 1;
          }), true);
          await footer.screenshot({ path: join(output, label + '-wrapped-footer-' + panelWidth + '.png') });
        }
        await window.locator('.message-window-close').click();
        await window.waitFor({ state: 'detached' });
        await add.waitFor();
      }
      const otherCard = page.locator(`.message-card[data-id="${otherMessage}"]`);
      await add.scrollIntoViewIfNeeded();
      await press(add);
      await input.waitFor();
      await press(otherCard.locator('.message-preview'));
      await picker.waitFor({ state: 'hidden' });
      assert.equal(await otherCard.locator('.card-reply-composer').count(), 0, 'dismissing the picker leaves the other card idle');
      assert.equal(await page.locator('#reader').evaluate(node => node.open), false, 'the dismissal does not open Reader');
      await page.screenshot({ path: join(output, label + '-picker-dismissed.png') });
      assert.deepEqual(errors, []);
      completed.push(label);
      console.log(label);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify({ completed, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
