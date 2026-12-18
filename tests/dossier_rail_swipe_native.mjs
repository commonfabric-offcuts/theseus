import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { DONE_GAP, GAP } from '../web/message-fold-swipe.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

async function until(check, description, within = 5000) {
  const end = Date.now() + within;
  while (Date.now() < end) {
    if (await check()) return;
    await setTimeout(25);
  }
  assert.fail(description);
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'rail-swipe-check';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
  let number = 0;
  const commit = async request => {
    const receipt = await control({ ...request, topic_id, operation_id: `rail-swipe-${++number}` });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (body, other = {}) => commit({ method: 'agent_message', sender: agent, source: 'topic',
    body, read: true, divergence_reason: 'A separate fixture dossier.', ...other });
  const act = (kind, message_id, args) => commit({ method: 'stack_act', sender: actor, kind, message_id, args });
  const kept = await post('Creek crossing', { join: true });
  const plain = await post('Weather log');
  await act('message.star', kept.message_id, { starred: true });
  await act('stack.aside', kept.message_id, { through: kept.seq });

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone });
    if (!phone) await page.addInitScript(() => {
      // Exercise the first native pointer movement seen by the rail after a wheel capture.
      document.addEventListener('pointermove', event => {
        if (event.isTrusted && !window.testRailPointerReady) event.stopImmediatePropagation();
      }, true);
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#open-dossiers-count').click();
    const popup = page.locator('#open-dossiers-popup');
    const row = popup.locator(`[data-open-dossier="${kept.message_id}"]`);
    const other = popup.locator(`[data-open-dossier="${plain.message_id}"]`);
    await row.waitFor();
    await row.evaluate(node => {
      const original = node.animate;
      node.dataset.flashes = '0';
      node.animate = function (...args) {
        node.dataset.flashes = String(Number(node.dataset.flashes) + 1);
        return original.apply(this, args);
      };
    });
    const flashes = async () => Number(await row.getAttribute('data-flashes'));
    const wheel = (...deltas) => row.evaluate((node, series) => {
      for (const deltaX of series) node.dispatchEvent(new WheelEvent('wheel', { deltaX, bubbles: true, cancelable: true }));
    }, deltas);
    const tail = async () => {
      for (const delta of [-45, -30, -10]) {
        await setTimeout(20);
        await wheel(delta);
      }
    };
    const waitForFlash = n => until(async () => await flashes() === n, `expected ${n} flash(es)`);

    await wheel(-60, -28);
    assert.equal(await flashes(), 0, 'crossing the threshold alone does not act');
    await wheel(22);
    await setTimeout(300);
    assert.equal(await flashes(), 0, 'reversing short of the threshold cancels');

    await wheel(-90);
    await row.dispatchEvent('pointermove', { movementX: 0, movementY: 0 });
    assert.equal(await flashes(), 0, 'a stationary pointer does not release the gesture');
    await setTimeout(350);
    assert.equal(await flashes(), 0, 'the gesture is still caught before late Escape');
    await page.keyboard.press('Escape');
    assert.equal(await popup.isVisible(), true);
    await tail();
    await setTimeout(650);
    assert.equal(await flashes(), 0, 'late Escape cancels and consumes the remaining motion');

    const { x, y, height } = await row.boundingBox();
    await other.dispatchEvent('wheel', { deltaX: -20 });
    await wheel(20);
    // The reversed pull still belongs to the other row. Start the
    // pointer-release check on the kept row with a fresh gesture.
    await setTimeout(GAP + 30);
    assert.equal(await flashes(), 0);
    await page.mouse.move(x + 22, y + height / 2);
    if (phone) await wheel(-90);
    else await page.mouse.wheel(-90, 0);
    await setTimeout(350);
    assert.equal(await flashes(), 0, 'the gesture is still caught before late pointer release');
    if (!phone) await page.evaluate(() => { window.testRailPointerReady = true; });
    await page.mouse.move(x + 32, y + height / 2);
    await until(async () => await flashes() === 1, 'pointer motion releases before idle', 150);
    await tail();
    await setTimeout(650);
    assert.equal(await flashes(), 1, 'late pointer release commits once and consumes the remaining motion');

    await wheel(-89, -1, -1, -1, -1, -1);
    assert.equal(await flashes(), 2, 'a flick acts once on the trailing events');
    await setTimeout(DONE_GAP + 30);

    await wheel(-87);
    await setTimeout(350);
    assert.equal(await flashes(), 2, 'ordinary wheel burst silence alone is too short');
    await wheel(-12);
    assert.equal(await flashes(), 2, 'continued motion resumes the caught gesture');
    await waitForFlash(3);
    await page.screenshot({ path: join(out, `374-${engine}-${width}-${colorScheme}.png`) });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Rail release, reversal, Escape, pointer, flick, and idle checks passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
