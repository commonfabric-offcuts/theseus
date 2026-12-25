// Run from either checkout. Pass --before on the control to record its gestures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2), before = process.argv.includes('--before');
const build = pencilBuild(['menu-door.mjs', 'outline-rail.mjs', 'outline-menus.mjs', 'outcomes.mjs', 'soft-monograms.mjs', 'in-place-navigation.mjs', 'rails.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
await mkdir(out, { recursive: true });
const reports = [];

async function check(width) {
  const phone = width === 390, key = engine + '-' + width;
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const fixture = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  const log = { key, before, version: browser.version(), errors: [], steps: [], menus: [], tabs: [] };
  reports.push(log);
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => log.errors.push(error.message));
  const press = locator => phone ? locator.tap() : locator.click();
  const tile = id => page.locator('.ol-tile[data-workspace-id="' + id + '"]');
  const row = id => page.locator('a.ol-name[data-workspace-id="' + id + '"]');
  const home = id => page.locator('#workspaces a[data-workspace-id="' + id + '"]');
  const selected = () => page.locator('.ol-tile[aria-pressed=true]').evaluateAll(nodes => nodes.map(n => n.dataset.workspaceId).sort());
  const menu = page.getByRole('menu', { name: 'This outcome' });
  const action = name => menu.getByRole('menuitem', { name, exact: true });
  const shot = async name => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    log.steps.push(name);
  };
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    if (phone && !await page.locator('#rail.open').count()) await page.locator('#rail-open').tap();
    await row('school-yard').waitFor();
  };
  const gesture = async (opener, name) => {
    await opener.scrollIntoViewIfNeeded();
    const b = await opener.boundingBox();
    const x = Math.round(b.x + b.width / 2), y = Math.round(b.y + b.height / 2);
    const prior = page.url();
    if (!phone) await page.mouse.click(x, y, { button: 'right' });
    else if (engine === 'chromium') {
      const client = await page.context().newCDPSession(page);
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await page.waitForTimeout(620);
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await client.detach();
    } else {
      const touch = { pointerType: 'touch', isPrimary: true, pointerId: 9, clientX: x, clientY: y };
      await opener.dispatchEvent('pointerdown', touch);
      await page.waitForTimeout(580);
      await opener.dispatchEvent('pointerup', touch);
      if (!before) await opener.dispatchEvent('click', { button: 0, detail: 0 });
    }
    if (before) await page.waitForTimeout(300);
    else { await menu.waitFor(); assert.equal(page.url(), prior); }
    const labels = await menu.locator('[role=menuitem]').evaluateAll(nodes => nodes.map(n => n.dataset.menuKey));
    const box = await menu.boundingBox({ timeout: 250 }).catch(() => null);
    log.menus.push({ name, labels, x, y, box });
    if (name) await shot(name);
    if (before) {
      if (box) await page.keyboard.press('Escape');
      return;
    }
    assert.equal(await menu.count(), 1);
    assert.equal(await menu.evaluate(el => el.classList.contains('menu-sheet')), phone);
    assert.equal(labels[0], 'open-link-tab');
    assert.deepEqual(labels.slice(2, 4), ['new-topic', 'new-folder']);
    assert.ok(labels.includes('copy') && labels.includes('up') && labels.includes('down'));
    assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1);
    if (!phone) assert.ok(Math.abs(box.x - x) < 12 && Math.abs(box.y - y) < 12);
  };
  const paddingHold = async finish => {
    const name = row('school-yard'), padding = name.locator('..');
    assert.ok(await padding.evaluate(el => el.matches('.ol-row')));
    // Address the padding directly so touch hit testing cannot snap to the
    // adjacent link. Tab and Return still use the browser's keyboard path.
    const touch = { pointerType: 'touch', isPrimary: true, pointerId: 10 };
    await padding.dispatchEvent('pointerdown', touch);
    await menu.waitFor();
    await padding.dispatchEvent(finish === 'touchend' ? 'pointerup' : 'pointercancel', touch);
    const prevented = await padding.evaluate((node, type) =>
      !node.dispatchEvent(new Event(type, { bubbles: true, cancelable: type === 'touchend' })), finish);
    assert.equal(prevented, finish === 'touchend');
    await page.keyboard.press('Tab');
    await menu.waitFor({ state: 'detached' });
    await name.evaluate(el => {
      if (document.activeElement !== el) throw Error('Tab did not restore the name');
      el.addEventListener('click', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        el.dataset.activated = 'yes';
      }, { once: true, capture: true });
    });
    await page.keyboard.press('Enter');
    assert.equal(await name.evaluate(el => {
      const activated = el.dataset.activated;
      delete el.dataset.activated;
      return activated;
    }), 'yes', 'first Return reaches the name after ' + finish);
    log.steps.push('padding-' + finish + '-return');
  };
  const openTab = async expected => {
    const here = page.url();
    const [tab] = await Promise.all([page.context().waitForEvent('page'), press(menu.locator('[data-menu-key=open-link-tab]'))]);
    try {
      await tab.waitForURL(expected);
      assert.equal(await tab.evaluate(() => window.opener === null), true);
      log.tabs.push(tab.url());
      assert.equal(page.url(), here);
    } finally { await tab.close(); }
  };
  try {
    const { origin, agent } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'navigation_workspaces', workspaces: [
      { id: 'school-yard', title: 'School garden', team: [agent] },
      { id: 'harbor', title: 'Harbor cleanup', team: [agent] },
    ] });
    await fixture.control({ method: 'navigation_topics', topics: [
      { id: 'planting', workspace_id: 'school-yard', title: 'Spring planting' },
    ] });
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, phone ? 'black' : 'paper');
    await page.goto(origin + '/?topic=planting');
    await ready();
    await tile('harbor').waitFor();
    log.served = await verifyPencilBuild(page, build);
    await gesture(row('school-yard'), 'row');
    if (!before) {
      assert.ok(await action('Hide from rail').isDisabled());
      await openTab(new URL(await row('school-yard').getAttribute('data-href'), origin).href);
    }
    await gesture(tile('harbor'), 'initial');
    if (!before) {
      assert.deepEqual(await selected(), ['school-yard']);
      await openTab(new URL(await row('harbor').getAttribute('data-href'), origin).href);
      for (let i = 0; i < 2; i++) {
        await gesture(tile('harbor'));
        await press(action('Show in rail'));
        assert.equal(await page.locator('.ol-strip-tip').isVisible(), false);
        assert.deepEqual(await selected(), ['harbor', 'school-yard']);
        await gesture(row('harbor'), i ? undefined : 'stacked');
        await press(action('Hide from rail'));
        assert.deepEqual(await selected(), ['school-yard']);
      }
      await gesture(tile('school-yard'));
      assert.ok(await action('Hide from rail').isDisabled());
      await page.keyboard.press('Escape');
      if (phone) {
        await paddingHold('touchcancel');
        await paddingHold('touchend');
      }
    }
    await page.goto(origin + '/');
    await home('harbor').waitFor();
    await gesture(home('harbor'), 'home');
    if (!before) {
      await openTab(new URL('?workspace=harbor', origin).href);
      for (let i = 0; i < 2; i++) {
        await gesture(home('harbor'));
        await press(action('Show in rail'));
        await gesture(home('harbor'));
        await press(action('Hide from rail'));
      }
      await gesture(home('school-yard'));
      assert.ok(await action('Hide from rail').isDisabled());
      await page.keyboard.press('Escape');
      await gesture(home('harbor'));
      await press(action('Show in rail'));
      await gesture(home('school-yard'));
      await press(action('Rename…'));
      await page.waitForURL('**/?workspace=school-yard');
      await page.locator('#outcome-title-input').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#outcome-title-input').waitFor({ state: 'hidden' });
      log.steps.push('home-rename');
      await ready();
      await tile('harbor').waitFor();
      assert.deepEqual(await selected(), ['harbor', 'school-yard']);
      await page.locator('html').evaluate(el => delete el.dataset.oneOutcome);
      await tile('harbor').waitFor({ state: 'detached' });
      const disclosure = row('harbor').locator('..').locator('.ol-disclosure');
      for (let i = 0; i < 2; i++) {
        const expanded = await disclosure.getAttribute('aria-expanded') === 'true';
        await gesture(row('harbor'), i ? undefined : 'disclosure');
        await press(action(expanded ? 'Collapse' : 'Expand'));
        assert.equal(await disclosure.getAttribute('aria-expanded'), String(!expanded));
      }
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('#outcome-title-input:visible').count(), 0);
      log.steps.push('no-replay');
      // On a cold visit there is no previous outline. Delay its preference
      // read so a choice cannot accidentally run against uninitialized state.
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.goto(origin + '/');
        await home('harbor').waitFor();
        await gesture(home('harbor'));
        await press(action('Dim'));
        await gesture(home('harbor'));
        await press(action('Undim'));
        await gesture(home('harbor'));
        let release;
        const hold = new Promise(resolve => { release = resolve; });
        let preview = false;
        const intercept = async route => {
          const { name } = route.request().postDataJSON();
          if (name === 'unfollowed_outcomes') await hold;
          if (name === 'unfollow_preview') preview = true;
          await route.continue();
        };
        await page.route('**/api/view', intercept);
        const picker = page.locator('dialog.question-handover[open]');
        try {
          const blocked = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            request.postDataJSON().name === 'unfollowed_outcomes');
          await press(action('Unfollow…'));
          await blocked;
          await page.waitForURL('**/?workspace=harbor');
          await page.waitForTimeout(250);
          assert.equal(preview, false);
          assert.equal(await picker.count(), 0);
          release();
          await picker.waitFor();
          assert.equal(preview, true);
          if (!attempt) await shot('home-handover');
          await press(picker.getByRole('button', { name: 'Cancel' }));
          await picker.waitFor({ state: 'detached' });
          log.steps.push('home-dim-undim-unfollow-cancel');
        } finally {
          release();
          await page.unroute('**/api/view', intercept);
        }
      }
    }
    assert.deepEqual(log.errors, []);
    console.log(key, log.steps, log.tabs, log.menus.length);
  } catch (error) {
    console.error(key, page.url(), log.errors, log.steps, log.menus.at(-1));
    await shot('unexpected');
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}
try {
  await check(1280);
  await check(390);
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(reports, null, 2));
}
