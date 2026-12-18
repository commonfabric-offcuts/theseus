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
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) {
    const phone = width === 390, label = `${width}-${look}`;
    const colorScheme = look === 'black' ? 'dark' : 'light';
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
    const person = await control({ method: 'emoji_reactor', topic_id: topic, register: label === '390-paper' });
    for (const sender of [person, actor]) {
      const receipt = await control({ method: 'agent_thumb', sender, message_id: message, operation_id: topic + '-thumb-' + sender });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    }
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone,
      colorScheme, reducedMotion: 'reduce' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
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
      }
      await press(add);
      const picker = page.getByRole('dialog', { name: 'Add emoji reaction' });
      const input = picker.getByRole('searchbox', { name: 'Search emoji' });
      const search = picker.getByRole('button', { name: 'Search emoji', exact: true });
      const frequent = picker.locator('.emoji-picker-group').first().locator('.emoji-choice');
      try { await picker.locator('button[aria-label="Flags"]:enabled').waitFor(); }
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
      assert.equal(await input.isVisible(), false);
      assert.equal(await picker.locator('.emoji-category').count(), 10);
      assert.equal(await frequent.count(), 8);
      const frequentTab = picker.getByRole('button', { name: 'Frequent', exact: true });
      const animals = picker.getByRole('button', { name: 'Animals & Nature', exact: true });
      const tabStyle = tab => tab.locator('.emoji-category-icon').evaluate(node => {
        const { filter, opacity } = getComputedStyle(node);
        return [filter, opacity];
      });
      assert.deepEqual(await tabStyle(frequentTab), ['none', '1']);
      assert.deepEqual(await tabStyle(animals), ['grayscale(1)', '0.5']);
      assert.equal(await search.locator('svg[data-glyph="search"] path[stroke="currentColor"]').count(), 1);
      assert.equal(await search.evaluate(node => getComputedStyle(node).color),
        await picker.locator('.emoji-picker-heading').first().evaluate(node => getComputedStyle(node).color));
      const pickerBox = await picker.boundingBox(), cell = await frequent.first().boundingBox();
      assert.ok(pickerBox.x >= 0 && pickerBox.y >= 0 && pickerBox.x + pickerBox.width <= width + 1 &&
        pickerBox.y + pickerBox.height <= 851, 'picker fits in the viewport');
      if (phone) {
        assert.ok(Math.abs(pickerBox.y + pickerBox.height - 850) <= 1, 'sheet reaches the phone bottom edge');
        assert.ok(cell.width >= 44 && cell.height >= 44, JSON.stringify(cell));
        assert.equal(await picker.evaluate(node => node.contains(document.activeElement)), false, 'opening a sheet leaves focus outside');
      } else {
        assert.equal(await frequent.first().evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('ArrowRight');
        assert.equal(await frequent.nth(1).evaluate(node => node === document.activeElement), true);
      }
      await picker.screenshot({ path: join(output, label + '-picker.png') });
      if (!phone) {
        await animals.hover();
        assert.deepEqual(await tabStyle(animals), ['none', '1']);
      }
      await press(animals);
      assert.equal(await animals.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await tabStyle(animals), ['none', '1']);
      assert.ok(await picker.locator('.emoji-picker-scroll').evaluate(node => node.scrollTop > 0));
      await press(frequentTab);
      if (phone) {
        await press(search);
        await add.evaluate(node => {
          // Model the background scroll and changed anchor rectangle that
          // opening a physical phone keyboard can cause.
          node.style.translate = '0 -24px';
          document.dispatchEvent(new Event('scroll'));
          node.style.removeProperty('translate');
        });
        assert.equal(await picker.isVisible(), true, 'a sheet stays open when its anchor moves');
        assert.equal(await frequent.first().isVisible(), true, 'blank search keeps the browse grid');
      } else {
        await press(search);
        assert.equal(await frequent.first().isVisible(), true, 'blank search keeps the browse grid');
        await page.keyboard.press('ArrowDown');
        assert.equal(await frequent.first().evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Escape');
        await page.keyboard.press('t');
        assert.equal(await input.inputValue(), 't');
      }
      assert.equal(await input.evaluate(node => node === document.activeElement), true);
      await input.fill('tada');
      const party = picker.locator('.emoji-choices:visible [data-emoji="🎉"]');
      await party.waitFor();
      assert.equal(await picker.locator('.emoji-choice:visible').count(), 1, 'finds a CLDR word absent from the name');
      assert.equal(await picker.getByRole('heading', { name: 'Results · 1', exact: true }).isVisible(), true);
      await picker.screenshot({ path: join(output, label + '-search.png') });
      const routePath = '**/api/command';
      const adding = Promise.withResolvers(), removing = Promise.withResolvers();
      const hold = async route => {
        const command = route.request().postDataJSON();
        if (command?.kind === 'message.react' && command.args.emoji === '🎉') {
          await (command.args.reacted ? adding : removing).promise;
        }
        return route.continue();
      };
      const openSearch = async query => {
        await press(add);
        await press(search);
        await input.fill(query);
      };
      const checkSaving = async (pressed, count) => {
        await openSearch('tada');
        const saving = party.and(picker.locator('[aria-disabled=true][data-emoji-saving]'));
        await saving.waitFor();
        assert.equal(await saving.getAttribute('aria-pressed'), String(pressed));
        assert.equal(await saving.evaluate(node => getComputedStyle(node, '::after').opacity), '0.4');
        await picker.screenshot({ path: join(output, label + '-saving-' + count + '.png') });
        const hit = await saving.boundingBox();
        assert.ok(hit);
        const x = hit.x + hit.width / 2, y = hit.y + hit.height / 2;
        if (phone) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        assert.equal(await picker.isVisible(), true, 'a blocked press keeps the picker open');
        assert.equal(writes.length, count, 'a blocked press sends no extra reaction');
      };
      await page.route(routePath, hold);
      const authored = card.locator('[data-emoji="🎉"][aria-pressed="true"]');
      try {
        if (phone) await press(party);
        else {
          await page.keyboard.press('ArrowDown');
          assert.equal(await party.evaluate(node => node === document.activeElement), true);
          await page.keyboard.press('Enter');
        }
        await picker.waitFor({ state: 'hidden' });
        await authored.waitFor();
        assert.equal(await authored.getAttribute('aria-busy'), 'true');
        await authored.and(card.locator('[data-emoji-pending]')).waitFor();
        await checkSaving(true, 1);
        adding.resolve();
        await authored.and(card.locator('[aria-busy=false]')).waitFor();
        assert.match(await authored.textContent(), /You$/);
        await press(party.and(picker.locator('[aria-disabled=false][aria-pressed=true]')));
        await picker.waitFor({ state: 'hidden' });
        await authored.waitFor({ state: 'detached' });
        await checkSaving(false, 2);
        removing.resolve();
        await party.and(picker.locator('[aria-disabled=false][aria-pressed=false]')).waitFor();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'hidden' });
      } finally {
        adding.resolve();
        removing.resolve();
        await page.unrouteAll({ behavior: 'wait' });
      }
      assert.deepEqual(writes.map(command => [command.args.emoji, command.args.reacted, command.expected.emoji_revision]),
        [['🎉', true, 0], ['🎉', false, 1]]);
      const refusal = Promise.withResolvers();
      const reject = async route => {
        const command = route.request().postDataJSON();
        if (command?.kind !== 'message.react' || command.args.emoji !== '🦊') return route.continue();
        await refusal.promise;
        return route.fulfill({ json: { instance_id: command.instance_id, operation_id: command.operation_id,
          kind: command.kind, recorded: false, status: 'rejected', result: null, affected: [],
          error: { code: 'FORBIDDEN', message: 'The fixture refused this reaction.', retryable: false } } });
      };
      await page.route(routePath, reject);
      try {
        await press(add);
        await press(search);
        await input.fill('fox');
        await press(picker.locator('.emoji-choices:visible [data-emoji="🦊"]'));
        await card.locator('[data-emoji="🦊"][aria-busy=true]').waitFor();
        refusal.resolve();
        await page.getByText("Couldn't add 🦊. Try again", { exact: true }).waitFor();
        assert.equal(await card.locator('[data-emoji="🦊"]').count(), 0);
      } finally {
        refusal.resolve();
        await page.unrouteAll({ behavior: 'wait' });
      }
      for (const initiallySelected of [false, true]) {
        if (initiallySelected) {
          await openSearch('tada');
          await press(party);
          await authored.and(card.locator('[aria-busy=false]')).waitFor();
        }
        // Model a committed receipt followed by an interrupted read. Do not
        // update the fixture's read state or send an independent live update.
        const requests = [];
        const interruptedAfter = new Set();
        const loseRead = route => {
          const query = route.request().postDataJSON();
          if (query.name !== 'reactions' || query.args.message_id !== message) return route.continue();
          if (requests.length) interruptedAfter.add(requests.at(-1).operation_id);
          return route.fulfill({ json: { error: { code: 'INTERRUPTED', message: 'The fixture lost the reaction read.' } } });
        };
        const write = route => {
          const command = route.request().postDataJSON();
          if (command?.kind !== 'message.react' || command.args.emoji !== '🎉' ||
              command.target.message_id !== message) return route.continue();
          requests.push(command);
          const receipt = { instance_id: command.instance_id, operation_id: command.operation_id, kind: command.kind };
          if (requests.length === 1) {
            return route.fulfill({ json: { ...receipt, recorded: true, status: 'committed',
              result: { message_id: message, emoji: '🎉', reacted: command.args.reacted, emoji_revision: command.expected.emoji_revision + 1 } } });
          }
          return route.fulfill({ json: { ...receipt, recorded: true, status: 'rejected', result: null, affected: [],
            error: { code: 'FORBIDDEN', message: 'The fixture refused this reaction.', retryable: false } } });
        };
        await page.route('**/api/view', loseRead);
        await page.route(routePath, write);
        try {
          await openSearch('tada');
          await press(party.and(picker.locator(`[aria-disabled=false][aria-pressed="${initiallySelected}"]`)));
          await picker.waitFor({ state: 'hidden' });
          await openSearch('tada');
          await press(party.and(picker.locator(`[aria-disabled=false][aria-pressed="${!initiallySelected}"]`)));
          const verb = initiallySelected ? 'add' : 'remove';
          await page.getByText(`Couldn't ${verb} 🎉. Try again`, { exact: true }).waitFor();
          assert.equal(await authored.count(), Number(!initiallySelected), 'the last confirmed state is restored');
          assert.deepEqual(requests.map(command => command.args.reacted), [!initiallySelected, initiallySelected]);
          assert.equal(requests[1].expected.emoji_revision, requests[0].expected.emoji_revision + 1);
          assert.deepEqual(interruptedAfter, new Set(requests.map(command => command.operation_id)));
        } finally {
          await page.unrouteAll({ behavior: 'wait' });
        }
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
      }
      await openSearch('tada');
      await press(party.and(picker.locator('[aria-pressed=true]')));
      await authored.waitFor({ state: 'detached' });
      await press(add);
      await press(search);
      await input.waitFor();
      await input.fill('no matching emoji words');
      await picker.getByText('No matching emoji', { exact: true }).waitFor();
      await input.fill('');
      assert.equal(await frequent.first().isVisible(), true, 'erasing the query restores browsing');
      await page.keyboard.press('Escape');
      assert.equal(await input.isVisible(), false);
      assert.equal(await picker.isVisible(), true);
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      assert.equal(await add.evaluate(node => node === node.ownerDocument.activeElement), true);
      const words = card.locator('.message-preview.formatted');
      await press(words);
      await card.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true }).waitFor();
      await press(words);
      const reader = page.locator('#reader[open]');
      await reader.waitFor();
      await reader.locator('#reader-emoji [data-emoji="🚀"]').waitFor();
      assert.equal(await reader.locator('#thumb-source').getAttribute('aria-pressed'), 'true');
      await press(reader.locator('#reader-emoji .emoji-add'));
      await press(picker.locator('.emoji-picker-group').first().locator('[data-emoji="🚀"]'));
      await reader.locator('#reader-emoji [data-emoji="🚀"][aria-pressed="true"]').waitFor();
      await reader.locator('#reader-emoji [data-emoji="🚀"][aria-busy=false]').waitFor();
      await picker.waitFor({ state: 'hidden' });
      await press(reader.locator('#reader-close'));
      await reader.waitFor({ state: 'hidden' });
      if (!phone) {
        const popOut = async (id, source) => {
          await source.locator(':scope > .message-author').hover();
          await source.getByRole('button', { name: 'Pop out message', exact: true }).click();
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
      await picker.waitFor();
      const routeBeforeDismiss = page.url();
      if (phone) {
        const agents = await page.locator('a:visible, button:visible').filter({ hasText: /^Agents$/ }).first().boundingBox();
        assert.ok(agents);
        await page.touchscreen.tap(agents.x + agents.width / 2, agents.y + agents.height / 2);
      } else {
        await press(otherCard.locator('.message-preview.formatted'));
      }
      await picker.waitFor({ state: 'hidden' });
      assert.equal(page.url(), routeBeforeDismiss, 'dismissing the sheet does not follow the link behind it');
      assert.equal(await otherCard.locator('.card-reply-composer').count(), 0, 'dismissing the picker leaves the other card idle');
      assert.equal(await page.locator('#reader').evaluate(node => node.open), false, 'the dismissal does not open Reader');
      await page.screenshot({ path: join(output, label + '-picker-dismissed.png') });
      if (phone && engine === 'chromium') {
        // Finish with the CDP hold. Chrome's next Playwright tap after that
        // separate touch sequence does not produce a click on the control.
        const touch = await context.newCDPSession(page);
        await rocket.scrollIntoViewIfNeeded();
        const bounds = await rocket.boundingBox();
        const hit = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const count = writes.length;
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [hit] });
        try { await page.locator('.reaction-names-popover').waitFor(); }
        finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(writes.length, count, 'holding shows names and does not react');
        await touch.detach();
      }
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
