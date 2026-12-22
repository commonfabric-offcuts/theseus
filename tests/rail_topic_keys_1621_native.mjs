// From either checkout, run this file with OUTPUT ENGINE [--before].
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
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), before, engine,
  build: pencilBuild(['arrow-reach.mjs', 'quick-create.mjs', 'rail-rename.mjs', 'outline-rail.mjs', 'rail-topic-fold.mjs']), cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};

async function check(browser, origin, look, width) {
  const phone = width === 390, key = engine + '-' + look + '-' + width;
  const workspace_id = 'walks-' + key, topic = 'map-' + key;
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: (phone ? 'Weekend walks' : 'Trail notes') + (look === 'paper' ? ' in Marin' : ' in Sonoma') }] }))[0]);
  (await control({ method: 'navigation_topics', topics: [
    { workspace_id, id: topic, title: 'Trail map' }, { workspace_id, id: 'gear-' + key, title: 'What to bring' },
  ] })).forEach(committed);
  const folderId = committed(await control({ method: 'folder', kind: 'folder.create', target: { workspace_id },
    args: { name: 'Picnic plans' }, operation_id: 'folder-' + key })).folder.id;
  const viewport = { width, height: phone ? 844 : 960 };
  const page = await browser.newPage({ viewport, hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  const trace = { key, saves: [], publishes: [], renames: [], steps: [] };
  report.cases.push(trace);
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/command') return;
    const act = request.postDataJSON();
    if (act.kind === 'opening.save') trace.saves.push([act.args.title, act.args.topic_id]);
    if (act.kind === 'opening.publish') trace.publishes.push(act.target.opening_id);
    if (act.kind === 'topic.update' && act.args.title) trace.renames.push(act.args.title);
  });
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const tree = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace_id + '"]');
  const row = id => tree.locator('a.nav-item[data-topic-id="' + id + '"]');
  const title = text => tree.locator('.topic-rail-title').filter({ hasText: new RegExp('^' + text + '$') }).first();
  const pencil = tree.locator('#ol-pencil-' + workspace_id), create = tree.locator('#ol-new-topic-' + workspace_id);
  const rename = tree.locator('input[aria-label="Topic name"]');
  const show = async () => {
    const opener = page.locator('#rail-open');
    if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await opener.click();
    const disclosure = tree.locator('.ol-disclosure').first();
    await disclosure.waitFor();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await row(topic).waitFor();
  };
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
  const focused = field => field.evaluate(el => el === document.activeElement);
  const selection = field => field.evaluate(el => [el.selectionStart, el.selectionEnd]);
  const middle = field => field.evaluate(el => el.setSelectionRange(3, 3));
  const closed = field => field.waitFor({ state: 'detached' });
  try {
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    report.served ??= await verifyPencilBuild(page, report.build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const platform = await page.evaluate(() => navigator.userAgentData?.platform || navigator.platform);
    const chord = trace.chord = onMac({ platform }) ? 'Shift+Meta+Enter' : 'Shift+Control+Enter';
    const original = trace.original = page.url();
    await show();
    await pencil.click();
    for (const text of ['Coastal path', 'Forest trail']) {
      await create.fill(text);
      await create.press(chord);
      if (before) {
        await page.waitForURL(url => url.searchParams.get('topic') === trace.saves[0]?.[1]);
        trace.navigated = page.url();
        assert.notEqual(trace.navigated, original);
        await closed(create);
        return;
      }
      await title(text).waitFor();
      await page.waitForFunction(id => {
        const el = document.getElementById(id);
        return el && document.activeElement === el && !el.readOnly && el.value === '';
      }, 'ol-new-topic-' + workspace_id);
      assert.equal(page.url(), original);
      trace.steps.push(text);
    }
    await title('Coastal path').waitFor();
    assert.equal(new Set(trace.publishes).size, 2);
    await shot('created');
    await create.press('Escape');
    await closed(create);
    assert.equal(await focused(pencil), true);

    const arrows = async (field, text, up, expected) => {
      const arrow = up ? 'ArrowUp' : 'ArrowDown', edge = up ? 0 : text.length;
      await field.fill(text);
      await middle(field);
      await field.press('Shift+' + arrow);
      const [start, end] = await selection(field);
      assert.ok(up ? start < 3 && end === 3 : start === 3 && end > 3, 'native selection ' + arrow + ' ' + [start, end]);
      assert.equal(await focused(field), true);
      await field.press(arrow);
      assert.deepEqual(await selection(field), [edge, edge]);
      await middle(field);
      await field.press(arrow);
      assert.deepEqual(await selection(field), [edge, edge]);
      assert.equal(await focused(field), true);
      await field.press(arrow);
      await closed(field);
      await title(text).waitFor();
      assert.equal(await focused(expected), true, 'neighbor after ' + text);
      assert.equal(page.url(), original);
      trace.steps.push(text + ' ' + arrow);
    };
    const outcome = tree.locator('a.ol-name');
    await pencil.click();
    await arrows(create, 'Lake crossing', true, outcome);
    await pencil.click();
    const first = row(trace.saves.at(-1)[1]);
    await arrows(create, 'Return by ferry', false, first);
    const count = trace.saves.length;
    for (const [arrow, expected] of [['ArrowUp', outcome], ['ArrowDown', row(trace.saves.at(-1)[1])]]) {
      await pencil.click();
      await create.press(arrow);
      await closed(create);
      assert.equal(await focused(expected), true);
    }
    await pencil.click();
    await page.locator('#outline .ol-heading').first().click({ position: { x: 4, y: 4 } });
    await closed(create);
    assert.equal(trace.saves.length, count);

    // A phone starts Rename on the topic page. Resize the desktop editor
    // before pressing the keys to exercise the same overlay at 390 pixels.
    const target = row(trace.saves[1][1]);
    const edit = async () => {
      if (phone) await page.setViewportSize({ width: 844, height: viewport.height });
      await show();
      await target.scrollIntoViewIfNeeded();
      await target.press('Shift+F10');
      await page.locator('[role=menuitem][data-menu-key=rename]:not([aria-disabled=true])').press('Enter');
      await rename.waitFor();
      if (phone) {
        await page.setViewportSize(viewport);
        await show();
        await rename.waitFor();
      }
      assert.equal(await focused(rename), true);
    };
    for (const [text, key] of [['Forest loop', chord], ['Pine forest', 'Enter']]) {
      await edit();
      await rename.fill(text);
      if (key === chord) await shot('rename');
      await rename.press(key);
      await closed(rename);
      await title(text).waitFor();
      assert.equal(await focused(target), true);
      assert.equal(page.url(), original);
    }
    await edit();
    await arrows(rename, 'Upper trail', true, first);
    await edit();
    await arrows(rename, 'Lower trail', false, row(trace.saves[0][1]));
    await edit();
    await rename.press('ArrowUp');
    assert.deepEqual(await selection(rename), [0, 0]);
    await rename.press('ArrowUp');
    await closed(rename);
    assert.equal(await focused(first), true);
    await edit();
    await rename.fill('');
    await rename.press('ArrowDown');
    await closed(rename);
    assert.equal(await focused(row(trace.saves[0][1])), true);
    assert.deepEqual(trace.renames, ['Forest loop', 'Pine forest', 'Upper trail', 'Lower trail']);
    const folder = tree.locator('[data-folder-id="' + folderId + '"]');
    const folderName = folder.locator(':scope > .ol-folder-name');
    const nested = folder.locator('#ol-new-topic-' + folderId);
    await folderName.hover();
    await folder.locator('#ol-pencil-' + folderId).click();
    await nested.fill('Lunch stops');
    await nested.press(chord);
    await folder.locator('.topic-rail-title').filter({ hasText: 'Lunch stops' }).waitFor();
    assert.equal(await focused(nested), true);
    assert.equal(await nested.inputValue(), '');
    assert.equal(page.url(), original);

    // A late confirmation must neither reopen a dismissed editor nor
    // steal focus, and pressing the shortcut twice cannot publish twice.
    const release = Promise.withResolvers();
    const hold = async route => {
      if (route.request().postDataJSON().kind === 'opening.publish') await release.promise;
      await route.continue();
    };
    await page.route('**/api/command', hold);
    try {
      const pending = page.waitForRequest(req => req.url().endsWith('/api/command') && req.postDataJSON().kind === 'opening.publish');
      await nested.fill('Water stops');
      await nested.press(chord);
      await pending;
      assert.equal(await nested.evaluate(el => el.readOnly), true);
      await nested.press(chord);
      if (phone) await nested.press('Escape');
      else await folderName.focus();
    } finally { release.resolve(); }
    await closed(nested);
    await folder.locator('.topic-rail-title').filter({ hasText: 'Water stops' }).waitFor();
    await page.unroute('**/api/command', hold);
    if (!phone) assert.equal(await focused(folderName), true);
    assert.equal(page.url(), original);
    trace.steps.push('Folder saves and delayed ' + (phone ? 'Escape' : 'blur'));
    await pencil.click();
    await create.fill('Evening picnic');
    await create.press('Enter');
    await page.waitForURL(url => url.searchParams.get('topic') === trace.saves[6]?.[1]);
    await closed(create);
    trace.opened = page.url();
    assert.equal(trace.saves.length, 7);
    assert.equal(new Set(trace.publishes).size, 7);
    assert.equal(trace.publishes.length, 7);
    console.log(key, 'passed');
  } catch (error) {
    trace.focus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 300));
    trace.rows = await tree.locator('a.nav-item').allTextContents();
    await shot('failure');
    console.error(key, JSON.stringify(trace));
    throw error;
  } finally { await page.close(); }
}

// No quiet slot remains after the current topic and eight unread links.
// Down dismisses the empty editor while focus is still in transit.
async function checkCrowded(browser, origin, agent) {
  const workspace_id = 'busy-' + engine;
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Group walks' }] }))[0]);
  const topics = Array.from({ length: 9 }, (_, i) => ({ id: workspace_id + '-' + i, workspace_id, title: 'Report ' + i }));
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  for (const topic of topics.slice(1)) {
    committed(await control({ method: 'agent_message', topic_id: topic.id, operation_id: topic.id + '-news',
      sender: agent, join: true, source: 'topic', body: 'Trail news', divergence_reason: 'Updated trail forecast' }));
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 1040 } });
  const trace = report.crowded = { saves: [], publishes: [], states: [] };
  const original = origin + '/?topic=' + topics[0].id;
  const tree = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace_id + '"]');
  const disclosure = tree.locator('.ol-disclosure').first();
  const field = tree.locator('#ol-new-topic-' + workspace_id);
  const titles = ['After folding', 'Second while full'];
  const latest = tree.locator('a[data-topic-id]').filter({ hasText: titles[1] });
  const afterPaint = () => page.evaluate(() => new Promise(done => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }));
  const checkFocus = async (step, focused) => {
    await afterPaint();
    const state = await latest.evaluate(el => ({ visible: !!el.getClientRects().length,
      focused: el === document.activeElement, folded: el.dataset.railFold === 'folded',
      at: document.activeElement?.dataset.topicId }));
    trace.states.push({ step, ...state });
    assert.equal(state.visible, focused, step);
    assert.equal(state.focused, focused, step);
    assert.equal(state.folded, !focused, step);
    if (!focused) assert.ok(topics.some(topic => topic.id === state.at));
    assert.equal(page.url(), original);
  };
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/command') return;
    const act = request.postDataJSON();
    if (act.kind === 'opening.save') trace.saves.push(act.args.title);
    if (act.kind === 'opening.publish') trace.publishes.push(act.target.opening_id);
  });
  try {
    await page.goto(original);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await tree.locator('a[data-topic-id]:has(.unread-count,.rail-pip,.topic-state.mine), a[data-topic-id][data-cover-waiting]').nth(7).waitFor({ state: 'attached' });
    await disclosure.click();
    await tree.locator('#ol-pencil-' + workspace_id).click();
    const platform = await page.evaluate(() => navigator.userAgentData?.platform || navigator.platform);
    for (const title of titles) {
      await field.fill(title);
      await field.press(onMac({ platform }) ? 'Shift+Meta+Enter' : 'Shift+Control+Enter');
      await tree.locator('.topic-rail-title').filter({ hasText: title }).waitFor();
      await tree.locator('input:focus:not([readonly])').waitFor();
      assert.equal(await field.inputValue(), '');
      const visible = await tree.locator('a[data-topic-id]:visible .topic-rail-title').allTextContents();
      for (const topic of topics) assert.ok(visible.includes(topic.title));
      assert.equal(page.url(), original);
    }
    await page.mouse.move(700, 520);
    await field.press('ArrowDown');
    await field.waitFor({ state: 'detached' });
    await checkFocus('Down', true);
    await page.setViewportSize({ width: 1420, height: 1020 });
    await checkFocus('resize', true);
    await page.screenshot({ path: join(out, engine + '-crowded-focused.png') });
    await page.keyboard.press('ArrowDown');
    await checkFocus('departure', false);
    await page.screenshot({ path: join(out, engine + '-crowded-departure.png') });
    assert.deepEqual(trace.saves, titles);
    assert.equal(trace.publishes.length, 2);
    assert.equal(new Set(trace.publishes).size, 2);
    console.log(engine, 'crowded focus passed');
  } finally { await page.close(); }
}

let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) await check(browser, origin, look, width);
  if (!before) await checkCrowded(browser, origin, agent);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
