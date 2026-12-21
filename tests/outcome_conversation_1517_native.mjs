// Run from either checkout to compare its served build with the same isolated outcome.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode = 'candidate', filter = ''] = process.argv.slice(2);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-navigation.mjs', 'outline-menus.mjs', 'outline-rail.mjs', 'menu-route.mjs']);
const fixturePath = fileURLToPath(new URL('./fixtures/outcome_conversation_1517.py', import.meta.url));
const control = mode === 'control';
await mkdir(out, { recursive: true });

async function exercise(browser, width, look, key) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', fixturePath]);
  const fixture = fixtureControl(child);
  const report = { key, mode, checks: [], errors: [] };
  const path = suffix => join(out, key + '-' + suffix);
  let page;
  try {
    const { origin, conversation } = await fixture.control({ method: 'ready' });
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    page.setDefaultTimeout(7000);
    let leaving = false;
    report.departureCancellations = [];
    page.on('pageerror', error => {
      // WebKit reports cancelled fetches from the outgoing document on a
      // cold navigation. In-place clicks, Back and Forward get no exception.
      if (leaving && engine === 'webkit' && /\/api\/(view|command) due to access control checks\.$/.test(error.message))
        report.departureCancellations.push(error.message);
      else report.errors.push(error.message);
    });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const press = loc => phone ? loc.tap() : loc.click();
    const shot = label => page.screenshot({ path: path(label + '.png'), animations: 'disabled' });
    const bare = '?workspace=w1', legacy = bare + '&legacy=1', topic = '?topic=' + conversation;
    const header = page.locator('#outcome-menu');
    const old = page.locator('#outcome-page');
    const ready = async search => {
      await page.waitForURL(url => url.search === search);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const visit = async (search, expected = search) => {
      leaving = true;
      try { await page.goto(origin + '/' + search); }
      finally { leaving = false; }
      await ready(expected);
    };
    const landing = async (label, rail = false) => {
      const legacyLanding = control && !rail;
      await ready(legacyLanding ? bare : topic);
      if (legacyLanding) await old.waitFor();
      else {
        if (!control) await header.waitFor();
        assert.equal(await old.isVisible(), false);
        await page.getByText('Should we open the east pier first?', { exact: true }).filter({ visible: true }).first().waitFor();
      }
      report.checks.push(label);
    };
    const sameDocument = async () => assert.equal(await page.evaluate(() => window.outcomeTest), key);
    const row = page.locator('.ol-outcome[data-workspace-id="w1"] .ol-row');
    const openRail = async () => {
      if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') === 'false')
        await press(page.locator('#rail-open'));
      await row.locator('.ol-name').waitFor();
    };
    if (mode === 'eyebrow') {
      await visit('?topic=t1');
      const link = page.locator('#workspace-name a.topic-outcome-link');
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), bare);
      await shot('eyebrow');
      await press(link);
      await landing('reviewed eyebrow');
      await shot('landing');
      await page.goBack();
      await ready('?topic=t1');
      await link.waitFor();
      report.served = await verifyPencilBuild(page, build);
      assert.deepEqual(report.errors, []);
      console.log(key, 'eyebrow and Back');
      return;
    }
    await visit(bare, control ? bare : topic);
    await landing('bare');
    report.served = await verifyPencilBuild(page, build);
    await page.locator('#topic-title').scrollIntoViewIfNeeded();
    await shot('landing');
    await visit('?conversation=w1', topic);
    await page.getByText('Should we open the east pier first?', { exact: true }).filter({ visible: true }).first().waitFor();
    assert.equal(await header.isVisible(), !control);
    await page.locator('#topic-title').scrollIntoViewIfNeeded();
    await shot('conversation');
    if (!control) {
      await page.evaluate(value => { window.outcomeTest = value; }, key);
      await press(header);
      const menu = page.locator('.message-menu-list:visible');
      const link = menu.getByRole('menuitem', { name: 'Legacy outcome page ›', exact: true });
      await link.waitFor();
      const actions = () => menu.getByRole('menuitem').allInnerTexts();
      report.conversationMenu = await actions();
      assert.equal(await menu.evaluate(el => el.classList.contains('menu-sheet')), phone);
      assert.ok(await link.evaluate(el => el === el.parentElement.lastElementChild &&
        el.previousElementSibling?.getAttribute('role') === 'separator' && el.querySelector('svg') !== null));
      await link.scrollIntoViewIfNeeded();
      await shot('menu');
      await press(link);
      await ready(legacy);
      await old.waitFor();
      await sameDocument();
      await shot('legacy');
      await press(header);
      await menu.getByRole('menuitem', { name: 'Dim', exact: true }).waitFor();
      report.legacyMenu = await actions();
      assert.deepEqual(report.conversationMenu.slice(0, -1), report.legacyMenu);
      await shot('legacy-menu');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      await page.goBack();
      await ready(topic);
      await header.waitFor();
      await sameDocument();
      await page.goForward();
      await ready(legacy);
      await old.waitFor();
      await sameDocument();
      report.checks.push('menu', 'back', 'forward');
      await visit(legacy);
      await old.waitFor();
      report.checks.push('direct legacy');
      await openRail();
      await press(row.locator('.ol-name'));
      await landing('legacy to rail', true);
      await press(header);
      await press(link);
      await ready(legacy);
      await old.waitFor();
      await page.goBack();
      await landing('second menu trip', true);
      for (const label of ['Dim', 'Undim']) {
        await press(header);
        const option = menu.getByRole('menuitem', { name: label, exact: true });
        await option.waitFor();
        if (label === 'Undim') await shot('undim');
        await press(option);
        await page.locator('.ol-outcome[data-workspace-id="w1"][data-dimmed="' + (label === 'Dim') + '"]').waitFor({ state: 'attached' });
        report.checks.push(label);
      }
      if (phone) {
        for (const [label, selector, frame] of [
          ['New topic', '#ol-new-topic-w1', 'topic-editor'],
          ['New folder', 'input[aria-label="Folder name"]', 'folder-editor'],
        ]) {
          await visit(bare, topic);
          await header.waitFor();
          assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), 'false');
          await press(header);
          await press(menu.getByRole('menuitem', { name: label, exact: true }));
          const editor = page.locator('#rail.open ' + selector + ':focus');
          await editor.waitFor();
          const bounds = await editor.boundingBox();
          assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= 844);
          await shot(frame);
          await page.keyboard.press('Escape');
          await editor.waitFor({ state: 'hidden' });
          report.checks.push(label);
        }
      }
    }

    await visit('?topic=t1');
    const message = page.getByRole('link', { name: 'harbor plan', exact: true }).first();
    await message.waitFor();
    const eyebrow = page.locator('#workspace-name');
    await eyebrow.scrollIntoViewIfNeeded();
    report.eyebrow = await eyebrow.evaluate(el => el.outerHTML);
    await shot('origin');
    await press(message);
    await landing('message');
    await page.goBack();
    await ready('?topic=t1');
    await message.waitFor();
    await page.goForward();
    await landing('message forward');
    await visit('?topic=t1');
    await openRail();
    const balloon = row.locator('.ol-conversation-control');
    await balloon.waitFor();
    await row.locator('.ol-conversation-waiting').filter({ hasText: /^1$/ }).waitFor();
    report.bubble = await balloon.getAttribute('aria-label');
    await shot('rail');
    await press(row.locator('.ol-name'));
    await landing('rail', true);
    await page.evaluate(() => localStorage.setItem('theseus-one-outcome', 'on'));
    await visit('?topic=t1');
    await openRail();
    await page.locator('.ol-strip').waitFor();
    await press(row.locator('.ol-name'));
    await landing('soft monograms', true);
    await page.evaluate(() => localStorage.removeItem('theseus-one-outcome'));
    for (const id of ['archived', 'completed', 'w-old']) {
      await visit('?workspace=' + id);
      await old.waitFor();
      if (id !== 'w-old') {
        await press(header);
        await page.getByRole('menuitem', { name: 'Bring back', exact: true }).waitFor();
      }
      await shot(id);
      report.checks.push(id);
    }
    // Deep links show the old outcome page. A trip to a topic and Back
    // must restore that host, and its name must follow its Conversation link.
    const hostAddress = control ? bare : legacy;
    const visitFromHost = async (label, address = hostAddress) => {
      // Person links select the Agents tab on narrow screens.
      if (phone) await press(page.locator('#outcome-tab-topics'));
      await press(old.locator('a.outcome-topic-card[data-topic-id="t1"]'));
      await ready('?topic=t1');
      await message.waitFor();
      await page.goBack();
      await ready(address);
      await old.waitFor();
      assert.equal(new URL(page.url()).hash, '');
      await shot(label + '-back');
      report.checks.push(label + ' back');
      if (control) return;
      await openRail();
      const name = row.locator('.ol-name');
      assert.equal(new URL(await name.getAttribute('href'), origin).searchParams.get('topic'), conversation);
      await press(name);
      await landing(label + ' rail', true);
      await page.goBack();
      await ready(address);
      await old.waitFor();
    };
    await visit(bare + '&person=agent-a');
    await old.waitFor();
    await page.locator('button[data-actor-id="agent-a"]:focus').waitFor();
    report.checks.push('person');
    await shot('person');
    await visitFromHost('person', bare + '&person=agent-a');
    for (const suffix of ['', '&revision=1']) {
      await visit(bare + '&page=repair-notes' + suffix, hostAddress);
      const host = suffix ? '#page-here' : '.notebook-window[data-notebook-page="repair-notes"], .notebook-sheet-page';
      const panel = page.locator(host).filter({ visible: true }).first();
      await panel.waitFor();
      const hasText = () => panel.evaluate(el => {
        const body = 'The launch ramp reopens in May.';
        return el.innerText.includes(body) ||
          [...el.querySelectorAll('textarea')].some(field => field.getClientRects().length && field.value === body);
      });
      for (let i = 0; i < 70 && !await hasText(); i++) await page.waitForTimeout(80);
      assert.ok(await hasText(), 'the linked page is open with the expected text');
      await shot(suffix ? 'revision' : 'notebook');
      report.checks.push('page' + suffix);
      if (suffix) await press(panel.getByRole('button', { name: 'Close page' }));
      else await press(page.getByRole('button', { name: /^(Close|Back), keeping your writing$/ }).filter({ visible: true }).first());
      await panel.waitFor({ state: 'hidden' });
      await visitFromHost(suffix ? 'revision' : 'notebook');
      assert.equal(await panel.isVisible(), false);
    }
    for (const act of ['outcome-rename', 'onboarding']) {
      await visit(bare + '#act=' + act, hostAddress);
      const ui = act === 'onboarding' ? page.locator('#onboarding-close') :
        page.getByRole('textbox', { name: 'Outcome title' });
      await ui.waitFor();
      assert.equal(new URL(page.url()).hash, '');
      await page.keyboard.press('Escape');
      await ui.waitFor({ state: 'hidden' });
      await visitFromHost(act);
      assert.equal(await ui.isVisible(), false);
    }
    assert.deepEqual(report.errors, []);
    console.log(key, report.checks.join(', '));
  } catch (error) {
    if (page) {
      report.failedAt = page.url();
      await page.screenshot({ path: path('failed.png') }).catch(() => {});
      console.error(report.failedAt, report.errors, (await page.locator('body').innerText()).slice(0, 410));
    }
    throw error;
  } finally {
    await page?.close();
    child.stdin.end();
    const { code } = await fixture.exit;
    await writeFile(path('report.json'), JSON.stringify(report, null, 2));
    assert.equal(code, 0, fixture.errors());
  }
}

const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1440, 1280, 390]) for (const look of ['black', 'paper']) {
    const key = engine + '-' + width + '-' + look;
    if (key.includes(filter)) await exercise(browser, width, look, key);
  }
} finally {
  await browser.close();
}
