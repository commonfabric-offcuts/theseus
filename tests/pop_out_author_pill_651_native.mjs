import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
try {
  for (const theme of only ? [only] : ['light', 'dark']) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(8000);
      const { origin } = await fixture.control({ method: 'ready' });
      const sources = await fixture.control({ method: 'agent-card-waits' });
      const personId = await fixture.control({ method: 'unchanged-outcomes' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();

      async function pop(source) {
        await source.locator(':scope > .message-author').hover();
        await page.getByRole('toolbar', { name: 'This message' })
          .getByRole('button', { name: 'Pop out message' }).click();
        return page.locator('.message-window').filter({ has: source });
      }

      const agentSource = page.locator(`.message-card[data-id="${sources.first}"]`);
      const panel = await pop(agentSource);
      const pill = agentSource.locator('.author-name');
      const card = page.locator('[data-window-agent-card]');
      await pill.click();
      await card.locator('.agent-card-status').waitFor();
      await card.getByRole('heading', { name: 'For you · 3', exact: true }).waitFor();
      await card.locator('.agent-card-wait-source').filter({ hasText: 'When should this ship?' }).waitFor();
      assert.equal(await card.getByRole('button', { name: 'All 3 ›', exact: true }).count(), 1);
      assert.match(await card.locator('.agent-card-wait-meta').innerText(), /^Question · When should this ship\?/);
      assert.ok(await card.evaluate(element => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
      }), 'the popover fits in the viewport');
      await page.screenshot({ path: join(output, theme + '-agent-card.png') });

      await page.keyboard.press('Escape');
      await card.waitFor({ state: 'detached' });
      assert.equal(await panel.count(), 1, 'Escape leaves the window open');
      assert.equal(await pill.evaluate(element => element === document.activeElement), true);

      await pill.press('Enter');
      await card.getByRole('heading', { name: 'For you · 3', exact: true }).waitFor();
      await page.mouse.click(5, 5);
      await card.waitFor({ state: 'detached' });
      const before = await panel.boundingBox();
      const anchor = await pill.boundingBox();
      const x = anchor.x + anchor.width / 2, y = anchor.y + anchor.height / 2;
      const dx = before.x > 400 ? -120 : 120;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + 45, { steps: 8 });
      await page.mouse.up();
      const after = await panel.boundingBox();
      assert.ok(Math.abs(after.x - before.x - dx) <= 2 && Math.abs(after.y - before.y - 45) <= 2, 'dragging the pill moves the window');
      assert.equal(await card.count(), 0, 'dragging the pill opens nothing');

      await pill.click();
      const waiting = page.locator('[data-topic-team="agent-a"]');
      const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.choose' &&
        response.request().postDataJSON()?.target?.message_id === sources.first);
      const choice = card.getByRole('button', { name: /Tonight.*default/ });
      await choice.click();
      assert.equal((await (await saved).json()).status, 'committed');
      await card.getByRole('status').filter({ hasText: '✓ Tonight' }).waitFor();
      await page.waitForFunction(() => document.querySelector('[data-topic-team="agent-a"]')?.dataset.agentWaiting === '2');
      await card.getByRole('heading', { name: 'For you · 2', exact: true }).waitFor();
      await card.locator('.agent-card-wait-source').filter({ hasText: 'Go ahead with the follow-up?' }).waitFor();
      assert.equal(await waiting.getAttribute('data-agent-waiting'), '2');
      await card.getByRole('button', { name: '✅ Go ahead', exact: true }).click();
      await card.getByRole('status').filter({ hasText: '✓ Go ahead' }).waitFor();
      const accept = card.getByRole('button', { name: 'Accept', exact: true });
      await accept.waitFor();
      assert.ok(await card.locator('.agent-card-wait-meta').evaluate(meta =>
        meta.scrollWidth > meta.clientWidth && getComputedStyle(meta).textOverflow === 'ellipsis'));
      await card.screenshot({ path: join(output, theme + '-agent-card-preview.png') });
      await accept.click();
      await card.getByRole('status').filter({ hasText: '✓ Accepted · You · just now' }).waitFor();
      await card.locator('.agent-card-waits').waitFor({ state: 'hidden' });
      assert.equal(await waiting.getAttribute('data-agent-waiting'), null);
      await card.getByRole('button', { name: 'Agent view ›', exact: true }).click();
      await page.locator('[data-agent-view="agent-a"]').waitFor();
      await card.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: '‹ Feed', exact: true }).last().click();

      const latest = await fixture.control({ method: 'agent-card-written-waits' });
      await pill.click();
      const reply = card.getByRole('button', { name: '↩ Reply', exact: true });
      await reply.waitFor();
      assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      await card.screenshot({ path: join(output, theme + '-agent-card-written.png') });
      await reply.click();
      const field = card.getByRole('textbox', { name: 'Reply', exact: true });
      const written = 'The summary is ready to share.';
      await field.fill(written);
      await field.press('Escape');
      await field.waitFor({ state: 'hidden' });
      assert.equal(await card.isVisible(), true, 'Escape closes the reply and keeps the agent card open');
      await reply.click();
      await field.waitFor();
      assert.equal(await field.inputValue(), written, 'reopening the reply restores its writing');
      const sent = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.send');
      await field.press('Meta+Enter');
      assert.equal((await (await sent).json()).status, 'committed');
      const replies = await fixture.control({ method: 'agent-day-messages' });
      assert.ok(replies.some(reply => reply.body === written && reply.reply_to === latest.written[0]));
      await page.keyboard.press('Escape');

      const personSource = page.locator(`.message-card[data-id="${personId}"]`);
      await pill.click();
      await card.waitFor();
      await personSource.locator('.message-preview').click();
      await card.waitFor({ state: 'detached' });
      assert.equal(await personSource.locator('.card-reply-composer').count(), 0, 'dismissing the agent card leaves the message idle');
      assert.equal(await page.locator('#reader').evaluate(node => node.open), false);
      await page.screenshot({ path: join(output, theme + '-agent-card-dismissed.png') });
      const personWindow = await pop(personSource);
      await personSource.locator('.author-name').click();
      assert.equal(await card.count(), 0);
      assert.equal(await personWindow.getAttribute('data-folded'), 'false', 'the person pill leaves its window alone');
      assert.deepEqual(errors, []);
      console.log(`PASS ${engine} ${theme} 1280 px`);
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, theme + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
}
