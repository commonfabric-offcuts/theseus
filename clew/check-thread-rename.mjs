// Native title and menu gestures against a disposable Core board.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const longTitle = 'Winter orchard plan for watering the seedlings and pruning the trees beside the footbridge';
assert.equal(longTitle.length, 90);
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');

const editor = page => page.getByRole('textbox', { name: 'Thread title' });
const title = page => page.locator('#thread-title');
const notice = page => page.locator('#thread-rename-notice');
const gesture = (phone, node, options) => phone ? node.tap(options) : node.click(options);
const root = page => page.locator('#messages').getAttribute('data-thread-id');
async function open(page, href) {
  await page.goto(href);
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
}
async function fromMenu(page, phone) {
  await gesture(phone, page.locator('#thread-more'));
  await gesture(phone, page.getByRole('menuitem', { name: 'Rename', exact: true }));
  await editor(page).waitFor();
}
async function shown(page, words) {
  await title(page).and(page.getByText(words, { exact: true })).waitFor({ state: 'attached', timeout: 6500 });
}

// A title resize can restore a reading line from before the user opened
// thread details. Check the message itself, and the opener after the held
// header has had time to appear. Each case gets a fresh visit.
async function checkPlace(browser, origin, width, start, exit, scroll) {
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ hasTouch: phone, viewport: { width, height: phone ? 844 : 650 } });
  page.setDefaultTimeout(6500);
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === origin + '/api/command' && request.postDataJSON().kind === 'stack.name') writes.push(request);
  });
  try {
    await open(page, origin + '/clew/?topic=orchard');
    if (scroll) {
      const history = page.locator('#messages button.stack-run[aria-expanded=false]:visible');
      if (await history.count()) await gesture(phone, history);
      await page.locator('#messages .message-card:visible').nth(9).waitFor();
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    }
    const info = page.locator('#thread-info');
    if (start !== 'closed') {
      await gesture(phone, title(page));
      await info.waitFor();
    } else assert(await info.isHidden());
    const opener = start === 'card' ? '#thread-info [data-thread-choice=rename]' : '#thread-more';
    const expectedFocus = scroll && start !== 'card' ? '#held-more' : opener;
    const firstVisible = () => page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      for (const row of document.querySelectorAll('#messages .message-card[data-id]')) {
        const { top, bottom, height } = row.querySelector('.message-words').getBoundingClientRect();
        if (height && bottom > 0 && top < innerHeight) return { id: row.dataset.id, top, y: scrollY };
      }
    });
    let before = await firstVisible();
    assert(before, 'A message is visible before Rename');
    const picture = phase => CLEW_PICTURES && !scroll && start === 'menu' && exit === 'Escape'
      ? page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-place-' + phase + '.png') }) : null;
    await picture('before');
    if (start === 'card') await gesture(phone, page.locator(opener));
    else await fromMenu(page, phone);
    const field = editor(page);
    const initial = await field.inputValue();
    const name = initial === 'North gate' ? 'South gate' : 'North gate';
    await field.fill(name);
    if (scroll) {
      await page.evaluate(() => scrollBy({ top: 400, behavior: 'instant' }));
      before = await firstVisible();
      assert(before?.y >= 399, 'Scroll far enough to read a different part of the thread');
    }
    // Start both clocks at removal, even if the Save receipt is delayed.
    await field.evaluate((input, { id, opener }) => {
      const form = input.form;
      const sample = () => {
        const words = document.querySelector('#messages [data-id="' + CSS.escape(id) + '"] .message-words');
        return { top: words?.getBoundingClientRect().top, focused: document.activeElement.matches(opener) };
      };
      window.renameClosed = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          if (form.isConnected) return;
          observer.disconnect();
          resolve(Promise.all([
            new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(sample())))),
            new Promise(done => setTimeout(() => done(sample()), 300)),
          ]));
        });
        observer.observe(form.parentElement, { childList: true });
      });
    }, { id: before.id, opener: expectedFocus });
    // Locator.press can scroll the editor back into view.
    if (scroll || exit === 'Escape') await page.keyboard.press(exit === 'Save' ? 'Enter' : 'Escape');
    else await gesture(phone, page.getByRole('button', { name: exit, exact: true }));
    await field.waitFor({ state: 'detached' });
    const [frames, settled] = await page.evaluate(() => window.renameClosed);
    await picture('after');
    const delta = frames.top - before.top;
    console.log(JSON.stringify({ engine, width, start, exit, scroll, delta, frames, settled, writes: writes.length }));
    assert.deepEqual(errors, []);
    assert.equal(writes.length, exit === 'Save' ? 1 : 0);
    assert.equal(await title(page).textContent(), exit === 'Save' ? name : initial);
    assert.equal(await info.isVisible(), start !== 'closed');
    assert(Math.abs(delta) <= 1, 'First visible message moved by ' + delta + ' px');
    assert(Math.abs(settled.top - before.top) <= 1, 'Reading position changed after settling');
    assert(frames.focused && settled.focused, 'Rename lost focus on ' + expectedFocus);
  } finally { await page.close(); }
}

async function refuseViews(page, origin) {
  const url = origin + '/api/view';
  let refusals = 0;
  let gate;
  const busy = async route => {
    if (gate) {
      await gate;
      try { await route.continue(); }
      catch (error) {
        // Command invalidation can cancel an unrelated queued read.
        if (!error.message.includes('Route is already handled!')) throw error;
      }
      return;
    }
    refusals++;
    return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', retryable: true } } });
  };
  await page.route(url, busy);
  return { count: () => refusals, hold: pending => { gate = pending; }, resume: () => page.unroute(url, busy) };
}

async function scenario(browser, origin, width) {
  const phone = width === 390, preview = width === 1280;
  const settings = { hasTouch: phone, viewport: { width, height: phone ? 844 : 900 } };
  const page = await browser.newPage(settings);
  page.setDefaultTimeout(6500);
  let second;
  try {
    const engine = browser.browserType().name(), suffix = engine + ' ' + width;
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url() !== origin + '/api/command') return;
      const body = request.postDataJSON();
      if (body.kind === 'stack.name') writes.push(body);
    });
    await open(page, origin + '/clew/?topic=orchard');
    const id = await root(page), initial = await title(page).textContent();
    assert(id && initial);
    const field = editor(page);
    const picture = async kind => {
      if (CLEW_PICTURES && (phone || preview)) {
        await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + kind + '.png') });
      }
    };
    const direct = { position: { x: 12, y: phone ? 25 : 12 } };
    await title(page).dblclick(direct);
    if (phone) {
      assert.equal(await field.count(), 0);
      await fromMenu(page, phone);
    } else {
      await field.waitFor();
    }
    assert(await field.evaluate(node => document.activeElement === node));
    assert.equal(await field.inputValue(), initial);
    await field.fill('A new name for the orchard');
    await page.keyboard.press('Escape');
    assert.equal(await field.count(), 0);
    await shown(page, initial);

    await fromMenu(page, phone);
    await field.fill('   ');
    await page.keyboard.press('Enter');
    assert.match(await notice(page).textContent(), /Enter a title/);
    assert.equal(writes.length, 0);
    let saved = longTitle;
    await field.fill(saved);
    if (phone) await page.getByRole('button', { name: 'Save', exact: true }).tap();
    else await page.keyboard.press('Enter');
    await field.waitFor({ state: 'detached' });
    await shown(page, saved);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].target.message_id, id);

    await fromMenu(page, phone);
    assert.equal(await field.inputValue(), longTitle);
    const layout = await field.evaluate(input => {
      const rect = input.getBoundingClientRect(), style = getComputedStyle(input);
      const button = input.form.querySelector('button').getBoundingClientRect();
      const title = document.getElementById('thread-title');
      return { height: rect.height, line: parseFloat(style.lineHeight), width: rect.width,
        font: style.fontSize, titleFont: getComputedStyle(title).fontSize, buttonBelow: button.top > rect.bottom,
        covered: document.elementFromPoint(rect.left + 8, rect.top + 12) !== input,
        clipped: input.scrollHeight > input.clientHeight + 1 };
    });
    assert(layout.height >= layout.line && layout.height <= 4 * layout.line && layout.buttonBelow &&
      !layout.covered && !layout.clipped, JSON.stringify(layout));
    assert.equal(layout.font, layout.titleFont);
    if (phone) assert(layout.height >= 2 * layout.line && layout.width >= 340);
    await picture('rename');
    const typed = longTitle.replace('Winter', 'Spring');
    await field.fill(typed);
    second = await browser.newPage(settings);
    await open(second, origin + '/clew/?topic=orchard&message=' + id);
    await fromMenu(second, phone);
    saved = 'Changed in another tab ' + suffix;
    await editor(second).fill(saved);
    if (!phone) {
      await page.getByRole('button', { name: 'Save', exact: true }).focus();
      await page.keyboard.down('Space');
    }
    await second.keyboard.press('Enter');
    await shown(second, saved);
    await shown(page, saved);
    assert.equal(await notice(page).textContent(), 'Someone else renamed this to “' + saved + '”. Your title is still here.');
    assert.equal(await field.inputValue(), typed);
    await picture('conflict');
    if (!phone) {
      await page.keyboard.up('Space');
      assert.equal(writes.length, 1, 'A press begun on Save cannot confirm a different title revision');
      await field.focus();
    }
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(writes.length, 1, 'Holding Return must not confirm Save mine');
    const overwrite = page.getByRole('button', { name: 'Save mine', exact: true });
    if (phone) await overwrite.tap();
    else await overwrite.press('Space');
    await field.waitFor({ state: 'detached' });
    await shown(page, typed);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].expected.name_revision, writes[0].expected.name_revision + 2);

    // Also let Core see a stale revision before this tab hears the new name.
    await fromMenu(page, phone);
    const stale = 'Words kept after refusal ' + suffix;
    await field.fill(stale);
    await second.close();
    second = await browser.newPage(settings);
    await open(second, origin + '/clew/?topic=orchard&message=' + id);
    await shown(second, typed);
    const reads = await refuseViews(page, origin);
    let allow;
    try {
      await fromMenu(second, phone);
      saved = 'Newer title at Core ' + suffix;
      await editor(second).fill(saved);
      await second.keyboard.press('Enter');
      await shown(second, saved);
      const refused = page.waitForResponse(response => {
        if (response.url() !== origin + '/api/command') return false;
        const request = response.request().postDataJSON();
        return request.kind === 'stack.name' && request.args.name === stale;
      });
      await page.keyboard.press('Enter');
      const receipt = await (await refused).json();
      assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
      assert.equal(await field.inputValue(), stale);
      const check = page.getByRole('button', { name: 'Check again', exact: true });
      await notice(page).and(page.getByText("Couldn't check the current title. Your title is still here.", { exact: true }))
        .waitFor({ timeout: 12000 });
      assert(reads.count() > 0);
      assert(await check.isEnabled());
      assert.equal(writes.length, 3);
      await picture('check-again');
      // Keep the read pending until we see the action enter its checking state.
      reads.hold(new Promise(resolve => { allow = resolve; }));
      const checking = page.waitForRequest(origin + '/api/view');
      await gesture(phone, check);
      await checking;
      assert.equal(await notice(page).textContent(), 'Checking the current title…');
      assert.equal(writes.length, 3);
    } finally {
      allow?.();
      await reads.resume();
    }
    await shown(page, saved);
    assert(await page.getByRole('button', { name: 'Save mine', exact: true }).isEnabled());
    assert.equal(await field.inputValue(), stale);
    await gesture(phone, page.getByRole('button', { name: 'Cancel', exact: true }));
    await shown(page, saved);

    if (!phone) {
      // Start a fresh visit after the refusal test, and make the window
      // short enough to hold its title.
      await page.setViewportSize({ width, height: 650 });
      await open(page, origin + '/clew/?topic=orchard&message=' + id);
      await shown(page, saved);
      const history = page.locator('#messages button.stack-run[aria-expanded=false]:visible');
      if (await history.count()) await history.click();
      await page.locator('#messages .message-card:visible').nth(9).waitFor();
      const held = page.locator('#held-more');
      for (const exit of ['Cancel', 'Escape', 'Save']) {
        await page.evaluate(() => window.scrollTo({ top: 420, behavior: 'instant' }));
        await held.waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const before = await page.evaluate(() => {
          const inset = document.querySelector('#held .held-line').getBoundingClientRect().bottom;
          for (const row of document.querySelectorAll('#messages .message-card[data-id]:not([hidden])')) {
            const { top, bottom, height } = row.querySelector('.message-words').getBoundingClientRect();
            if (height && Math.min(bottom, innerHeight) - Math.max(top, inset) >= Math.min(24, height)) {
              return { id: row.dataset.id, top, scroll: scrollY };
            }
          }
        });
        assert(before, 'A message is readable below the held title');
        await held.click();
        const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
        await rename.waitFor({ timeout: 6500 });
        // The short menu puts filing first. Check each keyboard stop
        // before using the same Rename action as the original menu.
        if (await page.getByRole('menuitem', { name: 'More', exact: true }).count()) {
          for (const command of ['mark-done', 'aside', 'close-thread']) {
            assert.equal(await page.evaluate(() => document.activeElement.dataset.command), command);
            await page.keyboard.press('ArrowDown');
          }
        }
        assert(await rename.evaluate(button => button === document.activeElement));
        await page.keyboard.press('Enter');
        await field.waitFor({ timeout: 6500 });
        if (exit === 'Cancel') {
          await field.fill(longTitle);
          await picture('held');
        }
        const words = 'Orchard inventory after the winter pruning';
        const blocked = exit === 'Save' ? await refuseViews(page, origin) : null;
        try {
          if (exit === 'Save') await field.fill(words);
          if (exit === 'Escape') await page.keyboard.press('Escape');
          else await page.getByRole('button', { name: exit, exact: true }).click();
          await field.waitFor({ state: 'detached' });
          await held.waitFor({ timeout: 6500 });
          if (blocked) {
            assert.equal(await title(page).textContent(), words);
            assert.equal(await page.locator('#held .held-title span').textContent(), words);
          }
          const after = await page.locator('#messages [data-id="' + before.id + '"] .message-words')
            .evaluate(node => ({ top: node.getBoundingClientRect().top, scroll: scrollY }));
          assert(Math.abs(after.top - before.top) <= 1, 'Reading position after ' + exit + ' ' + JSON.stringify({ before, after }));
        } finally {
          await blocked?.resume();
        }
      }
    }

    const threads = page.locator('#phone-nav button[aria-controls=all-threads]');
    if (phone) await gesture(phone, threads);
    const rail = phone ? '#all-threads' : '#threads';
    const other = page.locator(rail + ' a[data-thread-id]:not([data-thread-id="' + id + '"])').filter({ visible: true }).first();
    const nextId = await other.getAttribute('data-thread-id');
    assert(nextId);
    await gesture(phone, other, { position: { x: 10, y: 10 } });
    await page.locator('#messages[data-thread-id="' + nextId + '"]').waitFor({ state: 'attached' });
    assert.equal(await field.count(), 0);
    assert.deepEqual(errors, []);
    console.log(suffix + ' title, menu, wrapping, empty, cancel, save, conflict key presses, refused read recovery, list click' +
      (phone ? '' : ', held-title return and confirmed name before refresh'));
  } finally {
    await second?.close();
    await page.close();
  }
}

const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const failures = [];
try {
  const { value } = await lines.next();
  const { origin } = JSON.parse(value);
  // Keep enough real replies below the editor for the scrolling checks.
  for (let count = 0; count < 14; count++) {
    host.stdin.write('orchard\n');
    const { value } = await lines.next();
    assert.equal(JSON.parse(value).topic, 'orchard');
  }
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1280]) {
        for (const start of ['closed', 'card', 'menu']) {
          for (const scroll of [false, true]) {
            for (const exit of scroll ? ['Escape', 'Save'] : ['Cancel', 'Escape', 'Save']) {
              try { await checkPlace(browser, origin, width, start, exit, scroll); }
              catch (error) {
                console.error(engine.name(), width, start, exit, { scroll }, error);
                failures.push(error);
              }
            }
          }
        }
      }
      for (const width of CLEW_PICTURES ? [1440, 390, 1280] : [1440, 390]) {
        try { await scenario(browser, origin, width); }
        catch (error) {
          console.error(engine.name() + ' ' + width, error);
          failures.push(error);
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end();
  await exited;
}
assert.equal(failures.length, 0, 'Thread rename scenarios failed');
