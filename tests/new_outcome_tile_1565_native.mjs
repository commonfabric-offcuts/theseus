// Run this driver from the candidate and the untouched control (--before).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'rails.css', 'rail-dense.css', 'look.css', 'look-touch.css',
  'settings.css', 'soft-monograms.mjs', 'quick-create.mjs', 'outline-rail.mjs', 'interaction-guide.mjs']);
await mkdir(out, { recursive: true });
const report = { engine, before, cases: [] };
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
async function fixture(args, run) {
  const child = spawn('/usr/bin/python3', args);
  const { control, exit, errors } = fixtureControl(child);
  try { await run(await control({ method: 'ready' }), control); }
  finally { child.stdin.end(); assert.equal((await exit).code, 0, errors()); }
}

async function check(origin, width, look) {
  const phone = width === 390, height = phone ? 844 : 900;
  const key = [width, look].join('-'), result = { key, errors: [], rounds: [] };
  report.cases.push(result);
  const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const rail = page.locator('#rail'), strip = rail.locator('.ol-strip'), plus = strip.locator('.ol-plus');
  const pencil = rail.locator('#outline-new-outcome'), title = rail.locator('#outline-new-outcome-title');
  const heading = rail.locator('.ol-heading'), last = strip.locator('[data-workspace-id]').last();
  const press = target => phone ? target.tap() : target.click();
  const shot = async name => {
    await frames(page);
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  };
  async function visible(target) {
    await frames(page);
    const metrics = await target.evaluate(el => {
      const rect = el.getBoundingClientRect(), foot = document.querySelector('.rail-foot').getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { focused: document.activeElement === el, hit: el.contains(hit), top: rect.top, bottom: rect.bottom,
        foot: foot.top, end: foot.bottom, width: rect.width, height: rect.height };
    });
    assert.ok(metrics.focused && metrics.hit && metrics.top >= 0 && metrics.bottom <= metrics.foot + 1, JSON.stringify(metrics));
    assert.ok(Math.abs(metrics.end - height) < 2, JSON.stringify(metrics));
    return metrics;
  }
  async function ring(target) {
    await visible(target);
    const bounds = await target.evaluate(el => {
      const rect = el.getBoundingClientRect(), strip = el.parentElement.getBoundingClientRect();
      const style = getComputedStyle(el), inset = -parseFloat(style.outlineOffset) - parseFloat(style.outlineWidth);
      return { inset, width: parseFloat(style.outlineWidth), style: style.outlineStyle,
        left: rect.left - strip.left, right: strip.right - rect.right, top: rect.top - strip.top,
        bottom: Math.min(strip.bottom, document.querySelector('.rail-foot').getBoundingClientRect().top) - rect.bottom };
    });
    assert.equal(bounds.style, 'solid');
    assert.ok(bounds.width >= 2 && bounds.inset >= 0, JSON.stringify(bounds));
    assert.ok(Math.min(bounds.left, bounds.right, bounds.top, bounds.bottom) >= -0.5, JSON.stringify(bounds));
    return bounds;
  }
  async function layout(single) {
    await frames(page);
    const useTile = single && !before;
    await rail.getByRole('heading', { name: 'Outcomes', exact: true }).waitFor({ state: 'attached' });
    await rail.getByRole('tree', { name: 'Outcomes', exact: true }).waitFor();
    assert.equal(await pencil.isVisible(), !useTile);
    assert.equal(await plus.count(), Number(single && (!before || phone)));
    const box = await heading.boundingBox();
    assert.equal(box.height <= 1 && box.width <= 1, useTile, JSON.stringify(box));
    if (useTile) {
      assert.equal(await plus.getAttribute('title'), 'New outcome');
      assert.equal(await plus.getAttribute('aria-label'), 'New outcome');
      assert.equal(await strip.locator('[data-workspace-id]+.ol-plus:last-child').count(), 1);
      assert.equal(await plus.getAttribute('aria-pressed'), null);
      assert.equal(await plus.evaluate(el => el.tabIndex), 0);
      assert.equal(await pencil.evaluate(el => el.getClientRects().length), 0);
    }
    return box;
  }
  async function exercise(single) {
    const useTile = single && !before, opener = useTile ? plus : pencil;
    const mode = single ? 'initials' : 'outline';
    if (useTile) {
      if (phone) {
        const initials = strip.locator('[data-workspace-id]');
        await initials.nth(1).focus();
        await page.keyboard.press('ArrowUp');
        result.firstRing = await ring(initials.first());
        await shot('initials-top');
      }
      await last.focus();
      await page.keyboard.press('ArrowDown');
      result.tile = await visible(plus);
      assert.equal(result.tile.width, phone ? 44 : 28);
      await page.keyboard.press('ArrowUp');
      assert.ok(await last.evaluate(el => el.matches(':focus')));
      await page.keyboard.press(engine === 'webkit' ? 'ArrowDown' : 'Tab');
      if (phone) result.lastRing = await ring(plus);
      else await visible(plus);
    } else {
      // Return belongs to the outline when the pencil has its keyboard ring.
      await rail.locator('.ol-outcome:not([hidden]) > .ol-row > .ol-name').first().focus();
      await page.keyboard.press('ArrowUp');
      await visible(pencil);
    }
    await shot(mode);
    for (const byKey of [true, false]) for (let i = 0; i < 2; i++) {
      const round = { mode, byKey, i };
      result.rounds.push(round);
      if (byKey) await page.keyboard.press('Enter');
      else await press(opener);
      await rail.locator('#outline-new-outcome-title:focus').waitFor();
      assert.equal(await title.inputValue(), '');
      assert.equal(await opener.getAttribute('aria-expanded'), 'true');
      round.field = await visible(title);
      if (byKey && !i) await shot(mode + '-field');
      if (byKey) await page.keyboard.press('Escape');
      else await press(opener);
      await title.waitFor({ state: 'detached' });
      assert.equal(await opener.getAttribute('aria-expanded'), 'false');
      round.returned = await visible(opener);
      if (phone && useTile && byKey) round.ring = await ring(plus);
    }
  }
  let leaving = false;
  page.on('pageerror', error => {
    const message = error.stack?.split('\n')[0] || error.message;
    if (leaving && engine === 'webkit' && message === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.')
      (result.cancelledAtClose ??= []).push(message);
    else result.errors.push({ leaving, message: error.message, stack: error.stack });
  });
  try {
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, look);
    await page.goto(origin + '/?topic=boat');
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#rail-open').tap();
    await strip.locator('[aria-pressed=true]').waitFor();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-rails-reading'));
    result.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    result.headingOn = await layout(true);
    await exercise(true);
    // The existing Up, Return shortcut from the first tree row must still work.
    await rail.locator('.ol-outcome[data-open] > .ol-row > .ol-name').first().focus();
    await page.keyboard.press('ArrowUp');
    await visible(before ? pencil : plus);
    await page.keyboard.press('Enter');
    await visible(title);
    await page.keyboard.press('Escape');
    await visible(before ? pencil : plus);
    assert.equal(await strip.locator('[aria-pressed=true]').count(), 1);
    await press(rail.locator('#settings-open'));
    if (phone && !before) await page.locator('#settings-dialog .settings-back').tap();
    const dialog = page.locator('#settings-dialog');
    await press(dialog.locator('[data-section="Side rail"]'));
    await press(dialog.locator('[data-switch=oneOutcome] button[data-value=""]'));
    await press(dialog.locator('.settings-close:visible'));
    await dialog.waitFor({ state: 'hidden' });
    await strip.waitFor({ state: 'detached' });
    await rail.evaluate(el => { el.scrollTop = 0; });
    result.headingOff = await layout(false);
    await exercise(false);
  } catch (error) {
    result.failure = String(error);
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    leaving = true;
    await page.close();
    assert.deepEqual(result.errors, []);
    console.log(key, result.failure ?? 'passed');
  }
}

try {
  await fixture(['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], async ({ origin, agent }, control) => {
    const names = ['Trail crew', 'Harbor cleanup', 'School garden', 'Tomato club', 'Coastal walks', 'Civic grounds',
      'Ferry service', 'Open market', 'Youth sports', 'Compost', 'Sailing school', 'Art class', 'Museum', 'Winter garden',
      'Book club', 'Tree care', 'Pool', 'Rain barrels', 'Orchard', 'Seed library', 'History', 'Field team'];
    const workspaces = names.map((title, i) => ({ id: 'pier-' + i, title, team: [agent] }));
    await control({ method: 'navigation_workspaces', workspaces });
    await control({ method: 'navigation_topics', topics: [{ id: 'boat', title: 'Boat launch', workspace_id: 'pier-0' }] });
    await control({ method: 'order_as', operation_id: 'order-piers', ids: ['w1', ...workspaces.map(w => w.id)] });
    for (const width of [1440, 390]) for (const look of ['black', 'paper']) await check(origin, width, look);
  });
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
