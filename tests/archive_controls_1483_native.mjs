// node tests/archive_controls_1483_native.mjs OUT chromium|webkit [--before]
// Run from the checkout being served. --before records the legacy controls.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2), before = flag === '--before';
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  build: pencilBuild(['archive-shelf.mjs', 'archive-trash.mjs', 'archive-shelf.css', 'things-rail.mjs', 'rails.css',
    'open-dossiers.mjs', 'dossier-selection.mjs',
    'wheelhouse.css', 'pane-keys.mjs', 'stack-feed.mjs', ...before ? [] : ['archive-controls.mjs']]),
  before, cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const longTitle = 'Reopen the waterfront path '.repeat(12).slice(0, 299) + '…';
const coreTitle = longTitle.slice(0, 199) + '…';
const titles = ['Spring volunteer roster', 'Old trail map', 'Footbridge quote', 'Lodge key handover',
  'Winter closure notice', 'Fire lookout', 'Reopen the waterfront path'];
const topic = n => 'trail-' + n;
async function seed(actor, n) {
  const id = topic(n);
  let serial = 0;
  const commit = async args => {
    const result = await control({ topic_id: id, sender: actor, operation_id: id + '-' + ++serial, ...args });
    assert.equal(result.status, 'committed', JSON.stringify(result.error));
    return result.result;
  };
  const post = async body => (await commit({ method: 'agent_message', source: 'topic', body, read: true,
    divergence_reason: 'Separate trail maintenance record' })).message_id;
  const act = (message_id, kind, args) => commit({ method: 'stack_act', kind, message_id, args });
  for (let i = 0; i < n; i++) {
    const title = titles[i] ?? 'Waterfront section ' + (i + 1);
    const message = await post(title);
    if (n === 30 && i === n - 1) await act(message, 'stack.name', { name: coreTitle });
    const source = await control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id: message } } });
    await act(message, 'stack.aside', { through: source.seq });
  }
  if (n >= 7) for (const text of ['Duplicate handout', 'First map sketch']) {
    await act(await post(text), 'stack.trash', { trashed: true });
  }
  for (const title of ['Signage at Oak Hill', 'River crossing', 'First aid kits', 'Ranger handover']) await post(title);
}

async function check(browser, origin, width, look, scheme, n) {
  const phone = width === 390, key = [engine, width, look, scheme, n].join('-');
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: scheme,
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const page = await context.newPage(), trashReads = [];
  page.setDefaultTimeout(6000);
  // Let the outgoing document finish its work before testing persistence.
  // A reload during a write or view read can cancel it in WebKit.
  const pending = new Set(), commands = [];
  let generation = 0;
  for (const event of ['requestfinished', 'requestfailed']) page.on(event, req => pending.delete(req));
  page.on('pageerror', error => report.errors.push(key + ' ' + error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view' || path === '/api/command') { pending.add(request); generation++; }
    if (path === '/api/command') commands.push(request.postDataJSON().kind);
    if (path === '/api/view' && request.postDataJSON()?.name === 'dossier_trash') {
      trashReads.push(request.postDataJSON().args.cursor);
    }
  });
  const rail = page.locator('#things'), shelf = rail.locator('.archive-shelf'), head = shelf.locator('.archive-shelf-head');
  const archive = head.locator('[aria-label="Archived"]'), trash = head.locator('[aria-label="Trash"]');
  const trigger = head.locator('[aria-label="Archived view"]'), menu = head.locator('[role="menu"]');
  const replicas = shelf.locator('.shelf-dossier'), bin = shelf.locator('.archive-trash');
  const press = locator => phone ? locator.tap() : locator.click();
  const pause = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const previous = generation;
      await pause();
      if (!pending.size && generation === previous) return;
    }
    assert.fail('Rail requests did not settle');
  };
  const reload = async () => { await settle(); await page.reload(); };
  const shot = name => (phone ? page : rail).screenshot({ path: join(out, key + '-' + name + '.png') });
  const result = { key, trashReads, commands, coordinates: [] };
  report.cases.push(result);
  // Core accepts 200 characters. Stress the actual renderer with a
  // 300-character name on the archived page from this local fixture.
  if (n === 30) await page.route('**/api/view', async route => {
    if (route.request().postDataJSON()?.name !== 'dossier_archive') return route.continue();
    const response = await route.fetch(), json = await response.json();
    const item = json.items?.find(row => row.name === coreTitle);
    if (item) {
      item.name = longTitle;
      result.fixtureName = [coreTitle.length, item.name.length];
    }
    await route.fulfill({ response, json });
  });
  const position = async () => {
    await pause();
    const y = (await head.boundingBox()).y;
    result.coordinates.push(y);
    assert.equal(y, result.coordinates[0], 'opening or folding moved the glyph row');
  };
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    await rail.locator('.dock-heading').waitFor();
    if (!before && n) await archive.locator('.ol-footer-count').filter({ hasText: new RegExp('^' + n + '$') }).waitFor();
    else if (n) await replicas.first().waitFor();
    else await trash.waitFor(); // An empty topic has no visible archive badge to wait for.
    await pause();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
  };
  const expanded = async (a, t) => {
    assert.equal(await archive.getAttribute('aria-expanded'), String(a));
    assert.equal(await trash.getAttribute('aria-expanded'), String(t));
    assert.equal(await trigger.isVisible(), a);
    assert.equal(await shelf.locator('#archive-panel').evaluate(el => !el.hidden), a);
    assert.equal(await bin.evaluate(el => !el.hidden), t);
  };
  const measure = locator => locator.evaluate(el => {
    const style = getComputedStyle(el), rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height, color: style.color, fill: style.backgroundColor,
      glyph: el.querySelector('svg')?.getBoundingClientRect().width, tooltip: el.getAttribute('title') };
  });
  try {
    await page.goto(origin + '/?topic=' + topic(n));
    if (!report.served) report.served = await verifyPencilBuild(page, report.build);
    await ready();
    assert.equal(trashReads.length, 0);
    if (before) {
      assert.equal(await rail.locator('.dock-heading > [data-glyph=dossier]').count(), 1);
      if (n) assert.equal(await head.locator('.shelf-view').count(), 3);
      result.original = await head.boundingBox();
      if (n === 7) {
        await shot('initial');
        await press(bin.locator('summary'));
        await bin.locator('li').nth(1).waitFor();
        await shot('both');
      }
      return;
    }
    assert.equal(await rail.locator('.dock-heading > svg, .archive-trash > summary, .shelf-views').count(), 0);
    assert.equal(await archive.locator('[data-glyph=archive]').count(), 1);
    assert.equal(await trash.locator('[data-glyph=trash]').count(), 1);
    assert.equal(await trash.locator('.ol-footer-count').textContent(), '');
    await expanded(false, false);
    assert.equal(await head.locator('.shelf-topics-done-toggle').isVisible(), false);
    const size = phone ? 44 : 30;
    for (const control of n ? [archive, trash] : [trash]) {
      const button = await measure(control);
      assert.ok(button.width >= size && button.height >= size, JSON.stringify(button));
      assert.equal(button.glyph, phone ? 20 : 17);
      assert.equal(button.tooltip, null);
    }
    if (phone) assert.ok(await rail.evaluate(el => getComputedStyle(el).minHeight === getComputedStyle(el).maxHeight));
    await position();
    if (!n) {
      assert.equal(await archive.isVisible(), false);
      assert.equal(await archive.locator('.ol-footer-count').textContent(), '');
      result.trash = await measure(trash);
      await press(trash);
      await bin.getByText('Trash is empty.').waitFor();
      assert.equal(await trash.locator('.ol-footer-count').textContent(), '');
      await expanded(false, true);
      await position();
      await press(trash);
      await expanded(false, false);
      await position();
      await settle();
      assert.equal(trashReads.length, 1, 'opening and closing Trash issued more than one read');
      await press(trash);
      await bin.getByText('Trash is empty.').waitFor();
      await expanded(false, true);
      await position();
      await settle();
      assert.equal(trashReads.length, 2, 'reopening Trash must read once more');
      await reload();
      await ready();
      await bin.getByText('Trash is empty.').waitFor();
      await expanded(false, true);
      await settle();
      assert.equal(trashReads.length, 3, 'the restored Trash fold must read once');
      result.passed = true;
      return;
    }
    result.rest = await measure(archive);
    if (n === 7) await shot('folded');
    if (!phone) {
      await archive.hover();
      result.hover = await measure(archive);
      await page.mouse.move(0, 0);
      await archive.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert.ok(await archive.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
      result.focus = await measure(archive);
      await page.keyboard.press('Enter');
    } else await press(archive);
    await expanded(true, false);
    await position();
    result.open = await measure(archive);
    assert.notEqual(result.rest.fill, result.open.fill);
    if (!phone) {
      assert.equal(result.focus.color, result.open.color);
      assert.equal(result.hover.color, result.open.color);
    }
    assert.equal(await shelf.getAttribute('data-view'), 'list');
    if (n) await replicas.first().waitFor();
    if (n === 30) {
      assert.equal(await replicas.count(), 24);
      await press(shelf.locator('#archive-panel .archive-shelf-more'));
      await replicas.nth(29).waitFor();
      assert.equal(await replicas.count(), 30);
      await rail.evaluate(el => { el.scrollTop = 0; });
      await position();
    }
    assert.equal(await trigger.getAttribute('aria-haspopup'), 'menu');
    const more = await measure(trigger);
    assert.ok(more.width >= size && more.height >= size);
    if (n === 7 || n === 30) await shot('default');
    await press(trigger);
    await menu.waitFor();
    const items = menu.getByRole('menuitemradio');
    assert.deepEqual(await items.allTextContents(), ['AutoGrid up to 18, List after', 'Grid', '✓List']);
    assert.equal(await menu.locator('.wh-label').textContent(), 'View');
    assert.equal(await items.nth(2).getAttribute('aria-checked'), 'true');
    if (phone) assert.ok(await items.evaluateAll(els => els.every(el => el.getBoundingClientRect().height >= 44)));
    if (n === 7) await shot('menu');
    await page.keyboard.press('Escape');
    assert.equal(await menu.count(), 0);
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await trigger.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(await shelf.getAttribute('data-view'), 'list');
    assert.equal(await menu.count(), 0);
    for (const mode of ['list', 'grid']) {
      if (mode === 'grid') {
        await press(trigger);
        assert.equal(await items.nth(2).getAttribute('aria-checked'), 'true');
        await press(items.nth(1));
        assert.equal(await menu.count(), 0);
      }
      assert.equal(await shelf.getAttribute('data-view'), mode);
      if (n === 30) {
        assert.ok((await shelf.locator('.shelf-title').allTextContents()).includes(longTitle));
        assert.ok(await rail.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      }
      if (n === 7 || n === 30) await shot(mode);
    }
    await press(trigger);
    await head.click({ position: { x: 150, y: 10 } });
    assert.equal(await menu.count(), 0);
    await press(trash);
    if (n >= 7) await bin.locator('li').nth(1).waitFor();
    else await bin.getByText('Trash is empty.').waitFor();
    assert.equal(await trash.locator('.ol-footer-count').textContent(), n >= 7 ? '2' : '');
    await expanded(true, true);
    await position();
    if (n === 7) await shot('both');
    await press(archive);
    await expanded(false, true);
    await position();
    if (n === 7) await shot('trash');
    await press(trash);
    await expanded(false, false);
    await position();
    assert.equal(trashReads.length, 1);
    await press(archive);
    await press(trash);
    await reload();
    await ready();
    await expanded(true, true);
    await replicas.first().waitFor();
    if (n >= 7) await bin.locator('li').nth(1).waitFor();
    assert.equal(await shelf.getAttribute('data-view'), 'grid');
    assert.equal(await trash.locator('.ol-footer-count').textContent(), n >= 7 ? '2' : '');
    await press(trigger);
    await press(items.first());
    assert.equal(await shelf.getAttribute('data-view'), n > 18 ? 'list' : 'grid');
    if (n === 30) {
      await rail.evaluate(el => { el.scrollTop = 100; });
      await pause();
      const scrolled = (await head.boundingBox()).y;
      await press(archive);
      await pause();
      result.scrolled = [scrolled, (await head.boundingBox()).y];
      assert.equal(result.scrolled[0], result.scrolled[1]);
      await press(archive);
      // The spacer holds the rail in place until the reopened page arrives.
      await replicas.nth(23).waitFor();
      await pause();
      assert.equal((await head.boundingBox()).y, scrolled);
      assert.equal(await shelf.evaluate(el => el.style.minHeight), '', 'reopen left an obsolete spacer');
      await press(archive);
      await rail.evaluate(el => { el.scrollTop = 0; });
      await pause();
      assert.equal(await shelf.evaluate(el => el.style.minHeight), '', 'scroll to top left an obsolete spacer');
      assert.equal((await head.boundingBox()).y, result.coordinates[0]);
      await press(archive);
    }
    await press(archive);
    await reload();
    await ready();
    await expanded(false, true);
    result.passed = true;
  } catch (error) {
    await shot('failure').catch(() => {});
    result.failure = String(error.stack);
    throw error;
  } finally {
    try { await settle(); } finally { await context.close(); }
  }
}

let browser;
try {
  const { actor, origin } = await control({ method: 'ready' });
  const counts = [7, 0, 1, 30];
  await control({ method: 'navigation_topics', topics: counts.map(n => ({ id: topic(n), title: 'Trail maintenance ' + n })) });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const n of counts) {
    await seed(actor, n);
    for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
      for (const scheme of n === 7 ? ['dark', 'light'] : [look === 'black' ? 'dark' : 'light']) {
        await check(browser, origin, width, look, scheme, n);
        console.log(engine, n, width, look, scheme, 'passed');
      }
    }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
