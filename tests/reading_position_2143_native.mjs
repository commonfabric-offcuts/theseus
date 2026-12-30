// Run from the checkout being served. The comparison never patches the served assets.
// node tests/reading_position_2143_native.mjs OUT.json chromium|webkit 1280|390 normal|measured
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { install } from './reading_position_2143_page.mjs';
import { summarize } from './reading_position_2143_report.mjs';

const [out, engine, size, mode] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine) && ['1280', '390'].includes(size));
assert.ok(['normal', 'measured'].includes(mode));
const width = Number(size), phone = width === 390, candidate = mode === 'measured';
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
    await reply('Meet at trailhead ' + n + '.', { join: n === 0 });
    const marker = await reply('Marker ' + n + ' beside the trail. Bring the map and a water bottle.', {
      post_args: { ...replyTo(root), addressees: [actor], intent: 'tell' } });
    await reply('We leave at noon for walk ' + n + '.', { read: n === count - 1 });
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root,
      args: { level: 'open', view: n === count / 2 ? 'chat' : 'cards' } });
    report.dossiers.push({ root, marker });
  }
}
const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
const stack = id => page.locator('#messages .reply-stack[data-stack="' + id + '"]');
const press = target => phone ? target.tap() : target.click();
const location = () => page.evaluate(() => [...document.querySelectorAll('#messages .reply-stack')]
  .filter(node => node.getBoundingClientRect().bottom > 0 && node.getBoundingClientRect().top < innerHeight)
  .map(node => ({ id: node.dataset.stack, top: node.getBoundingClientRect().top })));
const settle = async (ms = 350) => {
  await page.waitForTimeout(ms);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
};
async function center(id) {
  await card(id).evaluate(node => node.scrollIntoView({ behavior: 'instant', block: 'center' }));
  await settle();
  const top = await page.evaluate(id => probe.line(id, false), id);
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
async function exercise({ origin, actor, instance_id }) {
  const ready = topic => page.locator('body[data-ready=true] #topic-title').filter({ hasText: topic.title }).waitFor();
  await page.addInitScript(install, { candidate, actor, instance_id });
  await page.goto(origin + '/?topic=' + home.id);
  await ready(home);
  report.served = await verifyPencilBuild(page, build);
  await page.evaluate(() => document.fonts.ready);
  const ids = await showFeed();
  report.startup = await page.evaluate(() => probe.ready);
  report.cards = await page.locator('#messages .message-card[data-id]').count();
  assert.ok(report.cards >= count * 3);
  const ordered = ids.map(id => report.dossiers.find(d => d.root === id)).filter(Boolean);
  const middle = report.dossiers[count / 2].marker;
  const above = ordered[2].root, below = ordered.at(-3).root;
  const tail = ordered.at(-1).root;
  await center(middle);
  report.setup = await page.evaluate(() => probe.measure());
  assert.ok(report.setup.eligible);
  await settle();
  const cdp = engine === 'chromium' ? await page.context().newCDPSession(page) : null;
  await cdp?.send('Performance.enable');
  const cpu = async () => cdp && (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value * 1000;
  const begin = args => page.evaluate(args => probe.begin(args), args);
  const finish = async (fields = {}) => {
    await settle(500);
    const window = await page.evaluate(() => probe.finish());
    assert.ok(window?.frames.length, 'no frames ' + JSON.stringify(fields));
    report.windows.push(Object.assign(window, fields, { summary: summarize(window) }));
    console.log(window.name, window.target, window.frames.at(-1).top, window.corrections, window.cancelMs);
    return window;
  };
  let first = true;
  async function arrive(root) {
    const join = first;
    first = false;
    const start = performance.now();
    const id = await post('Arrival ' + serial + '. The north bridge is closed. Walk past the garden and take the lower crossing.',
      'fixture-outside-agent', { join, post_args: replyTo(root) });
    const postMs = performance.now() - start;
    await card(id).waitFor({ state: 'attached' });
    return { root, arrival: id, postMs, attachedMs: performance.now() - start };
  }
  async function stationary(name, root, id = middle) {
    const before = await begin({ name, id });
    assert.ok(before != null, name + ' needs visible text');
    const start = await cpu();
    const sent = await arrive(root);
    const window = await finish(sent);
    window.taskMs = cdp && (await cpu()) - start;
    return window;
  }
  await stationary('above', above);
  await stationary('below', below);
  await begin({ name: 'resize', id: middle });
  await page.setViewportSize({ width: phone ? 354 : 1120, height: 820 });
  await finish();
  await center(middle);
  await stationary('reflow-above', ordered[3].root);
  await stationary('reflow-below', ordered.at(-4).root);
  await begin({ name: 'widen', id: middle });
  await page.setViewportSize({ width, height: 900 });
  await finish();
  await center(middle);

  // Start a real post in the capture phase of the rail command. Keep attachment
  // time separate from the first frame containing the destination.
  let pending;
  await page.exposeFunction('replyDuringJump', root => {
    pending = arrive(root);
    // A late focus event must not leave an earlier rejected post unhandled.
    pending.catch(() => {});
  });
  for (const [method, root] of [['pointer', below], ['keyboard', above]]) {
    await center(middle);
    if (phone) await page.locator('#things-open').tap();
    const row = page.locator('#things [data-open-dossier="' + root + '"]');
    await row.scrollIntoViewIfNeeded();
    if (method === 'keyboard') await row.focus();
    pending = null;
    await begin({ id: root, name: 'rail-' + method, trigger: 'rail' });
    if (method === 'keyboard') await page.keyboard.press('Enter');
    else await press(row);
    await page.waitForFunction(id => document.activeElement?.closest('[data-stack]')?.dataset.stack === id, root);
    assert.ok(pending, 'rail activation did not start the post');
    const window = await finish(await pending);
    window.jumpMs = window.firstMs == null ? null : window.firstMs - window.triggerMs;
    window.focused = await stack(root).evaluate(el => el.contains(document.activeElement));
    window.indicator = await stack(root).evaluate(el => ({ shadow: getComputedStyle(el).boxShadow,
      ring: getComputedStyle(el).getPropertyValue('--stack-tab-shadow'), source: document.activeElement.dataset.dossierFocus }));
    window.aria = (await stack(root).ariaSnapshot()).slice(0, 400);
    await page.screenshot({ path: out + '-' + method + '.png' });
  }

  async function interrupt(args, root) {
    await begin({ ...args, id: middle });
    if (phone) await page.keyboard.press('PageDown');
    else {
      await page.mouse.move(600, 400);
      await page.mouse.wheel(0, 175);
    }
    await settle();
    const marker = await page.evaluate(ids => probe.saveIntent(ids), ordered.map(d => d.marker));
    assert.ok(marker, 'no marker after deliberate scroll');
    const intent = await finish(await arrive(root));
    assert.ok(intent.cancelMs != null && intent.summary.intent.moved, 'missing deliberate scroll');
    if (args.waiting) assert.ok(intent.releaseMs >= intent.cancelMs);
    return marker;
  }
  await center(middle);
  const nextMarker = await interrupt({ name: 'reader-scroll' }, ordered[4].root);
  await stationary('new-reading-line', ordered[5].root, nextMarker);

  // Keep a selected suffix through a live arrival, then close with the
  // product's own Keep writing control and observe the old line on return.
  await center(middle);
  const anchor = card(middle);
  const surface = anchor.locator(':scope > .message-preview');
  await press(surface);
  await anchor.and(page.locator('.lit')).waitFor();
  const target = await page.evaluate(id => probe.line(id, false), middle);
  await press(page.locator('.message-bar:visible [data-act=reply]'));
  const composer = anchor.locator('.card-reply-composer');
  const field = composer.locator('textarea[id$="-writing-body"]');
  await field.waitFor();
  await field.fill('Keep this trail map.');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await settle();
  report.editing = await field.evaluate(el => ({ value: el.value, focused: el === document.activeElement,
    selection: [el.selectionStart, el.selectionEnd, el.selectionDirection] }));
  await stationary('writing', ordered[6].root);
  await begin({ name: 'reader-press', id: middle });
  await press(field);
  const interrupted = await finish();
  assert.ok(interrupted.cancelMs != null);
  await begin({ name: 'chat-return', id: middle, target, trigger: 'close' });
  await press(composer.getByRole('button', { name: 'Close reply, keeping the writing' }));
  await field.waitFor({ state: 'hidden' });
  await finish();
  // Simulate an outstanding second positioning pass for this Chat return.
  // Keep the actual saved offset while a native scroll supersedes it.
  await interrupt({ name: 'interrupted-return', target, returning: true, waiting: true }, ordered[8].root);

  // At the end the product owns any follow-latest movement.
  await page.mouse.move(1, 1);
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, document.scrollingElement.scrollHeight); });
  await settle();
  await begin({ name: 'tail', id: ordered.at(-1).marker, follow: true });
  const sent = await arrive(tail);
  const end = await finish(sent);
  end.visible = await card(sent.arrival).evaluate(el => {
    const box = el.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, height: box.height, gap: document.scrollingElement.scrollHeight - scrollY - innerHeight };
  });

  // Save a visible message, leave via an actual topic link and alter a
  // preceding dossier while away. Do not page it back in for the product.
  const beforeBack = await center(middle);
  if (phone) await page.locator('#rail-open').tap();
  await press(page.locator('#outline a[data-topic-id="' + away.id + '"]:visible').first());
  await ready(away);
  const changed = await post('A new turn by the waterfall.', 'fixture-outside-agent',
    { post_args: replyTo(ordered[7].root) });
  await begin({ name: 'back', id: middle, target: beforeBack, returning: true });
  await page.goBack();
  await ready(home);
  await card(changed).waitFor({ state: 'attached' });
  const back = await finish({ arrival: changed });
  back.mounted = await card(middle).count();
  back.location = await location();
  await showFeed();
  const beforeReload = await center(middle);
  report.reloadSetup = await page.evaluate(() => probe.measure());
  await page.evaluate(args => sessionStorage.setItem('experiment-return', JSON.stringify(args)),
    { name: 'reload', id: middle, target: beforeReload, returning: true });
  await page.reload();
  await ready(home);
  const reload = await finish();
  reload.mounted = await card(middle).count();
  reload.location = await location();
  report.reloadStartup = await page.evaluate(() => probe.ready);
  await showFeed();
  await center(middle);
  report.searchSetup = await page.evaluate(() => probe.measure());
  const search = ordered.at(-5);
  report.find = await page.evaluate(({ marker, phrase }) => {
    if (typeof window.find !== 'function') return { supported: false };
    getSelection().removeAllRanges();
    const found = window.find(phrase, false, false, true);
    return { supported: true, found, correct: getSelection().anchorNode?.parentElement.closest('[data-id]')?.dataset.id === marker };
  }, { marker: search.marker, phrase: 'Marker ' + report.dossiers.indexOf(search) + ' beside the trail' });
  await settle();
  report.find.top = await page.evaluate(id => probe.line(id, false), search.marker);

}
try {
  const facts = await control({ method: 'ready' });
  await seed(facts);
  browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
    colorScheme: 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', err => report.errors.push(err.message));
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
