import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const theme of ['light', 'dark']) {
    const topic = 'tear-out-' + theme;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plan' }] });
    const post = (suffix, body, parent) => commit({
      method: 'agent_message', sender: agent, join: true, topic_id: topic, source: 'topic',
      operation_id: topic + suffix, body, ...(parent ? {
        reply_to: parent, reply_without_quote: 'Add this to the workshop.',
        addressees: [actor], intent: 'tell',
      } : { divergence_reason: 'Isolated workshop dossier.' }),
    });
    const { message_id: root } = await post('-root', 'Workshop plan');
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Build', stands: 'The workshop meets in the north room.' } });
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: theme });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), problems = [];
      page.setDefaultTimeout(8_000);
      page.on('pageerror', error => problems.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator(`[data-cover-window-source="${root}"]`).getByRole('button', { name: 'Pop out cover' }).press('Enter');
      const cover = page.locator(`[data-window-cover="${root}"]`);
      await cover.waitFor();
      const coverJump = page.locator(`[data-cover-window-reference="${root}"]`).getByRole('button', { name: /Popped out/ });
      const stream = cover.locator('.cover-window-messages');
      const fold = cover.locator('.message-window-title');
      await fold.press('Enter');
      const { message_id: first } = await post('-first', 'Bring a printed agenda.', root);
      const { message_id: second } = await post('-second', 'The room is ready.', root);
      await cover.getByText('2 new', { exact: true }).waitFor();
      await fold.press('Enter');

      for (const [id, method] of [[first, 'drag'], [second, 'button']]) {
        const row = stream.locator(`[data-cover-window-entry][data-id="${id}"]`);
        const panel = page.locator(`[data-window-message="${id}"]`);
        const header = row.locator('.message-author');
        await header.waitFor();
        await row.evaluate(node => { globalThis.originalTornCard = node; });
        const draftWords = 'A reply kept while the message moves.';
        const keepDraft = theme === 'dark' && method === 'drag';
        if (keepDraft) {
          await row.getByRole('button', { name: 'Reply', exact: true }).click();
          const field = row.locator(`#reply-${id}-writing-body`);
          await field.fill(draftWords);
          await field.evaluate(node => { globalThis.originalTornDraft = node; });
        }
        if (method === 'drag') {
          const box = await header.boundingBox();
          const x = box.x + 7, y = box.y + box.height / 2;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x - 4, y);
          assert.equal(await panel.count(), 0, 'a small move does not tear out the card');
          await page.mouse.move(x - 285, y + 85, { steps: 9 });
          await page.mouse.up();
          assert.equal(await panel.count(), 1, 'dragging a cover message header opens its own window');
          const placed = await panel.locator('.message-window-header').boundingBox();
          assert.ok(Math.abs(placed.x + 7 - (x - 285)) <= 2, 'the author row keeps the horizontal grab point');
          assert.ok(Math.abs(placed.y + box.height / 2 - (y + 85)) <= 2, 'the author row keeps the vertical grab point');
        } else {
          await header.hover();
          await page.locator(`#messages .message-card[data-id="${id}"]`)
            .getByRole('button', { name: 'Pop out message', exact: true }).click();
        }
        const floated = panel.locator(`[data-floating-root][data-id="${id}"]`);
        await floated.waitFor();
        assert.ok(await floated.evaluate(node => node === globalThis.originalTornCard), 'the original card moves');
        assert.equal(await page.locator(`.message-card[data-id="${id}"]`).count(), 1);
        assert.equal(await row.count(), 0);
        if (keepDraft) {
          const field = panel.locator(`#reply-${id}-writing-body`);
          assert.equal(await field.inputValue(), draftWords);
          assert.ok(await field.evaluate(node => node === globalThis.originalTornDraft));
        }
        const reference = stream.getByRole('button', { name: /Open window for/ });
        await reference.waitFor();
        assert.match(await reference.textContent(), /^↗ fixture-notebook-agent · .+ · Popped out$/);
        assert.ok((await reference.getAttribute('aria-label')).endsWith(method === 'drag' ? 'Bring a printed agenda.' : 'The room is ready.'));
        assert.equal(await reference.evaluate(node => getComputedStyle(node).borderTopStyle), 'dashed');
        await coverJump.focus();
        await coverJump.press('Enter');
        await reference.click();
        const z = window => window.evaluate(node => Number(node.style.zIndex));
        assert.ok(await z(panel) > await z(cover), 'the cover link brings the message window forward');
        await page.screenshot({ path: join(output, `${theme}-${method}-open.png`) });
        if (theme === 'light' && method === 'drag') {
          await page.reload();
          await floated.waitFor();
          await reference.waitFor();
          await floated.evaluate(node => { globalThis.originalTornCard = node; });
        }

        const slot = page.locator(`#messages [data-window-reference="message"][data-id="${id}"]`);
        if (method === 'drag') await slot.getByRole('button', { name: 'Bring back' }).press('Enter');
        else await panel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
        const returned = page.locator(`#messages .message-card[data-id="${id}"]`);
        await returned.waitFor({ state: 'attached' });
        assert.ok(await returned.evaluate(node => globalThis.originalTornCard.contains(node)));
        assert.equal(await panel.count(), 0);
        assert.equal(await reference.count(), 0);
        assert.equal(await row.count(), 0, 'Bring back does not return the card to the cover');
        if (keepDraft) {
          const field = page.locator(`#messages #reply-${id}-writing-body`);
          assert.equal(await field.inputValue(), draftWords);
          assert.ok(await field.evaluate(node => node === globalThis.originalTornDraft));
          await field.fill('');
          await field.press('Escape');
        }
        console.log(`PASS ${theme} ${method}: original card, cover link and return to dossier`);
      }
      const { message_id: last } = await post('-after-return', 'The door is open.', root);
      await stream.locator(`[data-id="${last}"]`).waitFor();
      for (const id of [first, second]) {
        assert.equal(await stream.locator(`[data-id="${id}"]`).count(), 0);
        assert.equal(await page.locator(`#messages .message-card[data-id="${id}"]`).count(), 1);
      }
      await cover.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await cover.waitFor({ state: 'detached' });
      const parentHeader = page.locator(`#messages .message-card[data-id="${root}"] .message-author`);
      await parentHeader.hover();
      await page.locator(`#messages .message-card[data-id="${root}"]`)
        .getByRole('button', { name: 'Pop out message', exact: true }).click();
      const parentWindow = page.locator(`[data-window-message="${root}"]`);
      await parentWindow.waitFor();
      await parentWindow.locator(`.message-card[data-id="${last}"]`).waitFor();
      for (const id of [first, second]) {
        assert.equal(await parentWindow.locator(`.message-card[data-id="${id}"]`).count(), 1,
          'a new ordinary parent window includes its returned direct replies');
        assert.equal(await page.locator(`.message-card[data-id="${id}"]`).count(), 1);
      }
      console.log(`PASS ${theme}: the ordinary parent window includes both returned replies`);

      await parentWindow.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await parentWindow.waitFor({ state: 'detached' });
      await page.locator(`#messages [data-cover-window-source="${root}"]`)
        .getByRole('button', { name: 'Pop out cover' }).press('Enter');
      await page.reload();
      await cover.waitFor();
      assert.equal(await stream.getByRole('button', { name: /Open window for/ }).count(), 0);
      for (const id of [first, second]) assert.equal(await stream.locator(`[data-id="${id}"]`).count(), 0);
      assert.deepEqual(problems, []);
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, theme + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
