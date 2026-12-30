// Run this driver from either checkout. --before records the old gestures.
// A mouse at both widths exercises hover and drag. A separate narrow touch
// context checks taps and long press without emulating a mouse.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['soft-monograms.mjs', 'outline-rail.mjs', 'rail-dimming.mjs', 'rails.css']);
const names = ['Community garden', 'Harbor cleanup', 'School garden', 'City park', 'Art fair', 'Art fair'];
const report = { engine, before, cases: [] };
const tile = id => '.ol-tile[aria-controls="ol-topics-' + id + '"]';
const row = id => '.ol-outcome[data-workspace-id="' + id + '"]';
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
await mkdir(output, { recursive: true });
const browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function run(width, look, touch = false) {
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const name = [engine, width, look, touch ? 'touch' : 'mouse'].join('-');
  const log = { name, writes: [], errors: [], unload: [] };
  report.cases.push(log);
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: touch, hasTouch: touch, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  const tip = page.locator('.ol-strip-tip'), tiles = page.locator('.ol-tile[aria-controls]');
  const harbor = page.locator(tile('park-2')), school = page.locator(tile('park-3'));
  const order = () => tiles.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-controls').slice('ol-topics-'.length)));
  const selected = () => page.locator('.ol-tile[aria-pressed=true]').evaluateAll(nodes => nodes.map(n => n.dataset.workspaceId));
  const shot = async step => {
    await frames(page);
    await page.screenshot({ path: join(output, name + '-' + step + '.png') });
  };
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('html:not([data-rails-reading]) .ol-outcome').nth(names.length).waitFor({ state: 'attached' });
    if (width === 390 && !await page.locator('#rail.open').count()) await page.locator('#rail-open').click();
    await harbor.waitFor();
    await frames(page);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
  };
  const mode = async on => {
    const drawer = page.locator('.rail-prefs summary');
    if (!await page.locator('.rail-prefs[open]').count()) await drawer.click();
    await page.locator('.look-switch[data-switch=oneOutcome] button[data-value="' + (on ? 'on' : '') + '"]').click();
    await drawer.click();
    await page.locator('#rail').evaluate(el => { el.scrollTop = 0; });
    await harbor.waitFor({ state: on ? 'visible' : 'detached' });
    await frames(page);
  };
  const center = async (el, fraction = .5) => {
    const box = await el.boundingBox();
    return [box.x + box.width / 2, box.y + box.height * fraction];
  };
  const command = async (kind, gesture) => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === kind);
    const [receipt] = await Promise.all([response.then(r => r.json()), gesture()]);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    log.writes.push({ kind, operation: receipt.operation_id, ids: receipt.result?.ids });
    await frames(page);
    return receipt.result;
  };
  const dim = el => command('rail.dimming_set', () => el.click({ modifiers: ['Alt'] }));
  const checkDim = async (id, value) => {
    for (const selector of [row(id), tile(id)])
      await page.locator(selector + '[data-dimmed="' + value + '"]').waitFor({ state: 'attached' });
  };
  const view = async n => {
    const button = page.locator('.rail-dim button[data-dim-set="' + n + '"]');
    if (!await button.isVisible()) await page.locator('.rail-prefs summary').click();
    await command('rail.dimming_set', () => button.click());
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    if (await page.locator('.rail-prefs[open]').count()) await page.locator('.rail-prefs summary').click();
    await page.locator('#rail').evaluate(el => { el.scrollTop = 0; });
    await frames(page);
  };
  const drag = async (from, to, fraction, capture = false) => {
    await page.mouse.move(...await center(from));
    await page.mouse.down();
    const [x, y] = await center(to, fraction);
    await page.mouse.move(x, y, { steps: 9 });
    if (!before) {
      await page.locator('.ol-tile[data-drop]').waitFor();
      assert.equal(await tip.isVisible(), false);
    }
    if (capture) await shot('drag');
    // Option arriving after a drag starts must not dim the source on release.
    if (capture) await page.keyboard.down('Alt');
    try { await page.mouse.up(); }
    finally { if (capture) await page.keyboard.up('Alt'); }
    await frames(page);
    assert.equal(await page.locator('[data-drop].ol-tile,[data-dragging].ol-tile').count(), 0);
  };
  let leaving = false;
  try {
    const { origin, agent, actor } = await control({ method: 'ready' });
    page.on('pageerror', error => {
      if (leaving && engine === 'webkit' && error.message === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.')
        log.unload.push(error.message);
      else log.errors.push(error.message);
    });
    await control({ method: 'navigation_workspaces', workspaces: names.map((title, i) => ({ id: 'park-' + (i + 1), title, team: [agent] })) });
    await control({ method: 'navigation_topics', topics: [
      { id: 'school', title: 'Spring planting', workspace_id: 'park-3' },
      { id: 'water', title: 'Seaside parking', workspace_id: 'park-2' },
    ] });
    const body = 'Can we meet at the pier?';
    const question = await control({ method: 'agent_message', whole_topic: true, topic_id: 'water', join: true,
      operation_id: 'water-question', body, post_args: { divergence_reason: 'Check the meeting point.',
        addressees: [actor], intent: 'ask', ask_wait: { root_id: null, cover_revision: 0,
          questions: [{ actor_id: actor, text: body, options: ['Yes', 'No'], default: 'Yes', reason: null }] } } });
    assert.equal(question.status, 'committed');
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', 'on');
    }, look);
    await page.goto(origin + '/?topic=school');
    await ready();
    log.served = await verifyPencilBuild(page, build);
    log.start = await order();
    assert.equal(await harbor.getAttribute('data-dot'), 'waiting');
    assert.equal(await harbor.getAttribute('aria-label'), 'Harbor cleanup · 1 new · 1 Ask waiting on you');
    if (touch) {
      await harbor.tap();
      // A plain tap navigates to the outcome and closes the drawer.
      await page.waitForURL(url => url.searchParams.get('topic') !== 'school');
      await ready();
      assert.deepEqual(await selected(), ['park-2']);
      if (engine === 'chromium') {
        const client = await page.context().newCDPSession(page);
        const [x, y] = await center(school);
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await page.waitForTimeout(600);
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await client.detach();
        log.hold = 'emulated touch';
      } else {
        await school.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, pointerId: 9 });
        await page.waitForTimeout(550);
        await school.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true, pointerId: 9 });
        log.hold = 'dispatched pointer events';
      }
      await frames(page);
      assert.deepEqual(await selected(), ['park-2']);
      await page.getByRole('menuitem', { name: 'Show in rail' }).tap();
      assert.deepEqual((await selected()).sort(), ['park-2', 'park-3']);
      assert.deepEqual(await order(), log.start);
      assert.equal(await tip.isVisible(), false);
      await shot('held');
      return;
    }
    await page.mouse.move(width - 4, 4);
    await harbor.hover();
    await page.waitForTimeout(200);
    log.early = await tip.isVisible();
    await page.mouse.move(width - 4, 4);
    if (!before) {
      assert.equal(log.early, false);
      await page.waitForTimeout(1450);
      assert.equal(await tip.isVisible(), false);
    }
    await harbor.evaluate(button => {
      const tip = document.querySelector('.ol-strip-tip');
      button.addEventListener('mouseenter', () => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          if (tip.hidden) return;
          window.tipDelay = performance.now() - start;
          observer.disconnect();
        });
        observer.observe(tip, { attributes: true, attributeFilter: ['hidden'] });
      }, { once: true, capture: true });
    });
    await harbor.hover();
    await tip.waitFor();
    log.delay = await page.evaluate(() => window.tipDelay);
    log.title = await tip.textContent();
    await shot('title');
    if (before) {
      assert.ok(log.early);
      assert.match(log.title, /waiting on you/);
      await harbor.click({ modifiers: ['Alt'] });
      log.selectedOnAlt = await harbor.getAttribute('aria-pressed');
      assert.equal(log.selectedOnAlt, 'true');
      await drag(harbor, school, .8);
      assert.deepEqual(await order(), log.start);
      return;
    }
    assert.ok(log.delay >= 1490 && log.delay < 3000, String(log.delay));
    assert.equal(log.title, 'Harbor cleanup · 1 Ask waiting on you');
    await page.keyboard.press('Escape');
    assert.equal(await tip.isVisible(), false);
    await ready(); // Escape also closes the phone drawer.
    assert.equal(await tip.isVisible(), false);
    const initial = await selected();
    assert.deepEqual(initial, ['park-3']);
    // An Option press released off the tile has no local pointerup.
    await harbor.hover();
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.mouse.move(width - 4, 4);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await school.focus();
    await page.keyboard.press('ArrowUp');
    assert.equal(await tip.isVisible(), true);
    assert.equal(await tip.textContent(), 'Harbor cleanup · 1 Ask waiting on you');
    assert.deepEqual(await selected(), initial);
    await dim(harbor);
    await checkDim('park-2', true);
    assert.deepEqual(await selected(), initial);
    await page.mouse.move(width - 4, 4);
    await shot('dim');
    await view(2);
    await checkDim('park-2', false);
    await view(1);
    await checkDim('park-2', true);
    await view(0);
    await checkDim('park-2', false);
    await page.locator('#outline-only-waiting').click();
    await checkDim('park-2', false);
    await checkDim('park-3', true);
    await page.locator('#outline-only-waiting').click();
    await checkDim('park-3', false);
    await view(1);
    await mode(false);
    const full = page.locator(row('park-2') + ' a.ol-name');
    assert.equal(await page.locator(row('park-2')).getAttribute('data-dimmed'), 'true');
    await dim(full);
    await mode(true);
    await checkDim('park-2', false);
    await mode(false);
    await dim(full);
    await mode(true);
    await checkDim('park-2', true);
    await dim(harbor);
    await checkDim('park-2', false);
    await harbor.focus();
    await harbor.hover();
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await command('rail.dimming_set', () => page.mouse.up());
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
    await checkDim('park-2', false);
    await checkDim('park-3', true);
    assert.deepEqual(await selected(), initial);
    await dim(school);
    await checkDim('park-3', false);
    const index = log.start.indexOf('park-2'), target = log.start.indexOf('park-3');
    await page.mouse.move(...await center(harbor));
    await page.mouse.down();
    await page.mouse.move(...await center(school, .2), { steps: 8 });
    assert.equal(await page.locator('.ol-tile[data-drop]').count(), 0);
    await page.mouse.move(...await center(school, .8), { steps: 8 });
    await page.locator('.ol-tile[data-drop]').waitFor();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await page.locator('.ol-tile[data-drop]').count(), 0);
    assert.deepEqual(await order(), log.start);
    assert.deepEqual(await selected(), initial);
    const after = log.start.filter(id => id !== 'park-2');
    after.splice(after.indexOf('park-3') + Number(index < target), 0, 'park-2');
    const drop = () => command('outline.order_set', () => drag(harbor, school, index < target ? .8 : .2, true));
    assert.deepEqual((await drop()).ids, after);
    assert.deepEqual(await order(), after);
    assert.deepEqual(await selected(), initial);
    await checkDim('park-2', false);
    await mode(false);
    assert.deepEqual(await page.locator('.ol-outcome').evaluateAll(nodes => nodes.map(n => n.dataset.workspaceId)), after);
    await mode(true);
    assert.deepEqual(await order(), after);
    leaving = true;
    await page.reload();
    leaving = false;
    await ready();
    log.reloaded = await order();
    assert.deepEqual(log.reloaded, after);
    assert.deepEqual(await selected(), initial);
    await shot('reloaded');
    await command('outline.order_set', () => drag(harbor, school, index < target ? .2 : .8));
    assert.deepEqual(await order(), log.start);
    assert.deepEqual(await selected(), initial);
    const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo' });
    await command('outline.order_set', () => undo.click());
    assert.deepEqual(await order(), after);
    assert.deepEqual(await selected(), initial);
    await command('outline.order_set', () => drag(harbor, school, index < target ? .2 : .8));
    assert.deepEqual(await order(), log.start);
    await harbor.click({ modifiers: ['Meta'] });
    assert.deepEqual((await selected()).sort(), ['park-2', 'park-3']);
    await school.click();
    assert.deepEqual(await selected(), initial);
    await harbor.click({ modifiers: ['Shift'] });
    assert.deepEqual(await selected(), log.start.slice(Math.min(index, target), Math.max(index, target) + 1));
    await school.click();
    await page.keyboard.press(index < target ? 'ArrowUp' : 'ArrowDown');
    await tip.waitFor();
    assert.equal(await tip.textContent(), 'Harbor cleanup · 1 Ask waiting on you');
    assert.deepEqual(await selected(), initial);
  } catch (e) {
    log.failure = e.stack;
    await shot('failure').catch(() => {});
    throw e;
  } finally {
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
    assert.deepEqual(log.errors, []);
    console.log(name, log.title, log.delay, log.writes.length);
  }
}

try {
  report.version = browser.version();
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) {
    if (process.env.SMOKE && look === 'black') continue;
    await run(width, look);
    if (width === 390 && !before) await run(width, look, true);
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
