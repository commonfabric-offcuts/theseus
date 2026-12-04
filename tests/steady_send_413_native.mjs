// Native regression for viewport ownership during Live updates and Send.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fixtureControl } from './fixture_control.mjs';

const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engines = process.env.AIM_ENGINE ? [process.env.AIM_ENGINE] : ['chromium', 'webkit'];
const widths = process.env.AIM_WIDTH ? [Number(process.env.AIM_WIDTH)] : [390, 1280];
const baseline = process.argv.includes('--baseline');
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(child);
let facts;
const card = (page, id) => page.locator('#messages .message-card[data-id="' + id + '"]');
const frames = page => page.evaluate(() => new Promise(resolve => {
  let remaining = 5;
  const tick = () => --remaining ? requestAnimationFrame(tick) : resolve();
  requestAnimationFrame(tick);
}));
const deferred = () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  return { release, waiting };
};
async function committed(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}
function message(topic, key, args = {}) {
  return committed({ method: 'agent_message', source: 'topic', operation_id: topic + '-' + key,
    topic_id: topic, sender: facts.agent, body: 'Field notes ' + key,
    divergence_reason: 'Independent fixture note.', ...args });
}
async function seed(topic, withLongDossier) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Viewport checks' }] });
  const items = [];
  for (let index = 0; index < 7; index++) {
    items.push(await message(topic, 'root-' + index, { join: index === 0, read: true,
      body: 'Field note ' + index + '\n\n' + 'A distinct paragraph to give the reader room to scroll. '.repeat(9) }));
  }
  if (withLongDossier) for (let index = 0; index < 4; index++) {
    await message(topic, 'long-reply-' + index, { reply_to: items[6].message_id, read: true,
      reply_without_quote: 'Fixture reply to the whole note.',
      body: 'Earlier reply ' + index + '\n\n' + 'A distinct paragraph to give the reader room to scroll. '.repeat(9) });
  }
  await message(topic, 'last-reply', { reply_to: items[6].message_id, read: true,
    reply_without_quote: 'Fixture reply to the whole note.', body: 'The previous newest reply.' });
  return { items };
}
const box = locator => locator.evaluate(element => {
  const { top, bottom, height } = element.getBoundingClientRect();
  return { y: scrollY, top, bottom, height, focus: document.activeElement === element };
});
const y = page => page.evaluate(() => scrollY);
function readingAnchor(page) {
  return page.evaluate(() => {
    const entries = document.querySelectorAll('#messages > [data-id], #messages > .reply-stack > [data-id], #messages > .reply-stack > .stack-replies > [data-id]');
    return [...entries].find(entry => {
      const { height, bottom, top } = entry.getBoundingClientRect();
      return height > 0 && bottom > 0 && top < innerHeight;
    })?.dataset.id;
  });
}
async function wheel(page, dy) {
  await page.mouse.move(230, 630);
  await page.mouse.wheel(0, dy);
  await frames(page);
}
async function position(page, locator, desired = 0) {
  for (let tries = 0; tries < 8; tries++) {
    const delta = (await box(locator)).top - desired;
    if (Math.abs(delta) <= 1) return;
    await wheel(page, delta);
  }
  assert.ok(Math.abs((await box(locator)).top - desired) <= 1, JSON.stringify(await box(locator)));
}
function exact(before, after, description) {
  assert.ok(Math.abs(before - after) <= 1, JSON.stringify({ description, before, after }));
}
function command(request, kind) {
  return request.url().endsWith('/api/command') && request.postDataJSON()?.kind === kind;
}
const record = fields => process.stdout.write(JSON.stringify(fields) + '\n');

async function replyOrderCase(page, topic, { items }) {
  const root = items[1].message_id;
  const reading = card(page, items[4].message_id);
  const leader = () => page.locator('#messages > .reply-stack[data-dossier]').first().getAttribute('data-dossier');
  assert.notEqual(await leader(), root);
  const second = await page.context().newPage();
  try {
    await second.goto(facts.origin + '/?topic=' + topic);
    await card(second, items[6].message_id).waitFor({ state: 'visible' });
    await page.bringToFront();
    await position(page, reading, 4);
    const before = await box(reading);
    assert.ok(before.y > 0 && before.top < 6 && before.bottom > 0, JSON.stringify(before));
    const update = await message(topic, 'dossier-raised', { reply_to: root,
      reply_without_quote: 'This update answers the field note as a whole.' });
    await page.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-dossier]')?.dataset.dossier === id, root);
    await card(page, update.message_id).waitFor({ state: 'attached' });
    await frames(page);
    const after = await box(reading);
    exact(before.top, after.top, 'a dossier rising across the reading card preserves its screen position');
    assert.equal(await leader(), root);
    await second.bringToFront();
    await second.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-dossier]')?.dataset.dossier === id, root);
    assert.equal(await card(second, update.message_id).count(), 1);
    record({ phase: 'dossier rises', before, after, root, secondTab: true });
  } finally { await second.close(); }
}

async function readCase(page, topic, { items }) {
  const below = await message(topic, 'below-viewport', { reply_to: items[6].message_id,
    reply_without_quote: 'Fixture reply to the whole note.' });
  const old = card(page, below.message_id);
  await old.waitFor({ state: 'visible' });
  await frames(page);
  const belowBox = await box(old);
  assert.ok(belowBox.top >= 844, JSON.stringify(belowBox));
  exact(0, belowBox.y, 'a reply below the viewport leaves the window offset unchanged');
  const section = old.locator('xpath=ancestor::div[contains(@class,"reply-stack")][1]');
  const toggle = section.locator(':scope > .stack-toggle');
  assert.equal(await toggle.getAttribute('data-state'), 'open');
  const folded = page.waitForResponse(response => command(response.request(), 'stack.level'));
  await toggle.click();
  assert.equal((await (await folded).json()).status, 'committed');
  await frames(page);
  await position(page, old, 50);
  const priorFocus = await page.evaluateHandle(() => document.activeElement);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(node => document.activeElement === node, priorFocus), false);
  await priorFocus.dispose();
  const before = await box(old);
  assert.ok(before.height > 0 && before.bottom > 0 && before.top < 844);
  const newer = await message(topic, 'newest-visible', { reply_to: items[6].message_id,
    reply_without_quote: 'Fixture reply to the whole note.' });
  await card(page, newer.message_id).waitFor({ state: 'visible' });
  await frames(page);
  const after = await box(old);
  const held = after.height > 0 && await old.getAttribute('data-folded') !== 'true';
  record({ phase: 'visible newest', before, after, held });
  assert.equal(held, true);
  if (before.y > 0) exact(before.top, after.top, 'hold compensates if an unread marker enters above the reader');
  else exact(before.y, after.y, 'a reader at document top remains there');

  await toggle.click();
  await toggle.click();
  await frames(page);
  assert.ok((await box(old)).height === 0 || await old.getAttribute('data-folded') === 'true');
  const anchor = card(page, items[2].message_id);
  await position(page, anchor);
  const at = await box(anchor);
  assert.ok((await box(card(page, newer.message_id))).bottom <= 0);
  const offscreen = await message(topic, 'newest-offscreen', { reply_to: items[6].message_id,
    reply_without_quote: 'Fixture reply to the whole note.' });
  await card(page, offscreen.message_id).waitFor({ state: 'visible' });
  await frames(page);
  assert.ok((await box(card(page, newer.message_id))).height === 0 ||
    await card(page, newer.message_id).getAttribute('data-folded') === 'true');
  exact(at.top, (await box(anchor)).top, 'arrival above compensates against the reading card');

  const image = await message(topic, 'late-image', { body: 'An incoming note with a picture.',
    attachments: [{ name: 'late.png', png: [80, 140] }] });
  const imageCard = card(page, image.message_id);
  await imageCard.waitFor({ state: 'visible' });
  const second = await message(topic, 'arrival-before-resize');
  await card(page, second.message_id).waitFor({ state: 'visible' });
  await frames(page);
  // Thumbnails reserve a square while bytes load. Change the real strip's
  // height after admission to exercise the resize observer's late layout path.
  const beforeResize = await box(anchor), oldHeight = (await box(imageCard)).height;
  const strip = imageCard.locator('.card-images');
  await strip.evaluate(node => { node.style.minHeight = '164px'; });
  await frames(page);
  assert.ok((await box(imageCard)).height > oldHeight);
  const resized = await box(anchor);
  record({ phase: 'late image', beforeResize, resized });
  exact(beforeResize.top, resized.top, 'late image above holds the card');

  const oldY = await y(page);
  await wheel(page, -255);
  const deliberate = await y(page);
  assert.ok(Math.abs(deliberate - oldY) >= 40);
  await strip.evaluate(node => { node.style.minHeight = '245px'; });
  await frames(page);
  exact(deliberate, await y(page), 'late image does not reverse a later user scroll');
}

async function sendCase(page, topic, { items }, { delayed, reader, at, fallback = false }) {
  const parent = card(page, items[at].message_id);
  await parent.locator(':scope > .message-preview').click();
  const root = page.locator('[id="reply-' + items[at].message_id + '-composer"]');
  await root.waitFor();
  if (reader) {
    await parent.locator(':scope > .message-preview').click();
    await page.locator('#reader[open]').waitFor();
  }
  const field = reader ? page.locator('#writing-body') : root.locator('[id$="-writing-body"]');
  const send = reader ? page.locator('#send-reply') : root.locator('[id="reply-' + items[at].message_id + '-send"]');
  const words = ['Sent from', reader ? 'Reader' : 'Inline', delayed ? 'after a delay.' : 'immediately.'].join(' ');
  if (fallback) await page.addStyleTag({ content: '#messages [data-pending-send] { display: none !important; }' });
  await field.fill(words);
  await send.scrollIntoViewIfNeeded();
  await frames(page);
  const before = await box(parent), received = deferred(), sendGate = deferred();
  const anchor = card(page, await readingAnchor(page)), readingBefore = await box(anchor);
  await page.evaluate(() => { window.sendScrolls = []; });
  let sends = 0;
  await page.route('**/api/command', async route => {
    if (!command(route.request(), 'message.send')) return route.continue();
    sends++;
    const response = await route.fetch(), receipt = await response.json();
    received.release(receipt);
    if (delayed) await sendGate.waiting;
    await route.fulfill({ response });
  });
  try {
    const request = page.waitForRequest(req => command(req, 'message.send'));
    await page.keyboard.press('Meta+Enter');
    if (delayed) await page.keyboard.press('Meta+Enter');
    await request;
    const receipt = await received.waiting;
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const sent = card(page, receipt.result.message_id);
    if (delayed) {
      const arrival = await message(topic, 'during-send', { body: 'Different author, while Send is waiting.' });
      await card(page, arrival.message_id).waitFor({ state: 'attached' });
      await sent.waitFor({ state: 'attached' });
      await frames(page);
      const placed = await box(sent), heldBy = await box(parent);
      sendGate.release();
      await page.locator('#messages [data-pending-send]').waitFor({ state: 'detached' });
      await frames(page);
      exact(heldBy.y, await y(page), 'receipt of an already placed card cannot scroll');
      if (placed.height > 0) exact(placed.top - heldBy.bottom, (await box(sent)).top - (await box(parent)).bottom,
        'canonical keeps its place below the source even if the empty composer collapses');
    }
    await sent.waitFor({ state: 'visible' });
    await frames(page);
    const after = await box(parent), destination = await box(sent);
    const readingAfter = await box(anchor);
    record({ phase: 'send', reader, delayed, at, fallback, before, after, readingBefore, readingAfter, destination, sends,
      scrolls: await page.evaluate(() => window.sendScrolls) });
    assert.equal(sends, 1);
    if (delayed) exact(readingBefore.top, readingAfter.top, 'the same visible card holds through Send and an arrival');
    else exact(before.top, after.top, 'Send preserves the source card viewport position');
    assert.ok(destination.focus || fallback && after.focus, 'focus follows the submission or its visible source');
    assert.equal((await page.evaluate(() => window.sendScrolls)).some(event => event.name === 'scrollIntoView'), false);
    const source = await control({ method: 'agent_view', actor: facts.actor, name: 'source',
      args: { source_ref: { kind: 'message', id: receipt.result.message_id } } });
    assert.equal(source.body, words);
  } finally { sendGate.release(); }
}

async function rootCase(page, explicit) {
  const field = page.locator('#inline-writing-body');
  await field.scrollIntoViewIfNeeded();
  await field.fill('A new independent observation.');
  await frames(page);
  const anchor = card(page, await readingAnchor(page)), readingBefore = await box(anchor);
  const before = await y(page), published = deferred(), gate = deferred();
  await page.evaluate(() => { window.sendScrolls = []; });
  let blockPlacement = explicit, sent;
  if (explicit) await page.route('**/api/view', route => {
    const call = route.request().postDataJSON();
    return blockPlacement && sent && call?.name === 'topic_messages'
      ? route.fulfill({ status: 503, json: { error: 'Fixture delays opening the sent card' } }) : route.continue();
  });
  await page.route('**/api/command', async route => {
    if (!command(route.request(), 'message.send')) return route.continue();
    const response = await route.fetch(), receipt = await response.json();
    sent = receipt.result?.message_id;
    published.release(receipt);
    await gate.waiting;
    await route.fulfill({ response });
  });
  try {
    const waiting = page.waitForRequest(req => command(req, 'message.send'));
    await page.keyboard.press('Meta+Enter');
    await waiting;
    assert.equal((await published.waiting).status, 'committed');
    const pending = page.locator('#messages [data-pending-send]');
    await pending.waitFor({ state: 'visible' });
    const pendingFocus = await pending.evaluate(node => document.activeElement === node);
    const afterHandoff = await y(page);
    gate.release();
    const destination = card(page, sent);
    if (explicit) {
      const show = pending.getByRole('button', { name: 'Show sent reply' });
      await show.waitFor({ state: 'visible' });
      exact(afterHandoff, await y(page), 'automatic placement did not land');
      blockPlacement = false;
      await show.click();
      await destination.waitFor({ state: 'visible' });
      await frames(page);
      const landed = await box(destination);
      assert.equal(landed.focus, true);
      assert.ok(landed.bottom > 0 && landed.top < 844);
      record({ phase: 'explicit show', afterHandoff, landed });
    } else {
      await destination.waitFor({ state: 'visible' });
      await frames(page);
      const after = await y(page), naturalEnd = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      const readingAfter = await box(anchor), scrolls = await page.evaluate(() => window.sendScrolls);
      record({ phase: 'root send', before, afterHandoff, after, naturalEnd, pendingFocus, readingBefore, readingAfter, scrolls });
      assert.equal(pendingFocus, true);
      exact(before, afterHandoff, 'pending focus never reveals the root submission');
      exact(readingBefore.top, readingAfter.top, 'root confirmation keeps the existing reading position');
      assert.equal(scrolls.some(event => event.name === 'scrollIntoView'), false);
      assert.equal((await box(destination)).focus, true);
    }
  } finally { gate.release(); }
}

try {
  facts = await control({ method: 'ready' });
  for (const engine of engines) {
    const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of widths) {
        const cases = [
          ['reading', readCase],
          ['reply-order', replyOrderCase],
          ['inline-fast-top', (page, topic, setup) => sendCase(page, topic, setup, { reader: false, delayed: false, at: 6 })],
          ['inline-delayed-middle', (page, topic, setup) => sendCase(page, topic, setup, { reader: false, delayed: true, at: 3 })],
          ['reader-fast-middle', (page, topic, setup) => sendCase(page, topic, setup, { reader: true, delayed: false, at: 4 })],
          ['reader-delayed-bottom', (page, topic, setup) => sendCase(page, topic, setup, { reader: true, delayed: true, at: 1 })],
          ['inline-fallback', (page, topic, setup) => sendCase(page, topic, setup, { reader: false, delayed: false, at: 3, fallback: true })],
          ['reader-fallback', (page, topic, setup) => sendCase(page, topic, setup, { reader: true, delayed: false, at: 4, fallback: true })],
          ['root-at-bottom', page => rootCase(page, false)],
          ['show-sent', page => rootCase(page, true)],
        ].filter(([name]) => !process.env.AIM_CASE || name.startsWith(process.env.AIM_CASE));
        for (const [name, check] of cases) for (const attempt of [1, 2]) {
          const topic = ['steady-413', engine, width, name, attempt].join('-');
          let context;
          try {
            const setup = await seed(topic, name === 'reading');
            context = await browser.newContext({ viewport: { width, height: 844 } });
            const page = await context.newPage(), pageErrors = [];
            page.setDefaultTimeout(10000);
            page.on('pageerror', error => pageErrors.push(error.message));
            if (name === 'show-sent') await page.routeWebSocket('**/api/live', socket => socket.close());
            await page.addInitScript(() => {
              for (const [target, name] of [[window, 'scrollBy'], [window, 'scrollTo'], [Element.prototype, 'scrollIntoView']]) {
                const original = target[name];
                target[name] = function (...args) {
                  if (window.sendScrolls && (name !== 'scrollBy' || args[0]?.top)) {
                    const before = window.scrollY;
                    const result = original.apply(this, args);
                    window.sendScrolls.push({ name, args, before, after: window.scrollY });
                    return result;
                  }
                  return original.apply(this, args);
                };
              }
            });
            await page.goto(facts.origin + '/?topic=' + topic);
            await card(page, setup.items[6].message_id).waitFor({ state: 'visible' });
            await frames(page);
            await check(page, topic, setup);
            assert.deepEqual(pageErrors, []);
            record({ engine, width, name, passed: true });
          } catch (error) {
            if (attempt === 1 && error.message === 'The selected instance is busy') {
              record({ engine, width, name, retrying: 'fixture is busy' });
              continue;
            }
            if (!baseline) process.exitCode = 1;
            process.stderr.write(JSON.stringify({ engine, width, name, error: error.stack }) + '\n');
          } finally { await context?.close(); }
          break;
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
