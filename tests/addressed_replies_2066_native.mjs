// Run this driver against both checkouts, with cwd set to the tree being served.
// The fixture, query results and browser contexts are private to each run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side] = process.argv.slice(2);
assert(['chromium', 'webkit', 'fixture'].includes(engine) && ['base', 'head'].includes(side));
await mkdir(out, { recursive: true });
const build = pencilBuild(['reply-stacks.mjs', 'stack-feed.mjs', 'stack-order.mjs']);
const pw = engine === 'fixture' ? null : createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
const report = { engine, side, cases: [] };
const reason = 'The fixture replies to the whole message.';
let browser;

// Read the served page's own state as well as its DOM. A pending fold may
// have rolled back to an earlier layout. Reading it must not apply it.
async function geometry(node, names) {
  const src = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
  const { stackState, drawn } = await import(new URL('reply-stacks.mjs', src).href);
  const list = document.getElementById('messages'), state = stackState(list), root = node.dataset.stack;
  const box = element => {
    if (!element?.getClientRects().length) return null;
    const { top, bottom, height } = element.getBoundingClientRect();
    return { top, bottom, height, visible: Math.max(0, Math.min(bottom, innerHeight) - Math.max(top, 0)) };
  };
  const shown = [];
  for (const el of node.querySelectorAll('.message-card[data-id],button.stack-earlier,button.stack-exchange-toggle')) {
    const rect = box(el);
    if (!rect) continue;
    const id = el.dataset.id;
    if (id) shown.push({ card: names[id] ?? id, folded: el.dataset.folded === 'true', drawn: drawn(list, id), ...rect });
    else shown.push({ row: el.className, title: el.getAttribute('aria-label'), words: el.innerText.replace(/\s+/g, ' ').trim(),
      expanded: el.getAttribute('aria-expanded'), ...rect });
  }
  const pill = document.querySelector('.new-below:not([hidden])');
  const moving = [...document.querySelectorAll('.wh-moving-row')].find(row => row.dataset.whFocus === 'moving:' + root);
  const loaded = state.stacks.find(stack => stack.id === root).replies.map(item => names[item.id] ?? item.id);
  const fold = state.arrivalFolds.get(root);
  return { fold: node.dataset.fold, bound: state.sections.get(root) === node, loaded, shown,
    scroll: scrollY, height: innerHeight, section: box(node), deferred: state.deferredArrivalFolds.has(root),
    filed: fold ? [...fold.ids].map(id => names[id]) : null, pill: box(pill), label: pill?.textContent,
    moving: box(moving), movingUnread: moving?.hasAttribute('data-unread') };
}

// Report browser counters over the arrival, including its deferred work.
// Total elapsed time includes transport and is not a layout measurement.
async function counters(session) {
  if (!session) return null;
  const { metrics } = await session.send('Performance.getMetrics');
  return Object.fromEntries(metrics.filter(m => ['LayoutCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration'].includes(m.name))
    .map(m => [m.name, m.value]));
}

async function sceneAt({ origin, actor, agent }, width, pass, scene) {
  const key = [width, pass, scene].join('-'), topic = 'topic-' + key;
  const record = { key, width, pass, scene, steps: {}, errors: [] };
  report.cases.push(record);
  const long = ['long', 'dense', 'edge', 'plain', 'defer'].includes(scene);
  const sending = scene === 'send' || scene === 'send1';
  const all = sending || scene === 'tells';
  const count = long ? 20 : all ? 4 : scene.startsWith('exchange') ? 0 : 6;
  const names = n => all || (scene === 'long' || scene === 'defer' ? n === 4 || n === 9 : scene === 'dense' ? n % 2 === 0
    : scene === 'edge' ? true : ['live', 'closed', 'reopen'].includes(scene) && [4, 5].includes(n));
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Orchard walk' }] });
  const post = (label, body, fields) => control({ method: 'agent_message', operation_id: key + '-' + label,
    topic_id: topic, whole_topic: true, body, ...fields }).then(committed);
  if (scene === 'defer') {
    // Older, separate dossiers give the reader somewhere to scroll to.
    for (let i = 0; i < 16; i++) await post('other-' + i, 'Other plans for day ' + i, { sender: 'person' });
  }
  const root = (await post('root', 'Plan the orchard walk.', { sender: 'person' })).message_id;
  const labels = { [root]: 'root' }, ids = {};
  async function reply(label, body, toReader, { parent = root, exchange, ...fields } = {}) {
    const result = await post(label, body, { sender: agent, post_args: { reply_to: parent, reply_without_quote: reason,
      ...(exchange ? { exchange } : {}),
      ...(toReader ? { addressees: [actor], intent: 'tell' } : {}) }, ...fields });
    labels[result.message_id] = label;
    return result.message_id;
  }
  if (scene === 'exchange-arrival') {
    ids.access = await reply('access', 'The studio opens at nine.', true, { join: true, exchange: 'Access' });
    await reply('access-note', 'The side door stays locked.', true, { exchange: 'Access' });
    await reply('schedule', 'The last session ends at noon.', true, { exchange: 'Schedule', read: true });
  } else if (scene === 'exchange') {
    await reply('access', 'The studio opens at nine.', true, { join: true, exchange: 'Access' });
    await reply('access-note', 'The side door stays locked.', false, { exchange: 'Access' });
    await reply('supplies', 'The brushes are ready.', false, { exchange: 'Supplies' });
    const parent = await reply('schedule', 'The last session ends at noon.', false, { exchange: 'Schedule' });
    await reply('mine', 'I can stay to clean up.', false, { sender: 'person', read: true, parent });
  }
  for (let n = 1; n <= count; n++) {
    const to = names(n);
    ids[n] = await reply((to ? 'tell-r' : 'r') + n, to ? 'To you, reply ' + n + '. Please bring the long table.' : 'Reply ' + n + '. A settled note.', to,
      { ...(n === 1 ? { join: true } : {}), ...(n === count ? { read: true } : {}),
        ...(scene === 'pair' && n === 5 ? { sender: 'fixture-outside-agent', join: true } : {}) });
  }
  const act = (label, kind, id, args) => control({ method: 'stack_act', operation_id: key + '-' + label,
    sender: actor, kind, message_id: id, args }).then(committed);
  if (!sending) await act('fold', 'stack.level', root, { level: 'folded' });
  if (!browser) return;

  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 1400 }, colorScheme: 'light',
    reducedMotion: 'reduce', hasTouch: phone, isMobile: engine === 'chromium' && phone });
  const session = engine === 'chromium' && long ? await page.context().newCDPSession(page) : null;
  const press = loc => phone ? loc.tap() : loc.click();
  const shot = (id, fullPage = true) => page.screenshot({ path: join(out, key + '-' + id + '.png'), fullPage });
  const dossier = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const toggle = dossier.locator('.stack-toggle').first();
  const waitLevel = open => page.waitForFunction(({ root, open }) =>
    (document.querySelector('[data-stack="' + root + '"]')?.dataset.fold === 'open') === open, { root, open });
  async function step(id, action, capture = true) {
    record.phase = id;
    await action();
    await page.waitForTimeout(700);
    const state = record.steps[id] = await dossier.evaluate(geometry, labels);
    assert.equal(state.bound, true, 'reported the page’s own state');
    if (capture && pass === 1) await shot(id);
    return state;
  }
  const changeLevel = async open => { await press(toggle); await waitLevel(open); };
  const arrive = async (n, read = true) => {
    const id = await reply('note-' + n, 'A note to everyone. The path is mown.', false, { read });
    await dossier.locator('.message-card[data-id="' + id + '"]').waitFor();
    return id;
  };
  try {
    page.on('pageerror', e => record.errors.push(e.message));
    page.setDefaultTimeout(15000);
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await dossier.waitFor();
    report.served ??= await verifyPencilBuild(page, build);
    if (scene === 'closed') {
      await step('start', async () => {});
      await step('arrival', () => arrive(1));
      await step('second', () => arrive(2));
      return;
    }
    const opened = await step('open', () => sending ? waitLevel(true) : changeLevel(true));
    if (scene === 'reopen') {
      const closed = await step('close', () => changeLevel(false));
      const reopened = await step('reopen', () => changeLevel(true));
      if (side === 'head') {
        assert.deepEqual(closed.shown.map(r => r.card), ['root', 'r6']);
        for (const state of [opened, reopened]) {
          assert.ok(state.shown.some(r => r.card === 'tell-r5' && !r.folded && r.drawn));
        }
      }
      return;
    }
    if (scene === 'exchange-arrival') {
      const arrived = await step('arrival', async () => {
        const id = await reply('follow-up', 'The gate is open to everyone.', false,
          { sender: 'fixture-outside-agent', join: true, parent: ids.access, exchange: 'Access' });
        await dossier.locator('.message-card[data-id="' + id + '"]').waitFor({ state: 'attached' });
      });
      if (side === 'head') {
        assert.ok(arrived.shown.some(r => r.card === 'follow-up' && !r.folded && r.drawn));
        assert.equal(arrived.filed, null);
      }
      return;
    }
    if (scene === 'exchange') {
      const row = dossier.locator('.stack-exchange-toggle').filter({ hasText: 'Access' }).first();
      await step('toggle', () => press(row));
      const again = await step('restore', () => press(row));
      if (side === 'head') for (const state of [opened, again]) {
        assert.ok(state.shown.some(r => r.card === 'access' && !r.folded && r.drawn));
      }
      await step('arrival', () => arrive(1));
      return;
    }
    if (long) {
      await step('expand', () => press(dossier.locator('button.stack-run, button.stack-earlier').first()), false);
      await step('loaded', async () => {
        for (let turn = 0; turn < 6; turn++) {
          const more = dossier.getByRole('button', { name: 'Load earlier replies' });
          if (!await more.count()) break;
          await press(more.first());
          await page.waitForTimeout(600);
        }
        if (scene === 'edge') await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        if (scene === 'defer') await page.evaluate(() => window.scrollTo(0, 0));
      });
      await session?.send('Performance.enable');
      const before = await counters(session);
      const state = await step('arrival', () => arrive(1, false), false);
      const after = await counters(session);
      if (before) record.metrics = Object.fromEntries(Object.keys(after).map(k => [k, after[k] - before[k]]));
      if (pass === 1) {
        await shot('arrival');
        await shot('viewport', false);
      }
      if (scene === 'defer') {
        const scrolled = await step('offscreen', async () => {
          await page.keyboard.press('End');
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        });
        if (state.deferred && scrolled.section.bottom <= 0) assert.equal(scrolled.deferred, false);
        await step('return', () => toggle.scrollIntoViewIfNeeded());
      } else if (scene === 'edge') {
        const closed = await step('close', () => changeLevel(false));
        await step('reopen', () => changeLevel(true));
        if (side === 'head') assert.deepEqual(closed.shown.map(r => r.card), ['root', 'note-1']);
      } else if (scene === 'long') {
        const row = dossier.locator('button.stack-record-toggle, button.stack-run, button.stack-earlier').first();
        await row.scrollIntoViewIfNeeded();
        const bounds = await row.boundingBox();
        const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
        record.pressed = { x, y, label: await row.textContent() };
        const expanded = await step('history', () => phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
        record.sameTarget = await row.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), { x, y });
        const all = expanded.shown.filter(r => /^(tell-)?r\d+$/.test(r.card));
        assert.deepEqual(all.map(r => Number(r.card.split('r').at(-1))), Array.from({ length: count }, (_, i) => i + 1));
        if (side === 'head') {
          assert.equal(record.sameTarget, true);
          for (const id of ['tell-r4', 'tell-r9']) {
            assert.ok(state.shown.some(r => r.card === id && !r.folded && r.drawn), id);
            assert.ok(all.some(r => r.card === id && !r.folded && r.drawn), id);
          }
        }
      }
      return;
    }
    let source;
    await step('arrival', async () => { source = await arrive(1); });
    if (scene !== 'send1') await step('second', async () => { source = await arrive(2); });
    if (sending) {
      await step('write', async () => {
        await press(page.locator('#messages .message-card[data-id="' + source + '"] > .message-preview'));
        await page.locator('#reply-' + source + '-writing-body').fill('Thanks, I will bring it.');
      }, false);
      const sent = await step('sent', async () => {
        const send = page.locator('#reply-' + source + '-send');
        const [response] = await Promise.all([page.waitForResponse(r => {
          try { return r.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
        }), press(send)]);
        const result = committed(await response.json());
        labels[result.message_id] = 'mine-sent';
        await page.locator('#messages [data-pending-send]').waitFor({ state: 'detached' });
        await page.waitForTimeout(1200);
      });
      if (side === 'head') assert.equal(sent.fold, 'open');
      return;
    }
    if (scene === 'tells') {
      const row = dossier.locator('button.stack-earlier').first();
      record.earlier = await row.textContent();
      await step('history', () => press(row));
      if (side === 'head') assert.match(record.earlier, /··· earlier replies.*until/);
      return;
    }
    if (scene === 'live') {
      await step('reader-fold', () => act('fold-tell', 'message.fold', ids[5], { folded: true }));
      await step('third', () => arrive(3));
    }
    const closed = await step('close', () => changeLevel(false));
    const reopened = await step('reopen', () => changeLevel(true));
    if (side === 'head' && scene === 'live') {
      assert.deepEqual(closed.shown.map(r => r.card), ['root', 'note-3']);
      assert.ok(opened.shown.some(r => r.card === 'tell-r5' && !r.folded && r.drawn));
      assert.ok(!reopened.shown.some(r => r.card === 'tell-r5' && !r.folded));
      // The opening page can contain just the last two replies. Only loaded
      // messages can stay visible while earlier replies wait behind the row.
      if (reopened.loaded.includes('tell-r4')) {
        assert.ok(reopened.shown.some(r => r.card === 'tell-r4' && !r.folded && r.drawn));
      }
    }
  } catch (error) {
    await shot('error').catch(() => {});
    throw error;
  } finally {
    await page.close();
    assert.deepEqual(record.errors, []);
  }
}

try {
  const setup = await control({ method: 'ready' });
  assert.equal(new URL(setup.origin).hostname, '127.0.0.1');
  if (pw) {
    browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    report.version = browser.version();
  }
  for (const width of browser ? [390, 1280] : [390]) for (const pass of browser ? [1, 2] : [1]) {
    for (const scene of ['closed', 'pair', 'long', 'send', 'send1', 'tells', 'live', 'reopen', 'edge', 'plain', 'dense', 'defer', 'exchange', 'exchange-arrival']) {
      try { await sceneAt(setup, width, pass, scene); }
      catch (err) {
        const record = report.cases.at(-1);
        record.failure = String(err.stack);
        console.error(record.key, record.phase, record.failure);
        process.exitCode = 1;
      }
    }
  }
} finally {
  try { await browser?.close(); }
  finally {
    report.closed = !browser?.isConnected();
    fixture.stdin.end();
    report.exit = await exit;
    report.stderr = errors();
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
    assert.deepEqual(report.exit, { code: 0, signal: null }, report.stderr);
  }
}
