// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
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

async function checkAttachments(page, box, frame) {
  await page.setViewportSize({ width: 390, height: 844 });
  await box.fill('I found the blue boat.');
  await frame();
  const paste = type => box.evaluate((el, type) => {
    const event = new Event('paste', { cancelable: true, bubbles: true });
    const data = new DataTransfer();
    data.setData('text/plain', 'Clipboard text');
    if (type === 'empty') data.items.add(new File([], 'boat.png', { type: 'image/png' }));
    if (type === 'pictures') for (const width of [144, 360]) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = 96;
      const context = canvas.getContext('2d');
      context.fillStyle = width === 144 ? '#a3d7f3' : '#ffc599';
      context.fillRect(0, 0, width, 96);
      context.fillStyle = width === 144 ? '#326a93' : '#654d67';
      context.fillRect(0, 64, width, 32);
      context.fillStyle = '#fff';
      context.beginPath();
      context.moveTo(width / 2, 10);
      context.lineTo(width / 2, 59);
      context.lineTo(width / 2 - 35, 59);
      context.fill();
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), ch => ch.charCodeAt(0));
      data.items.add(new File([bytes], 'boat.png', { type: 'image/png' }));
    }
    Object.defineProperty(event, 'clipboardData', { value: data });
    const result = el.dispatchEvent(event);
    if (type === 'pictures') {
      const list = document.querySelector('.reply-files');
      window.pasteHeights = new Set([list.offsetHeight]);
      window.pasteObserver = new ResizeObserver(() => window.pasteHeights.add(list.offsetHeight));
      window.pasteObserver.observe(list);
    }
    return result;
  }, type);
  assert(await paste('text'), 'text paste stays native');
  assert.equal(await paste('empty'), false);
  assert(await page.locator('[data-send]').isDisabled());
  await page.getByRole('button', { name: 'Remove failed paste' }).click();
  await box.focus();
  assert.equal(await paste('pictures'), false);
  const images = page.locator('.reply-files img');
  const ready = page.locator('.reply-files > div').filter({ hasText: 'boat.png · Ready' });
  await ready.nth(1).waitFor();
  assert.equal(await images.count(), 2, 'same-name pictures need separate previews');
  const decoded = async () => {
    await page.locator('.reply-files img[src]').nth(1).waitFor();
    await images.evaluateAll(nodes => Promise.all(nodes.map(img => img.decode())));
  };
  await decoded();
  await frame();
  const heights = await page.evaluate(() => {
    window.pasteObserver.disconnect();
    return [...window.pasteHeights];
  });
  assert.equal(heights.length, 1, 'the paste should grow once: ' + heights);
  assert.equal(await box.inputValue(), 'I found the blue boat.');
  for (const width of [390, 1280, 1440, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('.reply-box').evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frame();
    const [one, two] = await images.evaluateAll(nodes => nodes.map(img => {
      const { x, y, width, height } = img.getBoundingClientRect(), style = getComputedStyle(img);
      return { x, y, width, height, radius: style.borderRadius, fit: style.objectFit };
    }));
    assert.deepEqual([one.width, two.width, one.height, two.height], [108, 160, 72, 72]);
    assert.equal(two.fit, 'cover');
    assert.equal(one.radius, '8px');
    if (width === 320) assert(two.y > one.y + one.height);
    else assert.deepEqual([two.x - one.x - one.width, two.y - one.y], [8, 0]);
    assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    if (process.env.CLEW_PASTE_CAPTURES) {
      const engine = page.context().browser().browserType().name();
      await page.screenshot({ path: join(process.env.CLEW_PASTE_CAPTURES, engine + '-' + width + '-paste.png') });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const urls = await images.evaluateAll(nodes => nodes.map(img => img.src));
  // Blob URLs are allowed for images, not fetch. Observe the actual
  // revocations on this disposable page, forwarding each to the browser.
  await page.evaluate(() => {
    const revoke = URL.revokeObjectURL;
    window.revoked = new Set();
    URL.revokeObjectURL = url => { window.revoked.add(url); revoke(url); };
    window.restoreRevoke = () => { URL.revokeObjectURL = revoke; };
  });
  const released = sources => page.evaluate(list => list.every(url => window.revoked.has(url)), sources);
  assert(urls.every(url => url.startsWith('blob:')) && urls[0] !== urls[1]);
  assert(!await released(urls));
  // Delay the actual local capture, then the separate network operation.
  // The warning ends between the two, even though both happen inside add().
  const leaving = () => page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
  assert.equal(await leaving(), false);
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function (...args) {
      if (this.name === 'field.txt') {
        Blob.prototype.arrayBuffer = read;
        await new Promise(resolve => { window.releaseFile = resolve; });
      }
      return read.apply(this, args);
    };
  });
  const transfer = Promise.withResolvers();
  const hold = async route => {
    if (route.request().postDataJSON().kind === 'media.begin') await transfer.promise;
    await route.continue();
  };
  await page.route('**/api/command', hold);
  try {
    await page.locator('#reply input[type=file]').setInputFiles({
      name: 'field.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic attachment') });
    await page.waitForFunction(() => window.releaseFile);
    assert.equal(await leaving(), true, 'warn until the selected file is stored locally');
    const uploading = page.waitForRequest(r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'media.begin');
    await page.evaluate(() => window.releaseFile());
    await uploading;
    assert.equal(await leaving(), false, 'a network upload alone needs no departure warning');
  } finally {
    transfer.resolve();
    await page.evaluate(() => window.releaseFile?.());
    await page.unroute('**/api/command', hold);
  }
  await page.locator('#reply .reply-files').getByText('field.txt · Ready', { exact: false }).last().waitFor({ state: 'attached' });
  assert.deepEqual(await images.evaluateAll(nodes => nodes.map(img => img.src)), urls);
  await page.getByRole('button', { name: 'Remove field.txt' }).click();
  await page.locator('[aria-controls=topic-panel]').click();
  await page.locator('#outline a[data-topic-id=trail]').click();
  await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  assert.equal(await images.count(), 0);
  assert(await released(urls), 'retired visit kept its image URLs');
  await page.goBack();
  await ready.nth(1).waitFor();
  await decoded();
  assert.deepEqual(await images.evaluateAll(nodes => nodes.map(img => img.naturalWidth)), [144, 360]);
  const restored = await images.evaluateAll(nodes => nodes.map(img => img.src));
  const remove = page.getByRole('button', { name: 'Remove boat.png' });
  await remove.first().click();
  await images.nth(1).waitFor({ state: 'detached' });
  assert.equal(await images.first().evaluate(img => img.naturalWidth), 360);
  assert(await released([restored[0]]) && !await released([restored[1]]));
  await remove.click();
  await page.locator('.reply-files:empty').waitFor({ state: 'attached' });
  assert(await released(restored), 'removed preview kept its image URL');
  await page.evaluate(() => window.restoreRevoke());
}

async function exercise(page, origin, post) {
  const errors = [], sent = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push([new URL(page.url()).search, error.message, error.stack]));
  const box = page.locator('#inline-writing-body');
  const onScreen = async () => box.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && el === document.activeElement;
  });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const topic = origin + '/clew/?topic=orchard';
  await page.goto(topic);
  const long = page.locator('.message-card[data-id]').filter({ hasText: 'blue boat' }).last();
  const id = await long.getAttribute('data-id');
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
  await page.waitForLoadState('networkidle');
  await page.goto(topic + '&message=' + encodeURIComponent(id));
  await page.locator('#reply[data-journal]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#reply').getAttribute('data-journal'), 'ready', await page.locator('#reply').textContent());
  const target = page.locator('.message-card[data-id="' + id + '"]');
  const sizes = [];
  const lines = ['I found the blue boat.', 'It was beside the old dock.', 'The oars are still there.',
    'I left a note on the seat.', 'The path is clear now.', 'Walk down past the orchard.',
    'Turn left at the gate.', 'I’ll meet you by the water.'];
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    const capture = async state => {
      if (!process.env.CLEW_CAPTURE_DIR) return;
      const engine = page.context().browser().browserType().name();
      await page.screenshot({ path: join(process.env.CLEW_CAPTURE_DIR, [engine, width, state].join('-') + '.png') });
    };
    await box.scrollIntoViewIfNeeded();
    await frame();
    const panel = page.locator('.reply-box');
    assert.equal(await panel.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal((await panel.boundingBox()).height, 48);
    await capture('rest');
    await box.tap();
    await frame();
    assert.equal(await page.locator('#reply').getAttribute('data-reply-target'), id);
    const rect = await page.locator('.reply-box').boundingBox();
    assert.equal(rect.height, width === 390 ? 120 : 108);
    const field = await box.boundingBox();
    assert.equal(field.height, 48);
    assert.equal(field.x - rect.x, 15);
    assert.equal(field.y - rect.y, 12);
    const style = await box.evaluate(el => {
      const css = getComputedStyle(el);
      return { column: Boolean(css.getPropertyValue('--start')), font: css.fontFamily, size: css.fontSize,
        line: css.lineHeight, spacing: parseFloat(css.wordSpacing), ink: css.color,
        ground: getComputedStyle(el.parentElement).backgroundColor };
    });
    assert.equal(style.size, '16px');
    assert.equal(style.line, '24px');
    assert(Math.abs(style.spacing - 0.96) < 0.01);
    if (style.column) {
      const column = await page.locator('#clew').boundingBox();
      assert.equal(rect.x - column.x, width === 390 ? 14 : 78);
      assert.equal(column.width - rect.width, width === 390 ? 28 : 114);
      assert.match(style.font, /Instrument Sans/);
      assert.equal(style.ink, 'rgb(243, 244, 241)');
      assert.equal(style.ground, 'rgb(11, 14, 15)');
    }
    assert.equal(await page.locator('.reply-to').evaluate(el => getComputedStyle(el).fontSize), '13.5px');
    const ring = await panel.evaluate(el => getComputedStyle(el).boxShadow);
    assert(ring.includes(style.ink) && ring.includes('1.5px'), ring);
    await box.fill(lines[0]);
    await frame();
    const sendStyle = await page.locator('[data-send]').evaluate(el => {
      const css = getComputedStyle(el);
      return [css.backgroundColor, css.color, css.borderRadius];
    });
    assert.deepEqual(sendStyle, [style.ink, style.ground, '5px']);
    assert.equal((await box.boundingBox()).height, 48);
    await capture('one');
    await box.fill(lines.join('\n'));
    await panel.evaluate(el => el.scrollIntoView({ block: 'nearest' }));
    await frame();
    assert.equal((await box.boundingBox()).height, 8 * 24);
    assert.deepEqual(await box.evaluate(el => [el.scrollTop, el.scrollHeight - el.clientHeight]), [0, 0]);
    await capture('eight');
    await box.fill('words '.repeat(90));
    assert(await box.evaluate(el => el.clientHeight > 48 && el.scrollHeight === el.clientHeight));
    await box.fill('');
    await frame();
    assert.equal((await box.boundingBox()).height, 48);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert(await onScreen());
    sizes.push([width, rect.x, rect.width, rect.height]);
    await page.locator('[data-close]').tap();
    await page.locator('#reply:not([data-writing])').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#reply').getAttribute('data-reply-target'), null);
    assert.equal((await page.locator('.reply-box').boundingBox()).height, 48);
  }
  await box.tap();
  // Reduce the remaining height below even the unstyled basis fixture's
  // long paragraph, before the shared column's fonts and insets land.
  await page.setViewportSize({ width: 390, height: 240 });
  await frame();
  assert(await onScreen(), 'keyboard leaves the field visible');
  await target.evaluate(el => el.scrollIntoView({ block: 'end' }));
  await frame();
  const visible = await target.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { height: rect.height, bottom: rect.bottom, viewport: innerHeight, clipped: el.scrollHeight - el.clientHeight,
      focused: document.activeElement === document.querySelector('#inline-writing-body') };
  });
  assert(visible.height > visible.viewport && visible.bottom <= visible.viewport + 1 &&
    visible.bottom > 0 && visible.clipped <= 1 && visible.focused, JSON.stringify(visible));
  await box.tap();
  await box.fill(lines.concat(lines).join('\n'));
  await box.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await box.press('Enter');
  await box.press('a');
  await frame();
  const lastLine = await box.evaluate(el => [el.getBoundingClientRect().bottom, innerHeight, el.scrollTop]);
  assert(lastLine[0] >= 24 && lastLine[0] <= lastLine[1] + 1 && lastLine[2] === 0, JSON.stringify(lastLine));
  await box.fill('');
  await box.tap();
  await frame();
  await box.evaluate(el => { window.originalField = el; });
  const letters = 'abcdefghijklmnopqrstuvwxyz1234';
  await box.pressSequentially(letters.slice(0, 7));
  await frame();
  await box.evaluate(el => {
    const y = el.getBoundingClientRect().top;
    window.shift = 0;
    const sample = () => {
      window.shift = Math.max(window.shift, Math.abs(el.getBoundingClientRect().top - y));
      window.track = requestAnimationFrame(sample);
    };
    sample();
  });
  const arrival = await post();
  await box.pressSequentially(letters.slice(7));
  await page.locator('.message-card[data-id="' + arrival.id + '"]').waitFor({ state: 'attached' });
  await frame();
  const shift = await page.evaluate(() => { cancelAnimationFrame(window.track); return window.shift; });
  assert.equal(shift, 0, 'live arrival moved the field');
  assert(await box.evaluate(el => el === window.originalField && el === document.activeElement && el.selectionStart === 30));
  assert.equal(await box.inputValue(), letters);
  await page.locator('[data-close]').tap();
  await box.tap();
  // Commit one save but keep its receipt in flight until this tab has
  // returned. The server knows only the prefix, the local writer owns '!'.
  const committed = Promise.withResolvers(), release = Promise.withResolvers(), delivered = Promise.withResolvers();
  const prefix = letters + '\n'.repeat(7) + 'Boat';
  const delaySave = async route => {
    const { kind, args } = route.request().postDataJSON();
    if (kind !== 'draft.save' || args.body !== prefix) return route.continue();
    const response = await route.fetch();
    committed.resolve((await response.json()).status);
    await release.promise;
    delivered.resolve(route.fulfill({ response }));
  };
  await page.route(origin + '/api/command', delaySave);
  // Capture the page's decision inside input, while the local write is
  // pending. A browser can suppress native dialogs in automation.
  await box.evaluate(el => {
    el.addEventListener('input', () => {
      window.leavePrevented = !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    }, { once: true });
  });
  await box.fill(prefix);
  assert.equal(await page.evaluate(() => window.leavePrevented), true, 'warn while the local save is unfinished');
  const limit = setTimeout(() => committed.reject(Error('Missing delayed save')), 8000);
  assert.equal(await committed.promise.finally(() => clearTimeout(limit)), 'committed');
  assert(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    'the local save is durable even while its network receipt is pending');
  // Switch in the same task as a final edit. An ordinary Playwright click
  // waits for stable layout and can hide a pending journal transaction.
  await box.evaluate(el => {
    el.value += '!';
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '!' }));
    document.querySelector('#outline a[data-topic-id=trail]').click();
  });
  await page.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  assert.equal(await box.inputValue(), '');
  assert.equal(await page.locator('#reply').getAttribute('data-reply-target'), null);
  await page.goBack();
  await page.locator('#clew[data-topic=orchard] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  const restored = await box.inputValue();
  release.resolve();
  await delivered.promise;
  await page.unroute(origin + '/api/command', delaySave);
  assert.equal(restored, prefix + '!', 'Back lost an edit while waiting for the previous save receipt');
  assert.equal((await box.boundingBox()).height, 8 * 24, 'restored draft grows before focus');
  // The column alone has no timestamps yet. Use the message row's link
  // contract and prove the page handles it without replacing the document.
  await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
  await page.evaluate(message => {
    const link = document.createElement('a');
    link.className = 'message-link';
    link.href = '/clew/?' + new URLSearchParams({ topic: 'orchard', message });
    document.querySelector('#messages').append(link);
    window.beforeTimestamp = document;
    link.click();
  }, arrival.id);
  await page.waitForURL(url => url.searchParams.get('message') === arrival.id);
  await page.locator('#clew[data-topic=orchard] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  assert(await page.evaluate(() => window.beforeTimestamp === document));
  assert.equal(await box.inputValue(), '');
  await page.goBack();
  await page.locator('#clew[data-topic=orchard] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  assert.equal(await box.inputValue(), prefix + '!');
  await box.tap();
  await box.fill(letters);
  await box.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await box.press('Enter');
  assert.equal(await box.inputValue(), letters + '\n');
  await box.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', metaKey: true, isComposing: true, bubbles: true })));
  assert.equal(await box.inputValue(), letters + '\n');
  await checkAttachments(page, box, frame);
  await box.fill(letters + '\n');
  let reject = true;
  await page.route(origin + '/api/command', async route => {
    const { instance_id, operation_id, kind, args } = route.request().postDataJSON();
    if (kind === 'message.send') {
      sent.push(operation_id);
      if (sent.length === 2) {
        const response = await route.fetch();
        assert.equal((await response.json()).status, 'committed');
        return route.abort('failed');
      }
    }
    if (kind === 'submission.prepare' && reject) {
      reject = false;
      assert.equal(args.visible_reply.source_ref.id, id);
      return route.fulfill({ json: { instance_id, operation_id, kind, recorded: true, status: 'rejected',
        error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } } });
    }
    return route.continue();
  });
  await page.locator('[data-send]').tap();
  await page.getByText('Synthetic refusal').waitFor();
  assert.equal(await box.inputValue(), letters + '\n');
  assert.deepEqual(sent, []);
  for (const suffix of ['first', 'second']) {
    const body = letters + ' ' + suffix;
    await box.fill(body);
    if (suffix === 'first') await box.press('Meta+Enter');
    else {
      await page.locator('[data-send]').tap();
      await page.locator('[data-check]').waitFor();
      assert.equal(await box.inputValue(), body);
      assert(await page.locator('[data-send]').isDisabled());
      await page.locator('[data-check]').tap();
    }
    await page.locator('.message-card').filter({ hasText: body }).first().waitFor({ state: 'attached' });
    await page.getByText('Sent.', { exact: true }).waitFor();
    assert.equal(await box.inputValue(), '');
  }
  assert.equal(sent.length, 2);
  assert.equal(new Set(sent).size, 2);
  assert.deepEqual(errors, []);
  return { sizes, typed: letters.length, shift, recovered: true, longTarget: true, uploads: true,
    growAndRestore: true, lastLine, delayedSave: true, pastedImage: true, rejected: true, droppedReceipt: true, sent: sent.length };
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'reply-'));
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
    const result = await exercise(page, origin, async () => {
      host.stdin.write('orchard\n');
      return JSON.parse((await lines.next()).value);
    });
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
