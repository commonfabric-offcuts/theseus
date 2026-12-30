// Real browser regression for the 40-dossier case from the 2143 comparison.
// Run from either checkout with OUT.json chromium|webkit 1280|390 [control|returns].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
const [out, engine, size, mode] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine) && ['1280', '390'].includes(size));
const width = Number(size), phone = width === 390;
const pw = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'stack-look.css', 'reply-stacks.mjs', 'open-dossiers.mjs', 'stack-feed.mjs']);
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const report = { engine, width, mode, windows: [], errors: [], dossiers: [] };
const home = { id: 't-' + '1'.repeat(32), title: 'Mountain walks' };
const away = { id: 't-' + '2'.repeat(32), title: 'Bike rides' };
const count = 40;
let browser, page, serial = 0;
async function commit(fields) {
  const answer = await control({ operation_id: 'position-' + ++serial, ...fields });
  assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
  return answer.result.message_id;
}
const post = (body, sender, fields) => commit({ method: 'agent_message', topic_id: home.id,
  whole_topic: true, sender, body, ...fields });
const replyTo = reply_to => ({ reply_to, reply_without_quote: 'Applies to the entire walk.' });
async function seed({ agent, actor }) {
  for (const answer of await control({ method: 'navigation_topics', topics: [home, away] }))
    assert.equal(answer.status, 'committed');
  for (let n = 0; n < count; n++) {
    const root = await post('Walk ' + n + ' in the hills.', 'person');
    const reply = (body, fields) => post(body, agent, { post_args: replyTo(root), ...fields });
    const first = await reply('Meet at trailhead ' + n + '.', { join: n === 0 });
    const marker = await reply('Marker ' + n + ' beside the trail. Bring the map and a water bottle.', {
      post_args: { ...replyTo(root), addressees: [actor], intent: 'tell' } });
    if (n === 16) {
      const early = await reply('The path to the ferry goes past the pond.');
      let late;
      for (let j = 0; j < 7; j++) {
        const id = await reply('Crossing ' + j + '. ' + 'Take the path around the lake. '.repeat(9));
        if (j === 3) late = id;
      }
      report.long = { root, early, late };
    }
    await reply('We leave at noon for walk ' + n + '.', { read: n === count - 1 });
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root,
      args: { level: 'open', view: n === count / 2 || n === 16 ? 'chat' : 'cards' } });
    report.dossiers.push({ root, marker, first });
  }
}
const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
const press = target => phone ? target.tap() : target.click();
const settle = async (ms = 350) => {
  await page.waitForTimeout(ms);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
};
async function center(id) {
  await card(id).evaluate(node => node.scrollIntoView({ behavior: 'instant', block: 'center' }));
  await settle();
  const top = await page.evaluate(id => line(id), id);
  assert.ok(top != null && top > 0 && top < 900, 'missing marker ' + id + ' at ' + top);
  return top;
}
async function showFeed() {
  const list = page.locator('#messages .reply-stack[data-stack]');
  for (let i = 0; i < 12 && await list.count() < count; i++) {
    const before = await list.count();
    await press(page.getByRole('button', { name: 'Show earlier dossiers' }).first());
    await list.nth(before).waitFor({ state: 'attached' });
  }
  await settle();
  const ids = await list.evaluateAll(nodes => nodes.map(node => node.dataset.stack));
  for (const { root } of report.dossiers) assert.ok(ids.includes(root), 'missing dossier ' + root);
  return ids;
}

function install({ actor, instance_id }) {
  localStorage.setItem('theseus-look', 'paper');
  sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
  // Measure the first text line of a known marker independently of the app.
  window.line = id => {
    const text = document.querySelector('#messages .message-card[data-id="' + id + '"] .message-preview');
    if (!text) return null;
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (!node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getClientRects()[0];
      if (rect?.height) return rect.top;
    }
    return null;
  };
  window.observeReturn = id => {
    const frames = window.framesSeen = [];
    function measure() {
      if (frames !== window.framesSeen) return;
      if (!document.querySelector('[data-chat-reply-isolated]')) frames.push({ top: line(id), y: scrollY });
      requestAnimationFrame(measure);
    }
    requestAnimationFrame(measure);
  };
  const saved = sessionStorage.getItem('marker-under-test');
  if (saved) observeReturn(saved);
}

async function exercise({ origin, actor, agent, instance_id, token }) {
  // WebKit may reject an outgoing view fetch during pagehide. Record only
  // this exact endpoint between the reload request and main-frame commit.
  let departure;
  report.departures = [];
  const endpoint = origin + '/api/view';
  const leaving = [endpoint, endpoint.slice('http:/'.length)].map(url => url + ' due to access control checks.');
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) departure = null; });
  page.on('pageerror', error => {
    if (departure && engine === 'webkit' && leaving.includes(error.message)) departure.interrupted.push(error.message);
    else report.errors.push(error.message);
  });
  page.on('response', res => {
    if (res.status() < 400) return;
    report.errors.push({ status: res.status(), path: new URL(res.url()).pathname,
      name: res.url() === endpoint ? res.request().postDataJSON()?.name : null,
      phase: report.departures.at(-1)?.name ?? 'open' });
  });
  page.on('requestfailed', req => {
    if (req.url() !== endpoint) return;
    const reason = req.failure()?.errorText;
    if (departure && ['cancelled', 'net::ERR_ABORTED'].includes(reason)) departure.cancelled.push(req.postDataJSON()?.name);
    else if (!['cancelled', 'net::ERR_ABORTED'].includes(reason)) report.errors.push(reason);
  });
  const reload = async name => {
    departure = { name, interrupted: [], cancelled: [] };
    report.departures.push(departure);
    try { await page.reload({ waitUntil: 'commit' }); }
    finally { departure = null; }
    await page.waitForLoadState('domcontentloaded');
  };
  const ready = topic => page.locator('body[data-ready=true] #topic-title').filter({ hasText: topic.title }).waitFor();
  await page.addInitScript(install, { actor, instance_id });
  await page.goto(origin + '/?topic=' + home.id);
  await ready(home);
  report.served = await verifyPencilBuild(page, build);
  await page.evaluate(() => document.fonts.ready);
  const ids = await showFeed();

  const middle = report.dossiers[count / 2].marker;
  const screenshot = name => page.screenshot({ path: out + '-' + name + '.png' });
  async function begin(name) {
    const target = await center(middle);
    await screenshot(name + '-before');
    return target;
  }
  async function finish(name, target) {
    await settle(850);
    const sample = await page.evaluate(() => {
      const frames = window.framesSeen;
      window.framesSeen = null;
      return { frames, history: history.state, focus: document.activeElement.tagName };
    });
    const { frames } = sample;
    const landed = frames.findIndex(f => f.top != null && Math.abs(f.top - target) <= 1);
    const stable = landed >= 0 && frames.length - landed >= 3 &&
      frames.slice(landed).every(f => f.top != null && Math.abs(f.top - target) <= 1);
    const final = frames.at(-1)?.top;
    console.log(name, { target, landed, stable, final });
    report.windows.push({ name, target, landed, stable, final, ...sample });
    await screenshot(name);
  }
  const ordered = ids.map(id => report.dossiers.find(d => d.root === id)).filter(Boolean);
  const arrive = (root, join = false) => post('Walk past the garden and take the lower crossing.',
    'fixture-outside-agent', { join, post_args: replyTo(root) });
  const editing = field => field.evaluate(el => ({ value: el.value, focused: el === document.activeElement,
    selection: [el.selectionStart, el.selectionEnd, el.selectionDirection] }));
  if (mode === 'returns') {
    const root = report.dossiers[count / 2].root;
    const isRefill = req => req.url() === endpoint && req.postDataJSON()?.args?.dossier_id === root;
    // Playwright's separate WebKit windows can both stay visible. Change
    // only the visibility signal while the real Core read is in flight.
    const visibility = hidden => page.evaluate(hidden => {
      if (hidden) Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      else delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    report.hidden = [];
    for (const interrupt of [false, true]) {
      const target = await center(middle);
      const gate = Promise.withResolvers();
      const route = async route => {
        if (isRefill(route.request())) await gate.promise;
        await route.continue();
      };
      await page.route('**/api/view', route);
      try {
        const [request] = await Promise.all([page.waitForRequest(isRefill), reload('delayed')]);
        assert.equal(request.postDataJSON().args.limit, 12);
        await ready(home);
        assert.equal(await card(middle).count(), 0);
        await visibility(true);
        gate.resolve();
        await card(middle).waitFor({ state: 'attached' });
        await settle();
        const before = await page.evaluate(() => scrollY);
        assert.equal(before, 0);
        if (interrupt) await page.mouse.click(2, 200);
        await visibility(false);
        await settle(700);
        const after = await page.evaluate(id => ({ y: scrollY, top: line(id) }), middle);
        report.hidden.push({ interrupt, target, before, ...after });
        await screenshot(interrupt ? 'cancelled' : 'resumed');
      } finally {
        gate.resolve();
        await page.unroute('**/api/view', route);
      }
      await showFeed();
    }

    await center(middle);
    const saved = await page.evaluate(() => history.state.aimReading);
    assert.equal(saved.root, root);
    assert.ok(saved.adjacent[0]);
    if (phone) await page.locator('#rail-open').tap();
    await press(page.locator('#outline a[data-topic-id="' + away.id + '"]:visible').first());
    await ready(away);
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.join', message_id: root,
      args: { into: ordered[3].root } });
    const [stale] = await Promise.all([page.waitForResponse(res => isRefill(res.request())), page.goBack()]);
    await ready(home);
    const refusal = await stale.json();
    assert.equal(refusal.error?.code, 'INVALID_ARGUMENT');
    await settle(900);
    const top = await page.evaluate(id => document.querySelector(
      '#messages [data-stack="' + id + '"] .stack-head')?.getBoundingClientRect().top ?? null, saved.adjacent[0]);
    report.joined = { saved, refusal: refusal.error, top };
    await screenshot('joined');
    console.log(report.hidden, report.joined);
    assert.ok(top != null && Math.abs(top - saved.offset) <= 1, 'missed adjacent heading');
    const [resumed, cancelled] = report.hidden;
    assert.ok(resumed.top != null && Math.abs(resumed.top - resumed.target) <= 1, 'missed visible return');
    assert.equal(cancelled.y, cancelled.before);
    return;
  }

  await center(middle);
  const anchor = card(middle);
  const surface = anchor.locator(':scope > .message-preview');
  await press(surface);
  await anchor.and(page.locator('.lit')).waitFor();
  const target = await page.evaluate(id => line(id), middle);
  await screenshot('chat-before');
  await press(page.locator('.message-bar:visible [data-act=reply]'));
  const composer = anchor.locator('.card-reply-composer');
  const field = composer.locator('textarea[id$="-writing-body"]');
  await field.waitFor();
  await field.fill('Keep this trail map.');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await settle();

  report.editing = await editing(field);
  const added = await arrive(ordered[6].root, true);
  await card(added).waitFor({ state: 'attached' });
  await settle();
  assert.equal(report.editing.focused, true);
  assert.deepEqual(await editing(field), report.editing);
  await page.evaluate(id => observeReturn(id), middle);
  if (phone) await press(composer.locator('.chat-reply-back'));
  else await press(composer.getByRole('button', { name: 'Close reply, keeping the writing' }));
  await field.waitFor({ state: 'hidden' });
  await finish('chat', target);

  const beforeBack = await begin('back');
  report.beforeDrawer = await page.evaluate(() => history.state);
  if (phone) await page.locator('#rail-open').tap();
  await press(page.locator('#outline a[data-topic-id="' + away.id + '"]:visible').first());
  await ready(away);
  await arrive(ordered[7].root);
  await page.evaluate(id => observeReturn(id), middle);
  await page.goBack();
  report.backStart = await page.evaluate(() => history.state);
  await ready(home);
  await finish('back', beforeBack);

  await showFeed();
  const beforeReload = await begin('reload');
  await page.evaluate(id => sessionStorage.setItem('marker-under-test', id), middle);
  await reload('reload');
  await ready(home);
  await finish('reload', beforeReload);
  if (mode === 'control') return;
  for (const result of report.windows) assert.ok(result.stable, result.name);
  assert.equal(report.beforeDrawer.aimReading.id, middle);
  assert.equal(report.backStart.aimReading.id, middle);
  assert.equal(await field.inputValue(), report.editing.value);
  assert.equal(await page.evaluate(() => history.state.aimReading.id), middle);

  const first = report.dossiers[count / 2].first;
  await commit({ method: 'agent_edit', sender: agent, message_id: first,
    body: '> Applies to the entire walk.\n\nChanged meeting point. ' + 'Cross the footbridge to the pond. '.repeat(8) });
  await card(first).getByText('Changed meeting point.', { exact: false }).first().waitFor();
  await settle();
  report.afterEdit = await page.evaluate(id => line(id), middle);
  assert.ok(Math.abs(report.afterEdit - beforeReload) <= 1, 'earlier edit moved the reading line');

  // Hold the real missing-dossier read over a new user action. The app
  // must not apply the response even if a scroll returns to its starting y.
  const root = report.dossiers[count / 2].root;
  report.interruptions = [];
  for (const action of ['press', 'scroll', 'round-trip', 'jump']) {
    const gate = Promise.withResolvers();
    const request = Promise.withResolvers();
    const route = async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'topic_messages' && args.dossier_id === root) {
        request.resolve(args);
        await gate.promise;
      }
      await route.continue();
    };
    await page.route('**/api/view', route);
    try {
      await reload(action);
      const args = await Promise.race([request.promise, page.waitForTimeout(6000).then(() => null)]);
      assert.ok(args?.limit <= 30, 'missing bounded restore read for ' + action);
      await ready(home);
      await settle(150);
      assert.equal(await card(middle).count(), 0);
      if (action === 'press') await page.mouse.click(2, 200);
      if (action === 'scroll' || action === 'round-trip') {
        await page.evaluate(() => window.scrollBy(0, 201));
        await settle(100);
        assert.ok(await page.evaluate(() => scrollY > 0));
        if (action === 'round-trip') await page.evaluate(() => window.scrollTo(0, 0));
      }
      if (action === 'jump') {
        if (phone) await page.locator('#things-open').tap();
        const row = page.locator('#things [data-open-dossier="' + ordered[2].root + '"]');
        await press(row);
        await page.waitForFunction(id => document.activeElement?.closest('[data-stack]')?.dataset.stack === id, ordered[2].root);
      }
      await settle();
      const state = () => page.evaluate(id => ({ y: scrollY, top: line(id),
        focus: document.activeElement.closest('[data-stack]')?.dataset.stack ?? document.activeElement.tagName }), middle);
      const before = await state();
      const finished = page.waitForResponse(res => res.url().endsWith('/api/view') &&
        res.request().postDataJSON().args?.dossier_id === root);
      gate.resolve();
      await finished;
      await settle(500);
      const after = await state();
      const saved = await page.evaluate(() => history.state.aimReading?.id);
      report.interruptions.push({ action, args, before, after, saved });
      if (action === 'round-trip') assert.equal(await page.evaluate(() => history.state.aimReading), null);
      if (action === 'scroll') assert.ok(saved && saved !== middle, 'cancelled entry was not replaced');
      assert.equal(after.top, null);
      assert.equal(after.focus, before.focus);
      assert.ok(Math.abs(after.y - before.y) <= 1, action + ' was reversed');
    } finally {
      gate.resolve();
      await page.unroute('**/api/view', route);
    }
    if (action !== 'jump') {
      await showFeed();
      await center(middle);
    }
  }

  // An earlier reply in the twelve-row refill can be outside Chat's usual
  // seven-row tail. Restore just that bubble, not its hidden neighbours.
  await showFeed();
  const { early, late, root: long } = report.long;
  const folder = page.locator('#messages [data-stack="' + long + '"]');
  assert.equal(await card(early).isVisible(), false);
  await press(folder.locator('button.stack-earlier:visible').first());
  await card(early).waitFor();
  await settle();
  const earlier = await center(early);
  assert.equal(await page.evaluate(() => history.state.aimReading?.id), early);
  await page.evaluate(id => sessionStorage.setItem('marker-under-test', id), early);
  await reload('earlier-chat');
  await ready(home);
  await finish('earlier-chat', earlier);
  assert.ok(report.windows.at(-1).stable);
  assert.equal(await card(report.dossiers[16].first).isVisible(), false);

  // Select One on the same topic. A newer topic preference for a different
  // dossier must not win over this entry's explicit reading place on reload.
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'attached' });
  await page.waitForLoadState('networkidle');
  const key = JSON.stringify(['theseus.topicPlace', instance_id, actor, home.id]);
  // Apply the previous visit at document start. The retiring page may
  // still update its own per-topic preference during pagehide.
  await page.addInitScript(({ key, root, long }) => {
    const selected = sessionStorage.getItem('other-visit') ? root : long;
    sessionStorage.setItem(key, JSON.stringify({ single: true, root: selected, atTop: true }));
  }, { key, root, long });
  await reload('enable-one');
  await ready(home);
  await card(late).waitFor();
  await settle();
  await page.waitForLoadState('networkidle');
  const single = await center(late);
  const saved = await page.evaluate(() => history.state.aimReading);
  assert.equal(saved.single, true);
  assert.equal(saved.id, late);
  await page.evaluate(id => {
    sessionStorage.setItem('marker-under-test', id);
    sessionStorage.setItem('other-visit', '1');
  }, late);
  await reload('one');
  await ready(home);
  await finish('one', single);
  assert.ok(report.windows.at(-1).stable);
  assert.equal(await page.locator('#messages [data-center-dossier]:visible').getAttribute('data-dossier'), long);
}
try {
  const facts = await control({ method: 'ready' });
  await seed(facts);
  browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
    colorScheme: 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  await exercise(facts);
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = String(error.stack);
  console.error(report.failure);
  await page?.screenshot({ path: out + '-failure.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(out, JSON.stringify(report));
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
