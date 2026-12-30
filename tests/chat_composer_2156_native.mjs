// Run from each checkout with OUT chromium|webkit [--quick]. Use the same
// driver on the base. The visible sibling assertion must fail there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, quick] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['reply-stacks.mjs', 'card-replies.mjs', 'inline-composer.mjs',
  'one-dossier-workflow.css', 'stack-feed.mjs']);
await mkdir(out, { recursive: true });
const server = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(server);
const cases = [];
let browser;

async function setting({ token, origin, instance_id }, kind, enabled) {
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const single = kind === 'dossier_order.set';
  if (single && order.enabled === enabled) return;
  const body = JSON.stringify({ v: 1, instance_id, operation_id: randomUUID(), kind,
    target: single ? {} : { workspace_id: 'w1' }, args: { enabled },
    expected: { ...(single ? { order_revision: order.revision } : {}), authority: { authority_id, authority_epoch } } });
  const answer = await (await fetch(origin + '/api/command', { method: 'POST', headers, body })).json();
  assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
}

async function scene(facts, width, look, scheme) {
  const name = [engine, width, look, scheme].join('-'), phone = width === 390;
  const result = { name, errors: [], sends: [] };
  cases.push(result);
  const peer = 'fixture-other-person', second = 'fixture-reviewing-agent';
  const [made] = await control({ method: 'navigation_topics', topics: [{
    id: name, title: 'Ferry schedule', participants: [facts.agent, second, peer],
  }] });
  assert.equal(made.status, 'committed', JSON.stringify(made.error));
  const root = made.result.message_id;
  const commit = async request => {
    const answer = await control({ ...request, operation_id: randomUUID() });
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    return answer.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id: name,
    sender, body, read: true, whole_topic: true, post_args });
  await post(facts.agent, 'Forecast for today', { reply_to: root, reply_without_quote: 'Whole route forecast.' });
  await post(second, 'Calm seas.', { reply_to: root, reply_without_quote: 'Whole route conditions.' });
  const quote = 'The ferry will leave at seven.';
  const id = await post(peer, quote, { reply_to: root });
  await commit({ method: 'stack_act', kind: 'stack.level', message_id: root, sender: facts.actor,
    args: { view: 'chat', level: 'open' } });
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
    hasTouch: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6500);
  page.on('pageerror', e => result.errors.push(e.message));
  const press = el => phone ? el.tap() : el.click();
  const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png') });
  const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
  const bubble = stack.locator('.message-card[data-id="' + id + '"][data-chat-bubble]');
  const box = stack.locator(':scope > .stack-replies + .chat-dossier-reply');
  const field = box.locator('textarea[id$="-writing-body"]');
  const sheet = page.locator('#new-message-sheet');
  const dim = page.locator('.chat-reply-dim');
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const unisolated = async () => {
    assert.equal(await dim.count(), 0);
    assert.equal(await stack.getAttribute('data-chat-reply-isolated'), null);
    assert.equal(await sheet.isVisible(), false);
    assert.equal(await field.isVisible(), true);
  };
  const url = facts.origin + '/?topic=' + name;
  try {
    await page.addInitScript(({ origin, look }) => {
      if (location.origin === origin) localStorage.setItem('theseus-look', look);
    }, { origin: facts.origin, look });
    result.phase = 'multi-dossier feed';
    await setting(facts, 'dossier_order.set', false);
    await page.goto(url);
    await ready();
    await bubble.waitFor();
    assert.equal(await page.locator('#messages[data-single-dossier-view]').count(), 0);
    assert.equal(await box.count(), 0);
    await sheet.locator('#inline-writing-body').waitFor();
    await page.goto('about:blank');
    await setting(facts, 'dossier_order.set', true);
    result.phase = 'open centered Chat';
    await page.goto(url + '&message=' + root + '&land=dossier');
    await ready();
    await stack.and(page.locator('[data-center-dossier][data-view=chat]')).waitFor();
    await bubble.waitFor();
    result.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    if (!await box.count()) await shot('opened');
    assert.equal(await box.count(), 1, 'one kept reply immediately after the replies');
    await field.waitFor();
    const audience = box.locator('.who-chip').filter({ hasText: 'To the 2 in this dossier' });
    await audience.waitFor();
    await shot('opened');
    await unisolated();
    const send = box.locator('button.compose-send');
    const draft = 'I will meet you at the pier.';
    // Prepare and send can carry an opaque timing query on the same path.
    const command = url => url.pathname === '/api/command';
    const saved = page.waitForResponse(r => command(new URL(r.url())) &&
      r.request().postDataJSON().kind === 'draft.save' && r.request().postDataJSON().args.body === draft);
    saved.catch(() => {});
    result.phase = 'focus and save';
    await field.fill(draft);
    await field.press('Escape');
    assert.equal(await field.evaluate(el => document.activeElement === el), false);
    await unisolated();
    await page.keyboard.press('Enter');
    assert.equal(await field.evaluate(el => document.activeElement === el), true);
    await unisolated();
    assert.equal((await (await saved).json()).status, 'committed');
    result.layout = await box.evaluate(host => {
      const rect = el => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; };
      return { field: rect(host.querySelector('textarea[id$="-writing-body"]')),
        send: rect(host.querySelector('.compose-send')), audience: host.querySelector('.who-chip').innerText };
    });
    for (const target of [result.layout.field, result.layout.send]) {
      assert.ok(target.width > 0 && target.height > 0 && target.x >= -1 && target.x + target.width <= width + 1);
    }
    await shot('draft');
    await field.press('Escape');
    result.phase = 'fold and reopen';
    const toggle = stack.locator(':scope > .stack-toggle');
    const original = await field.elementHandle();
    for (const open of [false, true]) {
      await press(toggle);
      await toggle.and(page.locator('[aria-expanded="' + open + '"]')).waitFor();
      await unisolated();
      assert.ok(await original.evaluate(el => el.isConnected && el === document.getElementById(el.id)));
      assert.equal(await field.inputValue(), draft);
    }
    result.phase = 'Reader';
    await bubble.focus();
    await page.keyboard.press('Space');
    const reader = page.locator('#reader[open]');
    await reader.waitFor();
    await press(reader.locator('#reader-close'));
    await field.waitFor();
    assert.equal(await field.inputValue(), draft);
    result.phase = 'reload';
    await page.reload();
    await ready();
    await field.waitFor();
    assert.equal(await field.inputValue(), draft);
    result.phase = 'pencil';
    if (phone) await press(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first());
    await press(page.locator(phone ? '#open-dossiers-popup .new-dossier-action' : '#new-message'));
    await sheet.locator('#inline-writing-body').waitFor();
    for (const tab of ['Note', 'Search', 'Dossier']) await press(sheet.getByRole('tab', { name: tab, exact: true }));
    await press(sheet.locator('#new-message-close'));
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), draft);
    result.phase = 'Cards and Chat';
    for (const view of ['cards', 'chat']) {
      const menu = stack.locator(':scope > .stack-tools [data-tool=menu]');
      if (phone && await menu.evaluate(el => getComputedStyle(el).opacity === '0'))
        await stack.locator('.stack-who:visible').first().tap();
      await press(menu);
      await press(page.locator('[data-dossier-view="' + view + '"]:visible'));
      await stack.and(page.locator('[data-view="' + view + '"]')).waitFor();
      const active = view === 'chat' ? field : sheet.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]');
      await active.waitFor();
      assert.equal(await active.inputValue(), draft);
      assert.equal(await box.count(), Number(view === 'chat'));
    }
    result.phase = 'bubble Reply and R';
    for (const key of [true, false]) {
      await bubble.focus();
      if (key) await page.keyboard.press('r');
      else await press(page.locator('.message-bar:visible [data-act=reply]'));
      await dim.waitFor();
      const quoted = bubble.locator('.card-reply-composer');
      assert.ok((await quoted.locator('.reply-target').innerText()).includes(quote));
      const chosen = quoted.locator('textarea[id$="-writing-body"]');
      assert.ok(await chosen.evaluate(el => el === document.activeElement));
      await chosen.press('Escape');
      await dim.waitFor({ state: 'detached' });
      await unisolated();
      assert.equal(await field.inputValue(), draft);
    }
    const position = () => box.evaluate(async host => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { top, bottom } = host.getBoundingClientRect();
      const viewport = visualViewport;
      return { top, bottom, scrollY, edge: viewport.offsetTop + viewport.height };
    });
    result.positions = [];
    const messages = [draft, 'The gangway is open.'];
    if (phone) messages.push('One more passenger.');
    for (const words of messages) {
      const away = result.sends.length === 2;
      const trace = {};
      result.positions.push(trace);
      result.phase = 'send ' + (result.sends.length + 1);
      const gate = Promise.withResolvers();
      let held = false;
      const hold = async route => {
        if (route.request().postDataJSON().kind === 'message.send') {
          held = true;
          await gate.promise;
        }
        await route.continue();
      };
      await page.route(command, hold);
      const sending = page.waitForRequest(r => command(new URL(r.url())) && r.postDataJSON().kind === 'message.send');
      sending.catch(() => {});
      const receipt = page.waitForResponse(r => command(new URL(r.url())) && r.request().postDataJSON().kind === 'message.send');
      receipt.catch(() => {});
      const above = async card => {
        await card.waitFor();
        assert.ok(await card.evaluate(el => {
          const list = el.closest('.stack-replies'), host = list?.nextElementSibling;
          return host?.matches('.chat-dossier-reply') && el.getBoundingClientRect().bottom <= host.getBoundingClientRect().top + 1;
        }));
      };
      try {
        await field.fill(words);
        trace.before = await position();
        if (!phone) await field.evaluate(el => {
          const offsets = el.sendFocusOffsets = [];
          // Read both sides of the document's focusin reveal handler.
          el.addEventListener('focusin', () => {
            offsets.push(window.scrollY);
            window.addEventListener('focusin', () => offsets.push(window.scrollY), { once: true });
          }, { once: true });
        });
        await press(send);
        await sending;
        await above(stack.locator('[data-pending-send]').filter({ hasText: words }));
        assert.equal(await field.inputValue(), '');
        await unisolated();
        trace.pending = await position();
        if (!phone) trace.focusOffsets = await field.evaluate(el => el.sendFocusOffsets);
        await shot('pending-' + result.sends.length);
        assert.ok(trace.pending.bottom <= trace.pending.edge + 1, JSON.stringify(trace));
        if (away) {
          // The reader leaves while the request is still held. The late
          // receipt must not pull them back down to the composer.
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          trace.away = await position();
          assert.ok(trace.away.top >= trace.away.edge, JSON.stringify(trace));
        }
      } finally { gate.resolve(); }
      const response = await (await receipt).json();
      assert.equal(held, true, 'message.send was intercepted');
      assert.equal(response.status, 'committed', JSON.stringify(response.error));
      await page.unroute(command, hold);
      await above(stack.locator('.message-card[data-id="' + response.result.message_id + '"]'));
      await audience.waitFor();
      await unisolated();
      result.sends.push(response.result.message_id);
      trace.sent = await position();
      await shot(away ? 'away' : 'sent-' + result.sends.length);
      if (away) {
        assert.ok(Math.abs(trace.sent.scrollY - trace.away.scrollY) <= 1, JSON.stringify(trace));
        assert.ok(trace.sent.top >= trace.sent.edge, JSON.stringify(trace));
      } else {
        assert.ok(trace.sent.bottom <= trace.sent.edge + 1, JSON.stringify(trace));
      }
    }
    assert.deepEqual(result.errors, []);
    if (width === 390 && look === 'black' && scheme === 'dark') {
      result.phase = 'move focus during a cold reply destination check';
      await page.goto('about:blank');
      const gate = Promise.withResolvers();
      const trace = result.focusChange = { hints: 0, checks: 0 };
      const destination = r => new URL(r.url()).pathname === '/api/view' &&
        r.postDataJSON().name === 'reply_destination' && r.postDataJSON().args.topic_id === name;
      const foreground = r => r.headers()['x-aim-read-class'] !== 'background';
      let armed = false;
      await page.route(url => url.pathname === '/api/view', async route => {
        const request = route.request();
        if (!destination(request)) return route.continue();
        if (!armed || !foreground(request)) {
          // Prevent the optional hint from bypassing the foreground check.
          trace.hints++;
          const response = await route.fetch();
          return route.fulfill({ response, json: { ...await response.json(), topic: null } });
        }
        trace.checks++;
        await gate.promise;
        await route.continue();
      });
      await page.goto(url + '&message=' + root + '&land=dossier');
      await ready();
      await field.fill('Hold the gate for a moment.');
      const checked = page.waitForRequest(r => destination(r) && foreground(r));
      const sent = page.waitForResponse(r => command(new URL(r.url())) && r.request().postDataJSON().kind === 'message.send');
      checked.catch(() => {}); sent.catch(() => {});
      const focused = () => toggle.evaluate(el => el === document.activeElement);
      try {
        armed = true;
        await press(send);
        await checked;
        await toggle.evaluate(el => el.focus({ preventScroll: true }));
        assert.ok(await focused());
        trace.before = await position();
        await shot('focus-moved');
      } finally { gate.resolve(); }
      const answer = await (await sent).json();
      assert.equal(answer.status, 'committed');
      trace.message = answer.result.message_id;
      await stack.locator('.message-card[data-id="' + trace.message + '"]').waitFor();
      trace.after = await position();
      trace.stillFocused = await focused();
      await shot('focus-kept');
      assert.equal(trace.checks, 1);
      assert.equal(trace.stillFocused, true);
      assert.ok(Math.abs(trace.after.scrollY - trace.before.scrollY) <= 1, JSON.stringify(trace));
      await unisolated();
      assert.deepEqual(result.errors, []);
    }
    if (width === 1280 && look === 'paper' && scheme === 'light') {
      result.phase = 'Return after an unavailable editor read';
      // Finish unloading the previous document before intercepting reads.
      await page.goto('about:blank');
      result.editorReads = 0;
      result.readTrace = [];
      await page.route(url => url.pathname === '/api/view', async route => {
        const request = route.request(), { name, args } = request.postDataJSON();
        if (name !== 'editor_state' || args.source_ref?.id !== root) return route.continue();
        const headers = request.headers(), readClass = headers['x-aim-read-class'] ?? 'foreground';
        result.readTrace.push({ readClass, cause: headers['x-aim-read-cause'], unsent: args.unsent, limit: args.limit });
        // initializeCard asks for unsent writing in the foreground. Record
        // separate freshness and journal reads without faulting them.
        if (readClass !== 'foreground' || !args.unsent || ++result.editorReads !== 1) return route.continue();
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), source_available: false } });
      });
      await page.mouse.move(0, 0);
      await page.goto(url + '&message=' + root + '&land=dossier');
      await ready();
      await page.getByText('This message is not available to you.', { exact: true }).first().waitFor();
      assert.equal(await field.count(), 0);
      assert.equal(result.editorReads, 1);
      // The link outlines the root. Move focus off the message and then off
      // the dossier handle so neither owns Return when we retry.
      await toggle.focus();
      await toggle.blur();
      assert.equal(await page.locator('#messages [data-id].lit').count(), 0);
      assert.ok(await page.evaluate(() => document.activeElement === document.body));
      await page.keyboard.press('Enter');
      await field.waitFor();
      assert.equal(await field.count(), 1);
      assert.ok(await field.evaluate(el => document.activeElement === el));
      assert.equal(result.editorReads, 2, JSON.stringify(result.readTrace));
      await unisolated();
      assert.deepEqual(result.errors, []);
    }
    result.phase = 'pass';
  } catch (error) {
    result.failure = String(error);
    await shot('failure').catch(() => {});
    console.error(name, result.phase, result.failure);
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  await setting(facts, 'dossier_wake.set', true);
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (quick === '--quick' && (width === 390 ? look !== 'black' || scheme !== 'dark' : look !== 'paper' || scheme !== 'light')) continue;
    await scene(facts, width, look, scheme);
  }
  assert.ok(cases.length && cases.every(row => row.phase === 'pass'));
} finally {
  await browser?.close();
  server.stdin.end();
  const teardown = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version: browser?.version(), cases, teardown }, null, 2));
  assert.deepEqual(teardown, { code: 0, signal: null }, errors());
}
