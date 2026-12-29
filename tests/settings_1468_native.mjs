// Real rail, preferences, Health feed and operator gates. Only the browser's
// permission prompt is simulated so the three OS states are deterministic.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['settings.css', 'look.mjs', 'look.css', 'rail-prefs.mjs', 'health-light.mjs']);
const runs = [];
await mkdir(out, { recursive: true });
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function exercise(page, origin, control, run) {
  const { width, look } = run, phone = width === 390;
  const press = locator => phone ? locator.tap() : locator.click();
  const panel = page.locator('#settings-dialog'), start = page.locator('#settings-open');
  const search = panel.locator('input'), back = panel.locator('.settings-back');
  const heading = panel.locator('.settings-pane > .settings-heading h2');
  const shot = async name => {
    // Let the browser's native touch highlight fade before recording the page.
    if (phone) await page.waitForTimeout(300);
    await page.screenshot({ path: out + '/' + [name, look, width].join('-') + '.png', animations: 'disabled' });
  };
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const close = () => press(panel.locator('.settings-close:visible'));
  const list = async () => { if (await back.isVisible()) await press(back); };
  const choose = async section => {
    await list();
    await press(panel.locator('[data-section="' + section + '"]'));
    assert.equal(await heading.innerText(), section);
    assert.equal(await back.isVisible(), phone);
    const overflow = await panel.evaluate(p => [p, ...p.querySelectorAll('.settings-scroll, .prefs-group, .pref-row')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
  };
  const pick = async (key, value) => {
    const selector = key === 'dim' ? '[data-dim-set="' + value + '"]'
      : (key === 'density' ? '.rail-density' : '[data-switch="' + key + '"]') + ' [data-value="' + value + '"]';
    const button = panel.locator(selector);
    await press(button);
    assert.equal(await button.getAttribute('aria-pressed'), 'true', key + ' ' + value);
  };
  const drawer = async () => { if (phone) await press(page.locator('#rail-open')); };
  await page.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    window.requests = 0;
    Object.defineProperty(window, 'Notification', { value: class {
      static permission = 'default';
      static async requestPermission() { window.requests++; return this.permission = 'granted'; }
    } });
  }, look);
  await page.goto(origin + '/?topic=t1');
  await ready();
  run.served = await verifyPencilBuild(page, build);
  await panel.locator('[data-dim-set="0"]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#rail .rail-prefs, #rail #notify, #rail #health-link').count(), 0);
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  const shortcut = mac ? 'Meta+,' : 'Control+,';
  assert.equal(await start.locator('kbd').count(), 0);
  assert.equal(await start.locator('.person-initial').count(), 1);
  // Exercise the real document listener with ordinary writing, another
  // open dialog, then the same shortcut with neither blocking it.
  await page.evaluate(() => {
    const field = document.createElement('textarea');
    field.id = 'settings-test-writing';
    document.body.append(field);
    field.focus();
  });
  await page.keyboard.press(shortcut);
  assert.equal(await panel.isVisible(), false);
  await page.evaluate(() => {
    document.getElementById('settings-test-writing').remove();
    const other = document.createElement('dialog');
    other.id = 'settings-test-dialog';
    document.body.append(other);
    other.showModal();
  });
  await page.keyboard.press(shortcut);
  assert.equal(await panel.isVisible(), false);
  // A nonmodal dialog (such as a fact card) must not block Settings.
  await page.evaluate(() => {
    const other = document.getElementById('settings-test-dialog');
    other.close();
    other.show();
  });
  await page.keyboard.press(shortcut);
  await panel.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#settings-test-dialog').isVisible());
  await page.evaluate(() => document.getElementById('settings-test-dialog').remove());
  await page.keyboard.press(shortcut);
  await panel.waitFor();
  assert.equal(await panel.evaluate(p => p.matches(':modal')), true);
  if (phone) {
    assert.deepEqual(await panel.boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
    assert.ok(!await heading.isVisible());
  } else {
    assert.equal((await panel.locator('.settings-sidebar').boundingBox()).width, 214);
    assert.equal(await heading.innerText(), 'Appearance');
  }
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await drawer();
  await start.scrollIntoViewIfNeeded();
  // Only the tooltip should lay out the shortcut glyphs, on hover or focus.
  const label = await start.getAttribute('aria-label');
  assert.match(label, /^.+, Settings$/);
  assert.equal(await start.getAttribute('data-tip'), label.slice(0, -10) + ' · Settings ' + (mac ? '⌘,' : 'Ctrl+,'));
  assert.equal(await start.getAttribute('aria-keyshortcuts'), shortcut);
  await page.waitForFunction(() => document.getElementById('health-link').textContent === 'Health');
  assert.equal(await page.locator('#settings-open.red').count(), 0);
  await shot('rail');
  await control({ method: 'agent_message', operation_id: 'settings-' + look + width, body: 'Over to you.',
    topic_id: 't1', sender: 'person', addressees: ['fixture-notebook-agent'] });
  await control({ method: 'health', action: 'fail', count: 3, reason: 'deadline' });
  await page.locator('#settings-open.red').waitFor();
  assert.match(await start.getAttribute('aria-description'), /attention/);
  await shot('alert');
  await press(start);
  if (phone) {
    assert.equal(await panel.getAttribute('data-drilled'), null);
    await press(panel.locator('[data-section="You"]'));
  }
  await panel.locator('#settings-you').waitFor();
  assert.equal(await heading.innerText(), label.slice(0, -10));
  await list();
  await panel.locator('#health-link.red').waitFor();
  for (const locator of [start, panel.locator('#health-link')]) {
    assert.deepEqual(await locator.evaluate(el => {
      const dot = getComputedStyle(el, '::after');
      return [dot.width, dot.height, dot.backgroundColor !== 'rgba(0, 0, 0, 0)'];
    }), ['7px', '7px', true]);
  }
  assert.ok(await panel.locator('#settings-people').isVisible());
  if (phone) {
    const arrow = await panel.locator('#health-link .health-name').evaluate(el => getComputedStyle(el, '::after').content);
    assert.match(arrow, /›/, 'the alert and the phone navigation chevron coexist');
    await shot('list');
  }
  const first = phone ? panel.locator('.settings-sidebar .settings-close') : search;
  await first.focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await panel.evaluate(p => p.contains(document.activeElement)), true);
  await page.keyboard.press('Tab');
  assert.equal(await first.evaluate(el => el === document.activeElement), true);
  for (const section of ['Appearance', 'Reading', 'Side rail', 'Gestures', 'Keyboard shortcuts', 'Notifications']) {
    await choose(section);
    await shot(section.toLowerCase().replace(' ', '-'));
    if (section === 'Reading') {
      await page.keyboard.press('Shift+Tab');
      const previous = phone ? back : panel.locator('.prefs-footer button');
      assert.ok(await previous.evaluate(el => el === document.activeElement), 'Shift+Tab moves back from the section heading');
    }
  }
  const state = panel.locator('.notification-choice b');
  assert.equal(await state.innerText(), 'Off');
  assert.equal(await page.evaluate(() => window.requests), 0);
  await press(panel.locator('#notify'));
  assert.equal(await state.innerText(), 'On');
  assert.match(await panel.locator('#pref-notifications').innerText(), /site settings/);
  assert.equal(await panel.locator('#notify').isVisible(), false);
  await shot('on');
  await page.evaluate(() => { Notification.permission = 'denied'; window.dispatchEvent(new Event('focus')); });
  assert.equal(await state.innerText(), 'Blocked');
  assert.match(await panel.locator('#pref-notifications').innerText(), /allow notifications/);
  assert.equal(await page.evaluate(() => window.requests), 1);
  await shot('blocked');
  await list();
  await search.fill('paragraph');
  assert.deepEqual(await panel.locator('.settings-results strong').allTextContents(), ['Paragraphs', 'Passage lighting']);
  await search.fill('your');
  assert.ok(await panel.locator('.settings-results h3').count() > 1);
  await search.fill('TyPe');
  assert.ok(await panel.locator('.settings-results button').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shot('search');
  await press(panel.locator('.settings-results button'));
  assert.equal(await heading.innerText(), 'Reading');
  const match = panel.locator('[data-pref=type].settings-match');
  assert.ok(await match.isVisible());
  await shot('match');
  assert.ok(await heading.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await panel.locator('.settings-pane .settings-close').evaluate(el => el === document.activeElement),
    'Tab from the search jump advances within the pane');
  await match.waitFor({ state: 'detached' });
  await list();
  await search.fill('does not exist');
  assert.equal(await panel.locator('.settings-results').innerText(), 'No settings match');
  await shot('empty');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert.ok(await panel.isVisible());
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement.id === 'settings-open');
  await page.keyboard.press(shortcut);
  if (phone) assert.equal(await heading.isVisible(), false);
  else assert.equal(await heading.innerText(), 'Reading');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('theseus-settings-section')), 'Reading');
  await control({ method: 'health', action: 'through' });
  await page.waitForFunction(() => !document.querySelector('#settings-open.red, #health-link.red'));
  await choose('Appearance');
  await pick('look', 'paper');
  await pick('bench', 'graphite');
  await pick('look', 'black');
  assert.equal(await panel.locator('[data-pref=bench]').isVisible(), false);
  await pick('look', look);
  await pick('agentColors', '');
  await pick('agentPills', 'grey');
  await pick('agentCards', 'grey');
  await pick('highlight', '4');
  await choose('Reading');
  await pick('type', 'terminal');
  await pick('paragraphs', 'off');
  await pick('lightColour', 'darker');
  await pick('pointerLight', 'off');
  assert.equal(await panel.locator('[data-switch=lightColour]').isVisible(), false);
  await choose('Side rail');
  await pick('density', 'compact');
  await pick('oneOutcome', 'on');
  await pick('dim', '2');
  await choose('Gestures');
  await pick('foldOnSwipe', 'on');
  await list();
  const checkResults = !phone && look === 'black';
  if (checkResults) {
    await search.fill('Middle colour');
    assert.equal(await panel.locator('.settings-results').innerText(), 'No settings match');
  }
  await press(panel.locator('.prefs-footer button'));
  if (checkResults) assert.equal(await panel.locator('.settings-results strong').innerText(), 'Middle colour');
  await panel.getByRole('button', { name: 'Undo', exact: true }).waitFor();
  const selected = await panel.evaluate(p => Object.fromEntries([...p.querySelectorAll('.pref-row [aria-pressed=true]')].map(b =>
    [b.parentElement.dataset.switch ?? b.closest('.pref-row').dataset.pref, b.dataset.value ?? b.dataset.dimSet])));
  assert.deepEqual(selected, { look: 'paper', bench: '', highlight: '2', agentColors: 'vivid', agentPills: '', agentCards: '',
    type: 'editorial', paragraphs: 'on', newDossiers: 'cards', chatReplies: '7',
    pointerLight: '', lightColour: '', density: 'regular', oneOutcome: '', dossierRailView: 'automatic', prose: 'brief', dim: '0', foldOnSwipe: '' });
  await press(panel.getByRole('button', { name: 'Undo', exact: true }));
  assert.equal(await page.evaluate(() => localStorage.getItem('theseus-one-outcome')), 'on');
  if (checkResults) assert.equal(await panel.locator('.settings-results').innerText(), 'No settings match');
  await search.fill('   ');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  if (!phone) {
    await press(start);
    await panel.locator('#health-link').click({ button: 'right' });
    const menu = panel.locator('.message-menu-list');
    await menu.waitFor();
    await page.mouse.click(12, 12);
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await panel.isVisible(), 'first outside press dismissed only the Key menu');
    await page.mouse.click(12, 12);
    await panel.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement.id === 'settings-open');
  }
  await press(start);
  // Both sections leave the topic mounted, including a synced Dim change.
  await page.waitForFunction(() => document.querySelector('.rail-dim')?.getAttribute('aria-description')?.includes('kept in Core'));
  await choose('Health');
  await panel.locator('#health-page .health-top').waitFor();
  await choose('People');
  await panel.locator('#settings-add-person:enabled').waitFor();
  assert.equal(new URL(page.url()).search, '?topic=t1');
  await close();
  await panel.waitFor({ state: 'hidden' });
  if (!phone) {
    // Use the live feed's Reply action and keep its composer mounted.
    const card = page.locator('#messages .message-card:not(.stack-head-card):visible').last();
    await card.hover();
    await card.locator('.message-card-reply').first().click();
    const reply = page.locator('.card-reply-composer textarea:visible').first();
    await reply.waitFor();
    await press(start);
    await panel.waitFor();
    await close();
    await panel.waitFor({ state: 'hidden' });
    assert.ok(await reply.isVisible(), 'Settings preserved the open card reply');
  }
  assert.deepEqual(run.errors, []);
}

try {
  for (const operator of [true, false]) {
    const child = spawn('/usr/bin/python3', operator
      ? ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']
      : ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-settings', '--topic-pill-menu', '--topic-pill-menu-reader']);
    const fixture = fixtureControl(child);
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      if (operator) await fixture.control({ method: 'health', action: 'start' });
      for (const width of [1280, 390]) for (const look of operator ? ['black', 'paper'] : ['paper']) {
        const phone = width === 390;
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
          colorScheme: look === 'black' ? 'dark' : 'light', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
        const run = { width, look, operator, errors: [], cancelledReads: [] };
        runs.push(run);
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => {
          // WebKit can report outstanding view reads cancelled at teardown.
          // Retain those receipts and fail every command or in-page error.
          if (engine === 'webkit' && run.leaving &&
              error.stack?.split('\n')[0] === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.') {
            run.cancelledReads.push({ leaving: run.leaving, message: error.message });
          } else run.errors.push(error.stack ?? error.message);
        });
        try {
          if (operator) await exercise(page, origin, fixture.control, run);
          else {
            await page.goto(origin + '/?topic=t1');
            await page.locator('body[data-ready=true]').waitFor();
            if (phone) await page.locator('#rail-open').tap();
            await page.locator('#settings-open').click();
            await page.locator('#health-link').waitFor();
            assert.equal(await page.locator('#settings-people').isVisible(), false);
            assert.equal(await page.locator('#settings-people').getAttribute('href'), null);
            assert.deepEqual(run.errors, []);
          }
          run.passed = true;
          console.log(engine, width, look, operator ? 'operator' : 'reader', 'passed');
        } catch (error) {
          run.failure = error.stack;
          await page.screenshot({ path: out + '/failure.png' }).catch(() => {});
          throw error;
        } finally { await page.close(); }
      }
    } finally {
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null });
      assert.equal(fixture.errors(), '');
    }
  }
} finally {
  await browser.close();
  await writeFile(out + '/results.json', JSON.stringify({ engine, runs }, null, 2));
}
