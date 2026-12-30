// Run this driver from the clean control or candidate checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['outline-rail.mjs', 'topic-navigation.mjs', 'person-pages.mjs', 'in-place-navigation.mjs', 'outline-dossiers.mjs']);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
await mkdir(out, { recursive: true });

async function check(width, look, strip) {
  const label = [engine, width, look, strip ? 'strip' : 'wide'].join('-');
  if (!new RegExp(filter).test(label)) return;
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', script, '--rail']);
  const fixture = fixtureControl(child);
  const report = { label, browser: browser.version(), errors: [], commands: [], reads: [], before };
  const openPage = async () => {
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 920 }, hasTouch: phone, isMobile: phone });
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => report.errors.push(String(error.stack || error)));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') {
        const { name, args } = request.postDataJSON();
        report.reads.push([name, request.headers()['x-aim-read-class'], args.workspace_id]);
      }
      if (new URL(request.url()).pathname === '/api/command') report.commands.push(request.postDataJSON().kind);
    });
    await page.addInitScript(({ look, strip }) => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
      // Exercise Ctrl selection as well as the native Mac modifier.
      if (look === 'paper' && strip) {
        Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' });
        Object.defineProperty(navigator, 'userAgentData', { value: undefined });
      }
      window.opened = [];
      const open = window.open.bind(window);
      window.open = (...args) => { window.opened.push(args); if (window.realTab) return open(...args); };
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', strip ? 'on' : '');
    }, { look, strip });
    return page;
  };
  const page = await openPage();
  const press = el => phone ? el.tap() : el.click();
  const shot = async name => {
    await page.screenshot({ path: join(out, label + '-' + name + '.png') });
    (report.layout ??= {})[name] = await page.evaluate(() => ({
      viewport: innerWidth, width: document.documentElement.scrollWidth, pan: scrollX,
      right: document.querySelector('#rail').getBoundingClientRect().right
    }));
    assert.equal(report.layout[name].pan, 0);
    assert.ok(report.layout[name].right <= width + 1);
  };
  const drawer = async () => {
    if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
  };
  const person = id => page.locator((strip ? '.person-tile' : '.person-row') + '[data-person-id="' + id + '"]');
  const tab = name => page.locator('#person-' + name);
  const openSheet = () => page.locator('#new-message-sheet[open] #inline-writing-body').waitFor();
  try {
    const data = await fixture.control({ method: 'ready' });
    await page.goto(data.origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.assets = await verifyPencilBuild(page, build);
    await drawer();
    const jordan = person('third');
    await jordan.waitFor();
    const topic = id => page.locator('#outline a.nav-item[data-topic-id="' + id + '"]');
    const disclosure = page.locator('#outline .ol-outcome[data-workspace-id="w1"] .ol-disclosure').first();
    if (await disclosure.isVisible() && await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
    await topic('t2').waitFor();
    const list = page.locator('#outline .ol-list');
    const entry = list.locator('[role=treeitem][tabindex="0"]:visible');
    const name = list.locator('.ol-name').first();
    const bubble = list.locator('.ol-conversation-control').first();
    const external = page.locator('#messages .message-card a[href^="https://example.org"]').first();
    await external.waitFor();
    assert.ok(await external.evaluate(el => el.matches(':any-link')));
    await page.evaluate(() => {
      window.railTest = { mutations: [], clicks: [] };
      new MutationObserver(entries => {
        for (const { target } of entries) if (target.matches('a')) window.railTest.mutations.push(target.className);
      }).observe(document.querySelector('#rail'), { subtree: true, attributes: true, attributeFilter: ['href'] });
      document.addEventListener('click', e => {
        const row = e.target.closest('#rail a, #rail [data-person-id]');
        if (row) window.railTest.clicks.push([row.dataset.href, e.detail]);
      }, true);
    });
    const inspect = async row => row.evaluate(el => ({
      class: el.className, href: el.getAttribute('href'), stored: el.dataset.href, native: !!el.closest(':any-link'),
      role: el.getAttribute('role'), tabIndex: el.tabIndex, focused: document.activeElement === el
    }));
    const tabKey = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
    const focusBefore = row => row.evaluate(el => {
      const stops = [...document.querySelectorAll('input, button, a, [tabindex], summary')].filter(
        row => row.tabIndex >= 0 && !row.disabled && row.offsetWidth && !row.closest('[inert]'));
      stops[stops.indexOf(el) - 1].focus();
    });
    report.rows = [];
    const preview = async row => {
      // KeyTree measures asynchronously inserted stars after paint, then
      // assigns their roles. Visibility alone can precede that update.
      const tree = await row.evaluate(el => el.closest('[role=tree]') !== null);
      if (tree) await row.and(page.locator('[role=treeitem]')).waitFor();
      if (!phone) await row.hover();
      const info = await inspect(row);
      report.rows.push(info);
      if (!before) {
        assert.equal(info.href, null);
        assert.equal(info.native, false);
        assert.ok(info.stored, JSON.stringify(info));
        if (tree) assert.equal(info.role, 'treeitem');
        else {
          assert.equal(info.role, 'link');
          assert.equal(info.tabIndex, 0);
        }
      }
    };
    await preview(topic('t2'));
    await preview(topic('t1'));
    const dossier = list.locator('.ol-dossier[data-dossier-id]').first();
    const note = list.locator('.ol-page[data-page-id="garden-note"]');
    for (const star of [dossier, note]) {
      await star.waitFor();
      await preview(star);
    }
    await preview(jordan);
    await preview(person('other-reader'));
    if (await name.isVisible()) await preview(name);
    if (await bubble.isVisible()) await preview(bubble);
    await shot('rail');
    if (!phone) {
      // A context menu may have offscreen measuring nodes. Compare the
      // visible menu bounds, opener URL and scroll position on both builds.
      await topic('t2').click({ button: 'right' });
      const option = page.locator('[data-menu-key="open-link-tab"]:visible').first();
      await option.waitFor();
      report.option = await option.boundingBox();
      assert.ok(report.option.x >= 0 && report.option.x + report.option.width <= width);
      await shot('topic-menu');
      await page.keyboard.press('Escape');
      await option.waitFor({ state: 'hidden' });
    }
    if (before) {
      assert.equal(report.rows[0].native, true);
      assert.equal(await jordan.getAttribute('data-href'), null);
      assert.equal(await person('other-reader').getAttribute('data-href'), null);
      assert.deepEqual(report.errors, []);
      return;
    }
    const middle = async (row, target, real = false) => {
      await page.evaluate(real => { window.realTab = real; window.opened = []; }, real);
      const tabPromise = real ? page.context().waitForEvent('page', { timeout: 7000 }) : null;
      await row.click({ button: 'middle' });
      if (real) {
        const other = await tabPromise;
        try {
          await other.waitForURL(url => url.search === target, { timeout: 7000 });
          assert.equal(await other.evaluate(() => window.opener), null);
        } finally { await other.close(); }
      }
      const opened = await page.evaluate(() => { window.realTab = false; return window.opened; });
      assert.deepEqual(opened, [[target, '_blank', 'noopener']]);
      (report.middle ??= []).push(target);
    };
    if (!phone) {
      await middle(jordan, '?person=third', !strip);
      await middle(person('other-reader'), '?topic=' + data.dm);
      await middle(topic('t2'), await topic('t2').getAttribute('data-href'));
      assert.equal(await entry.count(), 1);
      await page.bringToFront();
      // Enter from the preceding tab stop, as a keyboard user would.
      await focusBefore(entry);
      // The disclosure button has its own Tab stop (902), outside the
      // roving set of treeitems. Enter that set once, then use arrows.
      report.beforeTab = await page.evaluate(() => document.activeElement.className);
      assert.equal(await entry.evaluate(el => el === document.activeElement), false);
      await page.keyboard.press(tabKey);
      report.tab = await inspect(entry);
      assert.ok(report.tab.focused && !report.tab.native);
      await shot('tab');
      await topic('t2').focus();
      const key = await topic('t2').evaluate(el => {
        const rows = [...el.closest('[role=tree]').querySelectorAll('a.nav-item[data-topic-id]')].filter(a => a.offsetWidth);
        return rows.indexOf(el) < rows.indexOf(rows.find(a => a.dataset.topicId === 't3')) ? 'ArrowDown' : 'ArrowUp';
      });
      report.arrows = [];
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press(key);
        const current = await inspect(entry);
        assert.ok(current.focused && !current.native);
        report.arrows.push(current);
        if (current.stored?.startsWith('?topic=t3')) break;
      }
      assert.ok((await inspect(topic('t3'))).focused);
      await shot('arrow');
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.searchParams.get('topic') === 't3');
      assert.equal(await page.evaluate(() => window.railTest.clicks.at(-1)[1]), 0);
      await page.locator('body[data-ready=true]').waitFor();
      await topic('t3').and(page.locator('[aria-current=page]')).waitFor();
      const modifier = await page.evaluate(() => /Mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Meta' : 'Control');
      report.modifier = modifier;
      if (look === 'paper' && strip) assert.equal(modifier, 'Control');
      // On macOS, Ctrl + primary button is intercepted as a context click
      // even if navigator reports Linux. Dispatch that platform's click in DOM.
      if (look === 'paper' && strip) {
        report.ctrlClick = 'simulated';
        await topic('t2').dispatchEvent('click', { button: 0, ctrlKey: true, detail: 1 });
      } else await topic('t2').click({ modifiers: [modifier] });
      assert.equal(await topic('t2').getAttribute('aria-selected'), 'true');
      await topic('t3').click({ modifiers: ['Shift'] });
      assert.equal(await topic('t3').getAttribute('aria-selected'), 'true');
      assert.equal(await topic('t2').getAttribute('aria-selected'), 'true');
      await shot('selected');
      await page.keyboard.press('Escape');
      await topic('t2').click({ modifiers: ['Meta', 'Shift'] });
      await openSheet();
      await shot('pencil');
      await page.locator('#new-message-close').click();
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await page.locator('#new-message-sheet').evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
      const menu = key => page.locator('[data-menu-key="' + key + '"]:visible').first();
      await page.evaluate(() => { window.opened = []; });
      await topic('t2').click({ button: 'right' });
      await menu('open-link-tab').waitFor();
      await shot('menu');
      await menu('open-link-tab').click();
      report.menu = await page.evaluate(() => window.opened);
      assert.deepEqual(report.menu, [[await topic('t2').getAttribute('data-href'), '_blank', 'noopener']]);
      await topic('t2').click({ button: 'right' });
      await menu('copy').click();
      await page.waitForFunction(() => !!window.copied);
      report.copy = await page.evaluate(() => window.copied);
      assert.equal(report.copy, data.origin + '/?topic=t2');
      await topic('t2').click();
      await page.waitForURL(url => url.searchParams.get('topic') === 't2');
      await page.locator('body[data-ready=true]').waitFor();
      await topic('t2').and(page.locator('[aria-current=page]')).waitFor();
      const from = await topic('t3').boundingBox();
      const to = await list.locator('.ol-folder-name').filter({ hasText: 'Filing' }).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
      await page.mouse.move(to.x + to.width / 2 + 1, to.y + to.height / 2);
      const filed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'folder.place');
      await page.mouse.up();
      const response = await filed;
      report.filing = response.request().postDataJSON().args;
      assert.equal((await response.json()).status, 'committed');
      await shot('filed');
    }
    await jordan.evaluate(el => { window.jordan = el; });
    if (phone) await press(jordan);
    else {
      // A pointer gesture can leave DOM focus without a ring. Reach this
      // standalone People link using the keyboard, including WebKit's full Tab.
      await focusBefore(jordan);
      assert.equal((await inspect(jordan)).focused, false);
      await page.keyboard.press(tabKey);
      report.peopleFocus = await inspect(jordan);
      assert.ok(report.peopleFocus.focused, 'Tab reaches the People link');
      report.peopleRing = await jordan.evaluate(el => {
        const style = getComputedStyle(el);
        return el === document.activeElement && el.matches(':focus-visible') &&
          style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      });
      assert.ok(report.peopleRing, 'keyboard focus draws the People link ring');
      assert.equal(report.peopleFocus.native, false);
      await shot('people-ring');
      await page.keyboard.press('Enter');
    }
    const compose = page.locator('.person-message:enabled').filter({ hasText: 'Jordan' });
    await compose.waitFor();
    await press(tab('activity'));
    await drawer();
    await press(jordan);
    await compose.waitFor();
    assert.equal(await tab('messages').getAttribute('aria-selected'), 'true');
    assert.equal((await fixture.control({ method: 'people' })).third.dm_topic_id, null);
    await press(compose);
    const sheet = page.locator('#messages .dm-dock #inline-composer');
    await sheet.locator('#inline-writing-body[placeholder="Message Jordan"]:focus').waitFor();
    assert.equal(await page.locator('#new-message-sheet[open]').count(), 0);
    await sheet.locator('#inline-writing-body').fill('Garden notes');
    const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'message.send');
    await press(sheet.locator('#inline-send:enabled'));
    const receipt = await (await sent).json();
    assert.equal(receipt.status, 'committed');
    await page.locator('#messages .message-card[data-id="' + receipt.result.message_id + '"]').waitFor();
    const dm = (await fixture.control({ method: 'people' })).third.dm_topic_id;
    assert.ok(dm);
    await drawer();
    await page.waitForFunction(id => window.jordan.dataset.href === '?topic=' + id, dm);
    assert.ok(await jordan.evaluate(el => el === window.jordan));
    await preview(jordan);
    if (!phone) await middle(jordan, '?topic=' + dm, !strip);
    await shot('private');
    assert.deepEqual(await page.locator('#rail a[href]:visible').evaluateAll(all => all.map(a => a.className)), []);
    report.events = await page.evaluate(() => window.railTest);
    assert.deepEqual(report.events.mutations, []);
    assert.deepEqual(report.errors, []);
  } catch (error) {
    report.failure = String(error.stack ?? error);
    if (!page.isClosed()) report.debug = await page.evaluate(() => ({
      here: location.href, ready: document.body.dataset.ready, active: document.activeElement.className,
      opened: window.opened, events: window.railTest
    }));
    if (!page.isClosed()) {
      await page.screenshot({ path: join(out, label + '-failure.png') });
      await writeFile(join(out, label + '.html'), await page.content());
    }
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    await fixture.exit;
    await writeFile(join(out, label + '.json'), JSON.stringify(report, null, 2));
    console.log(label, report.failure ? 'failed' : 'passed', report.errors.slice(0,2));
  }
}
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    await check(width, look, true);
    await check(width, look, false);
  }
} finally { await browser.close(); }
