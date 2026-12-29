// Run from the checkout to test with AIM_CHROME, AIM_PLAYWRIGHT_CORE and
// PLAYWRIGHT_BROWSERS_PATH set: node tests/dossier_switch_1984_native.mjs OUT
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const out = process.argv[2];
await mkdir(out, { recursive: true });
assert.match(process.env.AIM_CHROME, /Google Chrome for Testing/);
const pw = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['open-dossiers.mjs', 'in-place-navigation.mjs']);
const report = { build, cases: [] };
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const home = { id: 't-' + '1'.repeat(32), title: 'Garden projects' };
const away = { id: 't-' + '2'.repeat(32), title: 'River surveys' };

async function seed(actor) {
  const topics = [home, away];
  for (const answer of await control({ method: 'navigation_topics', topics })) assert.equal(answer.status, 'committed');
  // Separate person-authored roots keep the lists long. Archived roots make
  // the outer rail overflow independently of the open list on desktop.
  let serial = 0;
  for (const topic of topics) {
    const topic_id = topic.id;
    for (let i = 1; i < 40; i++) {
      const answer = await control({ method: 'agent_message', operation_id: 'root-' + ++serial,
        sender: 'person', topic_id, whole_topic: true, body: topic.title + ' note ' + i });
      assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
      if (i <= 16) {
        const { message_id, seq: through } = answer.result;
        const archived = await control({ method: 'stack_act', operation_id: 'archive-' + ++serial,
          kind: 'stack.aside', sender: actor, topic_id, message_id, args: { through } });
        assert.equal(archived.status, 'committed', JSON.stringify(archived.error));
      }
    }
    const view = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers', args: { topic_id, limit: 40 } });
    topic.ids = view.items.map(row => row.root_id);
    assert.equal(topic.ids.length, 24);
  }
}

// Keep references to both outgoing lists, including a popup the shell can
// detach. Hold only the next import for one paint so a quick refill cannot
// conceal stale rows. This is a rendering check, not a timing measurement.
async function observeSwitch() {
  const src = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
  const { shell } = await import(new URL('in-place-navigation.mjs', src));
  const rail = document.querySelector('#things'), list = rail.querySelector('.open-dossiers-list');
  const popup = document.querySelector('#open-dossiers-popup'), box = popup.querySelector('.open-dossiers-list');
  const shelf = rail.querySelector('.archive-shelf-head');
  const count = el => el.querySelectorAll('[data-open-dossier]').length;
  const sample = () => ({
    sameRail: rail === document.querySelector('#things'), outer: rail.scrollTop, inner: list.scrollTop,
    preview: document.documentElement.hasAttribute('data-topic-preview'), listShown: !!list.getClientRects().length,
    shelfY: shelf.isConnected ? shelf.getBoundingClientRect().top : null,
    shelfVisible: shelf.isConnected && getComputedStyle(shelf).visibility === 'visible' && !!shelf.getClientRects().length,
    rows: count(list), mountedRows: count(rail), popupRows: count(popup), popupOpen: popup.open, popupTop: box.scrollTop,
    sheetOpen: document.documentElement.hasAttribute('data-things-open'),
  });
  const trace = window.dossierSwitch = {};
  // Preview CSS may hide the list and clamp its offset before retire().
  // Record the scroll owners when Back starts as well as at retirement.
  const popstate = shell.popstate;
  shell.popstate = function (event) {
    this.popstate = popstate;
    trace.traversal = sample();
    return popstate.call(this, event);
  };
  // The shelf belongs to the outgoing page. Sample it after the real clear
  // and again after pagehide, when it may already have left the rail.
  const retire = shell.page.retire;
  shell.page.retire = function (...args) {
    trace.atRetire = sample();
    const value = retire.apply(this, args);
    trace.retired = sample();
    return value;
  };
  const load = shell.load;
  shell.load = async function (...args) {
    this.load = load;
    trace.empty = sample();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    trace.frame = sample();
    return load.apply(this, args);
  };
}

async function checkRows(page, selector, topic) {
  await page.waitForFunction(({ selector, n }) => document.querySelectorAll(selector + ' [data-open-dossier]').length === n,
    { selector, n: topic.ids.length });
  const ids = await page.locator(selector + ' [data-open-dossier]').evaluateAll(rows => rows.map(el => el.dataset.openDossier));
  assert.deepEqual(ids, topic.ids);
}

async function exercise(page, { origin, instance_id, actor }, result) {
  const phone = result.width === 390, popup = result.mode === 'popup';
  const ready = topic => page.locator('body[data-ready=true] #topic-title').filter({ hasText: topic.title }).waitFor();
  const openPopup = async topic => {
    await page.locator('#open-dossiers-count').click();
    await checkRows(page, '#open-dossiers-popup[open]', topic);
  };
  await page.addInitScript(({ instance_id, actor }) => sessionStorage.setItem(
    'aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true })), { instance_id, actor });
  await page.goto(origin + '/?topic=' + home.id);
  await ready(home);
  await verifyPencilBuild(page, build);
  if (phone) await page.locator('#rail-open').tap();
  const link = page.locator('#outline a[data-topic-id="' + away.id + '"]:visible').first();
  if (phone) await link.tap();
  else await link.click();
  await ready(away);
  if (phone) await page.locator('#things-open').tap();
  await checkRows(page, '#things', away);
  const rail = page.locator('#things');
  const shelf = rail.locator('.archive-shelf-head');
  const scroll = async topic => {
    await shelf.waitFor();
    if (!phone) {
      const archived = shelf.locator('[aria-label="Archived"]');
      if (await archived.getAttribute('aria-expanded') === 'false') await archived.click();
      await rail.locator('.shelf-dossier').first().waitFor();
    }
    if (popup) await openPopup(topic);
    const before = await rail.evaluate((rail, phone) => {
      const list = rail.querySelector('.open-dossiers-list');
      list.scrollTop = 180;
      rail.scrollTop = phone ? rail.scrollHeight : 90;
      const box = document.querySelector('#open-dossiers-popup[open] .open-dossiers-list');
      if (box) box.scrollTop = 160;
      return { outer: rail.scrollTop, inner: list.scrollTop, popupTop: box?.scrollTop ?? 0 };
    }, phone);
    assertScrolled(before);
    return before;
  };
  function assertScrolled(state) {
    assert.ok(state.outer > 0, 'source rail must be scrolled');
    if (phone) assert.equal(state.inner, 0, 'the sheet owns scrolling on a phone');
    else assert.ok(state.inner > 0, 'source list must be scrolled');
    if (popup) assert.ok(state.popupTop > 0, 'source popup must be scrolled');
  }
  const arrival = async (topic, state) => {
    await ready(topic);
    if (phone) await page.locator('#things-open').tap();
    await checkRows(page, '#things', topic);
    await shelf.waitFor();
    Object.assign(state, await rail.evaluate(rail => ({
      outer: rail.scrollTop, inner: rail.querySelector('.open-dossiers-list').scrollTop,
      shelfY: rail.querySelector('.archive-shelf-head').getBoundingClientRect().top,
      popupOpen: document.querySelector('#open-dossiers-popup').open,
    })));
    assert.equal(state.inner, 0);
    assert.equal(state.outer, 0);
    assert.equal(state.popupOpen, false);
    if (popup) {
      await openPopup(topic);
      state.popupTop = await page.locator('#open-dossiers-popup .open-dossiers-list').evaluate(el => el.scrollTop);
      assert.equal(state.popupTop, 0);
      await page.keyboard.press('Escape');
      await page.locator('#open-dossiers-popup[open]').waitFor({ state: 'detached' });
    }
  };

  // Back switches topics without an outside click dismissing the popup.
  result.before = await scroll(away);
  await page.evaluate(observeSwitch);
  await page.goBack();
  await ready(home);
  Object.assign(result, await page.evaluate(() => window.dossierSwitch));
  assertScrolled(result.traversal);
  assert.ok(result.traversal.shelfVisible && result.traversal.shelfY > 0 && result.traversal.shelfY < result.height);
  if (result.atRetire.listShown) assertScrolled(result.atRetire);
  else assert.ok(result.atRetire.preview && !result.atRetire.shelfVisible, 'preview hides the outgoing rail');
  assert.equal(result.atRetire.rows, away.ids.length);
  assert.equal(result.atRetire.popupOpen, popup);
  assert.equal(result.atRetire.sheetOpen, phone);
  for (const state of [result.retired, result.empty, result.frame]) {
    assert.ok(state?.sameRail, 'the same rail must survive an in-place switch');
    assert.equal(state.rows, 0, 'retired list still contains dossiers');
    assert.equal(state.mountedRows, 0, 'stale mounted dossiers during import');
    assert.equal(state.popupRows, 0, 'stale popup dossiers during import');
    assert.equal(state.popupOpen, false);
  }
  assert.equal(result.frame.shelfY, null, 'outgoing archive shelf survived pagehide');
  result.after = {};
  await arrival(home, result.after);

  // Reading layout on retirement can itself clamp scroll offsets. Repeat in
  // the other direction without any hooks or frame delay during the switch.
  result.forward = { before: await scroll(home), after: {} };
  await page.goForward();
  await arrival(away, result.forward.after);
  assert.equal(await page.evaluate(() => Boolean(window.dossierSwitch)), true, 'Forward stayed in place');
}

try {
  const fixture = await control({ method: 'ready' });
  await seed(fixture.actor);
  for (const engine of ['chromium', 'webkit']) {
    const browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const mode of ['rail', 'sheet', 'popup']) {
        const phone = mode === 'sheet';
        const viewport = phone ? { width: 390, height: 844 } : { width: 1280, height: 660 };
        const result = { engine, version: browser.version(), mode, ...viewport, errors: [] };
        report.cases.push(result);
        const page = await browser.newPage({ viewport, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
        page.setDefaultTimeout(10000);
        page.on('pageerror', error => result.errors.push(error.message));
        try {
          await exercise(page, fixture, result);
          assert.deepEqual(result.errors, []);
          console.log(engine, mode, 'passed');
        } catch (error) {
          result.failure = String(error);
          await page.screenshot({ path: join(out, engine + '-' + mode + '.png') }).catch(() => {});
          throw error;
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
      assert.equal(browser.isConnected(), false);
    }
  }
} finally {
  child.stdin.end();
  report.exit = await exit;
  await writeFile(join(out, 'switch.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.exit, { code: 0, signal: null }, errors());
}
