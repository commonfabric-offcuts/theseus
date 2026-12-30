// Run from either checkout with the output directory, chromium|webkit and control|src.
// Use the real shell so the in-place navigation that replaces the brand is exercised.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, side = 'src'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['control', 'src'].includes(side));
const build = pencilBuild(['rail-drawer.mjs', 'rail-dense.css', 'aim.css', 'look-touch.css']);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = {};
let browser;

function geometry(rail) {
  const close = document.getElementById('rail-close');
  const css = getComputedStyle(rail);
  const box = node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  };
  return {
    viewport: [document.documentElement.clientWidth, document.documentElement.clientHeight], rail: box(rail), brand: box(rail.querySelector('.wordmark')),
    close: close?.getClientRects().length ? box(close) : null,
    background: css.backgroundColor, closeBackground: close && getComputedStyle(close).backgroundColor,
    inset: [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft].map(parseFloat),
    scrolling: [css.overflowX, css.overflowY, css.overscrollBehaviorY, css.touchAction],
    border: css.borderRightWidth, shadow: css.boxShadow, scroll: rail.scrollTop,
    overflow: rail.scrollWidth - rail.clientWidth,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    backdrop: !!document.getElementById('rail-backdrop').getClientRects().length,
    edge: document.elementFromPoint(document.documentElement.clientWidth - 2, innerHeight / 2)?.closest('#rail,#rail-backdrop')?.id,
    inert: document.getElementById('main').inert, locked: getComputedStyle(document.body).overflowY === 'hidden',
    focus: document.activeElement.closest('a[data-topic-id]')?.dataset.topicId ?? document.activeElement.id,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
  };
}

try {
  const { origin, agent, actor, instance_id } = await control({ method: 'ready' });
  const titles = ['Coastal trail', 'Local walks', 'School visits', 'Trail guides', 'Habitats', 'Public talks',
    'Campgrounds', 'Parks and gardens', 'Bridge repairs', 'Climbing days', 'Outreach', 'Lost and found',
    'Community day', 'Wildlife surveys', 'Historic maps', 'Seasonal closures', 'Trail markers', 'Coast watch',
    'Local cycling', 'Trip planning', 'Field notes', 'Signs and maps', 'Volunteer roster', 'Spring events'];
  const workspaces = titles.map((title, i) => ({ id: 'park-' + i, title, team: [agent], coordinator: agent }));
  for (const receipt of await control({ method: 'navigation_workspaces', workspaces })) assert.equal(receipt.status, 'committed');
  const topics = ['Trail conditions', 'Weekend route', 'Overnight permits', 'Gear checklist', 'Junction signs',
    'Oak Ridge crossing', 'Morning weather', 'Return shuttle'].map((title, i) => ({
    id: 'trail-' + i, title, participants: [agent], workspace_id: 'park-21',
  }));
  for (const receipt of await control({ method: 'navigation_topics', topics })) assert.equal(receipt.status, 'committed');
  browser = await driver[engine].launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const [width, look, spacing = 'regular'] of [
    [390, 'black'], [390, 'paper'], [320, 'paper', 'compact'], [760, 'black', 'roomy'],
    [761, 'black'], [768, 'paper'], [768, 'black'], [1280, 'paper'],
  ]) {
    const key = width + '-' + look, touch = width < 1280, phone = width <= 760;
    const full = phone && side === 'src';
    const context = await browser.newContext({ hasTouch: touch, isMobile: touch, reducedMotion: 'reduce',
      viewport: { width, height: width > 760 && touch ? 1024 : 844 }, colorScheme: look === 'paper' ? 'light' : 'dark' });
    await context.addInitScript(({ look, spacing, instance_id, actor }) => {
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), '{"park-21":true}');
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-rail-spacing', spacing);
    }, { look, spacing, instance_id, actor });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const rail = page.locator('#rail'), opener = page.locator('#rail-open'), close = page.locator('#rail-close');
    const at = id => rail.locator('#outline a[data-topic-id="' + id + '"]');
    const ready = async () => {
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      await page.evaluate(() => document.fonts.ready);
    };
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const shot = async label => {
      if ([390, 768].includes(width)) await page.screenshot({ path: join(output, key + '-' + label + '.png') });
    };
    const open = async () => {
      await opener.tap();
      await page.locator('#rail.open').waitFor();
      await at(new URL(page.url()).searchParams.get('topic')).waitFor();
      await settle();
      assert.equal(await opener.getAttribute('aria-expanded'), 'true');
    };
    const shut = async () => {
      await page.locator('#rail.open').waitFor({ state: 'detached' });
      assert.equal(await opener.getAttribute('aria-expanded'), 'false');
      assert.equal(await close.isVisible(), false);
      assert.equal(await page.locator('#main').evaluate(node => node.inert), false);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'rail-open');
    };
    const dismiss = async () => {
      if (full) await close.tap();
      else await page.locator('#rail-backdrop').tap({ position: { x: width - 8, y: 400 } });
      await shut();
    };
    try {
      await page.goto(origin + '/?topic=trail-0');
      await ready();
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await page.evaluate(() => matchMedia('(pointer:coarse)').matches), touch);
      assert.equal(await close.isVisible(), false);
      if (!touch) {
        assert.equal(await opener.isVisible(), false);
        assert.ok(await rail.isVisible());
        results[key] = { desktop: await rail.boundingBox() };
        continue;
      }
      await open();
      const initial = await rail.evaluate(geometry);
      const record = results[key] = { initial, spacing };
      console.log(key, JSON.stringify(initial));
      assert.equal(initial.focus, 'trail-0');
      assert.equal(initial.inert && initial.locked, true);
      assert.equal(initial.overflow, 0);
      assert.deepEqual(initial.scrolling, ['hidden', 'auto', 'contain', 'pan-y pinch-zoom']);
      if (phone) assert.equal(initial.pageOverflow, 0);
      assert.equal(initial.viewport[0], width);
      // Paper's docked rail is transparent. An open drawer floats over content
      // and must use the opaque page ground in both light and dark schemes.
      if (side === 'src') assert.match(initial.background, /^rgb\(/);
      if (look === 'paper') {
        const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        if (side === 'src') assert.equal(initial.background, await ground());
        await page.emulateMedia({ colorScheme: 'dark' });
        await settle();
        record.darkBackground = (await rail.evaluate(geometry)).background;
        if (side === 'src') {
          assert.equal(record.darkBackground, await ground());
          assert.notEqual(record.darkBackground, initial.background);
          assert.match(record.darkBackground, /^rgb\(/);
        }
        await page.emulateMedia({ colorScheme: 'light' });
        await settle();
      }
      assert.equal(initial.backdrop, !full);
      assert.equal(initial.edge, full ? 'rail' : 'rail-backdrop');
      if (full) {
        assert.deepEqual(initial.rail, { x: 0, y: 0, width, height: initial.viewport[1] });
        assert.equal(initial.border, '0px');
        assert.equal(initial.shadow, 'none');
        assert.equal(await rail.getByRole('button', { name: 'Close', exact: true }).count(), 1);
        assert.equal(initial.close.width, 44);
        assert.equal(initial.close.height, 44);
        assert.ok(Math.abs(initial.close.x + 44 + initial.inset[1] - width) < 1);
        assert.ok(Math.abs(initial.close.y - initial.inset[0]) < 1);
        assert.equal(initial.closeBackground, initial.background);
        assert.ok(await close.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.x + 22, rect.y + 22));
        }));
      } else {
        assert.equal(initial.close, null);
        assert.ok(Math.abs(initial.rail.width - Math.min(22 * initial.rem, width * .86)) < 1);
        assert.equal(initial.border, '1px');
        assert.notEqual(initial.shadow, 'none');
      }
      if (width === 390) {
        assert.ok(initial.scroll > 400);
        await shot('deep');
      }
      await rail.evaluate(node => { node.scrollTop = 0; });
      await settle();
      const top = record.top = await rail.evaluate(geometry);
      await shot('top');
      if (full) {
        assert.deepEqual(top.close, initial.close);
        assert.ok(Math.abs(top.brand.y + top.brand.height / 2 - top.close.y - 22) < 1);
        const notify = rail.locator('#notify');
        const wasHidden = await notify.evaluate(el => el.hidden);
        for (const hidden of [false, true]) {
          await notify.evaluate((el, hidden) => { el.hidden = hidden; }, hidden);
          assert.deepEqual((await rail.evaluate(geometry)).close, top.close);
          if (!hidden) assert.ok((await notify.boundingBox()).y >= top.close.y + 44);
        }
        await notify.evaluate((el, hidden) => { el.hidden = hidden; }, wasHidden);
        if (engine === 'chromium') {
          // Emulate a device with nonzero safe-area insets on all four sides.
          const session = await context.newCDPSession(page);
          await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, right: 30, bottom: 34, left: 28 } });
          await settle();
          const safe = record.safe = await rail.evaluate(geometry);
          assert.deepEqual(safe.inset, [47, 30, 34, 28]);
          assert.deepEqual(safe.close, { x: width - 30 - 44, y: 47, width: 44, height: 44 });
          assert.equal(safe.overflow, 0);
          await session.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
          await session.detach();
        }
      }
      await rail.evaluate(node => { node.scrollTop = 350; });
      await settle();
      const scrolled = record.scrolled = await rail.evaluate(geometry);
      assert.ok(scrolled.scroll >= 340 && scrolled.brand.y < 0);
      assert.deepEqual(scrolled.close, top.close);
      if (width === 390) await shot('scrolled');
      await dismiss();
      await shot('closed');
      await open();
      if (full) {
        await rail.locator('.wordmark').focus();
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'rail-close');
        assert.equal(await close.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
        await page.keyboard.press('Enter');
        await shut();
      } else await dismiss();
      await open();
      await page.keyboard.press('Escape');
      await shut();
      if (width === 390) {
        await open();
        const row = at('trail-7');
        await row.focus();
        await page.keyboard.press('Shift+F10');
        const sheet = page.locator('body > .message-menu-list.menu-sheet:visible');
        await sheet.waitFor();
        const above = await sheet.evaluate(node => {
          const { left, top, width, height } = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        });
        assert.ok(above);
        await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'hidden' });
        assert.equal(await opener.getAttribute('aria-expanded'), 'true');
        await row.tap();
        await page.waitForURL(url => url.searchParams.get('topic') === 'trail-7');
        await ready();
        assert.equal(await opener.getAttribute('aria-expanded'), 'false');
        await open();
        assert.equal((await rail.evaluate(geometry)).focus, 'trail-7');
        await dismiss();
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      await page.screenshot({ path: join(output, key + '-failure.png') });
      console.error(key, faults, JSON.stringify(await rail.evaluate(geometry)));
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
