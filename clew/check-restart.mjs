// Only interrupt the synthetic loopback listener. Commands use its real journal and receipts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_CAPTURE_DIR } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const message = 'Reconnecting. What you write is kept.';

async function exercise(browser, origin, engine, width, end) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390, hasTouch: width === 390, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  let mode = 'ok', probes = 0, signedIn = true, dropReceipt = false;
  const errors = [], sent = [], prepared = [];
  const box = page.locator('#reply textarea');
  const note = page.locator('#connection-note');
  const wake = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  const state = () => box.evaluate(el => [document.activeElement === el, el.value, el.selectionStart,
    el.selectionEnd, scrollY, el.getBoundingClientRect().top]);
  page.on('pageerror', error => errors.push(error.message));
  const refused = route => route.fulfill({ status: 401, json: { error: { code: 'PERSON_SESSION_REQUIRED' } } });
  await page.route(origin + '/', route => mode === 'out'
    ? route.fulfill({ contentType: 'text/html', body: '<meta name="theseus-sign-in" content="required">' })
    : route.continue());
  await page.route(origin + '/api/bootstrap', async route => {
    const passive = route.request().headers()['x-aim-session-check'] === 'passive';
    if (passive) probes++;
    if (mode === 'lost') return route.abort('failed');
    if (mode === 'stall') return; // The shared five-second deadline must release this fetch.
    if (mode === 'out') return refused(route);
    if (mode === 'restart') {
      mode = 'ok';
      return refused(route);
    }
    const response = await route.fetch();
    const data = await response.json();
    if (passive) signedIn = mode === 'ok';
    await route.fulfill({ response, json: { ...data, person: true,
      actor: mode === 'other' ? 'visitor' : data.actor } });
  });
  await page.route(origin + '/api/command', async route => {
    const { kind, operation_id } = route.request().postDataJSON();
    if (kind === 'submission.prepare' || kind === 'message.send') {
      if (!signedIn) errors.push('Command before confirmation');
      (kind === 'message.send' ? sent : prepared).push(operation_id);
    }
    if (kind === 'message.send' && dropReceipt) {
      dropReceipt = false;
      const receipt = await route.fetch();
      assert.equal((await receipt.json()).status, 'committed');
      return route.abort('failed');
    }
    return route.continue();
  });
  try {
    await page.goto(origin + '/clew/?topic=' + (width === 390 ? 'trail' : 'orchard'));
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
    await page.evaluate(() => {
      window.hiddenCount = 0;
      new MutationObserver(entries => { window.hiddenCount += entries.length; })
        .observe(document.getElementById('clew'), { attributes: true, attributeFilter: ['hidden'] });
      return document.fonts.ready;
    });
    const body = 'I saw the blue boat just before it reached the';
    await box.fill(body);
    await box.evaluate(el => el.setSelectionRange(12, 12));
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(200);
    // A reply that fits now leaves the page at the top. Deliberately
    // scroll in the restart scenario to verify the reader keeps that spot.
    await page.evaluate(() => { if (!scrollY) window.scrollBy(0, 12); });
    const before = await state();
    assert(before[0] && before[4] > 0, JSON.stringify(before));
    mode = 'stall';
    signedIn = false;
    const start = Date.now();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForTimeout(2000);
    assert(await page.locator('#clew').isVisible(), 'return blanked the reader');
    assert.equal(probes, 1);
    assert.equal(await note.isVisible(), false);
    assert.deepEqual(await state(), before);
    mode = 'lost';
    await note.waitFor();
    const elapsed = Date.now() - start;
    assert(elapsed >= 4900);
    assert.equal(await note.textContent(), message);
    assert.deepEqual(await state(), before);
    if (CLEW_CAPTURE_DIR) await page.screenshot({ path: join(CLEW_CAPTURE_DIR, engine + '-' + width + '.png') });
    if (width === 390) {
      // A phone keyboard shrinks only the visual viewport. Then try a
      // short layout viewport too, where Send still has to be reachable.
      const pan = await page.evaluate(() => {
        const bottom = document.querySelector('.reply-box').getBoundingClientRect().bottom;
        const offset = Math.max(0, Math.ceil(bottom + 8 - 510));
        Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, value: offset });
        Object.defineProperty(visualViewport, 'height', { configurable: true, value: 510 });
        visualViewport.dispatchEvent(new Event('resize'));
        return offset;
      });
      for (const height of [510, 240]) {
        if (height === 240) {
          await page.evaluate(() => {
            delete visualViewport.height;
            delete visualViewport.offsetTop;
            visualViewport.dispatchEvent(new Event('resize'));
          });
          await page.setViewportSize({ width, height });
          await page.locator('.reply-box').evaluate(el => el.scrollIntoView({ block: 'end' }));
        }
        await page.waitForFunction(() => {
          const box = document.querySelector('.reply-box').getBoundingClientRect();
          return box.bottom <= visualViewport.height + visualViewport.offsetTop + 1 && box.top >= 58;
        });
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const geometry = await note.evaluate(node => {
          const rect = node.getBoundingClientRect();
          const to = document.querySelector('.reply-to').getBoundingClientRect();
          return { top: rect.top, gap: to.top - rect.bottom, events: getComputedStyle(node).pointerEvents };
        });
        assert(geometry.top >= (height === 510 ? pan : 0) && Math.abs(geometry.gap - 12) < 1, JSON.stringify(geometry));
        assert.equal(geometry.events, 'none');
        assert.deepEqual((await state()).slice(0, 4), before.slice(0, 4));
        if (CLEW_CAPTURE_DIR) await page.screenshot({
          path: join(CLEW_CAPTURE_DIR, engine + '-keyboard-' + height + '.png'),
          clip: { x: 0, y: height === 510 ? pan : 0, width, height },
        });
      }
      await page.setViewportSize({ width, height: 844 });
    }
    if (probes < 2) await page.waitForRequest(req => req.url() === origin + '/api/bootstrap');
    await page.locator('[data-send]').click();
    await page.locator('[data-check]').waitFor();
    assert.equal(await box.inputValue(), body);
    assert.deepEqual(prepared, []);
    assert.deepEqual(sent, []);
    mode = 'restart';
    await Promise.all([wake(), wake()]);
    await note.waitFor({ state: 'hidden' });
    await page.locator('.message-card').filter({ hasText: body }).first().waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    assert.equal(await box.inputValue(), '');
    assert.equal(sent.length, 1);
    assert.equal(prepared.length, 1);
    assert(signedIn);
    assert.equal(await page.evaluate(() => window.hiddenCount), 0);
    const card = page.locator('.message-card:not([hidden])').last();
    await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
    await card.press('Shift+F10');
    const menu = page.locator('.clew-menu [role=menuitem]').first();
    await menu.waitFor();
    const menuY = await page.evaluate(() => scrollY);
    mode = 'lost';
    await wake();
    await page.waitForTimeout(250);
    assert(await menu.isVisible());
    assert.equal(await page.evaluate(() => scrollY), menuY);
    mode = 'ok';
    const recovered = page.waitForResponse(origin + '/api/bootstrap');
    await recovered;
    assert(await menu.isVisible());
    assert(await menu.evaluate(el => document.activeElement === el));
    await page.keyboard.press('Escape');
    // An interrupted receipt is not permission to repeat publication.
    dropReceipt = true;
    await box.fill('The boat passed the second pier.');
    await page.locator('[data-send]').click();
    await page.waitForFunction(() => document.querySelector('#reply textarea')?.value === '' &&
      document.querySelector('#reply [role=status]')?.textContent === 'Sent.');
    assert.equal(dropReceipt, false);
    assert.equal(new Set(sent).size, 2);
    await box.fill('Another reply still being written');
    signedIn = false;
    mode = 'lost';
    await wake();
    await page.locator('[data-send]').click();
    await page.locator('[data-check]').waitFor();
    mode = end;
    await wake();
    await page.locator('#load-error').waitFor();
    assert.equal(await page.locator('#messages > *, #reply > *, #outline > *, #threads > *').count(), 0);
    assert.equal(sent.length, 2);
    assert.equal(prepared.length, 2);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, version: browser.version(), width, end, elapsed, probes,
      cursor: before[2], scrollY: before[4], shift: 0, menu: true, held: 1, receiptLost: 1, sends: sent.length }));
  } finally {
    await page.close();
  }
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'restart-'));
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
    await exercise(browser, origin, engine.name(), 1440, 'out');
    await exercise(browser, origin, engine.name(), 390, 'other');
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
