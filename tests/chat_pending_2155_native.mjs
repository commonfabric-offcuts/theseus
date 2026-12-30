// From the checkout under test, run with OUT chromium|webkit [--quick].
// Use --older to isolate the A, B, reply-to-A regression on the held build.
// Add --composer for the combined check with the kept reply box (2156).
// Hold preparation before the server can publish. Sample actual paints,
// including the first local reply and the transition to its saved identity.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...args] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
const engines = process.env.AIM_PLAYWRIGHT_CORE.endsWith('.mjs')
  ? await import(process.env.AIM_PLAYWRIGHT_CORE) : createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const composer = args.includes('--composer');
const build = pencilBuild(['pending-sends.mjs', 'dossier-chat.mjs', 'reply-stacks.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function centerDossier({ origin, token, instance_id }) {
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  if (order.enabled) return;
  const body = JSON.stringify({ v: 1, instance_id, operation_id: '2155-center', kind: 'dossier_order.set',
    target: {}, args: { enabled: true }, expected: { order_revision: order.revision, authority: { authority_id, authority_epoch } } });
  const answer = await (await fetch(origin + '/api/command', { method: 'POST', headers, body })).json();
  assert.equal(answer.status, 'committed');
}

function observeSend(button, { text, sourceId }) {
  const frames = [];
  // Confirmation can light the saved card. Resolve both own colors once
  // using this engine's serialization of the 4% Chat highlight.
  const sampleColor = document.createElement('span');
  sampleColor.style.cssText = 'display:none;color:#000;background-color:color-mix(in srgb,#e0e8e5 4%,#000)';
  document.body.append(sampleColor);
  const { color: resting, backgroundColor: highlighted } = getComputedStyle(sampleColor);
  sampleColor.remove();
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
      const list = card.parentElement, author = card.querySelector(':scope > .message-author');
      const previous = [...list.querySelectorAll(':scope > [data-id][data-chat-bubble]')].filter(el => el !== card).at(-1);
      const neighbor = previous?.querySelector(':scope > .chat-surface');
      const previousAuthor = previous?.querySelector(':scope > .message-author');
      const source = document.querySelector('#messages .message-card[data-id="' + sourceId + '"]');
      const credit = source?.querySelector(':scope > .message-author');
      const arrow = credit?.querySelector('.replied-mark')?.getBoundingClientRect();
      const tail = credit?.querySelector('.message-header-tail')?.getBoundingClientRect();
      const echo = card.previousElementSibling?.matches('.reply-echo') ? card.previousElementSibling : null;
      // Measure the refused draft and the touch toolbar independently.
      // A feedback or waiting row between them must still fail the test.
      const editor = previous?.querySelector(':scope > .card-reply-composer');
      const restored = editor?.getClientRects().length &&
        editor.querySelector('textarea[id$="-writing-body"]')?.value === text;
      const tools = previous ? parseFloat(getComputedStyle(previous).getPropertyValue('--chat-tools') || '0') : 0;
      const draft = restored ? editor.getBoundingClientRect().height + parseFloat(getComputedStyle(editor).marginTop)
        + parseFloat(getComputedStyle(editor).marginBottom) : 0;
      const lit = card.classList.contains('lit');
      first ??= { card, surface, words };
      const details = [...card.querySelectorAll('.pending-send-state,.pending-send-reason,.pending-send-check')]
        .filter(node => node.getClientRects().length && node.textContent);
      frames.push({
        atMs: performance.now(), count: cards.length, side: card.dataset.chatBubble, surfaces: surfaces.length,
        same: card === first.card && surface === first.surface && words && words === first.words,
        pending: card.hasAttribute('data-pending-send'), id: card.dataset.id,
        run: card.dataset.chatRun, byline: Boolean(author?.getClientRects().length),
        neighbor: previous?.dataset.chatRun, neighborRadius: neighbor && getComputedStyle(neighbor).borderBottomRightRadius,
        dividers: list.querySelectorAll(':scope > .chat-time-break').length,
        draft, tools, viewportTop: box?.top, listTop: box?.top - list.getBoundingClientRect().top,
        previousCredit: previousAuthor?.getBoundingClientRect().height,
        sourceFolded: source?.dataset.folded === 'true', sourceHeight: source?.getBoundingClientRect().height,
        arrow: arrow && { width: arrow.width, height: arrow.height, gap: arrow.left - tail?.right,
          room: source.getBoundingClientRect().right - arrow.right },
        gap: box?.top - previous?.getBoundingClientRect().bottom,
        echo: echo && { side: echo.dataset.chatSide, parent: echo.dataset.chatParent, text: echo.querySelector('.reply-echo-excerpt')?.dataset.words,
          width: echo.getBoundingClientRect().width, height: echo.getBoundingClientRect().height },
        lit, baseFill: style?.getPropertyValue('--message-card-surface').trim(),
        expectedFill: lit ? highlighted : resting, statusShown: details.includes(status),
        status: status?.textContent, below: details.every(node => node.getBoundingClientRect().top >= box?.bottom - 0.5),
        width: box?.width, height: box?.height, edge: row.right - box?.right,
        top: box?.top - row.top, right: box?.right, fill: style?.backgroundColor, radius: style?.borderRadius,
      });
    } else if (first) frames.push({ count: 0 });
    tick = requestAnimationFrame(sample);
  }
  button.addEventListener('pointerdown', () => { tick = requestAnimationFrame(sample); }, { once: true });
}

function checkTrace(frames, refused, prior, phone) {
  assert.ok(frames.filter(f => f.pending && f.statusShown && f.status === 'Sending…').length >= 2, 'held the visible Sending line');
  const last = frames.at(-1);
  if (refused) assert.match(last.status, /^Not sent/);
  else assert.ok(last.id && !last.pending && last.status === undefined, 'the status left on adoption');
  if (phone && !composer && !refused) assert.ok(last.arrow, 'the saved reply has a source arrow');
  let reopened = false;
  const positions = [];
  for (const frame of frames) {
    assert.ok(frame.count === 1 && frame.side === 'own' && frame.surfaces === 1 && frame.same, JSON.stringify(frame));
    if (prior === 'older' || prior === 'older-pointer') {
      assert.ok(frame.echo && frame.echo.width > 0 && frame.echo.height > 0, JSON.stringify(frame));
      assert.deepEqual([frame.echo.side, frame.echo.parent], ['own', 'peer']);
      assert.match(frame.echo.text, /^Can you check/);
      assert.equal(frame.echo.text, last.echo.text);
      assert.ok(frame.echo.width > frame.width, 'the long excerpt stays outside the short bubble');
    } else assert.equal(frame.echo, null);
    assert.ok(frame.below && frame.width > 0 && frame.height > 0 && Math.abs(frame.edge) <= 1, JSON.stringify(frame));
    assert.ok(frame.baseFill && frame.fill && frame.fill !== 'rgba(0, 0, 0, 0)' && frame.radius !== '0px');
    assert.equal(frame.fill, frame.expectedFill, JSON.stringify(frame));
    if (phone && !composer && frame.arrow) {
      const { width, height, gap, room } = frame.arrow;
      assert.ok(width >= 44 && height >= 44 && gap >= 15 && room >= -1, JSON.stringify(frame.arrow));
    }
    assert.deepEqual([frame.baseFill, frame.radius, frame.run, frame.dividers, frame.byline],
      [last.baseFill, last.radius, prior === 'recent' ? 'last' : 'only', Number(prior === 'hour'), prior !== 'recent']);
    if (prior === 'recent' || prior === 'hour') {
      assert.ok(frame.neighborRadius);
      assert.deepEqual([frame.neighbor, frame.neighborRadius], [prior === 'recent' ? 'first' : 'only', last.neighborRadius]);
    }
    if (frame.draft) {
      assert.ok(refused && frame.draft > 0 && frame.status?.startsWith('Not sent'), JSON.stringify(frame));
      reopened = true;
    }
    if (reopened) assert.ok(frame.draft > 0 && Math.abs(frame.draft - last.draft) <= 1, 'restored editor moved');
    const restoredSpace = reopened ? frame.draft + frame.tools - frames[0].tools : 0;
    // After receipt an older source A can fold above B. Only that measured
    // height change can alter the list offset. The screen position of “Yes”
    // and its gap from B must still hold, including during the fold.
    const folded = (prior === 'older' || prior === 'older-pointer') &&
      !frame.pending && !frames[0].sourceFolded && frame.sourceFolded;
    const sourceChange = folded ? frame.sourceHeight - frames[0].sourceHeight : 0;
    positions.push({ ...frame, viewportTop: frame.viewportTop - restoredSpace,
      listTop: frame.listTop - restoredSpace - sourceChange });
  }
  // Compare the full range. Two frames within a pixel of the last one
  // can still be nearly two pixels apart from each other.
  for (const key of ['width', 'height', 'right', 'top', 'gap', 'previousCredit', 'listTop', 'viewportTop']) {
    const values = positions.map(frame => frame[key]);
    assert.ok(Math.max(...values) - Math.min(...values) <= 1, key + ' shifted ' + JSON.stringify(values));
  }
}

// Exercise the served renderer in temporary browser hosts, with the same
// refused send moving between them. Keep the real retry scene untouched.
async function destinations() {
  const entry = document.querySelector('script[type=module][src$="/app.mjs"]').src;
  const { paintPendingSends, clearPendingSends } = await import(new URL('pending-sends.mjs', entry));
  const { refreshPendingChat } = await import(new URL('dossier-chat.mjs', entry));
  const section = document.createElement('section'), replies = document.createElement('div');
  section.className = 'reply-stack';
  Object.assign(section.dataset, { view: 'chat', stack: 'root' });
  replies.className = 'stack-replies';
  section.append(replies);
  const record = document.createElement('button'), floating = document.createElement('div');
  record.className = 'stack-record-toggle';
  record.setAttribute('aria-expanded', 'true');
  floating.className = 'message-window-body';
  const editor = { context: { actor: 'person', instanceId: 'test' }, submissions: [{
    id: 'local', topicId: 'test', status: 'refused', presentPending: true, snapshot: { reply_to: 'root', body: 'Test reply' },
  }] };
  const paint = win => paintPendingSends(section, [editor], { topicId: 'test', target: () => replies,
    windowTarget: () => win, failureReason: () => 'Try again.' });
  document.querySelector('#messages').append(section);
  document.body.append(floating);
  try {
    paint();
    const card = replies.querySelector('[data-pending-send]');
    const results = [];
    const inspect = (host, chat) => {
      const status = card.querySelector('.pending-send-state');
      results.push(card.parentElement === host && card.querySelectorAll('.chat-surface').length === Number(chat) &&
        (card.dataset.chatBubble === 'own') === chat && status.textContent.startsWith('Not sent') &&
        status.parentElement === (chat ? card : card.querySelector('.message-author')));
    };
    inspect(replies, true);
    const ghost = document.createElement('div');
    ghost.className = 'fold-ghost';
    ghost.inert = true;
    replies.append(ghost);
    section.dataset.view = 'cards';
    refreshPendingChat(replies);
    inspect(replies, false);
    ghost.remove();
    section.dataset.view = 'chat';
    refreshPendingChat(replies);
    inspect(replies, true);
    section.prepend(record);
    paint();
    inspect(replies, false);
    record.remove();
    paint();
    inspect(replies, true);
    paint(floating);
    inspect(floating, false);
    return results;
  } finally {
    clearPendingSends(section);
    section.remove();
    floating.remove();
  }
}

async function scene(facts, look, scheme, width, prior = 'peer') {
  const retry = prior === 'retry', own = prior === 'recent' || prior === 'hour';
  const older = prior === 'older' || prior === 'older-pointer';
  const keyboard = prior === 'older' && width === 1280;
  const phone = width === 390, peer = 'fixture-other-person';
  const name = [engine, look, scheme, width, prior].join('-');
  const report = { name, attempts: [], errors: [], commands: [], sends: 0 };
  reports.push(report);
  const [opening] = await control({ method: 'navigation_topics', topics: [{
    id: name, title: 'Watch notes', participants: [facts.agent, peer],
  }] });
  const root = opening.result.message_id;
  // Only this predecessor is historical. The fixture clock records the
  // same time for every live read, including those racing with teardown.
  const sent = prior === 'hour' ? Date.now() - 61 * 60000 : undefined;
  const reply = await control({ method: 'agent_message', operation_id: name + '-prior', sender: own ? facts.actor : peer, topic_id: name,
    body: older ? 'Can you check that the front gate will be open for the delivery on Monday morning?' : 'Is the gate open?', whole_topic: true, read: true, at_ms: sent, post_args: { reply_to: root } });
  assert.equal(reply.status, 'committed');
  if (older) {
    const next = await control({ method: 'agent_message', operation_id: name + '-next', sender: peer, topic_id: name,
      body: 'The van is ready.', whole_topic: true, read: true, post_args: { reply_to: root } });
    assert.equal(next.status, 'committed');
  }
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
  const box = page.locator(composer ? '#messages .stack-replies + .chat-dossier-reply' : '#messages .card-reply-composer');
  const field = box.locator('textarea[id$="-writing-body"]:visible');
  const send = box.locator('button.compose-send:visible');
  const words = older ? 'Yes' : width === 390 ? 'Yes.' : 'The gate is open. I will lock it tonight.';
  // Action timing adds ?__aim_timing=… to the same command path.
  const isCommand = url => url.origin === facts.origin && url.pathname === '/api/command';
  let gate, release;
  try {
    await page.route(isCommand, async route => {
      const command = route.request().postDataJSON();
      report.commands.push(command.kind);
      if (command.kind === 'message.send') report.sends++;
      if (command.kind !== 'submission.prepare') return route.continue();
      if (await gate) return route.fulfill({ json: { instance_id: command.instance_id, operation_id: command.operation_id,
        kind: command.kind, recorded: true, status: 'rejected', error: { code: 'INVALID_ARGUMENT', message: 'Check the address.' } } });
      return route.continue();
    });
    await page.addInitScript(({ origin, look }) => {
      if (location.origin === origin) localStorage.setItem('theseus-look', look);
    }, { origin: facts.origin, look });
    await page.goto(facts.origin + '/?topic=' + name + (composer ? '&message=' + root + '&land=dossier' : ''));
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), false);
    await target.locator(':scope > .chat-surface').waitFor();
    if (sent) assert.equal(await target.locator('.message-author .message-time time').getAttribute('data-ms'), String(sent));
    if (older && phone) {
      // Leave space below the long message for its touch toolbar.
      await target.locator(':scope > .message-preview').evaluate(el => el.scrollIntoView({ block: 'center' }));
      await settle();
    }
    if (composer) await field.waitFor();
    for (const refused of retry ? [true, false] : [false]) {
      if (!await field.isVisible()) {
        const preview = target.locator(':scope > .message-preview');
        if (phone) {
          if (!await target.evaluate(el => el.classList.contains('lit'))) await preview.tap();
        } else await preview.hover();
        const replyButton = page.locator('.message-bar:visible [data-act=reply]');
        if (older && phone) {
          await settle();
          report.toolbar = await replyButton.evaluate(button => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return { x, y, width, height, hit: button.contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
          });
          assert.ok(report.toolbar.hit, JSON.stringify(report.toolbar));
        }
        if (phone) await replyButton.tap();
        else await replyButton.click();
      }
      await field.waitFor();
      if (retry && !refused) assert.equal(await field.inputValue(), words, 'the refused draft is recoverable');
      else await field.fill(words);
      gate = new Promise(resolve => { release = resolve; });
      await send.evaluate(observeSend, { text: words, sourceId: reply.result.message_id });
      const request = page.waitForRequest(r => isCommand(new URL(r.url())) && r.postDataJSON()?.kind === 'submission.prepare');
      if (phone) await send.tap();
      else await send.click();
      await request;
      const local = page.locator('#messages [data-pending-send]').filter({ hasText: words });
      await local.waitFor();
      if (composer) assert.ok(await local.evaluate(el => {
        const next = el.parentElement.nextElementSibling;
        return next?.matches('.chat-dossier-reply') && el.getBoundingClientRect().bottom <= next.getBoundingClientRect().top + 1;
      }), 'pending bubble above the kept composer');
      await settle();
      await shot(refused ? 'before-refusal' : 'pending');
      if (keyboard) {
        assert.ok(await local.evaluate(el => el.previousElementSibling?.matches('.reply-echo')),
          'the pending parent link exists before keyboard navigation');
        await local.focus();
        // WebKit includes buttons in keyboard navigation with Option-Tab.
        report.reverseKey = engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab';
        await page.keyboard.press(report.reverseKey);
        report.focusBefore = await page.evaluate(() => document.activeElement?.className);
        assert.ok(await local.evaluate(el => el.previousElementSibling === document.activeElement &&
          document.activeElement.matches('.reply-echo')), 'the pending parent is keyboard reachable');
      }
      release(refused);
      if (refused) {
        await local.locator('.pending-send-reason').waitFor();
        assert.equal(report.sends, 0);
      } else {
        await page.locator('#messages .stack-replies > .message-card[data-id] > .message-preview').filter({ hasText: words }).waitFor();
        await local.waitFor({ state: 'detached' });
      }
      // Keep recording past the receipt paint and any late source fold.
      const observedAt = await page.evaluate(() => performance.now());
      await page.waitForFunction(start => performance.now() - start >= 400, observedAt);
      await settle();
      await shot(refused ? 'refused' : 'sent');
      const frames = await page.evaluate(() => window.finishPendingTrace());
      report.attempts.push({ refused, observedAt, frames });
      assert.ok(frames.at(-3)?.atMs >= observedAt + 400, 'recorded two further frames after 400 ms');
      checkTrace(frames, refused, prior, phone);
      if (keyboard) {
        report.focusAfter = await page.evaluate(() => document.activeElement?.className);
        const saved = page.locator('#messages .message-card[data-id="' + frames.at(-1).id + '"]');
        assert.ok(await saved.evaluate(el => document.activeElement === el ||
          document.activeElement === el.previousElementSibling && document.activeElement.matches('.reply-echo')),
          'confirmation keeps focus on the reply or its parent link');
      }
      if (phone && !composer && !refused) {
        // Light the source after recording so its star is available for
        // hit testing without changing the geometry of the real send.
        report.hits = await target.evaluate(card => {
          const arrow = card.querySelector(':scope > .message-author > .replied-mark');
          const star = card.querySelector(':scope > .message-author .card-star');
          const lit = card.classList.contains('lit');
          card.classList.add('lit');
          try {
            const hit = (node, fraction) => {
              const { left, top, width, height } = node.getBoundingClientRect();
              return node.contains(document.elementFromPoint(left + width * fraction, top + height / 2));
            };
            return [hit(star, .5), hit(arrow, .05), hit(arrow, .5), hit(arrow, .95)];
          } finally {
            if (!lit) card.classList.remove('lit');
          }
        });
        assert.deepEqual(report.hits, [true, true, true, true], 'star and reply arrow remain tappable');
      }
    }
    assert.equal(report.sends, 1);
    if (retry) {
      report.destinations = await page.evaluate(destinations);
      assert.deepEqual(report.destinations, Array(6).fill(true));
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    if (older && !report.attempts.length)
      report.interruptedFrames = await page.evaluate(() => window.finishPendingTrace?.()).catch(() => null);
    await shot('failure').catch(() => {});
    console.error(name, error.message);
  } finally {
    release?.(true);
    await page.unrouteAll({ behavior: 'wait' });
    await page.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  if (composer) await centerDossier(facts);
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const quick = args.includes('--quick');
  const olderOnly = args.includes('--older');
  assert.ok(!(composer && olderOnly), 'the kept composer replies to the opening');
  if (!olderOnly) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (quick && (look !== 'paper' || scheme !== 'light')) continue;
    for (const width of [1280, 390]) await scene(facts, look, scheme, width);
  }
  if (!composer && !quick) {
    for (const width of [1280, 390]) await scene(facts, 'paper', 'light', width, 'older');
    await scene(facts, 'paper', 'light', 1280, 'older-pointer');
  }
  if (!quick && !olderOnly) {
    for (const width of [1280, 390]) await scene(facts, 'paper', 'light', width, 'retry');
    for (const prior of ['recent', 'hour']) await scene(facts, 'paper', 'light', 1280, prior);
  }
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
