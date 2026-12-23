// Run from the checkout under test. Pass OUT chromium|webkit [--before] [case pattern].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, pattern = '.'] = process.argv.slice(2).filter(arg => arg !== '--before');
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-cover.mjs', 'ask-choice-controls.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), before, build, cases: [] };

// Measure the actual focus outline against every clipping ancestor and the viewport.
function measure(button) {
  const style = getComputedStyle(button), bounds = button.getBoundingClientRect();
  const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
  const clipped = [];
  for (let ancestor = button.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const box = ancestor.getBoundingClientRect(), css = getComputedStyle(ancestor);
    const left = box.left + ancestor.clientLeft, top = box.top + ancestor.clientTop;
    if ((css.overflowX !== 'visible' && (bounds.left - ring < left - 1 || bounds.right + ring > left + ancestor.clientWidth + 1)) ||
        (css.overflowY !== 'visible' && (bounds.top - ring < top - 1 || bounds.bottom + ring > top + ancestor.clientHeight + 1)))
      clipped.push(ancestor.className || ancestor.tagName);
  }
  if (bounds.left < ring || bounds.right + ring > innerWidth || bounds.top < ring || bounds.bottom + ring > innerHeight)
    clipped.push('viewport');
  return { label: button.textContent, focused: document.activeElement === button, ring, clipped,
    hit: button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)),
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
}

async function scene(width, look) {
  const key = width + '-' + look, phone = width === 390;
  if (!new RegExp(pattern).test(key)) return;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(12000);
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--ask-review-1217']);
  const { control, exit, errors } = fixtureControl(fixture);
  const sample = { key, errors: [], actions: [], geometry: [] };
  report.cases.push(sample);
  page.on('pageerror', error => sample.errors.push(error.message));
  const press = button => phone ? button.tap() : button.click();
  const snap = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const center = node => node.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  try {
    const { origin } = await control({ method: 'ready' });
    const { ask } = await control({ method: 'ask-review-1217' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    sample.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const row = page.locator('#messages .cover-reader-wait[data-question-source="' + ask + '"]');
    const cover = page.locator('#messages .dossier-cover').filter({ hasText: 'Can the crew start on Monday?' });
    const card = page.locator('#messages .message-card[data-id="' + ask + '"] .message-ask-choices');
    const close = row.getByRole('button', { name: 'Close as stale', exact: true });
    const check = row.locator('.ask-review-trigger');
    const first = row.locator('button[data-option]').first();
    const reopen = cover.locator('.ask-choice-reopen');
    const pull = row.locator('.ask-review-pull');
    await row.waitFor();
    const summary = page.locator('.wh-wait[data-ask="' + ask + '"]');
    await summary.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await center(row);
    assert.equal(await card.getByRole('button', { name: 'Close as stale' }).textContent(), '×');
    assert.equal(await card.locator('.ask-review-trigger').textContent(), 'Still needed?');
    await snap('open');
    if (before) {
      assert.equal(await close.count(), 0);
      assert.equal(await check.count(), 0);
      return;
    }
    const chips = row.locator('button.ask-choice-chip');
    assert.deepEqual(await chips.allTextContents(), ['Yes, Monday', 'Wait a week', 'Reply…', 'Snooze', 'Close as stale', 'Still needed?']);
    assert.equal(await row.locator('.ask-choice-close').count(), 1);
    assert.equal(await close.textContent(), 'Close as stale');
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await first.focus();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowRight');
      const button = chips.nth((i + 1) % 6);
      const box = await button.evaluate(measure);
      sample.geometry.push(box);
      assert.ok(box.focused && box.hit && box.ring > 0 && !box.clipped.length, JSON.stringify(box));
      if (phone) assert.ok(box.width >= 44 && box.height >= 44);
      if (box.label === 'Close as stale') await snap('focus');
    }
    // Arrow navigation may scroll the feed. Compare bounds from the same frame.
    sample.bounds = await chips.evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().toJSON()));
    for (const [i, a] of sample.bounds.entries()) for (const b of sample.bounds.slice(i + 1))
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, JSON.stringify([a, b]));
    await page.keyboard.press('ArrowLeft');
    assert.ok(await check.evaluate(el => el === document.activeElement));

    let interrupt = true;
    await page.route('**/api/command', route => {
      const request = route.request().postDataJSON();
      if (['message.close_stale', 'message.reopen_stale', 'for_you.check', 'for_you.uncheck'].includes(request.kind))
        sample.actions.push(request);
      if (request.kind !== 'message.close_stale' || !interrupt) return route.continue();
      return route.fulfill({ status: 502, body: 'No receipt' });
    });
    await press(close);
    await row.getByText('Close unconfirmed.', { exact: false }).waitFor();
    interrupt = false;
    const attempts = sample.actions.length;
    assert.ok(attempts >= 1 && await first.isDisabled());
    await center(row);
    await snap('retry');
    // The same question in the landing summary has no stale button. It must
    // never take the notice when the cover scrolls out of view.
    await center(summary);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.doesNotMatch(await summary.innerText(), /Close unconfirmed/);
    await center(row);
    for (let cycle = 0; cycle < 2; cycle++) {
      if (cycle === 0) await press(close);
      else await close.press('Enter');
      await reopen.waitFor();
      const status = cover.locator('.ask-choice-status').filter({ has: page.locator('.ask-choice-reopen') });
      assert.match(await status.innerText(), /^Closed as stale · .+ · Reopen$/s);
      assert.equal(await status.locator('time').count(), 1);
      assert.equal(await row.count(), 0);
      if (cycle === 0) { await center(reopen); await snap('closed'); }
      if (cycle === 0 && phone) await press(reopen);
      else await reopen.press('Enter');
      await first.waitFor();
      if (cycle === 1) await page.waitForFunction(el => el === document.activeElement, await first.elementHandle());
    }
    const completed = sample.actions.slice(attempts);
    for (const attempt of sample.actions.slice(0, attempts)) assert.deepEqual(attempt, completed[0]);
    assert.notEqual(completed[0].operation_id, completed[2].operation_id);
    for (let cycle = 0; cycle < 2; cycle++) {
      await press(check);
      await pull.waitFor();
      assert.equal(await check.count(), 0);
      assert.match(await row.innerText(), /Asked Builder if it's still needed/);
      if (cycle === 0) {
        await snap('checking');
        await press(pull);
        await check.waitFor();
      }
    }
    await control({ method: 'for-you-checking-response-783', ask, withdraw: false });
    await row.locator('.ask-review-kept').waitFor();
    // Closing posts replies, so the original card can be inside the earlier messages fold.
    await card.locator('.ask-review-kept').waitFor({ state: 'attached' });
    assert.match(await row.innerText(), /Yes, I still need your answer/);
    assert.equal(await pull.count(), 0);
    assert.equal(await check.getAttribute('aria-label'), 'Ask if still needed');
    assert.equal(await card.locator('.ask-review-trigger').getAttribute('aria-label'), 'Ask if still needed');
    await center(row);
    await snap('confirmed');
    assert.deepEqual(sample.actions.slice(attempts).map(a => a.kind), ['message.close_stale', 'message.reopen_stale',
      'message.close_stale', 'message.reopen_stale', 'for_you.check', 'for_you.uncheck', 'for_you.check']);
    assert.ok(sample.actions.every(a => (a.target.message_id ?? a.target.ask_id) === ask));
    assert.deepEqual(sample.errors, []);
  } catch (error) {
    sample.failure = error.stack;
    await snap('failure').catch(() => {});
    throw error;
  } finally {
    await page.close();
    fixture.stdin.end();
    sample.exit = await exit;
    sample.fixtureErrors = errors();
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    assert.equal(sample.exit.code, 0, sample.fixtureErrors);
  }
  console.log('passed', key);
}

try {
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) await scene(width, look);
} finally { await browser.close(); }
