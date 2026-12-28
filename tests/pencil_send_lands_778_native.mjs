import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, expected] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const sent = request => request.method() === 'POST' && request.url().endsWith('/api/command') &&
  request.postDataJSON()?.kind === 'message.send';
const results = [];
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME_FOR_TESTING });
  const cases = ['popped', 'docked'];
  if (expected === 'fixed') cases.push('docked-interrupted');
  for (const mode of cases) {
    const popped = mode === 'popped', interrupted = mode === 'docked-interrupted';
    const topic = 'today-pencil-' + mode;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Today' }] });
    for (let index = 0; index < 16; index++) {
      const body = Array.from({ length: 6 }, (_, line) =>
        'Today workshop note ' + index + ' paragraph ' + line + '.').join('\n\n');
      const posted = await control({ method: 'agent_message', sender: agent, operation_id: topic + '-' + index,
        topic_id: topic, source: 'topic', join: true, whole_topic: true, read: true, body,
        post_args: { divergence_reason: 'Seed a separate dossier for this isolated browser check.' } });
      assert.equal(posted.status, 'committed', JSON.stringify(posted));
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 },
      colorScheme: 'dark', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    try {
      await context.addInitScript(() => localStorage.setItem('theseus-look', 'bookends'));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.waitForFunction(() => document.scrollingElement.scrollHeight > innerHeight * 2);
      const sheet = page.locator('#new-message-sheet');
      if (popped) await page.locator('#new-message').click();
      else await page.evaluate(() => scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
      const field = sheet.locator('#inline-writing-body');
      assert.equal(await sheet.evaluate(dialog => dialog.open), popped);
      await field.click();
      await field.fill('A new dossier from the ' + mode + ' pencil.');
      await field.focus();
      const fieldTop = await field.evaluate(node => node.getBoundingClientRect().top);
      await page.evaluate(() => {
        const room = document.getElementById('messages');
        const sample = () => {
          const start = parseFloat(room.style.getPropertyValue('--sent-room-start')) || 0;
          const end = parseFloat(room.style.getPropertyValue('--sent-room-end')) || 0;
          window.pencilRoom.start = Math.max(window.pencilRoom.start, start);
          window.pencilRoom.end = Math.max(window.pencilRoom.end, end);
        };
        window.pencilRoom = { start: 0, end: 0 };
        const observer = new MutationObserver(sample);
        observer.observe(room, { attributes: true, attributeFilter: ['style'] });
      });
      let allowReceipt, receiptHeld;
      if (interrupted) {
        let markHeld;
        const resume = new Promise(resolve => { allowReceipt = resolve; });
        receiptHeld = new Promise(resolve => { markHeld = resolve; });
        await page.route('**/api/command', async route => {
          if (!sent(route.request())) return route.continue();
          const answer = await route.fetch();
          markHeld();
          await resume;
          await route.fulfill({ response: answer });
        });
      }
      const acknowledgement = page.waitForResponse(response => sent(response.request()));
      try {
        await field.press('Meta+Enter');
        if (interrupted) {
          await receiptHeld;
          await page.keyboard.press('PageUp');
          await page.waitForFunction(() => scrollY > 1000);
        }
      } finally { allowReceipt?.(); }
      const reply = await (await acknowledgement).json();
      assert.equal(reply.status, 'committed', JSON.stringify(reply));
      const card = page.locator('#messages .message-card[data-id="' + reply.result.message_id + '"]');
      await card.waitFor();
      await sheet.evaluate(dialog => {
        if (dialog.open) return new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      });
      await page.waitForTimeout(500);
      const metrics = await card.evaluate(node => {
        const box = node.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, height: innerHeight, scroll: scrollY,
          active: node === document.activeElement || node.contains(document.activeElement),
          maxRoom: window.pencilRoom };
      });
      await page.screenshot({ path: join(out, mode + '.png') });
      results.push({ mode, fieldTop, ...metrics, faults });
      if (expected === 'fixed') {
        assert.deepEqual(metrics.maxRoom, { start: 0, end: 0 });
        if (interrupted) assert.ok(metrics.bottom < 0 && metrics.scroll > 1000, JSON.stringify(metrics));
        else if (popped) assert.ok(metrics.top < metrics.height - 60 && metrics.bottom > 48, JSON.stringify(metrics));
        else {
          assert.ok(metrics.bottom < 0 && !metrics.active, JSON.stringify(metrics));
          const position = await field.evaluate(node => ({ top: node.getBoundingClientRect().top, active: document.activeElement === node }));
          assert.ok(position.active && Math.abs(position.top - fieldTop) < 1, JSON.stringify(position));
          await page.locator('#inline-sent-dossier button').click();
          await page.waitForFunction(node => node.contains(document.activeElement) &&
            node.getBoundingClientRect().bottom > 48 && node.getBoundingClientRect().top < innerHeight - 60, await card.elementHandle());
        }
        assert.deepEqual(faults, []);
      }
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
