// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(page, origin, engine) {
  const reads = [], attempts = [], published = [], sizes = [];
  page.setDefaultTimeout(9000);
  const visits = watchPage(page);
  page.on('request', request => {
    if (request.url() === origin + '/api/view') reads.push(request.postDataJSON());
  });
  const topic = origin + '/clew/?topic=orchard';
  const ready = id => page.locator('#clew[data-topic="' + id + '"] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  const start = page.getByRole('button', { name: 'New thread', exact: true });
  const box = page.getByRole('textbox', { name: 'Write a new thread' });
  const reply = page.getByRole('textbox', { name: 'Write a reply' });
  const send = page.locator('[data-send]'), check = page.locator('[data-check]');
  const title = page.locator('#thread-title'), messages = page.locator('#messages');
  const screen = async name => {
    if (!process.env.CLEW_CAPTURE_DIR) return;
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    await page.screenshot({ path: join(process.env.CLEW_CAPTURE_DIR, engine + '-' + name + '.png') });
  };
  await visits.goto(topic);
  await ready('orchard');
  await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
  const openThreads = async () => {
    if (page.viewportSize().width < 1200) await page.locator('#phone-nav [aria-controls=all-threads]').tap();
    await start.waitFor();
  };
  const old = await messages.getAttribute('data-thread-id');
  await reply.fill('A separate reply for later.');
  reads.length = 0;
  await openThreads();
  await start.tap();
  await box.waitFor();
  assert.deepEqual(reads.filter(r => r.name === 'editor_state').map(r => r.args.source_ref), [{ kind: 'topic', id: 'orchard' }]);
  assert.deepEqual(reads.filter(r => ['topic_opening', 'topic_messages'].includes(r.name)), []);
  assert.equal(await box.inputValue(), '');
  assert(await send.isDisabled());
  assert(await messages.isHidden());
  assert.equal(page.url(), topic);
  assert.equal(await page.locator('#writing-thread').textContent(), 'New thread writing');
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    assert.deepEqual(await page.locator('#writing-thread').evaluate(el => {
      const { color, fontWeight } = getComputedStyle(el);
      return [color, fontWeight];
    }), ['rgb(243, 244, 241)', '400']);
    const frame = await box.evaluate(field => {
      const rect = field.closest('.reply-box').getBoundingClientRect();
      if (document.activeElement !== field || rect.top < 0 || rect.bottom > innerHeight ||
          document.documentElement.scrollWidth > innerWidth) throw Error('Draft lost focus or overflowed');
      return [innerWidth, rect.left, rect.width, rect.height];
    });
    sizes.push(frame);
    assert.equal(frame[3], width === 390 ? 144 : 132);
    if (width === 390) await openThreads();
    const style = await start.evaluate(node => {
      const css = getComputedStyle(node), rect = node.getBoundingClientRect();
      return [css.fontSize, css.backgroundColor, rect.width >= 44, rect.height >= 44];
    });
    assert.deepEqual(style, ['14px', 'rgba(0, 0, 0, 0)', true, true]);
    if (width === 390) {
      await page.locator('#back-to-thread').tap();
      await page.locator('#all-threads').waitFor({ state: 'hidden' });
      await box.focus();
    }
    await screen('open-' + width);
  }
  const body = 'A new route across the river';
  await box.fill(body);
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 96;
    const context = canvas.getContext('2d');
    context.fillStyle = '#f0d383';
    context.fillRect(0, 0, 180, 96);
    context.fillStyle = '#30667b';
    context.fillRect(0, 50, 180, 46);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('#reply input[type=file]').setInputFiles({
    name: 'river.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64'),
  });
  async function restored(status = 'Ready') {
    await box.waitFor();
    assert.equal(await box.inputValue(), body);
    await page.locator('.reply-picture').filter({ hasText: 'river.png · ' + status }).waitFor();
    await page.locator('.reply-picture img[src]').evaluate(img => img.decode());
  }
  await restored();
  await page.locator('[data-close]').tap();
  await reply.waitFor();
  assert.equal(await reply.inputValue(), 'A separate reply for later.');
  assert.equal(await page.locator('.reply-picture').count(), 0);
  assert.equal(await messages.getAttribute('data-thread-id'), old);
  await reply.focus();
  assert(await reply.evaluate(field => field.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'd', code: 'KeyD', altKey: true, isComposing: true, bubbles: true, cancelable: true,
  }))));
  assert(await reply.isVisible());
  const shortcuts = ['Meta+n', 'Alt+d', 'Alt+m'];
  for (const key of shortcuts) {
    await reply.focus();
    await reply.evaluate(field => field.setSelectionRange(2, 6));
    await reply.press(key);
    await restored();
    assert(await box.evaluate(field => document.activeElement === field));
    await box.press('Escape');
    await reply.waitFor();
    assert.equal(await reply.inputValue(), 'A separate reply for later.', key);
  }
  await openThreads();
  await start.press('Alt+d');
  await restored();
  // Some keyboards deliver an Option glyph even after preventDefault.
  // A late input must not overwrite a selection in the restored draft.
  for (const [code, glyph] of [['KeyD', '∂'], ['KeyM', 'µ']]) {
    const result = await box.evaluate((field, [code, glyph]) => {
      field.setSelectionRange(2, 6);
      const native = field.dispatchEvent(new KeyboardEvent('keydown', {
        key: glyph, code, altKey: true, bubbles: true, cancelable: true,
      }));
      field.setRangeText(glyph, 2, 6, 'end');
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: glyph }));
      return [native, field.value, field.selectionStart, field.selectionEnd];
    }, [code, glyph]);
    assert.deepEqual(result, [false, body, 2, 6]);
  }
  await box.evaluate(field => field.setSelectionRange(field.value.length, field.value.length));
  await screen('restored-390');

  let refuse = true, lose = false;
  let delayed = Promise.withResolvers(), release = Promise.withResolvers();
  async function waitingForReceipt() {
    const timeout = AbortSignal.timeout(9000);
    return Promise.race([delayed.promise, new Promise((_, reject) => {
      timeout.onabort = () => reject(Error('Core did not commit the thread'));
    })]);
  }
  await page.route(origin + '/api/command', async route => {
    const { instance_id, operation_id, kind, args } = route.request().postDataJSON();
    if (kind === 'submission.prepare') {
      attempts.push(args.visible_reply.source_ref);
      if (refuse) {
        refuse = false;
        return route.fulfill({ json: { instance_id, operation_id, kind, recorded: true, status: 'rejected',
          error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } } });
      }
    }
    if (kind !== 'message.send') return route.continue();
    const response = await route.fetch();
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    published.push({ operation_id, id: receipt.result.message_id });
    if (lose) return route.abort('failed');
    delayed.resolve(receipt.result.message_id);
    await release.promise;
    return route.fulfill({ response });
  });
  await send.tap();
  await page.getByText('Synthetic refusal').waitFor();
  await restored();
  await screen('refused-390');
  assert.equal(page.url(), topic);
  assert.deepEqual(published, []);
  await box.press('Meta+Enter');
  await page.getByText('Sending…').waitFor();
  await waitingForReceipt();
  try {
    await restored('Attached');
    assert(await send.isDisabled());
    await box.press('Meta+Enter');
    assert.equal(page.url(), topic);
    assert(await messages.isHidden());
    assert.equal(published.length, 1);
    await screen('waiting-390');
  } finally { release.resolve(); }
  async function opened(id, text) {
    assert(id);
    await page.waitForURL(url => url.searchParams.get('message') === id);
    await page.locator('#messages[data-thread-id="' + id + '"] .message-card').filter({ hasText: text }).waitFor();
    await ready('orchard');
    assert.equal(await title.innerText(), text);
    assert.equal(await page.locator('#current-thread span').textContent(), text);
    assert(await box.isHidden());
    assert.equal(await reply.inputValue(), '');
  }
  await opened(published[0].id, body);
  await screen('confirmed-390');
  await visits.goBack();
  await page.locator('#messages[data-thread-id="' + old + '"]').waitFor();
  await ready('orchard');
  assert.equal(page.url(), topic, 'The saved reading position belongs to the original history entry');
  assert.equal(await reply.inputValue(), 'A separate reply for later.');
  await visits.goForward();
  await opened(published[0].id, body);
  lose = true;
  await openThreads();
  await start.tap();
  await box.waitFor();
  assert.equal(await box.inputValue(), '');
  assert.equal(await page.locator('.reply-picture').count(), 0);
  const second = 'Plan for the morning crossing';
  await box.fill(second);
  await send.tap();
  await check.waitFor();
  assert.equal(await box.inputValue(), second);
  assert(await send.isDisabled());
  assert.equal(published.length, 2);
  const before = page.url();
  await page.waitForLoadState('networkidle');
  await visits.reload();
  await ready('orchard');
  await openThreads();
  await start.tap();
  await check.waitFor();
  assert.equal(page.url(), before);
  assert.equal(await box.inputValue(), second);
  await check.tap();
  await opened(published[1].id, second);
  assert.deepEqual(attempts, Array(3).fill({ kind: 'topic', id: 'orchard' }));
  assert.equal(published.length, 2, 'Check send must not repeat the public act');
  assert.equal(new Set(published.map(row => row.operation_id)).size, 2);
  // A response for a retired editor must not take over the new topic.
  lose = false;
  delayed = Promise.withResolvers();
  release = Promise.withResolvers();
  await openThreads();
  await start.tap();
  await box.fill('One last look at the crossing');
  await send.tap();
  await waitingForReceipt();
  const delivered = page.waitForResponse(response => response.url() === origin + '/api/command' &&
    response.request().postDataJSON().operation_id === published[2].operation_id);
  try {
    await page.locator('[aria-controls=topic-panel]').tap();
    await page.locator('#outline a[data-topic-id=trail]').tap();
    await ready('trail');
  } finally { release.resolve(); }
  await delivered;
  await reply.fill('Stay on the trail');
  await page.waitForLoadState('networkidle');
  assert.equal(new URL(page.url()).searchParams.get('topic'), 'trail');
  assert.equal(await reply.inputValue(), 'Stay on the trail');
  assert.deepEqual(visits.failures(), []);
  return { sizes, shortcuts, separateReply: true, keptPicture: true, refused: true, delayed: true,
    history: true, droppedReceipt: true, staleReceipt: true, sent: published.length };
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'new-thread-'));
  const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const page = await browser.newPage({ colorScheme: 'dark', hasTouch: true, isMobile: true,
      viewport: { width: 390, height: 844 } });
    const result = await exercise(page, origin, engine.name());
    console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), ...result }));
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
