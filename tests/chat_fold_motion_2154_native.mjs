// Run against the current checkout with OUT chromium|webkit [--quick].
// The isolated fixture records real fold commands. Sample through the animation,
// including its first paint, rather than checking only the folded line at rest.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { DONE_GAP } from '../web/message-fold-swipe.mjs';

const [out, engine, flag] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['fold-motion.mjs', 'reply-stacks.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed({ actor, agent }, topic, view, wrapped = false) {
  const peer = 'fixture-other-person';
  const [opening] = await control({ method: 'navigation_topics',
    topics: [{ id: topic, title: 'Harbor watch', participants: [agent, peer] }] });
  // A reply between other people gets a .message-fold wrapper.
  const root = wrapped ? (await control({ method: 'agent_message', topic_id: topic, sender: peer,
    operation_id: crypto.randomUUID(), read: true, whole_topic: true, body: 'Pier report',
    post_args: { divergence_reason: 'Separate dock update.' } })).result.message_id : opening.result.message_id;
  const post = async (sender, body, fields = {}) => {
    const r = await control({ method: 'agent_message', topic_id: topic, operation_id: crypto.randomUUID(),
      sender, body, read: true, whole_topic: true, post_args: { reply_to: root, ...fields } });
    assert.equal(r.status, 'committed', JSON.stringify(r.error));
    return r.result.message_id;
  };
  const first = await post(actor, 'Here is the new schedule.');
  const own = await post(actor, 'The ferry leaves at seven.\n\nMeet us at the pier.\n\nBring your ticket.');
  const other = await post(wrapped ? agent : peer, 'The tide is coming in.\n\nThe path is clear.\n\nI will open the gate.',
    wrapped ? { intent: 'tell', addressees: [peer], reply_without_quote: 'This answers the full report.' } : {});
  const last = await post(peer, 'See you there.');
  const r = await control({ method: 'stack_act', sender: actor, message_id: root, kind: 'stack.level',
    args: { view, level: 'open' }, operation_id: crypto.randomUUID() });
  assert.equal(r.status, 'committed', JSON.stringify(r.error));
  const ids = [first, own, other, last];
  // Cards collapses older read replies into summaries even in an open stack.
  // Mark the incoming replies so both folds have a visible following card.
  if (view === 'cards') await control({ method: 'mark', operation_id: crypto.randomUUID(), message_ids: ids, marked: true });
  return ids;
}

function record({ ids, index, chat }) {
  const card = n => document.querySelector('#messages .message-card[data-id="' + ids[n] + '"]');
  const list = card(index).closest('.stack-replies');
  const describe = node => {
    node = node.querySelector(':scope > .message-card') ?? node;
    const surface = node.querySelector(':scope > .chat-surface');
    const rect = (surface ?? node).getBoundingClientRect(), css = getComputedStyle(surface ?? node);
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, fill: css.backgroundColor,
      radius: css.borderRadius, side: node.dataset.chatBubble, display: getComputedStyle(node).display };
  };
  const samples = [];
  let frame;
  const sample = phase => {
    const row = card(index), ghost = document.querySelector('.fold-ghost');
    const next = card(index + 1), matrix = getComputedStyle(next).transform;
    const dy = matrix === 'none' ? 0 : new DOMMatrixReadOnly(matrix).m42;
    const rect = row.getBoundingClientRect(), neighbor = next.getBoundingClientRect();
    samples.push({ phase, time: performance.now(), folded: row.dataset.folded === 'true',
      opacity: Number(getComputedStyle(row).opacity), row: describe(row),
      // Only Chat checks the preceding bubble. Cards may put it under Earlier replies.
      above: chat ? card(index - 1).getBoundingClientRect().top : null,
      top: rect.top, below: neighbor.top, gap: neighbor.top - dy - rect.bottom,
      ghost: ghost && { ...describe(ghost), opacity: Number(getComputedStyle(ghost).opacity),
        clipped: getComputedStyle(ghost).clipPath, inList: ghost === list.lastElementChild && ghost.offsetParent === list,
        fixed: ghost.parentElement === document.body && getComputedStyle(ghost).position === 'fixed',
        inert: ghost.inert && ghost.getAttribute('aria-hidden') === 'true' && !ghost.hasAttribute('data-id') } });
  };
  const observer = new MutationObserver(changes => {
    if (changes.some(c => [...c.addedNodes].some(n => n.classList?.contains('fold-ghost')))) sample('insert');
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const tick = () => { sample('frame'); frame = requestAnimationFrame(tick); };
  sample('before');
  frame = requestAnimationFrame(tick);
  window.finishFold = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    sample('settled');
    return samples;
  };
}

function verify(samples, chat, reduced, side) {
  const first = samples[0], last = samples.at(-1);
  const moving = samples.filter(s => s.ghost);
  assert.ok(!first.folded && last.folded && !last.ghost && last.opacity === 1);
  assert.ok(last.below < first.below - 5, 'following row closes up');
  if (chat) assert.equal(first.row.side, side);
  if (reduced) return assert.equal(moving.length, 0, 'no reduced-motion clone');
  const frames = moving.filter(s => s.phase === 'frame');
  assert.ok(frames.length >= 3, 'sample the actual close-up');
  assert.ok(moving.some(s => s.opacity === 0) && frames.some(s => s.opacity > 0 && s.opacity < 1), 'folded row fades in');
  assert.ok(frames.some(s => s.ghost.opacity > 0 && s.ghost.opacity < 1 && s.ghost.clipped.startsWith('inset(')));
  for (const { ghost } of moving) {
    assert.ok(ghost.inert);
    if (!chat) { assert.ok(ghost.fixed); continue; }
    for (const key of ['display', 'fill', 'radius', 'side']) assert.equal(ghost[key], first.row[key], key);
    for (const key of ['x', 'y', 'width', 'height'])
      assert.ok(Math.abs(ghost[key] - first.row[key]) <= 1, key + ' changed from ' + first.row[key] + ' to ' + ghost[key]);
    assert.ok(ghost.inList, 'last child of the positioning reply list');
  }
  if (chat) for (const [i, s] of samples.entries()) {
    assert.equal(s.row.side, side);
    assert.equal(s.row.display, 'grid');
    assert.ok(Math.abs(s.above - first.above) <= 1, 'preceding row stays still');
    // Subtract only the intended slide. A clone between neighbors changes the gap.
    assert.ok(Math.abs(s.gap - first.gap) <= 1, 'adjacent row spacing');
    if (i) assert.ok(s.below <= samples[i - 1].below + 1 && s.below >= last.below - 1, 'no reverse or overshoot');
  }
}

async function scene(facts, width, look, colorScheme, view = 'chat', reduced = false) {
  const phone = width === 390, chat = view === 'chat';
  const key = [engine, width, look, colorScheme, view, reduced ? 'reduced' : 'normal'].join('-');
  const ids = await seed(facts, key, view);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const report = { key, errors: [], folds: [] };
  reports.push(report);
  page.on('pageerror', error => report.errors.push(error.message));
  page.setDefaultTimeout(6500);
  const shot = stage => page.screenshot({ path: join(out, key + '-' + stage + '.png') });
  try {
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      localStorage.setItem('theseus-fold-on-swipe', 'on');
    }, look);
    await page.goto(facts.origin + '/?topic=' + key);
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), reduced);
    const protocol = phone && (engine === 'chromium' ? await page.context().newCDPSession(page)
      : page._connection.toImpl(page).delegate._pageProxySession);
    for (const index of [1, 2]) {
      const id = ids[index], side = index === 1 ? 'own' : 'peer';
      const card = page.locator('#messages .reply-stack[data-view=' + view + '] .message-card[data-id="' + id + '"]');
      const words = card.locator(':scope > .message-preview');
      await words.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForTimeout(DONE_GAP + 50);
      const box = await words.boundingBox();
      const x = Math.round(box.x + 10), y = Math.round(box.y + 9);
      const press = !phone && chat;
      const fold = page.locator('.message-bar:visible [data-act=fold]');
      if (press) { await words.hover(); await fold.hover(); }
      else if (!phone) await page.mouse.move(x, y);
      if (!reduced && index === 1) await shot('before');
      await page.evaluate(record, { ids, index, chat });
      const saved = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command')) return false;
        const cmd = response.request().postDataJSON();
        return cmd.kind === 'message.fold' && cmd.target.message_id === id && cmd.args.folded;
      });
      saved.catch(() => {});
      if (press) await fold.click();
      else if (phone) {
        // WebKit needs the lifted contact on touchEnd, Chromium the remaining contacts.
        for (const [type, dx] of [['touchStart', 0], ['touchMove', 32], ['touchMove', 86], ['touchEnd', 86]]) {
          await protocol.send('Input.dispatchTouchEvent', { type, touchPoints:
            type === 'touchEnd' && engine === 'chromium' ? [] : [{ id: 1, x: x + dx, y }] });
        }
      } else await page.mouse.wheel(-100, 0);
      if (!reduced && index === 1) await shot('closing');
      assert.equal((await (await saved).json()).status, 'committed');
      await card.locator('.message-folded').waitFor();
      await page.locator('.fold-ghost').waitFor({ state: 'detached' });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const samples = await page.evaluate(() => window.finishFold());
      report.folds.push({ side, samples });
      if (!reduced && index === 1) await shot('after');
      try { verify(samples, chat, reduced, side); }
      catch (e) { report.errors.push(side + ' ' + e.stack); }
    }
  } catch (e) {
    report.errors.push(e.stack);
    await shot('failure');
  } finally {
    console.log(key, report.errors.length ? report.errors.join('\n') : 'pass');
    await page.close();
  }
}

// Pause the real animations in this separate interruption case only. The
// ordinary scenarios above always run at the browser's native rate.
async function interrupt(facts) {
  const key = engine + '-overlap';
  const ids = await seed(facts, key, 'chat', true);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
  const report = { key, errors: [], folds: [] };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(6000);
  try {
    await page.goto(facts.origin + '/?topic=' + key);
    await page.locator('body[data-ready=true]').waitFor();
    const card = i => page.locator('#messages .message-card[data-id="' + ids[i] + '"]');
    await card(2).locator('xpath=..').and(page.locator('.message-fold')).waitFor();
    const stack = page.locator('#messages .reply-stack').filter({ has: page.locator('[data-id="' + ids[1] + '"]') });
    await stack.evaluate(el => {
      window.heldFolds = [];
      const observer = new MutationObserver(changes => {
        for (const change of changes) for (const node of change.addedNodes) {
          if (!node.classList?.contains('fold-ghost')) continue;
          window.heldFolds.push(node);
          for (const a of el.getAnimations({ subtree: true })) {
            if (a.effect.getKeyframes().some(k => k.opacity !== undefined) && a.effect.getTiming().duration === 260) {
              a.pause();
              a.currentTime = 10;
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    for (const i of [2, 1]) {
      await card(i).evaluate(el => el.focus({ preventScroll: true }));
      await page.keyboard.press('x');
      await card(i).locator('.message-folded').waitFor();
      await page.waitForFunction(n => window.heldFolds.length === n, 3 - i);
    }
    report.copies = await page.evaluate(() => window.heldFolds.map(el => {
      const card = el.querySelector(':scope > .message-card') ?? el;
      return { side: card.dataset.chatBubble, attached: el.isConnected, grid: getComputedStyle(card).display,
        surface: card.querySelector('.chat-surface').getBoundingClientRect().width, animations: el.getAnimations().length };
    }));
    assert.deepEqual(report.copies.map(c => c.side), ['outline', 'own']);
    assert.ok(report.copies.every(c => c.attached && c.grid === 'grid' && c.surface > 0 && c.animations === 1));
    const more = stack.locator(':scope > .stack-tools [data-tool=menu]');
    await more.focus();
    await more.click();
    await page.locator('.message-menu-list.menu-palette:visible [data-dossier-view=cards]').click();
    await page.waitForFunction(() => window.heldFolds.every(node => !node.isConnected));
    assert.equal(await stack.getAttribute('data-view'), 'cards');
    assert.equal(await page.locator('.fold-ghost').count(), 0);
    for (const i of [1, 2]) assert.equal(await card(i).evaluate(el =>
      getComputedStyle(el.closest('.message-fold') ?? el).opacity), '1');
  } catch (e) {
    report.errors.push(e.stack);
    await page.screenshot({ path: join(out, key + '-failure.png') });
  } finally {
    console.log(key, report.errors.length ? report.errors.join('\n') : 'pass');
    await page.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
      if (flag === '--quick' && (look !== 'paper' || scheme !== 'light')) continue;
      await scene(facts, width, look, scheme);
    }
    await scene(facts, width, 'paper', 'light', 'chat', true);
    await scene(facts, width, 'black', 'dark', 'cards');
  }
  await interrupt(facts);
  if (reports.some(r => r.errors.length)) process.exitCode = 1;
} finally {
  try {
    await writeFile(join(out, engine + '.json'), JSON.stringify({ version: browser?.version(), reports }));
    await browser?.close();
  } finally {
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
