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
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'frameless-workshop';
  const longName = 'Bartholomew Alexander Montgomery Sinclair';
  assert.equal(longName.length, 41);
  await control({ method: 'actor_name', actor_id: agent, name: longName });
  const themes = ['light', 'dark'];
  const notesTopics = themes.map(theme => 'frameless-long-workshop-' + theme);
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Workshop plans' },
    ...notesTopics.map(id => ({ id, title: 'Workshop notes' })),
  ] });
  const joined = new Set();
  let serial = 0;
  const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
  async function post(sender, body, parent, destination = topic, postArgs = {}) {
    const join = !joined.has(destination);
    joined.add(destination);
    const receipt = await control({ method: 'agent_message', topic_id: destination, sender, join,
      operation_id: 'frameless-' + ++serial, whole_topic: true, body, post_args: parent ? {
        reply_to: parent, ...postArgs, ...(sender === agent && { reply_without_quote: 'The reply concerns the workshop.' }),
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
      const pop = coverRootCard.locator('.message-reactions').getByRole('button', { name: 'Pop out message', exact: true });
      await pop.waitFor();
      assert.equal(await pop.getAttribute('title'), 'Pop out (drag the header too)');
      assert.equal(await toolbar.getByRole('button', { name: 'Pop out message' }).count(), 0);
      assert.equal(await author.locator('.message-pop-out').count(), 0);
      const dossier = stack.locator(':scope > .stack-tools');
      assert.equal(await dossier.locator('.message-pop-out').count(), 0, 'coverless dossier has no whole-dossier pop-out');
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
      assert.ok(insets.every(([a, b]) => a === left && b === right), JSON.stringify(insets));
      const footer = panel.locator('.message-window-footer');
      const thumb = footer.getByRole('button', { name: /Thumbs-up/ });
      const reply = footer.getByRole('button', { name: 'Reply', exact: true });
      for (const action of [thumb, reply]) {
        const box = await action.boundingBox();
        assert.equal(box.width, 32);
        assert.equal(box.height, 32);
      }
      async function dragTopBand(window, row, kind, width) {
        const label = `${theme} ${kind} ${width}`;
        const points = [
          ['top left', async box => ({ x: box.x + 8, y: box.y + 2 })],
          ['top right', async box => ({ x: box.x + box.width - 8, y: box.y + 2 })],
          ['between controls', async () => {
            const left = await row.locator(kind === 'message' ? '.card-star' : '.cover-refresh-glyph').boundingBox();
            const right = await row.locator(kind === 'message' ? '.message-window-update' : '.message-window-more').boundingBox();
            assert.ok(left && right && left.x + left.width < right.x, label + ' has a gap between controls');
            return { x: (left.x + left.width + right.x) / 2, y: right.y + right.height / 2 };
          }],
        ];
        for (const [point, locate] of points) {
          const before = await window.boundingBox();
          const { x, y } = await locate(before);
          const hit = await page.evaluate(({ x, y }) => {
            const target = document.elementFromPoint(x, y);
            return Boolean(target?.closest('.message-window')) && !target.closest('button, a, input, .card-star');
          }, { x, y });
          assert.ok(hit, `${label} ${point} hits a non-control pixel`);
          const dx = before.x > 640 ? -28 : 28;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y + 12, { steps: 6 });
          await page.mouse.up();
          const after = await window.boundingBox();
          assert.ok(Math.abs(after.x - before.x - dx) <= 1 && Math.abs(after.y - before.y - 12) <= 1,
            `${label} ${point} moves the window, actual (${after.x - before.x}, ${after.y - before.y})`);
        }
        console.log(`PASS ${label} top corners and control gap`);
      }
      async function captureHeaders(window, kind, rootId) {
        for (const width of [400, 288]) {
          const before = await window.boundingBox();
          const resize = await window.locator('.message-window-resize').boundingBox();
          if (Math.round(before.width) !== width) {
            await page.mouse.move(resize.x + 8, resize.y + 8);
            await page.mouse.down();
            await page.mouse.move(resize.x + 8 + width - before.width, resize.y + 8, { steps: 8 });
            await page.mouse.up();
          }
          assert.equal(Math.round((await window.boundingBox()).width), width);
          const row = window.locator('.message-window-header');
          const actions = row.locator('.message-window-actions');
          const glyphs = () => actions.locator(':scope > button:visible, :scope > span:not([hidden]) > button:visible')
            .allTextContents();
          assert.deepEqual(await glyphs(), ['↻', '⋯', '✕'], kind + ' open action order');
          await dragTopBand(window, row, kind, width);
          if (kind === 'message') {
            const star = row.locator('.card-star');
            const beforeStar = await window.boundingBox();
            const hit = await star.boundingBox();
            await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
            await page.mouse.down();
            await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2 + 36, { steps: 6 });
            assert.equal((await window.boundingBox()).y, beforeStar.y, 'the star does not start a drag');
            await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2, { steps: 6 });
            for (const starred of [true, false]) {
              const receipt = page.waitForResponse(response => {
                try { return response.request().postDataJSON()?.kind === 'message.star'; }
                catch { return false; }
              });
              const [response] = await Promise.all([receipt, starred ? page.mouse.up() : star.click()]);
              const command = response.request().postDataJSON();
              assert.equal(command.target.message_id, rootId);
              assert.equal(command.args.starred, starred);
              assert.equal((await response.json()).status, 'committed');
            }
          }
          const close = row.getByRole('button', { name: 'Close (Esc)' });
          const closeBox = await close.boundingBox();
          const moreBox = await row.locator('.message-window-more').boundingBox();
          assert.equal(moreBox.y, closeBox.y, 'More and Close share a row');
          const writer = row.locator(kind === 'message' ? '.author-name' : '.cover-keeper');
          assert.equal(await writer.textContent(), longName);
          if (width === 288) {
            assert.ok(await writer.evaluate(node => node.scrollWidth > node.clientWidth));
            if (kind === 'message') {
              const time = row.locator('.message-time');
              assert.ok(await time.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
              assert.ok(await row.getByRole('button', { name: 'Star for me' }).isVisible());
              assert.equal(await row.locator('.message-window-cue:visible, .replied-mark:visible').count(), 0);
            }
          }
          await window.screenshot({ path: join(output, theme + '-' + kind + '-' + width + '-open.png') });
          const fold = row.locator(kind === 'message' ? 'time' : '.cover-keeper');
          await fold.click();
          await window.getByRole('button', { name: /Expand .* window/ }).waitFor();
          assert.deepEqual(await glyphs(), ['⋯', '✕'], kind + ' folded action order');
          assert.ok((await close.boundingBox()).x > (await window.boundingBox()).x + width * .8, 'Close stays at the right when folded');
          await post(agent, 'There is a new detail about the workshop.', rootId, topic, { intent: 'tell', addressees: [actor] });
          await window.locator('.message-window-new').filter({ hasText: /^1 new$/ }).waitFor();
          await window.screenshot({ path: join(output, theme + '-' + kind + '-' + width + '-folded.png') });
          const more = row.locator('.message-window-more');
          await more.click();
          const menu = page.locator('.message-menu-list');
          await menu.getByRole('menuitem', { name: 'Ask for update', exact: true }).waitFor();
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
          await window.getByRole('button', { name: /Expand .* window/ }).click();
        }
      }
      await captureHeaders(panel, 'message', message);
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
      const back = panel.getByRole('button', { name: 'Close (Esc)', exact: true });
      assert.equal(await back.textContent(), '✕');
      assert.equal(await back.getAttribute('title'), 'Close (Esc)');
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
      await panel.waitFor({ state: 'detached' });

      const cover = page.locator(`[data-cover-window-source="${root}"]`);
      await cover.hover();
      const coverPop = cover.getByRole('button', { name: 'Pop out cover', exact: true });
      assert.equal(await coverPop.evaluate(node => node.nextElementSibling.textContent), '⋯');
      await page.screenshot({ path: join(output, theme + '-cover-toolbar.png') });
      await coverPop.press('Enter');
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
      await captureHeaders(coverPanel, 'cover', root);
      await page.screenshot({ path: join(output, theme + '-cover.png') });
      await coverPanel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await coverPanel.waitFor({ state: 'detached' });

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
      const longHeader = await longPanel.locator('.message-window-header').boundingBox();
      assert.ok(Math.abs(longHeader.y + longHeader.height - viewportBox.y) <= 1,
        'the long card keeps its header flush above the scrolling words');
      await page.screenshot({ path: join(output, theme + '-long.png') });
      await longPanel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      assert.deepEqual(await longCard.evaluate(card => ({ height: card.style.maxHeight, overflow: getComputedStyle(card).overflowY })), feedCap);
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
