// Run from either checkout with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['rails.css', 'open-dossiers.mjs', 'single-dossier.mjs', 'reply-stacks.mjs', 'ask-snooze.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const phone of [false, true]) for (const single of [true, false]) await check(phone, single);
} finally { await browser.close(); }

async function check(phone, single) {
  const key = [engine, phone ? 'phone' : 'desktop', single ? 'one' : 'feed'].join('-');
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const report = { key, before, errors: [], commands: [] };
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 940 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: single ? 'light' : 'dark' });
  page.setDefaultTimeout(12000);
  let navigating = false;
  page.on('pageerror', error => {
    const line = error.stack?.split('\n')[0] ?? error.message;
    if (navigating && engine === 'webkit' && line === 'Fetch API cannot load ' + new URL(page.url()).origin + '/api/view due to access control checks.')
      (report.canceledReads ??= []).push(line);
    else report.errors.push(line);
  });
  page.on('request', r => {
    if (r.url().endsWith('/api/command') && /ask\.unsnooze|stack\.aside/.test(r.postDataJSON().kind))
      report.commands.push(r.postDataJSON().kind);
  });
  const press = el => phone ? el.tap() : el.click();
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  try {
    const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin), { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } = await api.bootstrap();
    const command = async (kind, target, args, expected = {}) => {
      const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
        expected: { ...expected, authority: { authority_id, authority_epoch } } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    };
    if (order.enabled !== single) await command('dossier_order.set', {}, { enabled: single }, { order_revision: order.revision });
    const topic_id = 'gallery';
    await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Spring exhibition', participants: [agent] }] });
    const ask = async body => {
      const receipt = await control({ method: 'agent_message', operation_id: crypto.randomUUID(), topic_id, sender: agent,
        body, read: true, whole_topic: true, post_args: { intent: 'ask', addressees: [actor], divergence_reason: body,
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body,
            options: ['Yes', 'No'], default: 'Yes', reason: null }] } } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const first = await ask('Print the posters?'), second = await ask('Confirm the opening hours?');
    const current = await ask('Use the new gallery map?');
    const now = new Date(), tomorrow = +new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
    const soon = Math.min(+now + 3600_000, tomorrow - 60000);
    const snooze = (id, until_ms) => command('ask.snooze', { message_id: id }, { until_ms });
    await snooze(second, tomorrow);
    await snooze(first, soon);
    const withdrawal = await control({ method: 'stack_act', sender: agent, kind: 'message.withdraw',
      message_id: second, args: {}, operation_id: crypto.randomUUID() });
    assert.equal(withdrawal.status, 'committed', JSON.stringify(withdrawal));
    const rail = page.locator('#things .things-sec[data-key=dossiers]');
    const showRail = async () => {
      await page.locator('body[data-ready=true]').waitFor();
      if (phone && !await rail.isVisible()) await page.locator('#things-open').tap();
      const toggle = rail.locator('.things-disclosure');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      await rail.locator('[data-open-dossier="' + current + '"]').waitFor();
    };
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), single ? 'paper' : 'black');
    await page.goto(origin + '/?topic=' + topic_id + '&message=' + current + '&land=dossier');
    report.served = await verifyPencilBuild(page, build);
    await showRail();
    const row = rail.locator('[data-snoozed-dossier="' + first + '"]');
    await page.evaluate(() => document.fonts.ready);
    if (before) {
      await rail.locator('[data-open-dossier="' + first + '"]').waitFor();
      assert.equal(await row.count(), 0);
      await shot('rail');
      return;
    }
    const read = () => api.view('topic_open_dossiers', { topic_id, one_dossier: single });
    await row.waitFor();
    report.rows = await rail.locator('.snoozed-dossier-row').evaluateAll(nodes => nodes.map(node => ({
      id: node.dataset.snoozedDossier, title: node.querySelector('.open-dossier-title').textContent,
      time: node.querySelector('time').textContent, overflow: node.scrollWidth - node.clientWidth,
      icon: node.querySelector('svg').getBoundingClientRect().width })));
    assert.deepEqual(report.rows.map(r => r.id), [first, second]);
    assert.ok(report.rows.every(r => r.icon && r.overflow <= 1));
    assert.equal(report.rows[1].time, 'Tomorrow 9 AM');
    assert.equal(await rail.locator('.snoozed-heading').textContent(), 'Snoozed · 2');
    await shot('rail');
    await press(row);
    await page.locator('#messages .reply-stack[data-dossier="' + first + '"]:visible').first().waitFor();
    assert.deepEqual((await read()).snoozed.map(r => r.root_id), [first, second]);
    assert.deepEqual(report.commands, []);
    await shot('open');
    navigating = true;
    await page.reload();
    navigating = false;
    await showRail();
    await row.waitFor();
    const wakeRow = async id => {
      const row = rail.locator('[data-snoozed-dossier="' + id + '"]');
      if (phone && engine === 'chromium') {
        const cdp = await page.context().newCDPSession(page);
        const { x, y, width, height } = await row.boundingBox();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width/2, y: y + height/2 }] });
        await page.getByText('Wake now', { exact: true }).filter({ visible: true }).waitFor();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else if (phone) {
        await row.focus();
        await page.keyboard.press('Shift+F10');
      } else await row.click({ button: 'right' });
      const wake = page.getByText('Wake now', { exact: true }).filter({ visible: true });
      await wake.waitFor();
      if (id === first) await shot('menu');
      await press(wake);
      await rail.locator('[data-open-dossier="' + id + '"]').waitFor({ state: 'attached' });
      await row.waitFor({ state: 'detached' });
      assert.equal(await page.locator('#topic-marks').isVisible(), false);
    };
    await wakeRow(first);
    const awake = await read();
    assert.equal(awake.items[0].root_id, first);
    assert.deepEqual(awake.snoozed.map(r => r.root_id), [second]);
    assert.equal(awake.items[0].waits, true);
    assert.equal(awake.items[0].unread, 0);
    await shot('woke');
    await showRail();
    await wakeRow(second);
    const ended = await read();
    assert.equal(ended.items[0].root_id, second);
    assert.equal(ended.items[0].waits, false);
    assert.equal(ended.items[0].unread, 0);
    assert.deepEqual(ended.snoozed ?? [], []);
    assert.deepEqual((await api.view('marks', { topic_id })).items, []);
    assert.deepEqual(report.commands, ['ask.unsnooze', 'ask.unsnooze']);
    assert.deepEqual(report.errors, []);
    await shot('ended');
    console.log(key, 'passed');
  } catch (error) {
    await shot('failed');
    console.error(key, report.errors, report.commands);
    throw error;
  } finally {
    navigating = true;
    await page.close();
    fixture.stdin.end();
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    assert.equal((await exit).code, 0, errors());
  }
}
