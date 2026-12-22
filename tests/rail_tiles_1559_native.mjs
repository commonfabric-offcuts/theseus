// Run this driver from the candidate and the untouched control (--before).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { KEY_WORDS, MESSAGE_KEY_WORDS, DOSSIER_RAIL_KEY_WORDS } from '../web/pane-keys.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'rails.css', 'rail-dense.css', 'look.css', 'look-touch.css',
  'settings.css', 'soft-monograms.mjs', 'pane-keys.mjs', 'rail-prefs.mjs', 'interaction-guide.mjs', 'rail-hotkeys.mjs', 'outline-rail.mjs', 'person-account.mjs']);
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

async function check({ origin, topic, session, shortTree }, width, look) {
  const phone = width === 390, height = phone ? 844 : 900;
  const key = [session ? 'people' : shortTree ? 'short' : 'rail', width, look].join('-');
  const result = { key, errors: [] };
  report.cases.push(result);
  const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone,
    ignoreHTTPSErrors: Boolean(session), colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const press = target => phone ? target.tap() : target.click();
  const shot = async name => {
    await frames(page);
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  };
  const rail = page.locator('#rail'), foot = rail.locator('.rail-foot'), strip = rail.locator('.ol-strip');
  const account = foot.locator('summary'), guide = foot.locator('.guide-open'), settings = foot.locator('#settings-open');
  const dialog = page.locator('#settings-dialog'), heading = dialog.locator('.settings-pane h2');
  const shortcut = dialog.locator('[data-section="Keyboard shortcuts"]');
  async function close() {
    await press(dialog.locator('.settings-close:visible'));
    await dialog.waitFor({ state: 'hidden' });
  }
  async function verifyLists() {
    await dialog.locator('#keyboard-shortcuts').waitFor();
    assert.equal(await heading.innerText(), 'Keyboard shortcuts');
    assert.equal(await shortcut.getAttribute('aria-current'), 'true');
    assert.equal(await shortcut.evaluate(el => el.previousElementSibling.dataset.section), 'Gestures');
    const data = await dialog.locator('#keyboard-shortcuts').evaluate(group => ({
      lists: [...group.querySelectorAll('dl')].map(list => [...list.querySelectorAll('dt')].map(term =>
        [term.textContent, term.nextElementSibling.textContent])),
      overflow: group.scrollWidth - group.clientWidth,
      legend: group.querySelector('.rail-hotkey-guide')?.textContent,
    }));
    assert.deepEqual(data.lists, [KEY_WORDS, MESSAGE_KEY_WORDS, DOSSIER_RAIL_KEY_WORDS]);
    assert.ok(await dialog.locator('#keyboard-shortcuts > .rail-hotkey-guide:last-child').count());
    assert.match(data.legend, /Option \+ number/);
    assert.ok(data.overflow <= 1);
  }
  const geometry = () => foot.evaluate(el => {
    const box = node => node.getBoundingClientRect().toJSON();
    return { rect: box(el), tiles: [...el.querySelectorAll('.rail-tile')].map(tile => {
      const rect = box(tile);
      return { rect, face: box(tile.firstElementChild), tip: tile.dataset.tip,
        hit: tile.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) };
    }) };
  });
  async function position(single) {
    await frames(page);
    const metrics = await geometry();
    const { rect, tiles } = metrics;
    assert.ok(Math.abs(rect.bottom - height) < 2, JSON.stringify(metrics));
    assert.equal(tiles.length, 3);
    assert.ok(tiles[0].tip);
    assert.equal(tiles[1].tip, 'Pointer, keys and taps');
    assert.match(tiles[2].tip, /^Settings (⌘|Ctrl\+),$/);
    for (const tile of tiles) {
      assert.ok(tile.hit, JSON.stringify(metrics));
      assert.equal(tile.face.width, 28);
      assert.equal(tile.face.height, 28);
      assert.equal(tile.rect.height, phone ? 44 : 28);
      assert.equal(tile.rect.width, phone ? 44 : 28);
      assert.equal(tile.rect[single ? 'x' : 'y'], tiles[0].rect[single ? 'x' : 'y']);
    }
    if (single) {
      const first = await strip.locator('.ol-tile').first().boundingBox();
      assert.ok(Math.abs(first.x - tiles[0].rect.x) < 1, JSON.stringify({ first, tiles }));
    }
    return metrics;
  }
  async function selectedFace(limit) {
    const face = await strip.locator('.ol-tile[aria-pressed=true] > span').boundingBox();
    if (!before) assert.ok(face.y + face.height + 2 <= limit, JSON.stringify({ face, limit }));
    return face;
  }
  let leaving = false;
  page.on('pageerror', error => {
    if (leaving && engine === 'webkit' && error.stack?.split('\n')[0] === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.')
      (result.cancelledAtClose ??= []).push(error.message);
    else result.errors.push(error.stack ?? error.message);
  });
  try {
    if (session) await page.context().addCookies([{ name: '__Host-theseus-session', value: session, url: origin,
      httpOnly: true, secure: true, sameSite: 'Lax' }]);
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, look);
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#rail-open').tap();
    await guide.waitFor();
    result.served = await verifyPencilBuild(page, build);
    if (session) {
      for (let i = 0; i < 2; ++i) {
        await press(account);
        await foot.locator('#person-sign-out').waitFor();
        assert.match(await foot.locator('.person-account-label').innerText(), /Cynthia/);
        if (!before) assert.equal(await account.getAttribute('aria-label'), 'Cynthia');
        if (!i) await shot('account');
        await press(account);
      }
      return;
    }
    await strip.locator('.ol-tile[aria-pressed=true]').waitFor();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-rails-reading'));
    await shot('stack');
    if (shortTree) {
      const outcomes = strip.locator('.ol-tile[aria-controls]');
      assert.equal(await outcomes.count(), 11);
      assert.equal(await outcomes.last().getAttribute('aria-pressed'), 'true');
      const current = rail.locator('.ol-topics a[aria-current=page]');
      await current.waitFor();
      for (let i = 0; i < 2; i++) {
        if (i) {
          await page.locator('#rail-close').tap();
          await foot.waitFor({ state: 'hidden' });
          await page.locator('#rail-open').tap();
          await shot('reopened');
        }
        const row = await current.boundingBox();
        const header = await rail.locator('.ol-for-you').boundingBox();
        const limit = before ? (await foot.boundingBox()).y : (await position(true)).rect.top;
        const chosen = await selectedFace(limit);
        const scroll = await strip.evaluate(el => ({ drawer: el.closest('.rail').scrollTop, strip: el.scrollTop,
          capacity: el.scrollHeight - el.clientHeight }));
        (result.openings ??= []).push({ row, chosen, header, limit, scroll });
        assert.ok(row.y >= header.y + header.height - 1 && row.y + row.height <= height);
      }
      return;
    }
    if (before) {
      await rail.locator('#outline-keys summary').click();
      assert.equal(await rail.locator('#outline-keys dl').count(), 3);
      await shot('keys');
      await press(settings);
      assert.equal(await shortcut.count(), 0);
      await shot('settings');
      await close();
      return;
    }
    assert.equal(await rail.locator('span#instance-label, #outline-keys, .ol-keys').count(), 0);
    result.stack = await position(true);
    await selectedFace(result.stack.rect.top);
    for (let i = 0; i < 2; ++i) {
      await press(account);
      await foot.locator('.person-account-label').waitFor();
      assert.equal(await foot.locator('#person-sign-out').count(), 0);
      await press(account);
      await press(guide);
      await page.locator('dialog.interaction-guide').waitFor();
      if (!i) await shot('guide');
      await press(page.locator('.guide-shortcuts'));
      await verifyLists();
      if (!i) await shot('shortcuts');
      await close();
      await page.waitForFunction(() => document.activeElement.matches('.guide-open'));
    }
    if (!phone) {
      for (const tile of [account, guide, settings]) {
        await tile.hover();
        await page.waitForFunction(el => getComputedStyle(el, '::before').content.includes(el.dataset.tip), await tile.elementHandle());
      }
      await shot('tip');
      await page.mouse.move(width - 15, 10);
      await account.focus();
      await page.keyboard.press('Enter');
      await foot.locator('.person-account-label').waitFor();
      await page.keyboard.press('Escape');
      await foot.locator('.person-account-label').waitFor({ state: 'hidden' });
      await guide.focus();
      await page.keyboard.press('Enter');
      await page.locator('dialog.interaction-guide').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('dialog.interaction-guide').waitFor({ state: 'hidden' });
      await settings.focus();
      await page.keyboard.press('Enter');
      await verifyLists();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement.id === 'settings-open');
      assert.ok(await settings.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
      await page.keyboard.press(await settings.getAttribute('aria-keyshortcuts'));
      await verifyLists();
      await close();
    }
    if (phone) await rail.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await frames(page);
    result.scrolled = await strip.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return { top: el.scrollTop, end: el.lastElementChild.getBoundingClientRect().bottom };
    });
    assert.ok(result.scrolled.top > 0);
    assert.ok(result.scrolled.end <= result.stack.rect.top + 1, JSON.stringify(result.scrolled));
    assert.ok(Math.abs((await position(true)).rect.top - result.stack.rect.top) < 1);
    await shot('scrolled');
    await press(settings);
    await press(dialog.locator('[data-section="Side rail"]'));
    await press(dialog.locator('[data-switch=oneOutcome] button[data-value=""]'));
    await close();
    await strip.waitFor({ state: 'detached' });
    await rail.evaluate(el => { el.scrollTop = 0; });
    result.row = await position(false);
    await shot('row');
    assert.ok(await rail.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
    assert.ok(Math.abs((await position(false)).rect.top - result.row.rect.top) < 1);
    await press(settings);
    await press(shortcut);
    await verifyLists();
    await close();
    if (phone) {
      await page.locator('#rail-close').tap();
      await foot.waitFor({ state: 'hidden' });
      await page.locator('#rail-open').tap();
      await position(false);
    }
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
  // With eleven outcomes and New outcome, the strip fits its own scrollport
  // but the last face can be under the fixed tiles before For you sticks.
  await fixture(['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], async ({ origin, agent }, control) => {
    const workspaces = Array.from({ length: 10 }, (_, i) => ({ id: 'pier-' + i, title: 'Pier ' + i, team: [agent] }));
    await control({ method: 'navigation_workspaces', workspaces });
    await control({ method: 'navigation_topics', topics: [{ id: 'boat', title: 'Boat launch', workspace_id: 'pier-9' }] });
    await control({ method: 'order_as', operation_id: 'order-piers', ids: ['w1', ...workspaces.map(w => w.id)] });
    await check({ origin, topic: 'boat', shortTree: true }, 390, 'paper');
  });
  await fixture(['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], async ({ origin, agent }, control) => {
    const names = ['Trail crew', 'Harbor cleanup', 'School garden', 'Tomato club', 'Coastal walks', 'Civic grounds',
      'Ferry service', 'Open market', 'Youth sports', 'Isolated wiring', 'Compost', 'Sailing school', 'Art class',
      'Museum', 'Winter garden', 'Book club', 'Tree care', 'Pool', 'Rain barrels', 'Orchard', 'Seed library', 'History'];
    await control({ method: 'navigation_workspaces', workspaces: names.map((title, i) => ({ id: 'garden-' + i, title, team: [agent] })) });
    const topics = ['Seed bank', 'Roof garden', 'Class schedule', 'Raised beds', 'Worm bin', 'Parent volunteers',
      'Greenhouse', 'Lunch tasting', 'Field trip', 'Signage', 'Photo day', 'Bulb planting', 'Tool shed', 'Seed swap'];
    await control({ method: 'navigation_topics', topics: topics.map((title, i) => ({ id: 'school-' + i, title, workspace_id: 'garden-2' })) });
    for (const width of [1440, 390]) for (const look of ['black', 'paper'])
      await check({ origin, topic: 'school-8' }, width, look);
  });
  await fixture(['-IB', 'tests/fixtures/operator_delegation_401.py'], async ({ people, session, topic }) => {
    for (const width of [1440, 390]) await check({ origin: people, session, topic }, width, 'paper');
  });
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
