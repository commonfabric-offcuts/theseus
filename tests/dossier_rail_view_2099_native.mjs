// Run the same driver in either checkout. Use --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
const before = mode === '--before';
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['dossier-calendar.mjs', 'open-dossiers.mjs', 'settings.css',
  ...before ? [] : ['dossier-rail-view.mjs']]);
const report = { engine, before, cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const selector = '#things .things-sec[data-key=dossiers]';
async function exercise(origin, look) {
  const id = 'garden-' + look;
  const destination = 'orchard-' + look;
  const [created, other] = await control({ method: 'navigation_topics', topics: [
    { id, title: 'Garden plans' }, { id: destination, title: 'Orchard plans' },
  ] });
  assert.equal(other.status, 'committed');
  assert.equal(created.status, 'committed');
  for (const body of ['Spring bulbs', 'Watering schedule']) {
    const result = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      sender: 'person', topic_id: id, whole_topic: true, body });
    assert.equal(result.status, 'committed', JSON.stringify(result.error));
  }

  async function device(width) {
    const phone = width === 390;
    const entry = { look, width, phase: 'initial', openings: [], writes: [] };
    report.cases.push(entry);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    page.on('pageerror', error => {
      // As in topic_opening_native, keep WebKit's departing-document read
      // diagnostics separately. A command error or a settled-page error fails.
      if (engine === 'webkit' && entry.phase.startsWith('reload ') &&
          error.message === '/' + new URL(origin).host + '/api/view due to access control checks.') {
        (entry.departureReads ??= []).push({ phase: entry.phase, message: error.message });
      } else report.errors.push({ look, width, phase: entry.phase, message: error.message });
    });
    const inFlight = new Set();
    page.on('request', request => {
      if (['/api/view', '/api/command'].includes(new URL(request.url()).pathname)) inFlight.add(request);
    });
    page.on('requestfinished', request => inFlight.delete(request));
    page.on('requestfailed', request => {
      if (inFlight.delete(request)) (entry.failures ??= []).push({ phase: entry.phase,
        name: request.postDataJSON()?.name ?? request.postDataJSON()?.kind, reason: request.failure()?.errorText });
    });
    // An earlier networkidle event says nothing about later live refreshes.
    async function settle() {
      await page.waitForLoadState('networkidle');
      const until = Date.now() + 9000;
      for (let quiet = 0; quiet < 2;) {
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done())));
        quiet = inFlight.size ? 0 : quiet + 1;
        assert.ok(Date.now() < until, 'reads did not finish');
      }
    }
    page.setDefaultTimeout(9000);
    await page.addInitScript(({ look, selector }) => {
      localStorage.setItem('theseus-look', look);
      window.framesSeen = [];
      function record() {
        const rail = document.querySelector(selector);
        const row = rail?.querySelector('[data-open-dossier]');
        if (row?.getClientRects().length && getComputedStyle(row).visibility === 'visible') {
          const layout = rail.querySelector('.dossier-calendar-heading') ? 'calendar' : 'list';
          if (window.framesSeen.at(-1) !== layout) window.framesSeen.push(layout);
        }
        requestAnimationFrame(record);
      }
      requestAnimationFrame(record);
    }, { look, selector });
    const press = node => phone ? node.tap() : node.click();
    const rail = page.locator(selector);
    const calendar = rail.getByRole('button', { name: 'Calendar', exact: true });
    const panel = page.locator('#settings-dialog');
    const group = panel.locator('[data-switch=dossierRailView]');
    const shot = name => page.screenshot({ path: join(out, [look, width, name].join('-') + '.png') });
    async function check(view) {
      assert.equal(await calendar.getAttribute('aria-pressed'), String(view === 'calendar'));
      assert.equal(await rail.locator('.dossier-calendar-heading').count() > 0, view === 'calendar');
      assert.equal(await rail.locator('[data-open-dossier]').count(), 3);
    }
    async function reveal() {
      if (phone && !await rail.isVisible()) await press(page.locator('#things-open'));
      await rail.waitFor();
      const toggle = rail.locator('.things-disclosure');
      if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
      await rail.locator('[data-open-dossier]').nth(2).waitFor();
    }
    async function open(view) {
      entry.phase = 'open ' + view;
      if (entry.openings.length) {
        await settle();
        entry.phase = 'reload ' + view;
        await page.reload();
        entry.phase = 'open ' + view;
      } else await page.goto(origin + '/?topic=' + id);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await reveal();
      await page.waitForFunction(() => window.framesSeen.length);
      await check(view);
      const frames = await page.evaluate(() => window.framesSeen);
      entry.openings.push({ view, frames });
      assert.deepEqual(frames, [view]);
      report.served ??= await verifyPencilBuild(page, build);
      await shot(view + '-' + entry.openings.length);
    }
    async function checkFooter() {
      entry.footer = [];
      for (const height of [900, 800, 480]) {
        await page.setViewportSize({ width, height });
        const geometry = await panel.locator('.settings-sidebar').evaluate(side => {
          const nav = side.querySelector('nav');
          const reset = side.querySelector('.prefs-footer button');
          const rect = reset.getBoundingClientRect();
          const bottom = side.getBoundingClientRect().bottom;
          const visible = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === reset;
          nav.scrollTop = nav.scrollHeight;
          const help = nav.querySelector('[data-section=Help]').getBoundingClientRect();
          const footer = side.querySelector('.prefs-footer').getBoundingClientRect();
          const pinned = Math.abs(footer.bottom - bottom) < 1 && reset.getBoundingClientRect().top === rect.top;
          const helpClear = help.top >= nav.getBoundingClientRect().top && help.bottom <= footer.top;
          return { height: innerHeight, visible, pinned, helpClear };
        });
        entry.footer.push(geometry);
        await settle();
        await shot('footer-' + height);
        await panel.locator('.settings-sidebar nav').evaluate(nav => { nav.scrollTop = 0; });
        if (!before) assert.deepEqual(geometry, { height, visible: true, pinned: true, helpClear: true });
      }
      await page.setViewportSize({ width, height: 900 });
    }
    async function settings(expected, next, effective) {
      entry.phase = 'settings ' + expected + ' to ' + next;
      if (phone) {
        await press(page.locator('#things-close'));
        await press(page.locator('#rail-open'));
      }
      await press(page.locator('#settings-open'));
      const section = panel.locator('[data-section="Side rail"]');
      if (await section.isVisible()) await press(section);
      if (!phone && !entry.footer) await checkFooter();
      if (before) {
        assert.equal(await group.count(), 0);
        await shot('setting-before');
      }
      else {
        await group.waitFor();
        assert.deepEqual(await group.locator('button').allTextContents(), ['Automatic', 'Calendar', 'List']);
        assert.equal(await group.locator('[aria-pressed=true]').getAttribute('data-value'), expected);
        assert.equal(await panel.locator('[data-pref=dim] + [data-pref=dossierRailView]').count(), 1);
        assert.match(await panel.locator('.prefs-footer').textContent(), /Kept on this device\. Dossier defaults sync across devices\./);
        assert.ok(await group.evaluate(el => el.getBoundingClientRect().right <= innerWidth &&
          [...el.children].every(b => b.getBoundingClientRect().height >= (innerWidth < 760 ? 44 : 24))));
        const marker = await page.evaluate(() => window.railDocument = Math.random());
        const [response] = await Promise.all([page.waitForResponse(r => r.url() === origin + '/api/command' &&
          r.request().postDataJSON().kind === 'dossier_rail_view.set'), press(group.locator('[data-value=' + next + ']'))]);
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
        assert.equal(receipt.result.view, next);
        entry.writes.push(receipt.result);
        await group.locator('[data-value=' + next + '][aria-pressed=true]').waitFor();
        assert.equal(await page.evaluate(() => window.railDocument), marker);
        await shot('setting-' + next);
      }
      await press(panel.locator('.settings-close:visible'));
      if (phone && await page.locator('#rail-close').isVisible()) await press(page.locator('#rail-close'));
      await reveal();
      await check(effective);
    }
    async function toggle(view, stored) {
      entry.phase = 'toggle ' + view;
      await press(calendar);
      await check(view);
      const keys = await page.evaluate(() => Object.entries(localStorage).filter(([key]) =>
        key.startsWith('theseus-dossier-calendar:')).map(([, choice]) => choice));
      assert.deepEqual(keys, stored ? [stored] : []);
    }
    async function saveDuringMove() {
      entry.phase = 'switch topics during save';
      const marker = await page.evaluate(() => window.railDocument = Math.random());
      let resume;
      const gate = new Promise(resolve => { resume = resolve; });
      const command = request => request.url() === origin + '/api/command' &&
        request.postDataJSON().kind === 'dossier_rail_view.set';
      const hold = async route => {
        if (command(route.request())) await gate;
        await route.continue();
      };
      await page.route('**/api/command', hold);
      try {
        await press(page.locator('#settings-open'));
        await press(panel.locator('[data-section="Side rail"]'));
        await Promise.all([page.waitForRequest(command), press(group.locator('[data-value=calendar]'))]);
        await press(panel.locator('.settings-close:visible'));
        await press(page.locator('#outline a.nav-item[data-topic-id="' + destination + '"]:visible').first());
        await rail.locator('[data-open-dossier="' + other.result.message_id + '"]').waitFor();
        assert.equal(await page.evaluate(() => window.railDocument), marker);
        assert.equal(await calendar.getAttribute('aria-pressed'), 'false');
        const reply = page.waitForResponse(response => command(response.request()));
        resume();
        const receipt = await (await reply).json();
        assert.equal(receipt.status, 'committed');
        entry.writes.push(receipt.result);
        await rail.locator('.dossier-calendar-heading').first().waitFor();
        assert.equal(await calendar.getAttribute('aria-pressed'), 'true');
        await press(page.locator('#settings-open'));
        await press(panel.locator('[data-section="Side rail"]'));
        assert.equal(await group.locator('[aria-pressed=true]').getAttribute('data-value'), 'calendar');
        await press(panel.locator('.prefs-footer button'));
        assert.equal(await group.locator('[aria-pressed=true]').getAttribute('data-value'), 'calendar');
        await press(group.locator('[data-value=automatic]'));
        await group.locator('[data-value=automatic][aria-pressed=true]').waitFor();
        await press(panel.locator('.settings-close:visible'));
        assert.equal(await calendar.getAttribute('aria-pressed'), 'false');
        entry.movedAndReset = true;
      } finally {
        resume();
        await page.unroute('**/api/command', hold);
      }
    }
    return { page, entry, open, settings, toggle, shot, saveDuringMove, settle };
  }
  const desk = await device(1280), phone = await device(390);
  try {
    await desk.open('list');
    await phone.open('list');
    if (before) {
      for (const d of [desk, phone]) {
        await d.settings(null, null, 'list');
        await d.toggle('calendar', 'calendar');
        await d.open('calendar');
      }
    } else {
      await desk.settings('automatic', 'calendar', 'calendar');
      await phone.open('calendar');
      await desk.open('calendar');
      await phone.toggle('list', 'list');
      await phone.open('list');
      await phone.settings('calendar', 'list', 'list');
      await phone.settings('list', 'calendar', 'list');
      await phone.open('list');
      await phone.toggle('calendar', null);
      await phone.settings('calendar', 'automatic', 'list');
      await desk.open('list');
      await desk.toggle('calendar', 'calendar');
      await desk.toggle('list', null);
      await desk.settings('automatic', 'calendar', 'calendar');
      await desk.settings('calendar', 'automatic', 'list');
      await desk.saveDuringMove();
    }
    for (const d of [desk, phone]) {
      await d.settle();
      d.entry.phase = 'passed';
    }
  } catch (error) {
    for (const d of [desk, phone]) await d.shot('failure').catch(() => {});
    throw error;
  } finally {
    for (const d of [desk, phone]) await d.page.close();
  }
}
try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) await exercise(origin, look);
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ ...report, stopped }, null, 2));
  assert.equal(stopped.code, 0, errors());
}
