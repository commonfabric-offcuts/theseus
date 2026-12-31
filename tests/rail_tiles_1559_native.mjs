import { modulePattern } from './served_modules.mjs';
// Run this driver from the candidate and the untouched control (--before).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { RULES, TITLE } from '../web/interaction-guide.mjs';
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

// Mount the served Settings module before bootstrap supplies its page views
// and before the local viewer's display name arrives from the directory.
async function checkStartup(origin) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    page.setDefaultTimeout(6000);
    await page.route(modulePattern('app.mjs'), route => route.fulfill({ contentType: 'text/javascript', body: `
      import { railPrefs } from './rail-prefs.mjs';
      sessionStorage.setItem('theseus-settings-section', 'Health');
      window.settings = railPrefs(document);
    ` }));
    await page.goto(origin);
    await page.keyboard.press(await page.locator('#settings-open').getAttribute('aria-keyshortcuts'));
    const dialog = page.locator('#settings-dialog[open]');
    assert.equal(await dialog.locator('.settings-pane h2').textContent(), 'Health');
    const shown = await page.evaluate(() => {
      const calls = [];
      window.settings.connect({ permission: () => undefined, views: { show: name => calls.push(name) } });
      window.settings.account({ instance_id: 'local' }, 'Someone');
      const initial = calls.slice();
      document.querySelector('#health-link').click();
      return { initial, afterClick: calls };
    });
    const search = dialog.locator('input');
    await search.fill('Miriam');
    const results = dialog.locator('.settings-results');
    assert.equal(await results.textContent(), 'No settings match');
    await page.evaluate(() => window.settings.renameViewer('Miriam'));
    const matches = await results.locator('strong').allTextContents();
    await page.evaluate(() => window.settings.renameViewer('Someone'));
    assert.equal(await search.inputValue(), 'Miriam');
    assert.equal(await results.textContent(), 'No settings match');
    assert.deepEqual({ shown, matches }, { shown: { initial: ['Health'], afterClick: ['Health'] }, matches: ['Miriam'] });
  } finally { await page.close(); }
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
    // Let the browser's touch feedback fade before capturing the new page.
    if (phone) await page.waitForTimeout(250);
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  };
  const rail = page.locator('#rail'), foot = rail.locator('.rail-foot'), strip = rail.locator('.ol-strip');
  const settings = foot.locator('#settings-open');
  const account = before ? foot.locator('summary') : settings;
  const sections = page.locator('#settings-dialog nav [data-section]');
  const list = async () => { if (phone && await dialog.locator('.settings-back').isVisible()) await press(dialog.locator('.settings-back')); };
  async function openAccount() {
    await press(account);
    if (!before && phone) {
      assert.equal(await dialog.getAttribute('data-drilled'), null);
      assert.ok(await sections.first().isVisible());
      await press(sections.first());
    }
  }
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
    assert.equal(tiles.length, before ? 3 : 1);
    if (!before) assert.match(tiles[0].tip, /^.+ · Settings (⌘|Ctrl\+),$/);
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
    await settings.waitFor();
    assert.equal(await foot.locator('.rail-tile').count(), before ? 3 : 1);
    if (!before) {
      assert.equal(await foot.locator('details, .person-account-menu, .guide-open, kbd').count(), 0);
      assert.equal(await settings.getAttribute('aria-controls'), 'settings-dialog');
      assert.equal(await settings.getAttribute('aria-haspopup'), 'dialog');
      assert.equal(await sections.first().getAttribute('data-section'), 'You');
      assert.equal(await sections.last().getAttribute('data-section'), 'Help');
    }
    result.served = await verifyPencilBuild(page, build);
    if (session) {
      const stop = page.getByRole('button', { name: 'Stop Tony posting for you in Cynthia’s outcome' });
      let reads = 0;
      page.on('request', req => {
        if (req.url().endsWith('/api/view') && req.postDataJSON().name === 'my_operator_grants') reads++;
      });
      let previousStop;
      for (let i = 0; i < 2; ++i) {
        await openAccount();
        await page.locator('#person-sign-out').waitFor();
        // The old menu retains the previous grant until its toggle read finishes.
        if (previousStop) await page.waitForFunction(el => !el.isConnected, previousStop);
        await stop.waitFor();
        if (before && !i) previousStop = await stop.elementHandle();
        assert.equal(reads, i + 1);
        assert.equal(await page.locator('.person-account-label').innerText(), 'Signed in as Cynthia');
        if (!before) {
          assert.equal(await account.getAttribute('aria-label'), 'Cynthia, Settings');
          assert.equal(await heading.innerText(), 'Cynthia');
          assert.equal(await dialog.locator('#settings-you kbd').innerText(),
            (await settings.getAttribute('aria-keyshortcuts')) === 'Meta+,' ? '⌘,' : 'Ctrl+,');
        }
        if (!i) await shot('account');
        if (i) {
          await press(stop);
          await stop.waitFor({ state: 'detached' });
          assert.equal(reads, 3);
        }
        if (before) await press(account);
        else await close();
      }
      result.grantReads = reads;
      if (!before) {
        await press(settings);
        for (const term of ['account', 'sign out', 'Cynthia']) {
          await list();
          await dialog.locator('input').fill(term);
          await press(dialog.locator('.settings-results button').filter({ hasText: 'Cynthia' }));
          await dialog.locator('#settings-you .settings-match').waitFor();
          assert.equal(await heading.innerText(), 'Cynthia');
          assert.equal(await stop.count(), 0);
        }
        if (phone && look === 'paper') {
          const signOut = page.locator('#person-sign-out');
          await page.route('**/api/auth/sign-out', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
          await press(signOut);
          await page.getByText('Sign out didn’t finish. Try again.', { exact: true }).waitFor();
          assert.equal(await signOut.isEnabled(), true);
          await press(signOut);
          await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
          assert.equal((await page.context().cookies()).some(c => c.name === '__Host-theseus-session'), false);
          result.signedOut = true;
        } else await close();
      }
      return;
    }
    await strip.locator('.ol-tile[aria-pressed=true]').waitFor();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-rails-reading'));
    if (shortTree) {
      await shot('stack');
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
    await page.waitForFunction(() => document.querySelector('#settings-open.red[aria-description]'));
    result.health = await settings.evaluate(el => {
      const dot = getComputedStyle(el, '::after');
      return { label: el.getAttribute('aria-description'), width: dot.width, height: dot.height,
        left: parseFloat(dot.left) - el.offsetWidth / 2, top: parseFloat(dot.top) - el.offsetHeight / 2 };
    });
    assert.deepEqual(result.health, { label: 'Health: something needs attention', width: '7px', height: '7px',
      left: 9, top: -16 });
    result.stack = await position(true);
    await shot('stack');
    await selectedFace(result.stack.rect.top);
    if (before) {
      await press(foot.locator('.guide-open'));
      const guide = page.locator('dialog.interaction-guide');
      await guide.waitFor();
      await shot('guide');
      // On the old phone layout Escape can dismiss the drawer under the dialog.
      await press(guide.getByRole('button', { name: 'Close', exact: true }));
      await guide.waitFor({ state: 'hidden' });
      await press(settings);
      await shot('settings');
      await close();
      return;
    }
    assert.equal(await rail.locator('#outline-keys, .ol-keys').count(), 0);
    const who = (await account.getAttribute('aria-label')).replace(/, Settings$/, '');
    const help = dialog.locator('.interaction-guide');
    for (let i = 0; i < 2; ++i) {
      await openAccount();
      await dialog.locator('#settings-you').waitFor();
      assert.equal(await heading.innerText(), who);
      assert.ok(await dialog.locator('.account-instance').innerText());
      assert.equal(await dialog.locator('#person-sign-out, .person-account-grants').count(), 0);
      assert.equal(await dialog.locator('.settings-back').isVisible(), phone);
      if (!i) await shot('local');
      await list();
      if (!i && phone) await shot('list');
      await press(sections.last());
      await help.waitFor();
      assert.equal(await heading.innerText(), TITLE);
      assert.deepEqual(await help.locator('dt').evaluateAll(terms => terms.map(term =>
        [term.textContent, term.nextElementSibling.textContent])), RULES);
      assert.ok(await help.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (!i) await shot('guide');
      await press(dialog.locator('.guide-shortcuts'));
      await verifyLists();
      if (!i) await shot('shortcuts');
      await close();
      await page.waitForFunction(() => document.activeElement.id === 'settings-open');
    }
    if (!phone) {
      await settings.hover();
      await page.waitForFunction(el => getComputedStyle(el, '::before').content.includes(el.dataset.tip), await settings.elementHandle());
      await shot('tip');
      await page.mouse.move(width - 15, 10);
      await page.keyboard.press(await settings.getAttribute('aria-keyshortcuts'));
      await verifyLists();
      await close();
      await settings.focus();
      await page.keyboard.press('Enter');
      await dialog.locator('#settings-you').waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement.id === 'settings-open');
      assert.ok(await settings.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
    }
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('?');
      await help.waitFor();
      assert.equal(await page.locator('dialog[open]').count(), 1);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
    if (!phone) {
      assert.equal(await page.evaluate(() => sessionStorage.getItem('theseus-settings-section')), 'Keyboard shortcuts');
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
    if (!before) await checkStartup(origin);
    const workspaces = Array.from({ length: 10 }, (_, i) => ({ id: 'pier-' + i, title: 'Pier ' + i, team: [agent] }));
    await control({ method: 'navigation_workspaces', workspaces });
    await control({ method: 'navigation_topics', topics: [{ id: 'boat', title: 'Boat launch', workspace_id: 'pier-9' }] });
    await control({ method: 'order_as', operation_id: 'order-piers', ids: ['w1', ...workspaces.map(w => w.id)] });
    await check({ origin, topic: 'boat', shortTree: true }, 390, 'paper');
  });
  await fixture(['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], async ({ origin, agent }, control) => {
    await control({ method: 'owner_signal_preview', enabled: true });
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
  await fixture(['-IB', 'tests/fixtures/operator_delegation_401.py'], async ({ people, session, topic, operator }) => {
    const writer = await browser.newPage();
    try {
      writer.setDefaultTimeout(8000);
      await writer.goto(operator + '/?topic=' + topic);
      await writer.locator('body[data-ready=true]').waitFor();
      for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
        await writer.getByRole('button', { name: 'Post for the outcome owner' }).click();
        await writer.getByRole('button', { name: 'Start posting for Cynthia' }).click();
        await writer.locator('.operator-writing textarea').waitFor();
        await writer.locator('.operator-writing-close').click();
        await check({ origin: people, session, topic }, width, look);
      }
    } finally { await writer.close(); }
  });
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
