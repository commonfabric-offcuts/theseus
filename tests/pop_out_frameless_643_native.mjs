import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  const topic = 'frameless-workshop';
  const themes = ['light', 'dark'];
  const notesTopics = themes.map(theme => 'frameless-long-workshop-' + theme);
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Workshop plans' },
    ...notesTopics.map(id => ({ id, title: 'Workshop notes' })),
  ] });
  const joined = new Set();
  let serial = 0;
  const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
  async function post(sender, body, parent, destination = topic) {
    const join = !joined.has(destination);
    joined.add(destination);
    const receipt = await control({ method: 'agent_message', topic_id: destination, sender, join,
      operation_id: 'frameless-' + ++serial, whole_topic: true, body, post_args: parent ? {
        reply_to: parent, ...(sender === agent && { reply_without_quote: 'The reply concerns the workshop.' }),
      } : { divergence_reason: 'A separate fixture dossier.' } });
    return committed(receipt).message_id;
  }
  const message = await post(agent, 'The workshop opens at nine. Please leave the front door unlocked.');
  const first = await post('person', 'I can be there at eight-thirty to set up.', message);
  const second = await post(agent, 'I’ll leave the signs and name tags by the entrance.', message);
  const root = await post(agent, 'Workshop reception');
  await control({ method: 'stack_act', sender: agent, operation_id: 'frameless-cover', kind: 'stack.cover',
    message_id: root, args: { stands: 'The reception table is ready. Volunteers will meet at the main entrance.' } }).then(committed);

  const longWords = Array.from({ length: 70 }, (_, i) =>
    `Workshop detail ${i + 1}. Please check the agenda with the registration desk.`).join('\n\n');
  const longCases = new Map();
  for (const longTopic of notesTopics) {
    const notes = await post(agent, 'Notes from the workshop.', null, longTopic);
    const long = await post(agent, longWords, notes, longTopic);
    await post(agent, 'The workshop has ended.', notes, longTopic);
    longCases.set(longTopic, { notes, long });
  }

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const theme of themes) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme, reducedMotion: theme === 'light' ? 'reduce' : 'no-preference' });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const problems = [];
      page.on('pageerror', error => problems.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const source = page.locator(`#messages .message-card[data-id="${message}"]`);
      const stack = page.locator(`.reply-stack[data-stack="${message}"]`);
      const coverRootCard = page.locator(`#messages .message-card[data-id="${root}"]`);
      const author = coverRootCard.locator(':scope > .message-author');
      await author.hover();
      const toolbar = page.getByRole('toolbar', { name: 'This message' });
      const pop = toolbar.getByRole('button', { name: 'Pop out message' });
      await pop.waitFor();
      assert.equal(await pop.getAttribute('title'), 'Pop out (drag the header too)');
      assert.equal(await pop.evaluate(node => node.nextElementSibling.dataset.act), 'more');
      assert.equal(await author.locator('.message-pop-out').count(), 0);
      const dossier = stack.locator(':scope > .stack-tools');
      assert.equal(await dossier.getByRole('button', { name: 'Pop out message' }).count(), 1);
      await page.screenshot({ path: join(output, theme + '-message-toolbar.png') });
      const handle = source.locator(':scope > .message-author:visible, :scope > .stack-head > .stack-tab-title:visible').first();
      const bounds = await handle.boundingBox();
      assert.ok(bounds);
      await page.mouse.move(bounds.x + 12, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(850, 170, { steps: 8 });
      const panel = page.locator(`[data-window-message="${message}"]`);
      assert.equal(await panel.evaluate(node => getComputedStyle(node).opacity), '0.85');
      await page.mouse.up();
      assert.equal(await panel.evaluate(node => getComputedStyle(node).opacity), '1');
      const header = panel.locator('.message-window-header');
      try { await panel.locator(`.message-card[data-id="${first}"]`).waitFor(); }
      catch (error) {
        console.error({ first, second, problems, panels: await page.locator('.message-window').evaluateAll(panels =>
          panels.map(panel => ({ attrs: { ...panel.dataset }, rect: panel.getBoundingClientRect().toJSON(),
            cards: [...panel.querySelectorAll('.message-card')].map(card => [card.dataset.id, card.hidden]),
            text: panel.textContent.slice(0, 400) }))) });
        throw error;
      }
      await panel.locator(`.message-card[data-id="${second}"]`).waitFor();
      assert.ok(await header.evaluate(node => node.classList.contains('message-author')));
      const insets = await panel.locator('[data-floating-entry]').evaluateAll(entries => entries.map(entry => {
        const body = entry.parentElement.getBoundingClientRect();
        const item = entry.getBoundingClientRect();
        return [Math.round(item.left - body.left), Math.round(body.left + entry.parentElement.clientWidth - item.right)];
      }));
      const [left, right] = insets[0];
      assert.ok(left > 0 && Math.abs(left - right) <= 1, JSON.stringify(insets));
      assert.deepEqual(insets, [insets[0], insets[0], insets[0]]);
      const footer = panel.locator('.message-window-footer');
      const thumb = footer.getByRole('button', { name: /Thumbs-up/ });
      const reply = footer.getByRole('button', { name: 'Reply', exact: true });
      for (const action of [thumb, reply]) {
        const box = await action.boundingBox();
        assert.equal(box.width, 32);
        assert.equal(box.height, 32);
      }
      await page.screenshot({ path: join(output, theme + '-message.png') });
      await header.locator('time').click();
      assert.equal(await panel.getAttribute('data-folded'), 'true');
      const foldedTitle = panel.getByRole('button', { name: 'Expand message window', exact: true });
      await foldedTitle.click();
      await panel.getByRole('button', { name: 'Fold message window', exact: true }).press('Enter');
      assert.equal(await panel.getAttribute('data-folded'), 'true');
      await page.screenshot({ path: join(output, theme + '-folded.png') });
      const expand = panel.getByRole('button', { name: 'Expand message window', exact: true });
      assert.equal(await expand.evaluate(node => document.activeElement === node), true);
      const back = panel.getByRole('button', { name: 'Bring back (Esc)', exact: true });
      assert.equal(await back.textContent(), '↙');
      assert.equal(await back.getAttribute('title'), 'Bring back (Esc)');
      if (theme === 'dark') {
        await expand.click();
        const posted = kind => page.waitForResponse(response => response.request().method() === 'POST' &&
          response.request().postDataJSON()?.kind === kind);
        for (const on of [true, false, true, false]) {
          const saved = posted('message.thumb');
          await thumb.click();
          assert.equal((await (await saved).json()).status, 'committed');
          await thumb.and(page.locator(`[aria-pressed="${on}"]:not([aria-busy=true])`)).waitFor();
          if (on) assert.equal(await thumb.locator('.reaction-number').textContent(), '1');
        }
        const headerMore = header.locator('.message-window-more');
        await headerMore.hover();
        await headerMore.click();
        const more = page.locator('.message-menu-list');
        await more.waitFor();
        await page.keyboard.press('Escape');
        await more.waitFor({ state: 'hidden' });
        const field = footer.getByRole('textbox', { name: 'Reply', exact: true });
        await reply.click();
        await field.waitFor();
        assert.ok(await field.evaluate(node => node === document.activeElement));
        await field.press('Escape');
        await reply.waitFor();
        await reply.click();
        await field.fill('I added the welcome signs.');
        const sent = posted('message.send');
        await field.press('Meta+Enter');
        assert.equal((await (await sent).json()).status, 'committed');
        await reply.waitFor();
        await panel.getByText('I added the welcome signs.', { exact: true }).waitFor();
      }
      await back.click();

      const cover = page.locator(`[data-cover-window-source="${root}"]`);
      await cover.hover();
      const coverPop = cover.getByRole('button', { name: 'Pop out cover', exact: true });
      assert.equal(await coverPop.evaluate(node => node.nextElementSibling.textContent), '⋯');
      await page.screenshot({ path: join(output, theme + '-cover-toolbar.png') });
      await coverPop.click();
      const coverPanel = page.locator(`[data-window-cover="${root}"]`);
      const coverHeader = coverPanel.locator('.dossier-cover .message-window-header');
      await coverHeader.waitFor();
      assert.equal(await coverPanel.getByRole('button', { name: 'Pop out cover' }).count(), 0);
      const coverBox = await coverHeader.boundingBox();
      await page.mouse.move(coverBox.x + 12, coverBox.y + coverBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(coverBox.x - 45, coverBox.y + coverBox.height / 2 + 24, { steps: 5 });
      assert.equal(await coverPanel.evaluate(node => getComputedStyle(node).opacity), '0.85');
      await page.mouse.up();
      assert.equal(await coverPanel.evaluate(node => getComputedStyle(node).opacity), '1');
      await page.screenshot({ path: join(output, theme + '-cover.png') });

      const longTopic = 'frameless-long-workshop-' + theme;
      const { notes, long } = longCases.get(longTopic);
      await page.goto(`${origin}/?topic=${longTopic}&message=${notes}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      const longCard = page.locator(`#messages .message-card[data-id="${long}"]`);
      const longAuthor = longCard.locator(':scope > .message-author');
      await longAuthor.hover();
      await longCard.and(page.locator('.scroll-in-place')).waitFor();
      const feedCap = await longCard.evaluate(card => ({ height: card.style.maxHeight, overflow: getComputedStyle(card).overflowY }));
      assert.equal(feedCap.overflow, 'auto');
      const sourceBox = await longAuthor.boundingBox();
      await page.mouse.move(sourceBox.x + 12, sourceBox.y + sourceBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(880, 135, { steps: 8 });
      await page.mouse.up();
      const longPanel = page.locator(`[data-window-message="${long}"]`);
      const viewport = longPanel.locator('.message-window-body');
      const inside = viewport.locator('.message-card');
      assert.match(await inside.textContent(), /Workshop detail 70/);
      assert.equal(await inside.evaluate(card => getComputedStyle(card).overflowY), 'visible');
      const viewportBox = await viewport.boundingBox();
      await page.mouse.move(viewportBox.x + 26, viewportBox.y + viewportBox.height / 2);
      await page.mouse.wheel(0, 530);
      await page.waitForFunction(id => document.querySelector(`[data-window-message="${id}"] .message-window-body`).scrollTop > 0, long);
      assert.equal(await inside.evaluate(card => card.scrollTop), 0);
      const longHeader = longPanel.locator('.message-window-header');
      assert.ok((await longHeader.boundingBox()).y >= viewportBox.y - 1, 'the long card keeps its header above the words');
      await page.screenshot({ path: join(output, theme + '-long.png') });
      await longPanel.getByRole('button', { name: 'Bring back (Esc)', exact: true }).click();
      assert.deepEqual(await longCard.evaluate(card => ({ height: card.style.maxHeight, overflow: getComputedStyle(card).overflowY })), feedCap);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
