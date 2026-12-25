// Run from the checkout being measured, including the unchanged control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2), before = process.argv.includes('--before');
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rail-for-you.mjs', 'person-pages.mjs', 'for-you-window.mjs', 'outline-rail.mjs', 'live.mjs']);
await mkdir(out, { recursive: true });
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
async function check(surface) {
  const fixture = spawn('/usr/bin/python3', ['-IB', script]);
  const { control, exit, errors } = fixtureControl(fixture);
  const mobile = surface !== 'people';
  const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 844 },
    hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const report = { engine, version: browser.version(), surface, before, reads: [], frames: [], errors: [] };
  const outstanding = new WeakMap();
  let phase = 'start';
  page.on('pageerror', e => report.errors.push(String(e)));
  page.on('request', request => {
    if (!request.url().endsWith('/api/view')) return;
    const { name, args } = request.postDataJSON();
    if (name !== 'for_you') return;
    const caller = args.window ? ('releases' in args ? 'sheet' : 'drawer') : 'people';
    const entry = { caller, phase, args, at: Date.now() };
    report.reads.push(entry);
    outstanding.set(request, entry);
  });
  page.on('requestfinished', request => {
    const entry = outstanding.get(request);
    if (entry) entry.ms = Math.round(request.timing().responseEnd);
  });
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const { seq, browser_versions } = JSON.parse(payload);
    if (seq) report.frames.push({ phase, seq, browser_versions });
  }));
  const tally = n => page.locator('#outline-only-waiting .n').filter({ hasText: new RegExp('^' + n + '$') }).waitFor({ state: 'attached' });
  try {
    const { origin } = await control({ method: 'ready' });
    await page.addInitScript(() => {
      localStorage.setItem('theseus-one-outcome', '');
      window.WebSocket = class extends WebSocket {
        constructor(...args) { super(...args); window.fixtureSocket = this; }
      };
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.build = await verifyPencilBuild(page, build);
    await tally(3);
    if (surface === 'drawer') {
      await page.locator('#rail-open').tap();
      await page.locator('.ol-for-you-preview').filter({ hasText: /Jordan|Maya/ }).waitFor();
    }
    if (surface === 'sheet') {
      await page.locator('#phone-for-you').tap();
      await page.locator('#for-you-sheet[open]').waitFor();
    }
    if (surface === 'people') await page.locator('.person-row[data-person-id="other-reader"] .person-count').filter({hasText:'2'}).waitFor();
    await delay(1250);
    phase = 'unrelated';
    for (let i = 0; i < 4; ++i) {
      await control({ method:'elsewhere', body:'Jordan, note number ' + i });
      await delay(1050);
    }
    await tally(3);
    assert.ok(report.frames.filter(r => r.phase === phase).length >= 4);
    const unchanged = report.reads.filter(r => r.phase === phase);
    assert.equal(unchanged.length > 0, before, JSON.stringify(unchanged));
    phase = 'unread';
    const person = page.locator('.person-row[data-person-id="other-reader"]');
    const pending = () => person.getAttribute('aria-label').then(label => Number(label.match(/(\d+) new/)?.[1] ?? 0));
    const unread = await pending();
    await control({ method: 'arrival', private: true, intent: 'tell', body: 'The seeds arrived.' });
    await page.locator('.person-row[data-person-id="other-reader"][aria-label*="' + (unread + 1) + ' new"]').waitFor({state: 'attached'});
    await tally(3);
    phase = 'arrival';
    await control({ method:'arrival', private:true, intent:'ask', body:'Bring more seeds?' });
    await tally(4);
    const message = await control({ method: 'arrival', intent: 'ask', body: 'Check the gate?' });
    await tally(5);
    if (surface === 'drawer') await page.locator('.ol-for-you-preview').filter({hasText:'Check the gate?'}).waitFor();
    if (surface === 'sheet') await page.locator('#for-you-sheet .for-you-list-row').filter({hasText:'Check the gate?'}).waitFor();
    phase = 'same-count';
    await control({ method: 'edit_arrival', message, body: 'Check the north gate?' });
    if (surface === 'drawer') await page.locator('.ol-for-you-preview').filter({ hasText: 'Check the north gate?' }).waitFor();
    if (surface === 'sheet') await page.locator('#for-you-sheet .for-you-list-row').filter({ hasText: 'Check the north gate?' }).waitFor();
    await tally(5);
    await delay(700);
    phase = 'reconnect';
    await page.evaluate(() => window.fixtureSocket.close());
    await control({ method:'arrival', private:true, intent:'ask', body:'Get more bulbs?' });
    await tally(6);
    await delay(500);
    assert.ok(report.frames.some(row => row.phase === phase));
    assert.ok(report.reads.some(row => row.phase === phase && row.caller === 'people'));
    assert.ok(report.reads.every(row => row.ms >= 0));
    if (surface !== 'drawer') assert.ok(!report.reads.some(row => row.caller === 'drawer'));
    assert.deepEqual(report.errors, []);
  } finally {
    console.log(engine, surface, phase, JSON.stringify(report.reads.map(r => [r.phase, r.caller, r.ms])));
    await writeFile(join(out, surface + '.json'), JSON.stringify(report, null, 2) + '\n');
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const surface of ['closed', 'drawer', 'sheet', 'people']) await check(surface);
} finally {
  await browser.close();
}
