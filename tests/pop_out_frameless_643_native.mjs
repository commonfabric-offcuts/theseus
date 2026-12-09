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
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
  let serial = 0;
  const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
  async function post(sender, body, parent) {
    const receipt = await control({ method: 'agent_message', topic_id: topic, sender, join: serial === 0,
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

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const theme of ['light', 'dark']) {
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
      await page.screenshot({ path: join(output, theme + '-message.png') });
      const fold = panel.getByRole('button', { name: 'Fold message window', exact: true });
      await fold.click();
      assert.equal(await panel.getAttribute('data-folded'), 'true');
      await page.screenshot({ path: join(output, theme + '-folded.png') });
      const expand = panel.getByRole('button', { name: 'Expand message window', exact: true });
      assert.equal(await expand.evaluate(node => document.activeElement === node), true);
      const back = panel.getByRole('button', { name: 'Bring back (Esc)', exact: true });
      assert.equal(await back.textContent(), '↙');
      assert.equal(await back.getAttribute('title'), 'Bring back (Esc)');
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
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
