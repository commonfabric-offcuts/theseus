// From the checkout under test, pass OUT chromium|webkit [--before] [--repaired].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), repaired = flags.includes('--repaired');
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rail-density.mjs', 'rail-dense.css', 'pane-keys.mjs', 'outline-rail.mjs',
  'outcome-scope.mjs', 'topic-header-bar.mjs', 'glyphs.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, repaired, layouts: [], jumps: [], drawers: [], errors: [], interrupted: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};
let browser, page;
const ready = () => page.locator('body[data-ready=true]').waitFor();
const shot = name => page.screenshot({ path: join(out, name + '.png') });
const shortcut = async () => page.keyboard.press(await page.evaluate(() =>
  /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+Backslash' : 'Control+Backslash'));
const button = () => page.locator('#desktop-rail-toggle');
const layout = async (label, hidden) => {
  const info = await page.evaluate(() => {
    const one = selector => document.querySelector(selector);
    const box = selector => {
      const node = one(selector);
      if (!node?.getClientRects().length) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    const toggle = one('#desktop-rail-toggle');
    return { width: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth,
      rail: box('#rail'), grip: box('.rail-resize'), main: box('#main'), right: box('#things'),
      button: box('#desktop-rail-toggle'), wordmark: box('.wordmark'), header: box('.topic-header'),
      controls: toggle?.getAttribute('aria-controls'), expanded: toggle?.getAttribute('aria-expanded'),
      label: toggle?.getAttribute('aria-label'), active: document.activeElement.id,
      notices: one('#page-notices').parentElement.id, saved: localStorage.getItem('theseus-rail-hidden') };
  });
  report.layouts.push({ phase: label, ...info });
  assert.equal(info.overflow, 0);
  assert.equal(Boolean(info.rail), !hidden);
  assert.equal(Boolean(info.grip), !hidden);
  assert.equal(info.main.x, info.rail?.width ?? 0);
  assert.equal(info.notices, hidden ? 'main' : 'rail');
  if (before) assert.equal(info.button, null);
  else {
    assert.equal(await button().count(), 1);
    assert.equal(info.controls, 'rail');
    assert.equal(info.expanded, String(!hidden));
    assert.equal(info.label, hidden ? 'Show left rail' : 'Hide left rail');
    assert.ok(info.button.width >= 24 && info.button.height >= 24);
    if (hidden) assert.equal(info.button.x, info.header.x);
    else assert.ok(info.button.x + info.button.width <= info.wordmark.x);
  }
  return info;
};

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const workspace_id = 'orchard', topic_id = 'harvest';
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Orchard' }] }))[0]);
  const topics = [{ id: topic_id, workspace_id, title: 'Harvest dates' }, { id: 'fruit', workspace_id, title: 'Apple varieties' }];
  const [first] = (await control({ method: 'navigation_topics', topics })).map(committed);
  const root = first.message_id;
  const post = async (body, post_args) => committed(await control({ method: 'agent_message', sender: agent, topic_id,
    operation_id: randomUUID(), read: true, join: true, whole_topic: true, body, post_args })).message_id;
  const latest = await post('September is best for picking.', { reply_to: root, reply_without_quote: 'About the whole harvest.' });
  await post('Check the packing schedule.', { divergence_reason: 'A separate question for the orchard.' });
  committed(await control({ method: 'stack_act', sender: actor, message_id: root,
    kind: 'message.star', args: { starred: true }, operation_id: randomUUID() }));
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  let reloading = false;
  const reload = async () => {
    reloading = true;
    try { await page.reload({ waitUntil: 'commit' }); } finally { reloading = false; }
    await ready();
  };
  const open = async (width, touch = false) => {
    await page?.close();
    page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', ({ message }) => {
      // WebKit can cancel reads on the outgoing document before reload commits.
      const view = origin + '/api/view due to access control checks.';
      if (engine === 'webkit' && reloading && (message === view || message === view.slice('http:/'.length)))
        report.interrupted.push(message);
      else report.errors.push(message);
    });
    if (touch) await page.addInitScript(() => localStorage.setItem('theseus-rail-hidden', '1'));
    await page.goto(origin + '/?topic=' + topic_id);
    await ready();
  };
  await open(1440);
  report.served = await verifyPencilBuild(page, build);
  const star = page.locator('#outline a[data-dossier-id="' + root + '"]');
  await star.waitFor();
  const shown = await layout('initial', false);
  await shot('initial');
  await star.click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: 'Option+2', exact: true }).click();
  await star.locator('.rail-hotkeycap').waitFor({ state: 'attached' });
  // Activate the same loaded star through its assigned key even with the
  // outline off screen. Count the existing newest-reply lookup separately.
  const reads = report.reads = [];
  await page.evaluate(() => {
    window.starPresses = [];
    document.addEventListener('click', e => {
      const row = e.target.closest('[data-dossier-id]');
      if (row) window.starPresses.push(row.dataset.dossierId);
    }, true);
  });
  page.on('request', request => {
    if (!request.url().endsWith('/api/view')) return;
    const { name, args } = request.postDataJSON();
    if (name === 'topic_opening' || name === 'topic_messages') reads.push({ name, limit: args.limit, star: args.dossier_id === root });
  });
  const jump = async (state, pointer = false) => {
    await page.locator('#main').focus();
    const start = reads.length;
    if (pointer) await star.locator('.ol-dossier-words').click();
    else await page.keyboard.press('Alt+Digit2');
    assert.deepEqual(await page.evaluate(() => window.starPresses.splice(0)), [root]);
    // The drawer base cancels an assigned key's pending lookup on keydown.
    // Measure those reads too. Plain clicks must land on the newest reply.
    const landed = page.locator('#messages [data-id="' + latest + '"]:focus');
    if (pointer || repaired) await landed.waitFor();
    else await landed.waitFor({ timeout: 1200 }).catch(e => { if (e.name !== 'TimeoutError') throw e; });
    const requests = reads.slice(start);
    report.jumps.push({ state, pointer, landed: await landed.isVisible(), requests });
    if (repaired) assert.deepEqual(requests, []);
    assert.ok(requests.length <= 1 && requests.every(r => r.name === 'topic_messages' && r.star && r.limit === 2));
  };
  await jump('shown');
  await jump('shown click', true);
  await shortcut();
  const hidden = await layout('shortcut', !before);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), latest);
  if (!before) {
    assert.ok(hidden.main.width > shown.main.width);
    assert.equal(hidden.right.x, shown.right.x);
    assert.equal(hidden.saved, '1');
  }
  await shot('shortcut');
  await jump(before ? 'control' : 'hidden');
  await shortcut();
  await layout('restored', false);
  await jump('restored');
  await jump('restored click', true);
  const keys = report.jumps.filter(j => !j.pointer);
  assert.ok(keys.every(j => j.landed === keys[0].landed));
  assert.deepEqual(report.jumps.map(j => j.requests.length), Array(5).fill(report.jumps[0].requests.length));
  assert.equal(reads.length, report.jumps.reduce((sum, j) => sum + j.requests.length, 0));
  if (!before) {
    await page.locator('.rail-resize').press('ArrowRight');
    const resized = await layout('resized', false);
    assert.equal(resized.rail.width, shown.rail.width + 16);
    await button().click();
    assert.equal((await layout('button', true)).active, 'desktop-rail-toggle');
    await reload();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator('.topic-header-bar[data-pinned] > #desktop-rail-toggle').waitFor();
    await layout('reload', true);
    assert.ok((await button().boundingBox()).y >= 0);
    await shot('reload');
    await button().focus();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.topic-header > #desktop-rail-toggle:focus').waitFor();
    await shot('hidden-top');
    await page.setViewportSize({ width: 900, height: 850 });
    await layout('middle', true);
    await button().press('Enter');
    const restored = await layout('button restored', false);
    assert.equal(restored.rail.width, resized.rail.width);
    assert.equal(restored.active, 'desktop-rail-toggle');
    await star.waitFor();
    await page.locator('#settings-open').click();
    await page.locator('#settings-dialog [data-section="Keyboard shortcuts"]').click();
    await page.locator('#keyboard-shortcuts').waitFor();
    assert.match(await page.locator('#keyboard-shortcuts').innerText(), /⌘\\ · Ctrl\+\\/);
    await shortcut();
    await layout('modal', false);
    await shot('shortcuts');
    await page.keyboard.press('Escape');
    await page.locator('#settings-dialog').waitFor({ state: 'hidden' });
    await star.focus();
    await shortcut();
    assert.equal((await layout('from rail', true)).active, 'desktop-rail-toggle');
    await page.setViewportSize({ width: 700, height: 850 });
    await page.locator('#rail-open').click();
    await page.locator('#rail.open').waitFor();
    await page.locator('#rail-close').click();
    await page.setViewportSize({ width: 1440, height: 850 });
    await button().waitFor();
    await layout('back to desktop', true);
    await button().click();
    await page.locator('#outline a[data-topic-id="fruit"] .topic-rail-title').click();
    await page.waitForURL(url => url.searchParams.get('topic') === 'fruit');
    await ready();
    await shortcut();
    await layout('in place', true);
    await page.goBack();
    await page.waitForURL(url => url.searchParams.get('topic') === topic_id);
    await ready();
    await layout('back', true);
    await shortcut();
    await star.waitFor();
    await reload();
    await layout('shown reload', false);
    // Storage failure leaves the local control working for this page.
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'theseus-rail-hidden') throw new DOMException('Storage unavailable', 'QuotaExceededError');
        return write.call(this, key, value);
      };
    });
    await button().click();
    assert.equal((await layout('storage denied', true)).saved, null);
    await button().click();
    await layout('storage restored', false);
  }
  for (const width of [390, 1024]) {
    await open(width, true);
    const drawer = page.locator('#rail-open');
    await drawer.tap();
    await page.locator('#rail.open').waitFor();
    await shortcut();
    assert.equal(await button().isVisible(), false);
    assert.equal(await drawer.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#main').evaluate(node => node.inert), true);
    await shot('drawer-' + width);
    if (width <= 760) await page.locator('#rail-close').tap();
    else await page.touchscreen.tap(width - 10, 400);
    await page.locator('#rail.open').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => localStorage.getItem('theseus-rail-hidden')), '1');
    assert.equal(await page.locator('#main').evaluate(node => node.inert), false);
    report.drawers.push(width);
  }
  if (!before) {
    // A long outline can have the brand and its button far above the row
    // that owns the shortcut. Preserve that row and the reader's place.
    const workspaces = Array.from({ length: 20 }, (_, i) => ({ id: 'plot-' + i, title: 'Plot ' + i }));
    (await control({ method: 'navigation_workspaces', workspaces })).forEach(committed);
    await open(1024);
    await page.setViewportSize({ width: 1024, height: 480 });
    await page.locator('#outline .ol-outcome[data-workspace-id="plot-19"]').waitFor();
    const row = page.locator('#outline .ol-outcome .ol-name').last();
    await row.focus();
    const position = () => row.evaluate(node => {
      const { top, bottom } = node.getBoundingClientRect();
      const rail = document.getElementById('rail');
      return { top, bottom, scroll: rail.scrollTop, focused: document.activeElement === node };
    });
    const prior = await position();
    assert.ok(prior.focused && prior.scroll > 80);
    assert.ok((await button().boundingBox()).y < 0);
    await shortcut();
    assert.equal((await layout('long hidden', true)).active, 'desktop-rail-toggle');
    await shortcut();
    await layout('long restored', false);
    const after = await position();
    report.longRail = { prior, after };
    assert.deepEqual(after, prior);
    assert.ok(after.top >= 0 && after.bottom <= 480);
    await shot('long-restored');

    // A closed wiki link has a rail but deliberately hides its topic header.
    // Start from the saved preference and use both ways back twice.
    await shortcut();
    const wikiReads = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') {
        const { name } = request.postDataJSON();
        if (name?.startsWith('knowledge')) wikiReads.push(name);
      }
    });
    reloading = true;
    try { await page.goto(origin + '/?topic=' + topic_id + '&wiki=wiki-unknown', { waitUntil: 'commit' }); }
    finally { reloading = false; }
    await ready();
    const notice = page.getByRole('heading', { name: 'This wiki page isn’t open to you' });
    await notice.waitFor();
    report.denied = [];
    const checkDenied = async hidden => {
      assert.equal(await page.locator('#main > .topic-header').isHidden(), true);
      assert.equal(await notice.isVisible(), true);
      assert.equal(await page.locator('#rail').isVisible(), !hidden);
      assert.equal(await button().getAttribute('aria-label'), hidden ? 'Show left rail' : 'Hide left rail');
      const box = await button().boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 480 && box.width >= 24);
      if (hidden) assert.ok(box.y + box.height <= (await notice.boundingBox()).y);
      report.denied.push({ hidden, box });
    };
    await checkDenied(true);
    await shot('denied');
    for (let i = 0; i < 2; i++) {
      await button().click();
      await checkDenied(false);
      await button().click();
      await checkDenied(true);
      await shortcut();
      await checkDenied(false);
      await shortcut();
      await checkDenied(true);
    }
    assert.deepEqual(wikiReads, []);
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.closed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  report.stderr = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.stderr, '');
}
