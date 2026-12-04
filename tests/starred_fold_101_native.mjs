import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [evidence, ...options] = process.argv.slice(2);
const engine = options.includes('--webkit') ? 'webkit' : 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const reason = 'Starred messages stay in view; unstar it to fold.';
const body = 'Here are the field guide notes. Keep this message open while the map is in review.';
const expectedPull = -24 * Math.expm1(-50 / 50);
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

async function until(check, description) {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    if (await check()) return;
    await setTimeout(25);
  }
  assert.fail(description);
}

async function gesture(page, surface, { phone, reduced = false, preview = true, dragSurface = surface }) {
  const box = await surface.boundingBox();
  assert.ok(box && box.width >= 160 && box.height > 0);
  const x = Math.round(box.x + 20), y = Math.round(box.y + Math.min(16, box.height / 2));
  const translate = () => dragSurface.evaluate(node => parseFloat(node.style.translate) || 0);
  const checkDrag = async () => {
    if (!preview) return;
    if (reduced) {
      await page.waitForTimeout(48);
      assert.equal(await translate(), 0);
      return;
    }
    await until(async () => Math.abs(await translate() - expectedPull) < 1, 'the resistance follows the swipe');
  };
  if (phone && engine === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 50, y }] });
    await checkDrag();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 110, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else if (phone) {
    // Playwright WebKit has taps but no native touch drag protocol.
    const finger = (type, dx) => surface.evaluate((target, at) => {
      const touch = { identifier: 1, target, clientX: at.x + at.dx, clientY: at.y };
      const event = new Event(at.type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: at.type === 'touchend' ? [] : [touch] }, changedTouches: { value: [touch] },
      });
      target.dispatchEvent(event);
    }, { type, dx, x, y });
    await finger('touchstart', 0);
    await finger('touchmove', 50);
    await checkDrag();
    await finger('touchmove', 110);
    await finger('touchend', 110);
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(-50, 0);
    await checkDrag();
    await page.mouse.wheel(-60, 0);
  }
}

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const sent = await control({ method: 'agent_message', operation_id: 'starred-fold-101', sender: agent, body,
    whole_topic: true, post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'Independent fixture subject' } });
  const id = sent.result.message_id;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cases = options.includes('--previews') ? [
    { width: 1280, colorScheme: 'light' }, { width: 390, colorScheme: 'dark' },
  ] : [390, 1280].flatMap(width => ['light', 'dark'].map(colorScheme => ({ width, colorScheme, reduced: false })));
  if (!options.includes('--previews')) cases.push({ width: 390, colorScheme: 'light', reduced: true });
  for (const { width, colorScheme, reduced } of cases) {
    const phone = width === 390, suffix = width + '-' + colorScheme, faults = [];
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, colorScheme,
      reducedMotion: reduced ? 'reduce' : 'no-preference' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => faults.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    const awaitAttribute = (id, name, value) => page.locator(`${id}[${name}="${value}"]`).waitFor({ state: 'attached' });
    await page.goto(origin + '/?topic=t1&message=' + id);
    const reader = page.locator('#reader[open]'), surface = reader.locator('#source-body'), star = reader.locator('#reader-star');
    const row = reader.locator('.starred-fold-feedback');
    await reader.locator('#source-body', { hasText: body }).waitFor();
    if (await star.getAttribute('aria-pressed') !== 'true') await press(star);
    await awaitAttribute('#reader-star', 'aria-pressed', 'true');
    await gesture(page, surface, { phone, reduced });
    await row.waitFor();
    assert.match(await row.textContent(), /★ Starred, so it stays open/);
    await reader.locator('.starred-fold-feedback [role=status]').getByText(reason, { exact: true }).waitFor({ state: 'attached' });
    const animation = await page.evaluate(() => {
      const times = id => document.getElementById(id).getAnimations().map(a => a.effect.getTiming().duration);
      return { spring: times('source-body'), pulse: times('reader-star') };
    });
    if (reduced) assert.deepEqual(animation, { spring: [], pulse: [] });
    else {
      assert.ok(animation.spring.includes(320), JSON.stringify(animation));
      assert.ok(animation.pulse.includes(420), JSON.stringify(animation));
    }
    if (phone) assert.ok((await row.getByRole('button', { name: 'Unstar' }).boundingBox()).height >= 44);
    if (!reduced) await page.screenshot({ path: join(evidence, 'reader-' + suffix + '.png'), animations: 'disabled' });
    if (reduced) {
      await row.waitFor({ state: 'detached', timeout: 4500 });
    } else {
      await press(surface);
      await row.waitFor({ state: 'detached' });
    }

    await press(reader.locator('#reader-menu'));
    const fold = reader.getByRole('menuitem', { name: /^Fold/ });
    assert.equal(await fold.isEnabled(), true);
    await press(fold);
    await row.waitFor();
    assert.equal(await star.getAttribute('aria-pressed'), 'true');
    if (phone && colorScheme === 'light') {
      await press(row.getByRole('button', { name: 'Unstar' }));
      await awaitAttribute('#reader-star', 'aria-pressed', 'false');
      await gesture(page, surface, { phone, preview: false });
      await reader.waitFor({ state: 'hidden' });
    } else {
      await press(reader.locator('#reader-close'));
      const card = page.locator('#messages .message-card[data-id="' + id + '"]');
      await card.waitFor();
      if (!phone) await page.waitForTimeout(260);
      const preview = card.locator('.message-preview');
      const feedRow = card.locator('.starred-fold-feedback');
      await gesture(page, preview, { phone, dragSurface: card });
      await feedRow.waitFor();
      await until(async () => await page.locator('#stack-said').textContent() === reason, 'the feed announces the refusal');
      if (!phone) {
        await press(page.locator('#topic-title'));
        await feedRow.waitFor({ state: 'detached' });
        await card.focus();
        await page.keyboard.press('x');
        await feedRow.waitFor();
      }
      await page.screenshot({ path: join(evidence, 'feed-' + suffix + '.png'), animations: 'disabled' });
      await press(feedRow.getByRole('button', { name: 'Unstar' }));
      await awaitAttribute('#messages .message-card[data-id="' + id + '"] .card-star', 'aria-pressed', 'false');
      const receipt = page.waitForResponse(response => {
        const request = response.request();
        return request.method() === 'POST' && request.url().endsWith('/api/command') &&
          request.postDataJSON()?.kind === 'message.fold';
      });
      if (phone) await gesture(page, preview, { phone, preview: false });
      else {
        await card.focus();
        await page.keyboard.press('x');
      }
      const folded = await (await receipt).json();
      assert.equal(folded.status, 'committed');
      assert.equal(folded.result.message_id, id);
      assert.equal(folded.result.folded, true);
      await feedRow.waitFor({ state: 'detached' });
    }
    assert.deepEqual(faults, []);
    const input = phone ? engine === 'chromium' ? 'Chromium touch' : 'WebKit TouchEvent' : 'browser wheel';
    results.push({ width, colorScheme, reduced, input, animation, foldedAfterUnstar: true });
    await page.close();
  }
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(evidence, 'results.json'), JSON.stringify({ engine, results, fixtureExit, errors: errors(), browserClosed: !browser?.isConnected() }, null, 2));
  assert.equal(fixtureExit.code, 0);
}
