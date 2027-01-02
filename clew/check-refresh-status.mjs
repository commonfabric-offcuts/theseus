// Functional checks on a disposable loopback board. No timings or speed verdict.
import { watchPage } from './check-page-errors.mjs';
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

async function exercise(engine, browser, width) {
  const dir = await mkdtemp(join(scratch, 'refresh-status-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-refresh-status.py', import.meta.url)),
    fixture, checkout, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(7000);
  const find = css => page.locator(css), gallery = find('#pins-gallery');
  const press = el => phone ? el.tap() : el.click();
  const visits = watchPage(page), sent = [];
  const remote = async action => {
    host.stdin.write(action + '\n');
    return JSON.parse((await lines.next()).value);
  };
  const shot = async (name, el) => {
    if (!process.env.CLEW_PICTURES) return;
    const path = join(process.env.CLEW_PICTURES, [engine.name(), width, name].join('-') + '.png');
    if (el) await el.screenshot({ path });
    else await page.screenshot({ path });
  };
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  try {
    const { origin, instance, mid, now } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    page.on('request', req => {
      if (req.url() !== origin + '/api/command') return;
      const request = req.postDataJSON();
      if (['message.refresh', 'stack.cover_refresh'].includes(request.kind)) sent.push(request);
    });
    await page.clock.install({ time: new Date(now) });
    await visits.goto(origin + '/clew/?topic=orchard&message=' + mid);
    const card = find('.message-card[data-id="' + mid + '"]');
    const bubble = card.locator('.message-bubble'), cover = find('#thread-cover');
    const rail = find('#pins-rail'), pins = find('#pins-list > div');
    const reader = find('dialog.room[open]');
    const controls = find('[role=menu]');
    const actions = async () => {
      await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
      await page.keyboard.press('Shift+F10');
      await controls.locator('[data-command=reader]').waitFor();
    };
    const line = el => el.locator('.refresh-line');
    async function expect(el, phase, label) {
      if (!phase) return line(el).waitFor({ state: 'detached' });
      await el.locator('.refresh-line[data-phase="' + phase + '"]').waitFor({ state: 'attached' });
      assert.equal(await line(el).count(), 1);
      assert.equal(await line(el).locator('[role=status]').textContent(), label);
      if (phase === 'quiet') await line(el).locator('button').waitFor({ state: 'attached' });
      assert.equal(await line(el).locator('button').count(), Number(phase === 'quiet'));
      assert(await line(el).evaluate(node => node.scrollWidth <= node.clientWidth + 1 &&
        [...node.children].every(child => child.scrollHeight <= child.clientHeight + 1)));
    }
    async function surfaces(phase, label, name) {
      for (const el of [bubble, cover, pins.nth(0), pins.nth(1)]) await expect(el, phase, label);
      await frames();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (!name) return;
      await shot(name + '-message', bubble);
      await shot(name + '-cover', cover);
      if (!phone) await shot(name + '-rail', rail);
      else if (process.env.CLEW_PICTURES) {
        // The phone uses Pinned. Show the real hidden rows separately, only
        // for a narrow component picture. No gestures use this presentation.
        assert.equal(await rail.isVisible(), false);
        const panel = find('#thread-panel');
        const original = await panel.getAttribute('style');
        await panel.evaluate(el => Object.assign(el.style, { display: 'block', position: 'fixed',
          inset: '0', width: '100%', zIndex: 100, background: 'var(--ground)' }));
        try { await shot(name + '-rail-isolated', rail); }
        finally {
          await panel.evaluate((el, value) => value == null ? el.removeAttribute('style') :
            el.setAttribute('style', value), original);
        }
      }
    }
    await find('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await bubble.waitFor();
    await pins.nth(1).waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    await bubble.evaluate(el => {
      window.originalWords = el.querySelector('.message-words').firstChild;
      window.originalCover = document.querySelector('.cover-stands').firstChild;
      window.initialDocument = document;
    });
    await remote('ask');
    await surfaces('asked', 'Asked worker', '1-asked');
    assert.equal(await line(bubble).locator('time').textContent(), 'just now');
    await actions();
    await press(controls.locator('[data-command=reader]'));
    await reader.locator('textarea').waitFor();
    await expect(reader, 'asked', 'Asked worker');
    await page.clock.fastForward(120000);
    await remote('start');
    await expect(reader, 'updating', 'worker is updating this');
    await shot('2-reader');
    await press(reader.locator('.room-back'));
    await reader.waitFor({ state: 'detached' });
    await surfaces('updating', 'worker is updating this', '2-updating');
    assert.equal(await line(bubble).locator('time').textContent(), '2 min');
    async function outline(focused) {
      await frames();
      assert.deepEqual(await bubble.evaluate(el => {
        const message = el.closest('.message-card');
        return [message.matches('.lit'), message.matches(':focus-visible'),
          getComputedStyle(el).outlineWidth, getComputedStyle(el.querySelector('.message-words')).outlineStyle];
      }), [true, focused, focused ? '2px' : '1px', 'none']);
    }
    await press(bubble.locator('.message-words'));
    await outline(false);
    await shot('2-lit');
    await page.keyboard.press('Tab');
    await card.focus();
    // Exercise keyboard navigation. WebKit can keep pointer modality on focus().
    await page.keyboard.press('Home');
    assert(await card.evaluate(el => document.activeElement === el));
    await outline(true);
    await shot('2-focus');
    const ring = line(bubble).locator('.message-face');
    assert.equal(await ring.evaluate(el => getComputedStyle(el).animationName), 'refresh-breathe');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await frames();
    assert.deepEqual(await ring.evaluate(el => [getComputedStyle(el).animationName,
      getComputedStyle(el).outlineStyle]), ['none', 'solid']);
    await remote('end');
    await surfaces('asked', 'Asked worker');
    await press(find('#open-pins'));
    const pieces = gallery.locator('.pins-card');
    await pieces.nth(1).waitFor();
    for (const piece of await pieces.all()) await expect(piece, 'asked', 'Asked worker');
    await remote('advance 24');
    await page.clock.fastForward(22 * 60_000);
    for (const piece of await pieces.all()) await expect(piece, 'quiet', 'No answer from worker yet');
    assert.equal(await gallery.locator('.topic-pin-update:visible').count(), 0);
    await shot('3-pinned');
    await visits.goBack();
    await gallery.waitFor({ state: 'hidden' });
    await surfaces('quiet', 'No answer from worker yet', '3-quiet');
    assert.equal(await line(bubble).locator('time').textContent(), '24 min');
    assert(await page.evaluate(() => window.originalWords.isConnected && window.originalCover.isConnected));
    for (const [el, key] of [[bubble, 'message.refresh'], [cover, 'stack.cover_refresh']]) {
      const button = line(el).getByRole('button', { name: 'Ask again' });
      if (phone) assert((await button.boundingBox()).height >= 44);
      await press(button);
      await expect(el, 'asked', 'Asked worker');
      assert.equal(sent.at(-1).kind, key);
      assert.equal(sent.at(-1).target.message_id, mid);
    }
    assert.equal(sent.length, 2);
    const checked = await remote('check');
    assert(checked.every(pin => pin.unread === 0 && pin.refresh.completion === 'unchanged'));
    await surfaces('up_to_date', 'worker checked, nothing to change', '4-checked');
    await actions();
    assert.equal(await controls.locator('[data-command=update]').innerText(), 'Ask again');
    await page.keyboard.press('Escape');
    await page.clock.fastForward(24 * 3600_000);
    await surfaces(null);
    await remote('advance 1440');
    await remote('ask');
    await surfaces('asked', 'Asked worker');
    // Retry the same pieces a second time, through the other surfaces.
    await remote('advance 21');
    await page.clock.fastForward(21 * 60_000);
    await surfaces('quiet', 'No answer from worker yet');
    const retry = line(bubble).locator('button');
    await retry.evaluate(button => { button.focus(); window.quietButton = button; window.quietCover = document.querySelector('.cover-stands'); });
    await remote('note');
    // Older Playwright versions compile waitForFunction predicates with eval,
    // which the served page's content security policy disallows.
    for (const end = Date.now() + 7000; await page.evaluate(() => window.quietCover.isConnected);) {
      assert(Date.now() < end, 'quiet cover still connected');
      await new Promise(done => setTimeout(done, 50));
    }
    await frames();
    assert(await retry.evaluate(button => button === window.quietButton && document.activeElement === button));
    await actions();
    await press(controls.locator('[data-command=reader]'));
    await expect(reader, 'quiet', 'No answer from worker yet');
    await press(line(reader).getByRole('button', { name: 'Ask again' }));
    await expect(reader, 'asked', 'Asked worker');
    await press(reader.locator('.room-back'));
    await reader.waitFor({ state: 'detached' });
    if (phone) {
      await press(find('#open-pins'));
      await pieces.nth(1).waitFor();
      await expect(pieces.nth(0), 'asked', 'Asked worker');
      await expect(pieces.nth(1), 'quiet', 'No answer from worker yet');
      await press(line(pieces.nth(1)).getByRole('button', { name: 'Ask again' }));
      await expect(pieces.nth(1), 'asked', 'Asked worker');
      await visits.goBack();
      await gallery.waitFor({ state: 'hidden' });
    } else {
      await press(line(pins.nth(1)).getByRole('button', { name: 'Ask again' }));
    }
    await surfaces('asked', 'Asked worker');
    assert.deepEqual(sent.map(r => r.kind), ['message.refresh', 'stack.cover_refresh', 'message.refresh', 'stack.cover_refresh']);
    assert.equal(new Set(sent.map(r => r.operation_id)).size, 4);
    assert.equal(sent[3].expected.cover_revision, sent[1].expected.cover_revision + 1);
    if (phone) {
      await remote('check');
      await surfaces('up_to_date', 'worker checked, nothing to change');
    }
    const edited = await remote('edit'); // exercise both pending and just-checked edits
    assert(edited.some(pin => pin.unread));
    await cover.getByText('The porch light is ready.').waitFor();
    await card.getByText('Pickup moved to Friday.', { exact: false }).waitFor();
    await surfaces(null, '', '5-edited');
    assert.deepEqual(visits.failures(), []);
    assert(await page.evaluate(() => document === window.initialDocument));
    // Interrupt an explicit menu retry before it reaches Core. A reload
    // followed by the inline action must send the exact saved envelope.
    await remote('ask-edited');
    await expect(bubble, 'asked', 'Asked worker');
    await remote('advance 21');
    await page.clock.fastForward(21 * 60_000);
    await expect(bubble, 'quiet', 'No answer from worker yet');
    // The retry stays below the disclosure in both layouts and off the
    // mapped words, even when a reader toggles the fold during a request.
    const fold = bubble.locator('.message-fold');
    if (await card.getAttribute('data-fold-lines') === null) await card.press('x');
    for (const open of [false, true]) {
      if (open) await press(fold);
      await frames();
      assert.equal(await fold.getAttribute('aria-expanded'), String(open));
      assert(await fold.evaluate(el => el.nextElementSibling.matches('.refresh-line') &&
        el.getBoundingClientRect().bottom <= el.nextElementSibling.querySelector('button').getBoundingClientRect().top));
      await shot(open ? '3-long-open' : '3-long-folded', card);
    }
    const journal = 'aim-next-message-refresh:' + JSON.stringify([instance, 'reader', mid]);
    const drop = route => route.request().postDataJSON().kind === 'message.refresh' ? route.abort() : route.continue();
    await page.route(origin + '/api/command', drop);
    await actions();
    const dropped = page.waitForEvent('requestfailed', req => req.url() === origin + '/api/command' && req.postDataJSON().kind === 'message.refresh');
    await press(controls.locator('[data-command=update]'));
    const envelope = (await dropped).postDataJSON();
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), journal), envelope);
    await page.unroute(origin + '/api/command', drop);
    // Let the journal's failure reconciliation finish before navigating.
    await page.waitForLoadState('networkidle');
    await visits.reload();
    await expect(bubble, 'quiet', 'No answer from worker yet');
    await press(line(bubble).getByRole('button', { name: 'Ask again' }));
    await expect(bubble, 'asked', 'Asked worker');
    assert.deepEqual(sent.at(-1), envelope);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), journal), null);
    await remote('advance 21');
    await page.clock.fastForward(21 * 60_000);
    await expect(bubble, 'quiet', 'No answer from worker yet');
    // Let outstanding visit writes settle before the fixture reads the workspace revision.
    await page.waitForLoadState('networkidle');
    await remote('close');
    await line(bubble).locator('button').waitFor({ state: 'detached' });
    await bubble.locator('.refresh-line[data-phase=quiet]').waitFor();
    assert.equal(await line(bubble).locator('button').count(), 0);
    await actions();
    assert.equal(await controls.locator('[data-command=update]').count(), 0);
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), width,
      tap: phone, requests: sent.map(r => r.kind), unchangedUnread: false, editUnread: true,
      revisionAfterNote: sent[3].expected.cover_revision, sameEnvelope: true, archivedRetry: false, cancelledOnNavigation: visits.trace().ignored.length }));
  } catch (error) {
    console.error({ errors: visits.failures(), status: await find('#reader-status').textContent(),
      lines: await find('.refresh-line').allTextContents(), url: page.url() });
    await shot('failure');
    throw error;
  } finally {
    await page.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(dir), []);
    await rmdir(dir);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1280, 390]) await exercise(engine, browser, width);
  } finally { await browser.close(); }
}
