// Run against the real topic page. Delay the catalog and each new suggestions
// response independently so the pointer can be in flight as either arrives.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observations = [], cancelledOnReload = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const phone = width === 390, topic = 'picker-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden notes' }] });
    const receipt = await control({ method: 'agent_message', operation_id: topic + '-post',
      topic_id: topic, sender: agent, join: true, source: 'topic', divergence_reason: 'Garden notes',
      addressees: [actor], body: 'Meet at the garden gate.' });
    assert.equal(receipt.status, 'committed');
    const context = await browser.newContext({ viewport: { width, height: 850 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
    const reads = [], writes = [], errors = [];
    let catalog = Promise.withResolvers(), catalogs = 0;
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      let reloading = false;
      page.on('pageerror', error => {
        // WebKit reports reads canceled by unloading the old document as
        // page errors. Keep those exact fixture cancellations in the report.
        const first = error.stack?.split('\n', 1)[0];
        if (engine === 'webkit' && reloading && first === `Fetch API cannot load ${origin}/api/view due to access control checks.`)
          cancelledOnReload.push({ width, first });
        else errors.push(error.stack ?? error.message);
      });
      page.on('request', request => {
        if (request.url().endsWith('/api/command') && request.postDataJSON().kind === 'message.react')
          writes.push(request.postDataJSON().args.emoji);
      });
      await page.route('**/emoji-picker-data.mjs', async route => {
        catalogs++;
        await catalog.promise;
        await route.continue();
      });
      await page.route('**/api/view', async route => {
        if (route.request().postDataJSON().name !== 'emoji_suggestions') return route.continue();
        const gate = Promise.withResolvers();
        reads.push(gate);
        const response = await route.fetch();
        const symbol = await gate.promise;
        await route.fulfill({ response, json: { ...await response.json(), emoji: [symbol] } });
      });
      await page.addInitScript(() => {
        // Keep the original nodes, even if a replacement has identical text.
        new MutationObserver(() => {
          const picker = document.querySelector('.emoji-picker');
          if (!picker || window.first) return;
          const cells = [...picker.querySelector('.emoji-picker-group').querySelectorAll('.emoji-choice')];
          const box = node => {
            const { top, left, width, height } = node.getBoundingClientRect();
            return { top, left, width, height };
          };
          const measure = () => [picker, ...cells].map(box);
          window.first = { picker, cells, measure, boxes: measure(), names: cells.map(cell => cell.dataset.emoji),
            groups: picker.querySelectorAll('.emoji-picker-group').length };
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto(origin + '/?topic=' + topic);
      const add = page.locator(`.message-card[data-id="${receipt.result.message_id}"] .emoji-add`);
      const picker = page.locator('.emoji-picker');
      const ready = page.locator('body[data-ready=true]');
      const open = async () => {
        await ready.waitFor();
        await page.evaluate(() => { window.first = null; });
        await (phone ? add.tap() : add.click());
        await picker.waitFor();
        const initial = await page.evaluate(() => {
          const { boxes, names, groups } = window.first;
          return { boxes, names, groups };
        });
        assert.equal(initial.names.length, 8);
        return initial;
      };
      const check = async (initial, phase) => {
        const actual = await page.evaluate(async () => {
          await new Promise(requestAnimationFrame);
          const { cells, picker, measure } = window.first;
          const now = [...picker.querySelector('.emoji-picker-group').querySelectorAll('.emoji-choice')];
          return { same: picker.isConnected && cells.every((cell, i) => cell === now[i]), names: now.map(cell => cell.dataset.emoji), boxes: measure() };
        });
        observations.push({ width, phase, initial, actual });
        await page.screenshot({ path: join(output, width + '-' + phase + '.png') });
        assert.deepEqual(actual.boxes, initial.boxes, phase);
        assert.ok(actual.same, phase);
        assert.deepEqual(actual.names, initial.names, phase);
      };
      const waitForReads = async count => {
        for (let i = 0; i < 100 && reads.length < count; i++) await delay(20);
        assert.equal(reads.length, count, 'one suggestions read per page load or commit, none on open');
      };
      const fresh = async symbol => {
        reads.at(-1).resolve(symbol);
        // Playwright's waitForFunction evaluates a string, which this page's
        // Content Security Policy disallows. Read the committed copy directly.
        for (let i = 0; i < 150; i++) {
          if (await page.evaluate(symbol => Object.keys(localStorage).some(key =>
            key.startsWith('theseus-emoji:') && localStorage.getItem(key).includes(symbol)), symbol)) return;
          await delay(20);
        }
        assert.fail('The background read did not cache ' + symbol);
      };
      const clickOriginal = async initial => {
        const { left, top, width, height } = initial.boxes[1];
        const x = left + width / 2, y = top + height / 2;
        const write = page.waitForRequest(request => request.url().endsWith('/api/command') &&
          request.postDataJSON().kind === 'message.react');
        await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
        assert.equal((await write).postDataJSON().args.emoji, initial.names[0]);
        await picker.waitFor({ state: 'hidden' });
        await page.locator(`.message-card[data-id="${receipt.result.message_id}"] .emoji-chip[data-emoji="${initial.names[0]}"][aria-pressed=true][aria-busy=false]`).first().waitFor();
      };
      await ready.waitFor();
      await add.waitFor();
      // Allow network dispatch to reach the Playwright process. Still open
      // on a missing preload so a control run measures the old layout jump.
      for (let i = 0; i < 100 && (!catalogs || !reads.length); i++) await delay(20);
      const preload = [catalogs, reads.length];
      const first = await open();
      assert.equal(first.names[0], '❤️');
      assert.equal(first.groups, 1);
      if (!phone) await page.mouse.move(first.boxes[1].left + 12, first.boxes[1].top + 12);
      await page.screenshot({ path: join(output, width + '-cold.png') });
      catalog.resolve();
      await picker.locator('[aria-label="Flags"]:enabled').waitFor();
      await check(first, 'catalog');
      assert.deepEqual(preload, [1, 1], 'page readiness warms both resources before opening');
      await fresh('🐙');
      await check(first, 'suggestions');
      await clickOriginal(first);

      const second = await open();
      assert.equal(second.names[0], '🐙');
      assert.equal(second.groups, 10, 'warm catalog is attached synchronously');
      await waitForReads(2);
      await fresh('🌻');
      await check(second, 'refresh');
      await clickOriginal(second);
      assert.deepEqual(writes, ['❤️', '🐙']);
      await waitForReads(3);
      await fresh('🦋');

      catalog = Promise.withResolvers();
      reloading = true;
      try { await page.reload(); } finally { reloading = false; }
      const third = await open();
      assert.equal(third.names[0], '🦋', 'persistent cache works even before the catalog arrives');
      assert.equal(third.groups, 1);
      catalog.resolve();
      await picker.locator('[aria-label="Flags"]:enabled').waitFor();
      await waitForReads(4);
      await fresh('🍎');
      await check(third, 'reload');
      assert.deepEqual(errors, []);
      console.log({ engine, width, writes, reads: reads.length });
    } finally {
      catalog.resolve();
      for (const read of reads) read.resolve('🍎');
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify({ observations, cancelledOnReload, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
