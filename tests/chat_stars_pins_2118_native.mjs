// From either checkout, run this driver with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { glyph } from '../web/glyphs.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2), before = flag === '--before';
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['stack-look.css', 'look.css', 'dossier-chat.mjs', 'marks.mjs', 'message-menu.mjs', 'topic-pins.mjs', 'glyphs.mjs']);
const pinPath = glyph('pin', miniDocument()).querySelector('path').getAttribute('d');
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed({ actor, agent, origin, token, instance_id }, topic_id) {
  const peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Night shift', participants: [agent, peer] }] });
  const commit = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error)), receipt.result);
  const act = async fields => commit(await control({ operation_id: crypto.randomUUID(), ...fields }));
  const post = async (sender, body, post_args) => (await act({ method: 'agent_message', topic_id, sender, body,
    whole_topic: true, read: true, post_args })).message_id;
  const root = await post(agent, 'Overnight summary', { divergence_reason: 'Check the morning handover.' });
  const reply = (sender, text) => post(sender, text, { reply_to: root });
  const own = await reply(actor, 'Meet at the north gate at seven. Follow the path by the lake to the old lodge.');
  await reply(peer, 'I checked the weather.');
  const pinned = await reply(peer, 'Collect the keys at the front desk.');
  const end = await reply(peer, 'Thanks.');
  const note = await post(agent, 'The map is ready.', { reply_to: root, reply_without_quote: 'About the handover.',
    intent: 'tell', addressees: [peer] });
  const stack = (message_id, kind, args) => act({ method: 'stack_act', sender: actor, message_id, kind, args });
  for (const id of [own, pinned, end]) await stack(id, 'message.fold', { folded: true });
  for (const id of [own, pinned, end, note]) await stack(id, 'message.star', { starred: true });
  await stack(root, 'stack.level', { level: 'open', view: 'chat' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin), { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  for (const message_id of [own, pinned]) commit(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'topic_pin.set',
    target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
    expected: { authority: { authority_id, authority_epoch } } }));
  return { url: origin + '/?topic=' + topic_id, root, ids: { own, pinned, end, note } };
}

function inspect(card) {
  const box = card.querySelector('.chat-surface').getBoundingClientRect();
  const toggle = card.querySelector('.message-author .card-star'), pin = card.querySelector('.chat-pin');
  const mark = card.querySelector('.chat-star'), star = mark ?? toggle;
  const s = star.getBoundingClientRect(), p = pin?.getBoundingClientRect();
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    .map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + [.2126, .7152, .0722][i] * v, 0);
  const ratio = node => {
    const layers = [];
    for (let el = node; el; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor);
    ctx.clearRect(0, 0, 1, 1);
    layers.forEach(paint);
    const bg = luminance();
    paint(getComputedStyle(node).color);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  };
  const style = getComputedStyle(star), own = card.dataset.chatBubble === 'own';
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const text = card.querySelector('.message-preview').getBoundingClientRect();
  const edge = card.dataset.chatBubble === 'own' ? text.left + 1 : text.right - 1;
  return { side: card.dataset.chatBubble, run: card.dataset.chatRun, starred: card.dataset.starred,
    folded: card.dataset.folded === 'true', whole: card.querySelector('.message-preview').getClientRects().length > 0,
    star: star.textContent, ratio: ratio(star), visible: !!s.width && getComputedStyle(star).visibility === 'visible',
    badge: !!mark && mark.getAttribute('aria-hidden') === String(!!toggle.getClientRects().length) &&
      mark.getAttribute('role') === 'img' && mark.getAttribute('aria-label') === 'Starred' &&
      style.pointerEvents === 'none' && mark.tabIndex === -1 && toggle.getAttribute('aria-pressed') === 'true',
    corner: [(own ? box.left - s.left : s.right - box.right) / rem, (box.top - s.top) / rem],
    size: [s.width / rem, s.height / rem, parseFloat(style.fontSize) / rem],
    ring: style.borderStyle === 'solid' && style.borderColor === style.color && parseFloat(style.borderWidth) >= 1,
    inside: s.left >= 0 && s.right <= document.documentElement.clientWidth,
    clear: !document.elementFromPoint(edge, text.top + 9)?.closest('.card-star'),
    pin: pin && { text: pin.textContent, above: !!p.width && p.bottom <= box.top + 1, ratio: ratio(pin),
      weight: getComputedStyle(pin).fontWeight, width: pin.querySelector('svg').getBoundingClientRect().width,
      align: getComputedStyle(pin.querySelector('svg')).verticalAlign,
      path: pin.querySelector('[data-glyph=pin] path')?.getAttribute('d') } };
}

async function scene(facts, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  if (process.env.CHAT_PIN_CASE && process.env.CHAT_PIN_CASE !== key) return;
  const { url, root, ids } = await seed(facts, key);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, before, errors: [], rows: {}, jumps: [], writes: [] };
  reports.push(report);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) {
      const cmd = request.postDataJSON();
      if (['message.fold', 'message.star'].includes(cmd?.kind)) report.writes.push([cmd.kind, cmd.target.message_id]);
    }
  });
  page.setDefaultTimeout(8000);
  const press = node => phone ? node.tap() : node.click();
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const center = node => node.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    const stack = page.locator('#messages .reply-stack[data-view=chat][data-stack="' + root + '"]');
    const card = id => stack.locator('.message-card[data-id="' + id + '"][data-chat-bubble]');
    const pin = page.locator('#topic-pins .topic-pin[data-kind=message]').filter({ hasText: 'Collect the keys' });
    const target = card(ids.pinned);
    const clearTools = async (el, name) => {
      const bar = page.locator('.message-bar[role=toolbar]:visible');
      await center(el);
      await el.locator('.message-preview').hover();
      await bar.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const b = await bar.boundingBox();
      const marks = await el.locator('.chat-star, .message-author .card-star, .chat-pin').evaluateAll(
        nodes => nodes.flatMap(node => [...node.getClientRects()].map(rect => rect.toJSON())));
      assert.ok(marks.length > 0 && marks.every(a => a.x >= b.x + b.width || b.x >= a.right ||
        a.y >= b.y + b.height || b.y >= a.bottom), JSON.stringify({ name, marks, b }));
      if (name === 'pinned' || name === 'own') await shot(name + '-tools');
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 16 });
      assert.ok(await bar.evaluate(node => node.matches(':hover')), name + ' toolbar reachable');
      assert.ok(await el.evaluate(node => node.classList.contains('lit')), name + ' still owns the toolbar');
      return true;
    };
    await pin.waitFor();
    await target.waitFor();
    if (!before) await target.locator('.chat-pin').waitFor();
    for (const [name, id] of Object.entries(ids)) {
      await center(card(id));
      report.rows[name] = await card(id).evaluate(inspect);
    }
    await center(target);
    await shot('bubbles');
    assert.equal(report.rows.pinned.run, 'middle');
    for (const [name, row] of Object.entries(report.rows)) {
      assert.equal(row.starred, 'true');
      assert.ok(!row.folded && row.whole);
      if (before || !['own', 'pinned'].includes(name)) assert.equal(row.pin, null);
      else {
        assert.equal(row.pin.path, pinPath);
        assert.equal(row.pin.text, 'Pinned ·');
        assert.ok(row.pin.above && row.pin.ratio >= 4.5, JSON.stringify(row.pin));
        assert.deepEqual([row.pin.weight, row.pin.width, row.pin.align], ['600', 14, '-2px']);
      }
      if (before) { assert.equal(row.badge, false); continue; }
      assert.ok(row.visible && row.badge && row.inside && row.ring && row.clear && row.star === '★' && row.ratio >= 4.5, JSON.stringify(row));
      for (const [i, expected] of [.45, .55, 1.15, 1.15, .72].entries())
        assert.ok(Math.abs([...row.corner, ...row.size][i] - expected) < .04, JSON.stringify(row));
    }
    if (!before && !phone) {
      // A popped-out message leaves the feed with its original card.
      report.windowClear = await target.evaluate(el => {
        const host = document.createElement('div');
        host.className = 'message-window-body';
        host.append(el.cloneNode(true));
        document.body.append(host);
        const marks = host.querySelectorAll('.chat-star, .chat-pin');
        const clear = marks.length === 2 && [...marks].every(mark => getComputedStyle(mark).display === 'none');
        host.remove();
        return clear;
      });
      assert.ok(report.windowClear);
      for (const [name, id] of Object.entries(ids)) report.rows[name].barClear = await clearTools(card(id), name);
      await page.mouse.move(1, 1);
    }
    const copy = pin.locator('[data-pin-message="' + ids.pinned + '"] .message-preview');
    if (!await copy.isVisible()) await press(pin.locator('.topic-pin-open'));
    await copy.waitFor();
    if (!before) {
      await center(copy);
      report.selection = await copy.evaluate(el => {
        const selection = document.getSelection();
        selection.selectAllChildren(el);
        el.click();
        const stayed = !selection.isCollapsed && !document.activeElement?.closest('#messages [data-id]');
        selection.removeAllRanges();
        return stayed;
      });
      assert.ok(report.selection);
    }
    const link = pin.locator('.topic-pin-source');
    for (let i = 0; i < 2; i++) {
      await center(copy);
      await press(before ? link : copy);
      await page.waitForFunction(id => document.activeElement?.closest('#messages [data-id]')?.dataset.id === id, ids.pinned);
      const landed = await target.evaluate(el => {
        const rect = el.querySelector('.chat-surface').getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return { unobscured: !!hit && el.contains(hit), lit: el.classList.contains('waiting-landing'),
          top: rect.top, bottom: rect.bottom };
      });
      report.jumps.push(landed);
      assert.ok(landed.unobscured && landed.lit);
    }
    await shot('jump');
    assert.deepEqual(report.writes, []);
    if (!before) {
      const star = target.locator('.card-star');
      await press(star);
      await target.locator('.card-star[aria-pressed=false]').waitFor({ state: 'attached' });
      await target.locator('.chat-star').waitFor({ state: 'detached' });
      await target.locator('.chat-pin').waitFor();
      if (!phone) report.pinOnlyClear = await clearTools(target, 'pin-only');
      assert.deepEqual(report.writes, [['message.star', ids.pinned]]);
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    await shot('failure').catch(e => console.error(e.message));
    console.error(key, error.message.slice(0, 420));
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await scene(facts, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (!reports.length || reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
