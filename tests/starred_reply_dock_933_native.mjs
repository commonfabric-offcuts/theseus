import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected] = process.argv.slice(2);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const mode of ['desktop', 'phone', 'reduced']) {
    if (selected && selected !== mode) continue;
    const phone = mode !== 'desktop', reduced = mode === 'reduced';
    const topic = 'starred-swipe-' + mode;
    const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail notes' }] });
    const commit = async (method, key, fields) => {
      const result = await control({ method, topic_id: topic, operation_id: topic + '-' + key, ...fields });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result;
    };
    const act = (key, kind, message_id, args) => commit('stack_act', key, { sender: actor, kind, message_id, args });
    assert.equal(opening.status, 'committed');
    const { message_id: root } = opening.result;
    const post = (key, body, fields) => commit('agent_message', key, { sender: agent, body, ...fields });
    const reply = (key, body, fields) => post(key, body, {
      reply_to: root, reply_without_quote: 'The entire creek update matters.', ...fields,
    });
    const { message_id: starred } = await reply('starred', 'The footbridge is clear.', { join: true, read: true });
    const { message_id: plain } = await reply('plain', 'The trail is still muddy.', { read: true });
    await act('name', 'stack.name', root, { name: 'Creek crossing' });
    await act('star', 'message.star', starred, { starred: true });

    const context = await browser.newContext({
      viewport: { width: phone ? 390 : 1280, height: 880 }, hasTouch: phone, isMobile: phone,
      reducedMotion: reduced ? 'reduce' : 'no-preference',
    });
    try {
      const page = await context.newPage(), faults = [];
      page.on('pageerror', error => faults.push(error.message));
      page.setDefaultTimeout(8000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const card = id => section.locator(`.message-card[data-id="${id}"]`);
      const star = id => card(id).locator('.card-star');
      const row = page.locator(`#things button[data-open-dossier="${root}"]`);
      const press = locator => phone ? locator.tap() : locator.click();
      const shot = name => page.screenshot({ path: join(output, mode + '-' + name + '.png') });
      const receipt = (kind, message) => page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command')) return false;
        const request = response.request().postDataJSON();
        return request?.kind === kind && request.target?.message_id === message;
      });
      const swipe = async (surface, during) => {
        await surface.scrollIntoViewIfNeeded();
        const box = await surface.boundingBox();
        const x = Math.round(box.x + 18), y = Math.round(box.y + Math.min(12, box.height / 2));
        if (phone) {
          const input = await context.newCDPSession(page);
          const touch = (type, dx) => input.send('Input.dispatchTouchEvent', {
            type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }],
          });
          try {
            await touch('touchStart', 0);
            await touch('touchMove', 40);
            await during?.();
            await touch('touchMove', 110);
            await touch('touchEnd', 0);
          } finally { await input.detach(); }
        } else {
          await page.mouse.move(x, y);
          await page.mouse.wheel(-40, 0);
          await during?.();
          await page.mouse.wheel(-70, 0);
        }
      };

      assert.equal(await star(root).getAttribute('aria-pressed'), 'false');
      assert.equal(await star(starred).getAttribute('aria-pressed'), 'true');
      await card(starred).focus();
      await card(starred).press('x');
      const feedback = card(starred).locator('.starred-fold-feedback');
      await feedback.waitFor();
      await press(page.getByRole('toolbar', { name: 'This message', exact: true })
        .getByRole('button', { name: 'More for this message' }));
      // The current message palette leaves Fold to the keyboard and swipe.
      const menu = page.getByRole('menu', { name: 'This message', exact: true });
      await menu.waitFor();
      assert.equal(await menu.locator('[data-menu-key=fold]').count(), 0);
      await page.keyboard.press('Escape');
      await press(section.locator('.stack-who').first());
      await feedback.waitFor({ state: 'hidden' });

      await page.evaluate(() => {
        window.dockSwipeFlights = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          if (this.matches('.shelf-ghost') && options?.duration === 440) window.dockSwipeFlights.push(this.dataset.dossier);
          return animate.call(this, frames, options);
        };
      });
      const closeSaved = receipt('stack.aside', root);
      const band = section.locator('.feed-dossier-swipe-band');
      await Promise.all([closeSaved, swipe(card(starred).locator('.message-preview'), async () => {
        await band.waitFor({ timeout: 230 });
        assert.equal(await band.textContent(), 'Close');
      })]);
      const closed = await (await closeSaved).json();
      assert.equal(closed.status, 'committed');
      assert.equal(closed.result.keep, true);
      await section.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.starred-fold-feedback').count(), 0);
      await page.locator('.shelf-ghost, .feed-dossier-swipe-release, .shelf-landing').first().waitFor({ state: 'detached' });
      await page.getByText('1 closed · in Dossiers →', { exact: true }).waitFor();
      if (phone) {
        await page.locator('#things-open').tap();
        await page.locator('html[data-things-open]').waitFor({ state: 'attached' });
      }
      await row.and(page.locator('[aria-label$=", closed"]')).waitFor();
      await row.evaluate(node => Promise.allSettled(node.getAnimations().map(animation => animation.finished)));
      assert.deepEqual(await page.evaluate(() => window.dockSwipeFlights), reduced ? [] : [root]);
      await shot('closed');

      const { message_id: returned } = await reply('return', 'Please check the updated creek map.', {
        addressees: [actor], intent: 'tell',
      });
      if (phone) await page.keyboard.press('Escape');
      await card(returned).waitFor();
      assert.equal(await star(starred).getAttribute('aria-pressed'), 'true');
      assert.equal(await star(root).getAttribute('aria-pressed'), 'false');
      await card(starred).scrollIntoViewIfNeeded();
      await shot('returned');
      if (!phone) await page.waitForTimeout(270);
      const plainSaved = receipt('message.fold', plain);
      await Promise.all([plainSaved, swipe(card(plain).locator('.message-preview'))]);
      assert.equal((await (await plainSaved).json()).result.folded, true);
      await section.waitFor();
      assert.deepEqual(faults, []);
      console.log(`PASS ${mode}: starred reply closes with the Dock gesture, directed reply returns it, ordinary swipe folds, keyboard folding refused and no Fold in menu`);
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, mode + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
