// Run from either checkout with OUTPUT ENGINE [--before] and the lane's browser environment.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2), before = flag === '--before';
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, before,
  build: pencilBuild(['rail-rename.mjs', 'outline-rail.mjs', 'folder-selection.mjs', 'rails.css']), cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};
const workspace_id = 'field-notes';
const ids = Array.from({ length: 48 }, (_, i) => 'walk-' + i);

async function seed(browser, { origin, actor, token, instance_id }) {
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Field notes' }] }))[0]);
  const topics = ids.map((id, i) => ({ id, workspace_id, title: ['Coastal walk', 'Town walk', 'Park walk'][i % 3] + ' ' + (i + 1) }));
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  const folder = async (name, topic_ids) => committed(await control({ method: 'folder', kind: 'folder.create',
    target: { workspace_id }, operation_id: randomUUID(), args: { name, topic_ids } })).folder.id;
  const early = await folder('Winter walks', ids.slice(16, 32)), late = await folder('Summer walks', ids.slice(32));
  // Leave an expanded folder above the root rows and another below them for scrolling in both directions.
  const page = await browser.newPage();
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const { authority: { authority_id, authority_epoch } } = await (await page.request.get(origin + '/api/bootstrap', { headers })).json();
  const target = { workspace_id, scope: 'root' };
  const { order } = await control({ method: 'agent_view', actor, name: 'workspace_topics', args: { ...target, order_scope: 'level' } });
  const entries = [ids[0], early, ...ids.slice(1, 16), late].map(id => ({ id, kind: ids.includes(id) ? 'topic' : 'folder' }));
  committed(await (await page.request.post(origin + '/api/command', { headers, data: {
    v: 1, instance_id, operation_id: randomUUID(), kind: 'outline.order_set', target, args: { entries },
    expected: { authority: { authority_id, authority_epoch }, order_revision: order.revision },
  } })).json());
  await page.close();
  return { early, late };
}

async function check(browser, origin, { early, late }, look, width) {
  const phone = width === 390, key = [engine, look, width].join('-');
  const wide = { width: phone ? 844 : width, height: 844 };
  const page = await browser.newPage({ viewport: wide, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const trace = { key, samples: [], writes: [] };
  report.cases.push(trace);
  page.on('pageerror', err => report.errors.push(err.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const { kind, args } = request.postDataJSON();
    if (kind === 'folder.rename' || kind === 'topic.update' && args.title) trace.writes.push(kind);
  });
  await page.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-one-outcome', 'on');
  }, look);
  const tree = page.locator('#outline[data-single] .ol-outcome[data-workspace-id="' + workspace_id + '"]');
  const list = tree.locator(':scope > .ol-topics'), rail = page.locator('#rail');
  const topic = i => tree.locator('a.nav-item[data-topic-id="' + ids[i] + '"]');
  const folder = id => tree.locator('.ol-folder[data-folder-id="' + id + '"] > .ol-folder-name');
  const input = tree.locator('.ol-rail-rename input');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const center = row => row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const shot = tag => page.screenshot({ path: join(out, key + '-' + tag + '.png') });
  const showDrawer = async () => {
    const opener = page.locator('#rail-open');
    if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await opener.click();
    await page.locator('#rail.open').waitFor();
  };
  const open = async row => {
    await center(row);
    const isFolder = await row.evaluate(el => el.matches('.ol-folder-name'));
    if (isFolder) await row.click({ button: 'right' });
    else await row.press('Shift+F10');
    const command = isFolder ? 'rename-folder' : 'rename';
    await page.locator('[role=menuitem][data-menu-key="' + command + '"]:not([aria-disabled=true])').press('Enter');
    await input.waitFor();
  };
  const cancel = async () => {
    await input.press('Escape');
    await input.waitFor({ state: 'detached' });
  };
  async function measure(row, stage) {
    await settle();
    const sample = await row.evaluate(el => {
      const title = el.querySelector('.topic-rail-title, .ol-folder-title');
      const field = el.closest('.ol-topics').querySelector('.ol-rail-rename input');
      const a = title.getBoundingClientRect(), b = field.getBoundingClientRect();
      const host = field.form.parentElement;
      return { width: innerWidth, text: field.value, title: title.textContent, editing: el.hasAttribute('data-rail-renaming'),
        focused: document.activeElement === field, selection: [field.selectionStart, field.selectionEnd],
        list: el.closest('.ol-topics').scrollTop, rail: document.getElementById('rail').scrollTop, host: host.scrollTop,
        x: b.x, y: b.y, height: b.height, titleCenter: a.y + a.height / 2, dx: b.x - a.x, padding: getComputedStyle(field).paddingLeft,
        dy: b.y + b.height / 2 - a.y - a.height / 2 };
    });
    trace.samples.push({ stage, ...sample });
    assert.ok(sample.editing && sample.focused && sample.text === sample.title, JSON.stringify(sample));
    assert.ok(Math.abs(sample.dx) <= 1, JSON.stringify(sample));
    // The old error is fixed at the scroll offset when the overlay was positioned.
    if (before && sample.host && !stage.endsWith('-scroll') && stage !== 'edge') {
      assert.ok(Math.abs(sample.dy + sample.host) <= 1, JSON.stringify(sample));
    } else if (!before || !sample.host) assert.ok(Math.abs(sample.dy) <= 1, JSON.stringify(sample));
    return sample;
  }
  try {
    await page.goto(origin + '/?topic=' + ids[0]);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    report.served ??= await verifyPencilBuild(page, report.build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (phone) await showDrawer();
    await topic(0).waitFor();
    const fold = tree.locator('.ol-topic-more[aria-expanded=false]');
    if (await fold.isVisible()) await fold.click();
    for (const id of [early, late]) {
      const button = folder(id);
      if (await button.getAttribute('aria-expanded') === 'false') await button.click();
    }
    await topic(40).waitFor();
    for (const [tag, row] of [['top-topic', topic(0)], ['top-folder', folder(early)],
      ['root', topic(10)], ['nested', topic(40)], ['folder', folder(late)]]) {
      if (phone) await page.setViewportSize(wide);
      await open(row);
      const top = tag.startsWith('top-');
      const opened = await measure(row, tag + '-open');
      const scroll = opened.list + opened.rail;
      assert.ok(top ? scroll === 0 : scroll >= 200, JSON.stringify(opened));
      if (!phone && !top) assert.ok(opened.list >= 200);
      if (phone) {
        // Phone Rename normally opens the topic page. Resize a live inline editor into the drawer.
        await page.setViewportSize({ width, height: 844 });
        await showDrawer();
        await center(row);
      }
      const start = await measure(row, tag);
      assert.equal(start.width, width);
      if (phone && !top) assert.ok(start.rail >= 200, JSON.stringify(start));
      await shot(tag);
      if (!top) {
        await input.evaluate(el => el.setSelectionRange(2, 5));
        const scroller = phone ? rail : list;
        await scroller.evaluate(el => el.scrollBy({ top: -42, behavior: 'instant' }));
        const moved = await measure(row, tag + '-scroll');
        assert.ok(Math.abs(moved.y - start.y - 42) <= 1);
        assert.deepEqual(moved.selection, [2, 5]);
        await page.setViewportSize({ width, height: 770 });
        const resized = await measure(row, tag + '-resize');
        assert.deepEqual(resized.selection, [2, 5]);
        if (tag === 'nested') await shot('resized');
        await page.setViewportSize({ width, height: 844 });
      }
      await cancel();
    }
    if (!phone) {
      await open(topic(10));
      for (const [key, i] of [['ArrowUp', 9], ['ArrowDown', 10]]) {
        await input.press(key);
        await input.press(key);
        await input.waitFor({ state: 'detached' });
        assert.ok(await topic(i).evaluate(el => el === document.activeElement));
        await open(topic(i));
        assert.ok((await measure(topic(i), key)).list >= 200);
      }
      // Put the field across the list boundary. Only the part inside may be painted.
      await topic(10).evaluate(el => {
        const list = el.closest('.ol-topics'), title = el.querySelector('.topic-rail-title').getBoundingClientRect();
        list.scrollTop += title.top + title.height / 2 - list.getBoundingClientRect().bottom + 4;
      });
      const edge = await measure(topic(10), 'edge');
      const bottom = await list.evaluate(el => el.getBoundingClientRect().bottom);
      assert.ok(Math.abs(edge.titleCenter + 4 - bottom) <= 1);
      if (!before) {
        assert.ok(edge.y < bottom && edge.y + edge.height > bottom);
        assert.ok(await input.evaluate((el, y) => document.elementFromPoint(el.getBoundingClientRect().x + 8, y + 2) !== el, bottom));
      }
      await shot('edge');
      await cancel();
    }
    assert.deepEqual(trace.writes, []);
    assert.equal(new URL(page.url()).searchParams.get('topic'), ids[0]);
    // Repeated edits must leave both the root and folder links usable.
    for (const i of [10, 40]) {
      if (phone) await showDrawer();
      await center(topic(i));
      if (phone) await topic(i).tap();
      else await topic(i).click();
      await page.waitForURL(url => url.searchParams.get('topic') === ids[i]);
      await page.locator('body[data-ready=true] #topic-title').filter({ hasText: await topic(i).locator('.topic-rail-title').textContent() }).waitFor();
    }
    console.log(key, trace.samples.length, 'geometry checks passed');
  } catch (error) {
    await shot('error');
    throw error;
  } finally { await page.close(); }
}

let browser;
try {
  const ready = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  const folders = await seed(browser, ready);
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) await check(browser, ready.origin, folders, look, width);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
