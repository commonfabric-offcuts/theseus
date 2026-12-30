// From the checkout under test, run with OUT chromium|webkit [--quick].
// Hold preparation before the server can publish. Sample actual paints,
// including the first local reply and the transition to its saved identity.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...args] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['pending-sends.mjs', 'dossier-chat.mjs', 'reply-stacks.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

function observeSend(button, text) {
  const frames = [];
  let first, tick;
  window.finishPendingTrace = () => { cancelAnimationFrame(tick); return frames; };
  function sample() {
    const cards = [...document.querySelectorAll('#messages .stack-replies > .message-card')]
      .filter(card => card.querySelector(':scope > .message-preview')?.textContent.includes(text));
    const card = cards[0];
    if (card) {
      const surfaces = card.querySelectorAll(':scope > .chat-surface');
      const surface = surfaces[0], words = card.querySelector(':scope > .message-preview').firstChild;
      const status = card.querySelector('.pending-send-state');
      const box = surface?.getBoundingClientRect(), row = card.getBoundingClientRect();
      const style = surface && getComputedStyle(surface);
      first ??= { card, surface, words };
      const details = [...card.querySelectorAll('.pending-send-state,.pending-send-reason,.pending-send-check')]
        .filter(node => node.getClientRects().length && node.textContent);
      frames.push({
        count: cards.length, side: card.dataset.chatBubble, surfaces: surfaces.length,
        same: card === first.card && surface === first.surface && words && words === first.words,
        pending: card.hasAttribute('data-pending-send'), id: card.dataset.id,
        status: status?.textContent, below: details.every(node => node.getBoundingClientRect().top >= box?.bottom - 0.5),
        width: box?.width, height: box?.height, edge: row.right - box?.right,
        top: box?.top - row.top, right: box?.right, fill: style?.backgroundColor, radius: style?.borderRadius,
      });
    } else if (first) frames.push({ count: 0 });
    tick = requestAnimationFrame(sample);
  }
  button.addEventListener('pointerdown', () => { tick = requestAnimationFrame(sample); }, { once: true });
}

function checkTrace(frames, refused) {
  assert.ok(frames.filter(f => f.pending && f.status === 'Sending…').length >= 2, 'held the visible Sending line');
  const last = frames.at(-1);
  if (refused) assert.match(last.status, /^Not sent/);
  else assert.ok(last.id && !last.pending && last.status === undefined, 'the status left on adoption');
  for (const frame of frames) {
    assert.ok(frame.count === 1 && frame.side === 'own' && frame.surfaces === 1 && frame.same, JSON.stringify(frame));
    assert.ok(frame.below && frame.width > 0 && frame.height > 0 && Math.abs(frame.edge) <= 1, JSON.stringify(frame));
    assert.ok(frame.fill && frame.fill !== 'rgba(0, 0, 0, 0)' && frame.radius !== '0px');
    assert.deepEqual([frame.fill, frame.radius], [last.fill, last.radius]);
    for (const key of ['width', 'height', 'right', 'top']) {
      assert.ok(Math.abs(frame[key] - last[key]) <= 1, key + ' shifted ' + JSON.stringify([frame, last]));
    }
  }
}

async function scene(facts, look, scheme, width, retry = false) {
  const phone = width === 390, peer = 'fixture-other-person';
  const name = [engine, look, scheme, width, retry ? 'retry' : 'send'].join('-');
  const report = { name, attempts: [], errors: [], sends: 0 };
  reports.push(report);
  const [opening] = await control({ method: 'navigation_topics', topics: [{
    id: name, title: 'Watch notes', participants: [facts.agent, peer],
  }] });
  const root = opening.result.message_id;
  const reply = await control({ method: 'agent_message', operation_id: name + '-peer', sender: peer, topic_id: name,
    body: 'Is the gate open?', whole_topic: true, read: true, post_args: { reply_to: root } });
  assert.equal(reply.status, 'committed');
  const view = await control({ method: 'stack_act', operation_id: name + '-chat', sender: facts.actor,
    kind: 'stack.level', message_id: root, args: { view: 'chat', level: 'open' } });
  assert.equal(view.status, 'committed');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: scheme, reducedMotion: 'no-preference' });
  page.on('pageerror', error => report.errors.push(error.message));
  page.setDefaultTimeout(10000);
  const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png') });
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  const target = page.locator('#messages .message-card[data-id="' + reply.result.message_id + '"]');
  const field = page.locator('#messages .card-reply-composer textarea[id$="-writing-body"]:visible');
  const send = page.locator('#messages .card-reply-composer button.compose-send:visible');
  const words = width === 390 ? 'Yes.' : 'The gate is open. I will lock it tonight.';
  let gate, release;
  try {
    await page.route('**/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command.kind === 'message.send') report.sends++;
      if (command.kind !== 'submission.prepare') return route.continue();
      if (await gate) return route.fulfill({ json: { instance_id: command.instance_id, operation_id: command.operation_id,
        kind: command.kind, recorded: true, status: 'rejected', error: { code: 'INVALID_ARGUMENT', message: 'Check the address.' } } });
      return route.continue();
    });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), false);
    await target.locator(':scope > .chat-surface').waitFor();
    for (const refused of retry ? [true, false] : [false]) {
      if (!await field.isVisible()) {
        const preview = target.locator(':scope > .message-preview');
        if (phone) {
          if (!await target.evaluate(el => el.classList.contains('lit'))) await preview.tap();
        } else await preview.hover();
        const replyButton = page.locator('.message-bar:visible [data-act=reply]');
        if (phone) await replyButton.tap();
        else await replyButton.click();
      }
      await field.waitFor();
      if (retry && !refused) assert.equal(await field.inputValue(), words, 'the refused draft is recoverable');
      else await field.fill(words);
      gate = new Promise(resolve => { release = resolve; });
      await send.evaluate(observeSend, words);
      const request = page.waitForRequest(r => r.url().endsWith('/api/command') && r.postDataJSON()?.kind === 'submission.prepare');
      if (phone) await send.tap();
      else await send.click();
      await request;
      const local = page.locator('#messages [data-pending-send]').filter({ hasText: words });
      await local.waitFor();
      await settle();
      await shot(refused ? 'before-refusal' : 'pending');
      release(refused);
      if (refused) {
        await local.locator('.pending-send-reason').waitFor();
        assert.equal(report.sends, 0);
      } else {
        await page.locator('#messages .stack-replies > .message-card[data-id] > .message-preview').filter({ hasText: words }).waitFor();
        await local.waitFor({ state: 'detached' });
      }
      await settle();
      await shot(refused ? 'refused' : 'sent');
      const frames = await page.evaluate(() => window.finishPendingTrace());
      report.attempts.push({ refused, frames });
      checkTrace(frames, refused);
    }
    assert.equal(report.sends, 1);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    await shot('failure').catch(() => {});
    console.error(name, error.message);
  } finally {
    release?.(true);
    await page.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const quick = args.includes('--quick');
  for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (quick && (look !== 'paper' || scheme !== 'light')) continue;
    for (const width of [1280, 390]) await scene(facts, look, scheme, width);
  }
  if (!quick) for (const width of [1280, 390]) await scene(facts, 'paper', 'light', width, true);
  if (reports.some(report => !report.passed)) process.exitCode = 1;
} finally {
  try {
    await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), reports }, null, 2));
    await browser?.close();
  } finally {
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
