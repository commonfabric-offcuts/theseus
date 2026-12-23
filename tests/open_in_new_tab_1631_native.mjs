// Run against either checkout from its own root. Pass --before for the control.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { onMac } from '../web/writing-input.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2), before = flag === '--before';
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), before,
  build: pencilBuild(['outline-menus.mjs', 'message-palette.mjs', 'message-menu.mjs']), cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const workspace_id = 'trails-1631';
function committed(receipt) {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function check(browser, origin, look, width) {
  const touch = width === 390, key = engine + '-' + look + '-' + width;
  const context = await browser.newContext({ viewport: { width, height: touch ? 844 : 1024 }, hasTouch: touch,
    isMobile: touch, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  const page = await context.newPage(), pages = [];
  page.setDefaultTimeout(8000);
  context.on('page', tab => pages.push(tab));
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    window.opens = [];
    const open = window.open;
    window.open = function (...args) {
      window.opens.push({ args, active: navigator.userActivation?.isActive });
      return open.apply(this, args);
    };
  }, look);
  const menu = page.locator('.message-menu-list[role=menu]');
  const tree = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace_id + '"]');
  const topic = id => tree.locator('a.nav-item[data-topic-id="' + id + '"]');
  const press = row => touch ? row.tap() : row.click();
  const showRail = async () => {
    const opener = page.locator('#rail-open');
    if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await press(opener);
    const disclosure = tree.locator('.ol-disclosure').first();
    await disclosure.waitFor();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
    await topic('trails-plan').waitFor();
  };
  const showMenu = async row => {
    if (!touch) return row.click({ button: 'right' });
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const at = { pointerType: 'touch', isPrimary: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
    if (!before && engine === 'chromium') {
      // Releasing a hold over the newly opened sheet must not click the row under the finger.
      const input = await context.newCDPSession(page);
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
  const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png'), animations: 'disabled' });
  try {
    await page.goto(origin + '/?topic=trails-map');
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    report.served ??= await verifyPencilBuild(page, report.build);
    const original = page.url();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    for (const [name, row] of [
      ['header', page.locator('#topic-menu')],
      ['topic', topic('trails-plan')],
      ['outcome', tree.locator('a.ol-name')],
      ['conversation', tree.locator('a.ol-conversation-control')],
      ['star', tree.locator('a.ol-dossier[data-dossier-id]').first()],
    ]) {
      if (name !== 'header') await showRail();
      await row.waitFor();
      const href = name === 'header' ? '?topic=trails-map' : await row.getAttribute('data-href');
      assert.ok(href, name + ' must supply the new tab destination');
      const target = new URL(href, original).href;
      if (name === 'header') await press(row);
      else if (before && name === 'conversation') {
        assert.equal(await row.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))), true);
        assert.equal(await menu.count(), 0);
        report.cases.push({ key, name, target, missing: true });
        continue;
      } else await showMenu(row);
      await menu.waitFor();
      const action = menu.locator('[data-menu-key=open-link-tab]');
      if (before) {
        assert.equal(await menu.getByText('Open in new tab', { exact: false }).count(), 0);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        report.cases.push({ key, name, target, missing: true });
        continue;
      }
      await action.waitFor();
      const details = await action.evaluate(button => {
        const root = button.closest('[role=menu]');
        const box = button.getBoundingClientRect();
        return { first: root.querySelector('button') === button, label: button.firstChild.textContent,
          glyph: button.querySelector('.glyph')?.dataset.glyph, keys: button.querySelector('.menu-keys')?.textContent,
          divider: button.nextElementSibling?.getAttribute('role'), visible: box.left >= 0 && box.right <= innerWidth + 1 &&
            box.top >= 0 && box.bottom <= innerHeight + 1, overflow: root.scrollWidth - root.clientWidth };
      });
      assert.equal(details.first, true);
      assert.equal(details.label, 'Open in new tab');
      assert.equal(details.glyph, 'openpage');
      assert.equal(details.keys, touch ? undefined : '⌘-click');
      if (name !== 'conversation') assert.equal(details.divider, 'separator');
      assert(details.visible && details.overflow <= 1, JSON.stringify(details));
      if (name === 'topic' || name === 'header') assert.equal(await menu.locator('button').nth(1).evaluate(el => el.firstChild.textContent), 'Mark Done');
      await shot(name);
      const count = pages.length;
      const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 8000 }), press(action)]);
      await tab.waitForLoadState('domcontentloaded', { timeout: 8000 });
      await menu.waitFor({ state: 'hidden' });
      const calls = await page.evaluate(() => window.opens);
      assert.equal(calls.length, count + 1);
      const { args, active } = calls.at(-1);
      assert.deepEqual(args, [href, '_blank', 'noopener']);
      assert.equal(active, true);
      assert.equal(await tab.evaluate(() => window.opener), null);
      const landed = await tab.evaluate(() => performance.getEntriesByType('navigation')[0].name);
      assert.equal(landed, target);
      assert.equal(page.url(), original);
      assert.equal(pages.length, count + 1);
      assert.equal(context.pages().length, 2);
      report.cases.push({ key, name, details, original, target, landed, args, active });
      await tab.close();
      await page.bringToFront();
    }
    await showRail();
    const platform = await page.evaluate(() => navigator.userAgentData?.platform || navigator.platform);
    const modifier = onMac({ platform }) ? 'Meta' : 'Control';
    for (const id of ['trails-plan', 'trails-map']) {
      await topic(id).click({ modifiers: [modifier] });
      assert.equal(await topic(id).getAttribute('aria-selected'), 'true');
    }
    await showMenu(topic('trails-plan'));
    await menu.locator('[data-menu-key=topic-actions]').waitFor();
    assert.equal(await menu.getByText('Open in new tab', { exact: false }).count(), 0);
    await press(menu.locator('[data-menu-key=topic-actions]'));
    await page.getByRole('menu', { name: 'Topic actions', exact: true }).getByText('2 topics selected').waitFor();
    await menu.getByRole('status').waitFor({ state: 'hidden' });
    assert.equal(await menu.getByText('Open in new tab', { exact: false }).count(), 0);
    await shot('batch');
    assert.equal(page.url(), original);
    assert.equal(pages.length, before ? 0 : 5);
    report.cases.push({ key, name: 'batch', absent: true });
    console.log(key, 'all five menus checked');
  } catch (error) {
    console.error(key, page.url(), await menu.allTextContents());
    await shot('failure');
    throw error;
  } finally { await context.close(); }
}

let browser;
try {
  const { actor, origin } = await control({ method: 'ready' });
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Trail planning' }] }))[0]);
  const [plan] = (await control({ method: 'navigation_topics', topics: [
    { workspace_id, id: 'trails-plan', title: 'Campsite reservations' },
    { workspace_id, id: 'trails-map', title: 'Trail map' },
  ] })).map(committed);
  committed(await control({ method: 'stack_act', kind: 'message.star', sender: actor,
    message_id: plan.message_id, operation_id: 'trails-star', args: { starred: true } }));
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) await check(browser, origin, look, width);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
