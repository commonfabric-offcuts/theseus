// Verify real phone targeting, including WebKit's compatibility click.
// Run from a checkout with AIM_PLAYWRIGHT_CORE and an output directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'webkit'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const build = pencilBuild(['message-menu.mjs', 'reply-stacks.mjs', 'stack-look.css']);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  console.log(engine, browser.version());
  for (const view of ['cards', 'chat']) for (const look of ['black', 'paper']) for (const tool of ['update', 'archive']) {
    const topic = [engine, view, look, tool].join('-');
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: topic + '-' + ++serial });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
    const post = (body, extra = {}) => commit({ method: 'agent_message', topic_id: topic, sender: agent,
      source: 'topic', body, read: true, divergence_reason: 'A separate test dossier.', ...extra });
    const root = await post('Creek crossing', { join: true });
    const reply = await post('The crossing is clear.', { reply_to: root, reply_without_quote: 'Additional field detail.' });
    await post('North trail');
    // Give the deliberate refresh an eligible writer and verify Core
    // commits the action, in addition to checking where the click went.
    await commit({ method: 'stack_act', sender: agent, message_id: root, kind: 'stack.cover',
      args: { nature: 'Tracking', stands: 'The crossing is clear.' } });
    await commit({ method: 'stack_act', sender: actor, message_id: root, kind: 'stack.level', args: { view, level: 'open' } });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const commands = [], faults = [];
    const actions = ['stack.cover_refresh', 'stack.aside'];
    const action = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind;
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => { if (actions.includes(action(request))) commands.push(action(request)); });
    try {
      await page.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        window.taps = [];
        for (const type of ['pointerdown', 'click']) document.addEventListener(type, event => {
          window.taps.push({ type, at: event.timeStamp, trusted: event.isTrusted, pointer: event.pointerType,
            x: event.clientX, y: event.clientY, tool: event.target.closest('[data-tool]')?.dataset.tool });
        }, true);
      }, look);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await verifyPencilBuild(page, build);
      const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
      await stack.locator('.message-card[data-id="' + reply + '"]').first().waitFor();
      const count = stack.locator('.stack-head .stack-meta .stack-count:visible').first();
      await count.scrollIntoViewIfNeeded();
      const shown = () => stack.evaluate(s => getComputedStyle(s).getPropertyValue('--stack-tools-shown').trim());
      assert.equal(await stack.getAttribute('data-view'), view);
      assert.equal(await shown(), '0');
      await page.screenshot({ path: join(output, topic + '-before.png') });
      await count.tap();
      await page.waitForFunction(() => window.taps.some(t => t.type === 'click'));
      assert.equal(await shown(), '1');
      const point = await page.evaluate(() => window.taps[0]);
      // The second tap repeats the count coordinates or strays just
      // across the edge into Archive. Do not retarget it with a locator.
      const x = point.x + (tool === 'archive' ? 18 : 0);
      const tap = () => page.touchscreen.tap(x, point.y);
      const hit = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-tool]')?.dataset.tool, [x, point.y]);
      assert.equal(await hit(), tool);
      await page.waitForTimeout(150);
      await tap();
      await page.waitForFunction(() => window.taps.filter(t => t.type === 'click').length >= 2);
      await page.waitForTimeout(550);
      assert.deepEqual(commands, [], topic + ' fired on a rapid tap');
      assert.equal(await stack.getAttribute('data-fold'), 'open');
      assert.equal(await hit(), tool);
      await page.screenshot({ path: join(output, topic + '-guarded.png') });
      const confirmed = page.waitForResponse(response => actions.includes(action(response.request())));
      confirmed.catch(() => {});
      await tap();
      const receipt = await (await confirmed).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      assert.deepEqual(commands, [tool === 'archive' ? 'stack.aside' : 'stack.cover_refresh']);
      const taps = await page.evaluate(() => window.taps);
      assert.ok(taps.every(t => t.trusted));
      const downs = taps.filter(t => t.type === 'pointerdown');
      assert.deepEqual(downs.map(t => [t.pointer, t.tool]), [['touch', undefined], ['touch', tool], ['touch', tool]]);
      const first = taps.find(t => t.type === 'click').at;
      assert.ok(downs[1].at - first < 500 && downs[2].at - first >= 500);
      assert.deepEqual(faults, []);
      console.log(topic, 'passed', JSON.stringify({ taps, commands }));
    } catch (error) {
      await page.screenshot({ path: join(output, topic + '-failure.png') }).catch(() => {});
      console.error(topic, commands, faults, await page.evaluate(() => window.taps).catch(() => []));
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
