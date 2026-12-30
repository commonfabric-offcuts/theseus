// Run from either checkout with the same driver and a fresh output directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out] = process.argv.slice(2);
assert(out && ['chromium', 'webkit', 'fixture'].includes(engine));
await mkdir(out, { recursive: true });
const server = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(server);
const report = { engine, cases: [], faults: [], differences: [] };
let browser, current;
try {
  const { origin, agent } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  // Keep the entire ordered list on one 20-row page, with the last outcome below the fold.
  const extra = Array.from({ length: 17 }, (_, i) => ({ id: 'park-' + i, title: 'Regional park ' + i, team: [agent] }));
  for (const result of await control({ method: 'navigation_workspaces', workspaces: extra }))
    assert.equal(result.status, 'committed', JSON.stringify(result));
  const topics = extra.map(({ id }) => ({ id: 'trail-' + id, title: 'Trail in ' + id, workspace_id: id }));
  topics.push({ id: 'garden', title: 'Garden tasks' });
  for (const result of await control({ method: 'navigation_topics', topics: topics.map(t => ({ ...t, participants: [agent] })) }))
    assert.equal(result.status, 'committed', JSON.stringify(result));
  if (engine !== 'fixture') {
    const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
    browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    report.version = browser.version();
  }
  for (const width of browser ? [1280, 390] : []) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 640 : 480 }, isMobile: phone,
      hasTouch: phone, reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
    context.setDefaultTimeout(15000);
    context.on('page', p => p.on('pageerror', error => report.faults.push([p.url(), error.message])));
    const sample = { width, steps: [] };
    report.cases.push(sample);
    const verify = (step, actual, expected) => {
      sample.steps.push({ step, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) report.differences.push({ width, step, actual, expected });
    };
    const press = el => phone ? el.tap() : el.click();
    const rail = p => p.locator('#rail');
    const row = (p, id) => p.locator('#outline .ol-outcome[data-workspace-id="' + id + '"]');
    const ready = p => p.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    const frames = p => p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const shown = async p => {
      current = p;
      await p.bringToFront();
      await ready(p);
      if (phone && !await p.locator('#rail.open').count()) await press(p.locator('#rail-open'));
      await row(p, 'w1').waitFor();
      await p.waitForFunction(n => document.querySelectorAll('#outline .ol-outcome[data-workspace-id^="park-"]').length === n, extra.length);
      await frames(p);
    };
    const setOpen = async (p, id, open) => {
      const outcome = row(p, id);
      const toggle = outcome.locator('.ol-disclosure');
      if (await toggle.getAttribute('aria-expanded') !== String(open)) await press(toggle);
      await outcome.locator('.ol-disclosure[aria-expanded="' + open + '"]').waitFor();
    };
    const state = p => rail(p).evaluate(el => ({
      url: location.href,
      opened: Array.from(el.querySelectorAll('#outline .ol-outcome[data-open]'), li => li.dataset.workspaceId).sort(),
      top: el.scrollTop
    }));
    const showMenu = async (p, row) => {
      const menu = p.locator('.message-menu-list[role=menu]');
      // Use the same real context click as the tab-isolation check for
      // WebKit links. A synthetic touch hold can end without opening a menu.
      if (!phone || (engine === 'webkit' && await row.getAttribute('data-topic-id')))
        return row.click({ button: 'right' });
      await row.scrollIntoViewIfNeeded();
      const box = await row.boundingBox();
      const at = { pointerType: 'touch', isPrimary: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      if (engine === 'chromium') {
        // Releasing a hold over the newly opened sheet must not click the row under the finger.
        const input = await context.newCDPSession(p);
        try {
          await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.clientX, y: at.clientY }] });
          try { await menu.waitFor(); }
          finally { await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
        } finally { await input.detach(); }
        await menu.waitFor();
        return;
      }
      await row.dispatchEvent('pointerdown', at);
      await menu.waitFor();
      await row.dispatchEvent('pointerup', at);
    };
    // Home keeps its folds in the outcome menu, even though #outline is empty.
    const home = current = await context.newPage();
    await home.goto(origin + '/');
    await ready(home);
    const homeRow = home.locator('#workspaces a[data-workspace-id="park-6"]').first();
    const homeMenu = home.getByRole('menu', { name: 'This outcome' });
    // Home moves the list into the page and hides the rail.
    const homePosition = () => homeRow.evaluate(el => ({
      url: location.href, scrollY: window.scrollY, rowTop: el.getBoundingClientRect().top
    }));
    await homeRow.waitFor();
    await homeRow.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await showMenu(home, homeRow);
    await press(homeMenu.locator('[data-menu-key=expand]'));
    await homeMenu.waitFor({ state: 'hidden' });
    await homeRow.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await frames(home);
    const originalHome = await homePosition();
    assert(originalHome.scrollY > 0, 'Home must start scrolled away from the top');
    const page = current = await context.newPage();
    await page.goto(origin + '/?topic=garden');
    await shown(page);
    const parks = await page.locator('#outline .ol-outcome[data-workspace-id^="park-"]').evaluateAll(
      rows => rows.map(li => li.dataset.workspaceId));
    const id = parks.at(-1);
    const topic = p => row(p, id).locator('a.nav-item[data-topic-id="trail-' + id + '"]').first();
    const menu = page.locator('.message-menu-list[role=menu]');
    for (const round of [1, 2]) {
      await shown(page);
      await setOpen(page, 'w1', true);
      await setOpen(page, id, true);
      const link = topic(page);
      await link.waitFor();
      const target = new URL(await link.getAttribute('data-href'), page.url()).href;
      await link.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await frames(page);
      const original = await state(page);
      await showMenu(page, link);
      const [child] = await Promise.all([context.waitForEvent('page'), press(menu.locator('[data-menu-key=open-link-tab]'))]);
      await child.waitForURL(target);
      await shown(child);
      // Do not focus, tap or scroll the destination before measuring its arrival.
      await topic(child).waitFor();
      await frames(child);
      const arrival = await state(child);
      verify('new tab ' + round, arrival.opened, [id]);
      verify('first navigation', await child.evaluate(() => performance.getEntriesByType('navigation')[0].name), target);
      verify('no opener', await child.evaluate(() => window.opener === null), true);
      const geometry = await row(child, id).locator('.ol-row').first().evaluate(el => {
        const rail = el.closest('#rail'), box = rail.getBoundingClientRect(), row = el.getBoundingClientRect();
        const foot = rail.querySelector('.rail-foot').getBoundingClientRect();
        return { rowTop: row.top, rowBottom: row.bottom, top: box.top, bottom: Math.min(box.bottom, foot.top),
          initialTop: row.top + rail.scrollTop, scrollTop: rail.scrollTop, pageTop: window.scrollY };
      });
      sample.steps.push({ step: 'arrival ' + round, geometry });
      verify('destination starts below fold', geometry.initialTop > geometry.bottom, true);
      verify('outcome revealed', geometry.scrollTop > 0 && geometry.rowTop >= geometry.top - 1 &&
        geometry.rowBottom <= geometry.bottom + 1, true);
      await child.screenshot({ path: join(out, width + '-' + round + '-child.png') });
      await shown(page);
      verify('parent untouched ' + round, await state(page), original);
      await page.screenshot({ path: join(out, width + '-' + round + '-parent.png') });
      // The two readers make opposite choices in their own tabs.
      await setOpen(page, id, false);
      await setOpen(page, parks[0], true);
      await rail(page).evaluate(el => { el.scrollTop = 35; });
      await frames(page);
      const parentState = await state(page);
      await shown(child);
      await setOpen(child, parks[1], true);
      await rail(child).evaluate(el => { el.scrollTop = 77; });
      await frames(child);
      const childState = await state(child);
      verify('parent choices', parentState.opened, ['w1', parks[0]].sort());
      verify('child choices', childState.opened, [id, parks[1]].sort());
      assert(parentState.top > 0 && childState.top > 0 && parentState.top !== childState.top);
      for (const [name, p, saved] of [['parent', page, parentState], ['child', child, childState]]) {
        await shown(p);
        verify(name + ' on return', await state(p), saved);
        await p.reload();
        await shown(p);
        const after = await state(p);
        // Reopening the phone drawer centers the current topic.
        verify(name + ' after reload', phone ? after.opened : after, phone ? saved.opened : saved);
      }
      await child.close();
      current = home;
      await home.bringToFront();
      await homeRow.waitFor();
      await frames(home);
      verify('Home position ' + round, await homePosition(), originalHome);
      await showMenu(home, homeRow);
      await homeMenu.waitFor();
      verify('Home fold retained ' + round, await homeMenu.locator('[data-menu-key=collapse]').count(), 1);
      await home.screenshot({ path: join(out, width + '-' + round + '-home.png') });
      await home.keyboard.press('Escape');
      await homeMenu.waitFor({ state: 'hidden' });
    }
    await context.close();
    current = null;
  }
  assert.deepEqual(report.faults, []);
  assert.deepEqual(report.differences, []);
} catch (error) {
  report.failure = error.stack;
  await current?.screenshot({ path: join(out, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  server.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
