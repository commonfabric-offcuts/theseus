// Run from the checkout with AIM_PLAYWRIGHT_CORE and AIM_CHROME set.
// Collect every save before asserting so the control reports cumulative drift.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, pattern = '.'] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
const painted = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));

async function check(browser, { origin, actor, instance_id }, key, width, look, surface) {
  const phone = width === 390, popout = surface === 'window', middle = surface === 'middle';
  const topic = 'edit-anchor-' + key;
  const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Community garden' }] });
  const post = async (label, body) => {
    const receipt = await control({ method: 'agent_message', sender: actor, topic_id: topic,
      source: 'topic', join: true, read: true, whole_topic: true, operation_id: topic + '-' + label, body,
      post_args: { divergence_reason: 'A separate garden plan.' } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const seed = async side => {
    for (let i = 1; i <= 3; i++) await post(side + i, `Garden bed ${i} · ${side}\n\n` +
      'Remember to water the seedlings.\n\nCheck the drip lines.\n\nRefill the rain barrel.');
  };
  if (middle) await seed('East');
  const id = middle ? await post('gate', 'Meet at the garden gate.') : opening.result.message_id;
  if (middle) await seed('West');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 940 }, hasTouch: phone,
    isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  page.setDefaultTimeout(6500);
  const snapshot = suffix => page.screenshot({ path: join(out, key + '-' + suffix + '.png') });
  const measure = card => card.evaluate(node => {
    const body = node.closest('.message-window-body');
    const room = body ?? document.getElementById('messages'), port = body ?? document.scrollingElement;
    const top = node.getBoundingClientRect().top;
    return { top, local: top - (body?.getBoundingClientRect().top ?? 0), offset: port.scrollTop,
      limit: port.scrollHeight - port.clientHeight, start: room.style.getPropertyValue('--sent-room-start'),
      end: room.style.getPropertyValue('--sent-room-end') };
  });
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    if (popout) await page.addInitScript(({ topic, id, storage }) => {
      const saved = { id, x: 350, y: 120, width: 490, height: 510, folded: false, seen: Date.now() };
      localStorage.setItem(storage, JSON.stringify({ [topic]: [saved] }));
    }, { topic, id, storage: 'theseus-message-windows:' + JSON.stringify([instance_id, actor]) });
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const selector = `.message-card[data-id="${id}"]`;
    const feedCard = page.locator('#messages ' + selector);
    const card = popout ? page.locator('.message-window-body ' + selector) : feedCard;
    await card.waitFor();
    await page.evaluate(() => document.fonts.ready);
    // Let initial navigation finish, then leave the whole editor (including
    // Done) on screen so a tap doesn't have to scroll before the save.
    if (middle) {
      await painted(page);
      await card.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 300, behavior: 'instant' }));
    }
    await painted(page);
    const initial = await measure(card);
    if (middle) assert.ok(initial.offset > 100 && initial.limit - initial.offset > 100, JSON.stringify(initial));
    else assert.equal(initial.offset, 0);
    assert.equal(initial.start, '');
    await snapshot('before');
    const saves = [];
    const field = card.locator('.message-edit-in-card .message-edit-field');
    const words = card.locator(':scope > .message-preview');
    for (let n = 1; n <= (middle ? 1 : 3); n++) {
      const value = `Meet at gate ${n}.`;
      if (phone) await words.tap({ position: { x: 16, y: 10 } });
      else await card.press('Enter');
      await field.waitFor();
      await field.fill(value);
      const done = card.getByRole('button', { name: 'Done', exact: true });
      await painted(page);
      const before = await measure(card);
      if (middle) {
        const button = await done.boundingBox();
        assert.ok(button.y >= 0 && button.y + button.height <= page.viewportSize().height, 'Done is on screen');
      }
      if (phone) await done.tap(); else await done.click();
      await field.waitFor({ state: 'detached' });
      await words.getByText(value, { exact: true }).waitFor();
      await painted(page);
      const after = await measure(card);
      saves.push({ before, after });
      await snapshot('save-' + n);
      console.log(key, n, JSON.stringify({ initial, before, after }));
    }
    assert.deepEqual(faults, []);
    results.push({ key, initial, saves });
  } catch (error) {
    console.error(key, faults);
    await snapshot('failure');
    throw error;
  } finally { await page.close(); }
}

try {
  const info = await control({ method: 'ready' });
  for (const engine of ['chromium', 'webkit']) {
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
        // Pop-outs require a desktop fine pointer.
        for (const surface of width === 1280 ? ['feed', 'window', 'middle'] : ['feed', 'middle']) {
          const key = [engine, width, look, surface].join('-');
          if (new RegExp(pattern).test(key)) await check(browser, info, key, width, look, surface);
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(out, 'positions.json'), JSON.stringify(results, null, 2) + '\n');
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
assert.ok(results.length);
for (const { key, initial, saves } of results) for (const { before, after } of saves) {
  assert.equal(after.start, '', key);
  assert.equal(after.end, '', key);
  assert.ok(Math.abs(after.local - before.local) <= 1, key + ' moved on save');
  assert.ok(Math.abs(after.top - initial.top) <= 1, key + ' drifted from its original position');
  if (!initial.offset) assert.equal(after.offset, 0, key);
}
console.log(results.length, 'edit anchor cases passed');
