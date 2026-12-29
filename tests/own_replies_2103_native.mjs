// Run this driver with cwd set to the control or candidate being served.
// node tests/own_replies_2103_native.mjs chromium|webkit OUT base|head [smoke]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side, sample] = process.argv.slice(2);
assert(['chromium', 'webkit'].includes(engine) && ['head', 'base'].includes(side));
const pw = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const build = pencilBuild(['reply-stacks.mjs', 'stack-feed.mjs', 'stack-order.mjs']);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, errors, exit } = fixtureControl(fixture);
const report = { engine, side, cases: [] };
let browser;

async function send(fields) {
  const answer = await control({ operation_id: crypto.randomUUID(), ...fields });
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result.message_id;
}

async function inspect(section, ids) {
  const src = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
  const { stackState, drawn } = await import(new URL('reply-stacks.mjs', src).href);
  const list = document.getElementById('messages'), state = stackState(list);
  const stack = state.stacks.find(s => s.id === section.dataset.stack);
  const loaded = stack.replies.filter(m => ids.includes(m.id)).length;
  const rows = [...section.querySelectorAll('.message-card[data-id]')]
    .filter(row => ids.includes(row.dataset.id) && row.getClientRects().length);
  return { loaded, fold: section.dataset.fold, view: section.dataset.view ?? 'cards',
    shown: rows.map(row => ids.indexOf(row.dataset.id)),
    whole: rows.filter(row => drawn(list, row.dataset.id) && row.dataset.folded !== 'true' &&
      row.querySelector('.message-preview')?.innerText.includes('before sunset.')).length,
    bubbles: rows.filter(row => row.dataset.chatBubble === 'own').length };
}

async function metrics(session) {
  if (!session) return {};
  const { metrics } = await session.send('Performance.getMetrics');
  return Object.fromEntries(metrics.filter(m => ['LayoutCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration'].includes(m.name))
    .map(m => [m.name, m.value]));
}

async function check({ origin, actor, agent }, width, look, colorScheme, view) {
  const key = [width, look, colorScheme, view].join('-'), phone = width === 390;
  const record = { key, steps: [], errors: [], reads: [] };
  report.cases.push(record);
  const topic_id = 'walk-' + key;
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Orchard walk', participants: [agent] }] });
  const post = (sender, body, post_args) => send({ method: 'agent_message', sender, body, topic_id, read: true, whole_topic: true, post_args });
  const root = await post('person', 'Which route should we take?', {});
  const ids = [];
  for (let i = 1; i <= 16; i++) {
    ids.push(await post('person', 'Stop ' + i + '. Let’s take the path along the stream and get back before sunset.', { reply_to: root }));
  }
  await send({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view } });
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, colorScheme,
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => record.errors.push(error.message));
  page.on('request', req => {
    if (req.url().includes('topic_messages') || req.postData()?.includes('topic_messages')) record.reads.push(record.phase);
  });
  const dossier = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const state = () => dossier.evaluate(inspect, ids);
  const press = button => phone ? button.tap() : button.click();
  try {
    record.phase = 'open';
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await dossier.waitFor();
    report.served ??= await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    record.phase = 'expand';
    for (let n = 0; n < 8 && (await state()).loaded < ids.length; n++) {
      const more = dossier.locator('button.stack-earlier:visible').filter({ hasText: /earlier repl/i }).first();
      await press(more);
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(500);
    record.initial = await state();
    assert.equal(record.initial.loaded, 16);
    assert.equal(record.initial.view, view);
    // Explicitly loading history reveals it even without the stay-open rule.
    // Close and reopen the loaded dossier to test its ordinary presentation.
    const toggle = dossier.locator('.stack-toggle').first();
    for (const open of [false, true]) {
      record.phase = open ? 'reopen' : 'close';
      await press(toggle);
      await page.waitForFunction(({ root, open }) =>
        (document.querySelector('[data-stack="' + root + '"]')?.dataset.fold === 'open') === open, { root, open });
      await page.waitForTimeout(500);
      const current = record[record.phase] = await state();
      if (!open) assert.ok(current.whole < 16, 'closed dossiers retain their usual layout');
      else if (side === 'head') {
        assert.equal(current.view, view);
        assert.equal(current.loaded, 16);
        assert.equal(current.whole, 16, JSON.stringify(current));
      }
    }
    const session = engine === 'chromium' ? await page.context().newCDPSession(page) : null;
    await session?.send('Performance.enable');
    for (let i = 1; i <= 2; i++) {
      record.phase = 'arrival-' + i;
      const before = await metrics(session);
      const id = await post(agent, 'The path is clear at gate ' + i + '.', {
        reply_to: root, reply_without_quote: 'This update applies to the whole walk.' });
      await dossier.locator('.message-card[data-id="' + id + '"]').waitFor();
      await page.waitForTimeout(700);
      const after = await metrics(session);
      const current = await state();
      record.steps.push({ ...current, metrics: Object.fromEntries(Object.keys(after).map(k => [k, after[k] - before[k]])) });
      if (side === 'head') {
        assert.equal(current.fold, 'open');
        assert.equal(current.whole, 16, JSON.stringify(current));
        if (view === 'chat') assert.equal(current.bubbles, 16);
        assert.deepEqual(current.shown, ids.map((_, index) => index));
      }
    }
    record.phase = 'preview';
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
    assert.deepEqual(record.errors, []);
  } catch (error) {
    record.failure = String(error.stack);
    console.error(key, record.phase, record.failure);
    await page.screenshot({ path: join(out, key + '-error.png') }).catch(() => {});
    process.exitCode = 1;
  } finally { await page.close(); }
}

try {
  const setup = await control({ method: 'ready' });
  assert.equal(new URL(setup.origin).hostname, '127.0.0.1');
  browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of sample ? [390] : [390, 1280]) for (const look of sample ? ['paper'] : ['paper', 'black']) {
    for (const scheme of sample ? ['light'] : ['light', 'dark']) for (const view of ['cards', 'chat']) {
      await check(setup, width, look, scheme, view);
    }
  }
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    report.exit = await exit;
    report.stderr = errors();
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
    assert.deepEqual(report.exit, { code: 0, signal: null }, report.stderr);
  }
}
