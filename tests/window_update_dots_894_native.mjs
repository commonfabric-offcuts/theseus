import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, select = '.'] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;

try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  await control({ method: 'actor_name', actor_id: agent, name: 'Alexandra Torres' });
  for (const variant of ['1280-paper', '820-dark', '390-touch']) {
    if (!new RegExp(select).test(variant)) continue;
    const width = Number(variant.split('-')[0]);
    const topic = 'window-update-' + variant;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Window update' }] });
    const post = await control({
      method: 'agent_message', sender: agent, join: true, topic_id: topic, source: 'topic',
      whole_topic: true, operation_id: topic + '-message', body: 'Registration is open.',
      post_args: { divergence_reason: 'An independent update fixture.' },
    });
    assert.equal(post.status, 'committed');
    const id = post.result.message_id;
    const context = await browser.newContext({
      viewport: { width, height: 900 }, hasTouch: width === 390, reducedMotion: 'reduce',
      colorScheme: variant.endsWith('paper') ? 'light' : 'dark',
    });
    try {
      const page = await context.newPage();
      if (variant.endsWith('paper')) await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(10_000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      const pop = card.getByRole('button', { name: 'Pop out message', exact: true });
      await card.waitFor();
      if (width === 390) {
        await card.focus();
        assert.equal(await pop.isVisible(), false);
        console.log('OK phone retains its existing message presentation');
        continue;
      }
      await card.hover();
      await pop.click();
      const panel = page.locator(`.message-window[data-window-message="${id}"]`);
      const words = panel.locator('.message-preview');
      const actions = panel.locator('.message-window-actions');
      const header = actions.locator('.message-window-update');
      const neighbor = actions.locator('.message-window-more');
      const toolbar = page.getByRole('toolbar', { name: 'This message' });
      const bar = toolbar.locator('[data-act="update"]');
      const status = panel.locator('.message-window-update-status').filter({ hasText: /Couldn't ask for an update: / });
      const dots = header.locator('.item-waiting[role="status"]');
      const barDots = bar.locator('.item-waiting');
      await words.hover();
      await bar.waitFor();
      const geometry = async () => {
        const boxes = await Promise.all([actions.boundingBox(), header.boundingBox(), neighbor.boundingBox(), bar.boundingBox()]);
        const [controls, headerBox, neighborBox, hoverBox] = boxes;
        return [controls.width, headerBox.width, neighborBox.x - controls.x, hoverBox.width];
      };
      const before = await geometry();
      const windowBefore = await panel.boundingBox();

      const intercepted = [];
      let rejectSend, allowRetry;
      const failure = new Promise(resolve => { rejectSend = resolve; });
      const retry = new Promise(resolve => { allowRetry = resolve; });
      await page.route('**/api/command', async route => {
        const request = route.request().postDataJSON();
        if (request?.kind !== 'message.refresh') return route.continue();
        intercepted.push(request);
        if (intercepted.length === 1) {
          await failure;
          return route.abort('failed');
        }
        if (intercepted.length === 2) await retry;
        return route.continue();
      });

      const showWaiting = async () => {
        await dots.waitFor();
        await barDots.waitFor();
        assert.equal(await dots.getAttribute('aria-label'), 'Asked Alexandra Torres to update this message');
        assert.equal(await bar.getAttribute('aria-label'), await dots.getAttribute('aria-label'));
        assert.equal(await barDots.getAttribute('aria-hidden'), 'true');
        assert.equal(await dots.locator('span').first().evaluate(dot => getComputedStyle(dot).animationName), 'none');
        assert.deepEqual(await geometry(), before);
      };
      await bar.click();
      await showWaiting();
      await page.screenshot({ path: join(output, variant + '-waiting.png') });
      rejectSend();
      await status.waitFor();
      const statusBox = await status.boundingBox();
      const windowBody = await panel.locator('.message-window-body').boundingBox();
      const firstLine = await words.evaluate(preview => {
        const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
        let text;
        while ((text = walker.nextNode()) && !text.textContent.trim()) {}
        const range = document.createRange();
        range.selectNodeContents(text);
        const line = range.getClientRects()[0];
        return { top: line.top, bottom: line.bottom };
      });
      assert.ok(statusBox.y + statusBox.height <= firstLine.top, 'the error ends before the message begins');
      assert.ok(firstLine.top >= windowBody.y && firstLine.bottom <= windowBody.y + windowBody.height,
        'the first line remains visible in the window body');
      assert.ok((await panel.boundingBox()).height > windowBefore.height, 'the window grows to fit the status');
      assert.equal(await status.getAttribute('role'), 'status');
      assert.equal(await header.getAttribute('aria-disabled'), 'false');
      assert.equal(await bar.getAttribute('aria-disabled'), 'false');
      assert.equal(await dots.count(), 0);
      assert.deepEqual(await geometry(), before);
      await page.screenshot({ path: join(output, variant + '-failed.png') });

      await panel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await panel.waitFor({ state: 'detached' });
      await card.hover();
      await pop.click();
      await words.hover();
      await bar.waitFor();
      assert.equal(await status.count(), 0, 'reopening does not announce the previous error');
      assert.equal((await panel.boundingBox()).height, windowBefore.height);
      assert.equal(await header.getAttribute('aria-disabled'), 'false');

      const request = page.waitForResponse(response => response.request().postDataJSON()?.kind === 'message.refresh');
      await header.click();
      await showWaiting();
      assert.equal(await status.count(), 0, 'the failure clears as soon as retry begins');
      assert.equal((await panel.boundingBox()).height, windowBefore.height);
      await dots.evaluate(node => { window.durableUpdateDots = node; });
      allowRetry();
      assert.equal((await (await request).json()).status, 'committed');
      assert.deepEqual(intercepted[1], intercepted[0]);
      await showWaiting();
      if (width === 1280) await page.waitForTimeout(6200);
      assert.equal(await dots.evaluate(node => window.durableUpdateDots === node), true, 'a pending status does not expire or reannounce');
      await page.mouse.move(12, 12);
      await page.evaluate(() => document.activeElement?.blur());
      const updated = await control({
        method: 'agent_edit', sender: agent, message_id: id,
        operation_id: topic + '-edit', revision: 1, body: 'Registration opens at noon.',
      });
      assert.equal(updated.status, 'committed', JSON.stringify(updated));
      try {
        await words.filter({ hasText: 'opens at noon.' }).waitFor();
        await actions.locator('.message-window-update[aria-label="Updated"]').waitFor();
      } catch (error) {
        console.error('After agent edit:', await words.textContent(), await header.getAttribute('title'),
          await panel.getAttribute('data-folded'), JSON.stringify(pageErrors));
        throw error;
      }
      await words.hover();
      await bar.locator('.glyph').waitFor();
      assert.deepEqual(await geometry(), before);
      await actions.locator('.message-window-update[aria-label="Ask for update"]').waitFor();
      assert.equal(await bar.getAttribute('title'), 'Ask for update');
      assert.deepEqual(pageErrors, []);
      console.log(`OK ${variant}: both controls, stable width, durable pending, reopen, transport retry and update receipt`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
