// Use the real browser cache. Playwright routing turns it off.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { pieces } from './src/pieces.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_CONTROL } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

function beforeOpening({ hold, holdStamp, missing }) {
  if (missing) {
    const entries = performance.getEntriesByName.bind(performance);
    performance.getEntriesByName = (url, type) => url === missing ? [] : entries(url, type);
  }
  const append = document.head?.append ?? Element.prototype.append;
  const test = window.hints = { started: [], done: [], failure: [], max: 0, active: 0 };
  Element.prototype.append = function(...nodes) {
    const [link] = nodes;
    if (this === document.head && link instanceof HTMLLinkElement && ['modulepreload', 'preload'].includes(link.rel)) {
      if (hold || (holdStamp && link.href.includes('/b/' + holdStamp + '/'))) return;
      test.started.push({ name: link.href.split('/').at(-1), rel: link.rel, as: link.as,
        priority: link.getAttribute('fetchpriority'), ready: !!document.querySelector('#reply[data-journal=ready]'),
        painted: !!document.querySelector('#messages .message-card')?.getClientRects().length });
      test.max = Math.max(test.max, ++test.active);
      link.addEventListener('load', () => { test.active--; test.done.push(link.href); }, true);
      link.addEventListener('error', () => { test.active--; test.failure.push(link.href); }, true);
    }
    return append.apply(this, nodes);
  };
}

const views = {
  Team: ['.topic-tabs .open-team', '#team-list .team-rows'],
  Knowledge: ['.topic-tabs [data-knowledge]', '#knowledge h1'],
  Pinned: ['#open-pins', '#pins-gallery:visible, dialog.pins-gallery[open]'],
  Reader: ['[role=menu] [data-command=reader]', 'dialog.room[open] .room-side textarea'],
  Edit: ['dialog.room[open] .room-edit-button', '.room-edit textarea'],
  Space: [null, 'dialog.room[open] .room-side textarea'],
  Menu: [null, '[role=menu] [data-command=reader]'],
  'Topic menu': ['#outline a[data-topic-id=dock]', '[role=menu] [data-command=state]:not([aria-disabled=true])'],
  Reactions: ['.message-bar [data-action=react]', '.emoji-picker-browse button:first-of-type'],
  Threads: ['#thread-heading [aria-controls=all-threads]:visible, #phone-nav [aria-controls=all-threads]:visible',
    '#all-threads:not([aria-busy=true]) a[data-thread-id]'],
  'Team cards': ['#team-list a[href*="view=agents"]', '#clew-team-cards .clew-agent-cards'],
  'New topic': ['#topic-form button[type=submit]', '#topic-name'],
  Summary: ['#outcome-name', '#summary > p'],
  Picture: ['button.message-picture', 'dialog.picture-viewer[open]'],
  Settings: ['#you', '#settings:visible'],
  Search: ['#clew-search', 'dialog[aria-label=Search][open]'],
  'For you': ['#for-you', '#for-you-dialog[open]'],
};
async function exercise(browser, engine, width, mode, name) {
  const phone = width === 390, errors = [], rejected = [];
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, isMobile: phone, hasTouch: phone });
  const get = css => page.locator(css);
  const press = node => phone ? node.tap() : node.click();
  const ready = get('#reply[data-journal=ready] textarea');
  const prompt = get('.piece-failure');
  const [button, opened] = views[name];
  const dockWrites = [];
  if (name === 'Topic menu') page.on('request', request => {
    if (request.url() !== board.origin + '/api/command') return;
    const { kind, target } = request.postDataJSON();
    if (target?.topic_id === 'dock') dockWrites.push(kind);
  });
  page.setDefaultTimeout(4500);
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() === 404) rejected.push(response.url()); });
  try {
    await change('before');
    await page.addInitScript(beforeOpening, { hold: mode !== 'warm' });
    await page.goto(board.origin + '/clew/?topic=orchard&message=' + board.thread);
    await ready.waitFor({ state: 'attached' });
    await get('#outline [data-topic-id=orchard]').waitFor({ state: 'attached' });
    if (mode === 'warm') {
      await page.waitForFunction(n => hints.done.length === n || hints.failure.length, pieces.length);
      const result = await page.evaluate(() => hints);
      assert.deepEqual(result.failure, []);
      assert.deepEqual(result.started.map(x => x.name), pieces);
      assert.equal(result.max, 1);
      assert(result.started.every(x => x.painted && x.ready && x.priority === 'low' &&
        (x.name.endsWith('.mjs') ? x.rel === 'modulepreload' : x.rel === 'preload' && x.as === 'style')));
    }
    await ready.fill('My unsent reply for ' + name);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(async () => { await document.fonts.ready; scrollTo(0, 120); });
    const old = await page.evaluate(() => [performance.timeOrigin, document.getElementById('messages').dataset.threadId, scrollY]);
    const target = name === 'Reactions' ? board.thread : board.own;
    const card = get('.message-card[data-id="' + target + '"]');
    const focus = () => card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    const showMenu = async () => { await focus(); await page.keyboard.press('Shift+F10'); };
    if (['Reader', 'Edit'].includes(name)) {
      await showMenu();
      await get(views.Reader[0]).waitFor();
    }
    if (name === 'Edit') {
      await press(get(views.Reader[0]));
      await get(views.Reader[1]).waitFor();
    }
    if (name === 'Reactions') {
      await focus();
      await get(button).waitFor();
    }
    if (name === 'Team cards') {
      await press(get(views.Team[0]));
      await get(button).first().waitFor();
    }
    if (name === 'For you' && phone) await ready.press('Escape');
    if (phone && ['Settings', 'New topic', 'Summary', 'Topic menu'].includes(name)) {
      await press(get('#phone-nav [aria-controls=topic-panel]'));
    }
    if (name === 'Topic menu') {
      // The selected sidebar outcome and the draft's topic are independent.
      await press(get('[data-outcome=east]'));
      await get(button).waitFor();
    }
    const title = ['New orchard', engine, width, mode].join(' ');
    if (name === 'New topic') {
      // Keep reading Orchard while creating a folder in another outcome.
      if (mode === 'early') {
        await press(get('[data-outcome=east]'));
        await get('#outcome-name[data-workspace-id=east]').waitFor({ state: 'attached' });
      }
      await press(get('#new-topic'));
      if (mode === 'early') await press(get('#topic-form [value=folder] + span'));
      await get('#topic-name').fill(title);
    }
    if (mode === 'superseded' || mode === 'repeat') {
      // Hold the same file through either a second activation or a new view.
      const held = page.waitForRequest('**/for-you.mjs');
      const release = Promise.withResolvers();
      await page.route('**/for-you.mjs', async route => {
        await release.promise;
        if (mode === 'repeat') await route.continue();
        else await route.fulfill({ status: 404, body: '' });
      });
      const activate = key => phone ? get(button).tap() : get(button).press(key);
      try {
        await activate('Enter');
        await held;
        if (mode === 'repeat') await activate('Space');
        else {
          await focus();
          await page.keyboard.press('Space');
          await get(views.Reader[1]).waitFor();
        }
      } finally { release.resolve(); }
      await get('#for-you[aria-busy]').waitFor({ state: 'detached' });
      if (mode === 'repeat') await get(opened).waitFor();
      else {
        await page.waitForLoadState('networkidle');
        assert(await get(views.Reader[1]).isVisible());
      }
      assert.equal(await prompt.count(), 0);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ engine, width, mode, name, phone }));
      return;
    }
    if (mode === 'transient') await change('before ' + (name === 'Pinned' ? 'pinned-pieces' : 'team') + '.css');
    else await change('after');
    if (name === 'Space') { await focus(); await page.keyboard.press('Space'); }
    else if (name === 'Menu') await showMenu();
    else if (name === 'Topic menu') await get(button).press('Shift+F10');
    else await press(get(button).first());
    if (CLEW_CONTROL) {
      await get('#reader-status').filter({ hasText: 'Try again' }).waitFor();
      assert.equal(await prompt.count(), 0);
    } else if (mode === 'transient') {
      await prompt.filter({ hasText: 'Try again' }).waitFor();
      assert.equal(await prompt.getByText('Reload', { exact: true }).count(), 0);
      await change('before');
      await press(get(button));
      await get(opened).first().waitFor();
    } else if (mode === 'warm') {
      if (name === 'New topic') await get('#topic-title').filter({ hasText: title }).waitFor();
      else await get(opened).first().waitFor();
      assert.deepEqual(rejected, []);
      assert.equal(await prompt.count(), 0);
    } else {
      await prompt.waitFor();
      const label = { Space: 'Reader', Menu: 'the menu', 'Topic menu': 'the menu', Picture: 'the picture' }[name] ?? name;
      assert.equal(await prompt.locator('span').textContent(), 'Clew was updated. Reload to open ' + label + '.');
      assert.equal(await page.evaluate(() => performance.timeOrigin), old[0]);
      assert(rejected.some(url => url.includes('/b/' + board.before + '/')));
      const reload = prompt.getByRole('button', { name: 'Reload' });
      const bounds = await prompt.boundingBox();
      assert(bounds.x >= 8 && bounds.x + bounds.width <= width - 8);
      assert(await reload.evaluate(button => button.offsetHeight >= 44 && button.scrollWidth === button.clientWidth &&
        getComputedStyle(button).whiteSpace === 'nowrap'));
      if (CLEW_PICTURES && ['Team', 'Knowledge', 'Pinned', 'Topic menu'].includes(name)) {
        await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, name.replace(' ', '-')].join('-') + '.png') });
      }
      if (name === 'Team' || name === 'Knowledge') {
        await page.evaluate(() => scrollTo(0, 150));
        await page.waitForFunction(() => scrollY > 100);
      }
      const beforeReload = await page.evaluate(() => ({ y: scrollY, first: history.state?.clew }));
      await Promise.all([page.waitForEvent('domcontentloaded'), press(reload)]);
      await get(opened).first().waitFor();
      if (name === 'Pinned') {
        const title = get('#pins-topic-title');
        assert(await title.evaluate(node => node === document.activeElement &&
          getComputedStyle(node).outlineStyle === 'none' && getComputedStyle(node).boxShadow === 'none'));
        if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, 'Opened'].join('-') + '.png') });
      }
      assert.notEqual(await page.evaluate(() => performance.timeOrigin), old[0]);
      assert((await get('script[type=module]').getAttribute('src')).includes(board.after));
      if (name === 'New topic') {
        assert.equal(await get('#topic-name').inputValue(), title);
        assert(await get('#topic-form [value=folder]').isChecked());
        assert.equal(await get('#outcome-name').getAttribute('data-workspace-id'), 'east');
      }
      if (name === 'Summary') await page.goBack();
      await ready.waitFor({ state: 'attached' });
      assert.equal(await ready.inputValue(), 'My unsent reply for ' + name);
      assert.equal(await get('#messages').getAttribute('data-thread-id'), old[1]);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const next = await page.evaluate(() => ({ y: scrollY, first: history.state?.clew }));
      const expectedY = name === 'Summary' ? old[2] : beforeReload.y;
      assert(Math.abs(next.y - expectedY) < 3, JSON.stringify({ old, beforeReload, next }));
    }
    if (name === 'Topic menu') {
      assert.equal(await get('#outcome-name').getAttribute('data-workspace-id'), 'east');
      assert.equal(new URL(page.url()).searchParams.get('topic'), 'orchard');
      assert.equal(await get(opened).textContent(), 'Mark done');
      assert(await get(button).isVisible());
      if (CLEW_PICTURES && mode === 'early') {
        await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-restored.png') });
      }
      await page.keyboard.press('Escape');
      assert(await get(button).evaluate(row => row === document.activeElement));
      assert.deepEqual(dockWrites, []);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, mode, name, phone, y: old[2], control: !!CLEW_CONTROL }));
  } catch (error) {
    console.error({ engine, width, mode, name, errors, rejected, diagnostic: await page.evaluate(() => ({
      status: document.getElementById('reader-status')?.textContent, prompt: document.querySelector('.piece-failure')?.textContent,
      ready: document.getElementById('reply')?.dataset.journal, started: hints.started.length, done: hints.done.length,
      failures: hints.failure, y: scrollY,
      pictures: [...document.querySelectorAll('.message-picture')].map(x => x.outerHTML.slice(0, 150)).join(),
      panel: document.getElementById('clew')?.dataset.panel, dialog: document.querySelector('dialog[open]')?.className,
    })) });
    throw error;
  } finally { await page.close(); }
}

// Refuse the new app on exactly one side of Reload. A successful warm-up
// must work without the server, and a failed one must allow a normal request.
async function checkReload(browser, width, drop) {
  const phone = width === 390, errors = [], sends = [];
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, isMobile: phone, hasTouch: phone });
  page.setDefaultTimeout(6000);
  const press = node => phone ? node.tap() : node.click();
  const app = board.origin + '/b/' + board.after + '/app.mjs';
  const ready = page.locator('#reply[data-journal=ready] textarea');
  const appFailed = drop === 'app.mjs';
  const draft = ['Recovered draft', browser.browserType().name(), width, drop].join(' ').trim();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === board.origin + '/api/command' && request.postDataJSON().kind === 'message.send') sends.push(request);
  });
  async function opening(navigate, stamp) {
    const [response] = await Promise.all([page.waitForResponse(r => r.url() === board.origin + '/api/command' &&
      r.request().postDataJSON().args?.records?.some(row => row.kind === 'topic_open' && row.opening === 'cold')), navigate()]);
    assert.equal((await response.json()).status, 'committed');
    const row = response.request().postDataJSON().args.records.find(row => row.kind === 'topic_open');
    assert.equal(row.startup.build, stamp);
    return row.startup.app.transfer_bytes;
  }
  try {
    await change('before');
    // Keep the old lazy pieces cold. In one trial also remove the old
    // script's timing entry, without hiding the one on the next load.
    await page.addInitScript(beforeOpening, { holdStamp: board.before,
      missing: appFailed ? board.origin + '/b/' + board.before + '/app.mjs' : null });
    const first = await opening(() => page.goto(board.origin + '/clew/?topic=orchard&message=' + board.thread), board.before);
    if (appFailed) assert.equal(first, null);
    else assert(first > 0);
    const assets = await page.evaluate(() => ['app.mjs', ...Array.from(document.querySelectorAll(
      'head link[rel=stylesheet]'), link => link.href.split('/').at(-1))]);
    await ready.fill(draft);
    await change(drop ? 'after ' + drop : 'after');
    await press(page.locator(views.Team[0]));
    const reload = page.locator('.piece-failure').getByRole('button', { name: 'Reload' });
    await reload.waitFor();
    await page.waitForFunction(n => hints.done.length + hints.failure.length >= n, assets.length);
    const hints = await page.evaluate(() => window.hints);
    assert.deepEqual(hints.failure, drop ? [new URL(drop, app).href] : []);
    assert.deepEqual([...hints.done, ...hints.failure].sort(), assets.map(file => new URL(file, app).href).sort());
    assert.equal(hints.started.length, assets.length);
    assert(hints.started.every(h => h.priority === 'low' &&
      (h.name === 'app.mjs' ? h.rel === 'modulepreload' : h.rel === 'preload' && h.as === 'style')));
    assert(await page.locator('#load-error').isHidden());
    await change(appFailed ? 'after' : 'after app.mjs');
    const next = await opening(() => press(reload), board.after);
    if (appFailed) assert(next > 0);
    else assert.equal(next, 0);
    await page.locator(views.Team[1]).waitFor();
    assert(await page.evaluate(() => [...document.styleSheets].some(sheet =>
      sheet.href?.endsWith('/reply.css') && sheet.cssRules.length > 0)));
    await press(page.locator('#team-list .open-feed'));
    assert.equal(await ready.inputValue(), draft);
    assert.equal(sends.length, 0);
    if (drop) {
      await ready.press('Meta+Enter');
      await page.locator('#messages .message-words').getByText(draft, { exact: true }).waitFor();
      assert.equal(sends.length, 1);
      const receipt = await sends[0].response();
      assert.equal((await receipt.json()).status, 'committed');
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: browser.browserType().name(), width, mode: 'prefetch', drop, first, next, sends: sends.length }));
  } finally { await page.close(); }
}

const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-release.py', import.meta.url)),
  fixture, checkout, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
let board;
async function change(command) {
  host.stdin.write(command + '\n');
  assert.deepEqual(await read(), [board[command.split(' ')[0]], board.original]);
}
try {
  board = await read();
  assert.match(board.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(board.instance, /^synthetic-/);
  assert.notEqual(board.before, board.after);
  const names = process.env.CLEW_CASES?.split(',') ?? (CLEW_CONTROL ? ['Team', 'Knowledge'] : Object.keys(views));
  async function walk(check) {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
      try {
        for (const width of [1280, 390]) {
          if (process.env.CLEW_WIDTH && Number(process.env.CLEW_WIDTH) !== width) continue;
          await check(browser, width);
        }
      } finally { await browser.close(); }
    }
  }
  await walk(async (browser, width) => {
    for (const name of names) {
      const modes = ['early'];
      if (!CLEW_CONTROL) modes.push('warm');
      if (!CLEW_CONTROL && name === 'For you') modes.push('superseded', 'repeat');
      if (!CLEW_CONTROL && ['Team', 'Pinned'].includes(name)) modes.push('transient');
      for (const mode of modes) {
        try { await exercise(browser, browser.browserType().name(), width, mode, name); }
        catch (error) { console.error(error.stack); process.exitCode = 1; }
      }
    }
  });
  // Sending adds replies to the shared thread. Keep the original cards in
  // the opening window until every existing exercise has used them.
  if (!CLEW_CONTROL && names.includes('Team')) {
    await walk(async (browser, width) => {
      for (const drop of ['', 'app.mjs', 'reply.css']) await checkReload(browser, width, drop);
    });
  }
} finally {
  if (!host.stdin.destroyed) host.stdin.end('stop\n');
  assert.equal((await exited)[0], 0);
}
