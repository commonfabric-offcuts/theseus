// From either checkout, run this file with OUTPUT ENGINE [--before].
// Delay only the existing list responses. A live update must clear the badge
// without borrowing the result of a workspace_topics read.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2), before = flag === '--before';
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), before, engine,
  build: pencilBuild(['topic-navigation.mjs', 'outline-rail.mjs', 'sidebar-refresh.mjs']), cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};

async function check(browser, { origin, actor, agent }, filed, archive) {
  const key = (filed ? 'folder' : 'root') + (archive ? '-archive' : '-answer');
  const look = archive ? 'black' : 'paper', id = 'ask-' + key, workspace_id = 'day-' + key;
  (await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Travel plans' }] })).forEach(committed);
  (await control({ method: 'navigation_topics', topics: [{ id, workspace_id, title: 'Choose a date' }] })).forEach(committed);
  if (filed) {
    const folder = committed(await control({ method: 'folder', kind: 'folder.create', args: { name: 'Planning' },
      target: { workspace_id }, operation_id: id + '-folder' })).folder.id;
    committed(await control({ method: 'folder', kind: 'folder.place', operation_id: id + '-file',
      target: { workspace_id }, args: { topic_ids: [id], dest: folder, mode: 'move' } }));
  }
  const question = { actor_id: actor, text: 'Is Tuesday good?', options: ['Yes', 'No'], default: 'Yes', reason: null };
  const { message_id } = committed(await control({ method: 'agent_message', operation_id: id + '-question', topic_id: id,
    sender: agent, join: true, whole_topic: true, body: question.text, read: true,
    post_args: { addressees: [actor], intent: 'ask', divergence_reason: 'Separate travel plans',
      ask_wait: { root_id: null, cover_revision: 0, questions: [question] } } }));
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const outcome = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace_id + '"]');
  const link = outcome.locator('a[data-topic-id="' + id + '"]');
  const rec = { key, look, views: [], held: [] };
  report.cases.push(rec);
  const view = request => request.url().endsWith('/api/view') ? request.postDataJSON() : null;
  const state = () => link.evaluate(el => ({ badge: el.querySelector('.rail-need')?.textContent ?? null,
    wait: el.hasAttribute('data-cover-waiting'), href: el.dataset.href, current: el.getAttribute('aria-current') }));
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const shot = name => page.screenshot({ path: join(out, engine + '-' + key + '-' + name + '.png') });
  const cleared = { badge: null, wait: false, href: '?topic=' + id + '&at=latest', current: 'page' };
  const rowResponse = () => page.waitForResponse(async response => {
    if (view(response.request())?.name !== 'workspace_topics') return false;
    const item = (await response.json()).items?.find(item => item.id === id);
    return item?.wait_counts?.questions === 0 && item.needs_you === 0;
  });
  let phase = 'open', release;
  const held = new Promise(resolve => { release = resolve; });
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    const data = view(request);
    if (data) rec.views.push([phase, data.name, data.args.folder_id ? 'folder' : data.args.scope ?? '']);
  });
  await page.route('**/api/view', async route => {
    const { name, args } = view(route.request());
    if (phase === 'change' && name === 'workspace_topics') {
      rec.held.push(args.folder_id ? 'folder' : args.scope);
      await held;
    }
    await route.continue();
  });
  try {
    await page.goto(origin + '/?topic=' + id);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    report.served ??= await verifyPencilBuild(page, report.build);
    const toggle = outcome.locator('.ol-disclosure').first();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    if (filed) {
      const name = outcome.locator('.ol-folder-name').first();
      if (await name.getAttribute('aria-expanded') !== 'true') await name.locator('.ol-folder-title').click();
    }
    await link.locator('.rail-need').waitFor();
    await frames();
    rec.initial = await state();
    assert.equal(rec.initial.badge, before ? '1' : 'Ask');
    if (!before) assert.equal(await link.locator('.rail-need').getAttribute('title'), '1 Ask waiting on you');
    assert.equal(rec.initial.wait, true);
    await shot('initial');
    phase = 'change';
    const zero = page.waitForResponse(async response => {
      if (view(response.request())?.name !== 'topic_dossier_counts') return false;
      const data = await response.json();
      return data.topic_id === id && data.counts.wait_counts?.questions === 0;
    });
    if (archive) {
      const stack = page.locator('#messages .reply-stack[data-stack="' + message_id + '"]').first();
      await stack.hover();
      const done = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON().kind === 'stack.aside');
      await stack.locator('[aria-label="Archive"]').first().click();
      committed(await (await done).json());
    } else committed(await control({ method: 'agent_thumb', sender: actor, message_id, operation_id: id + '-answer' }));
    const data = await (await zero).json();
    rec.liveCounts = data.counts.wait_counts;
    await frames();
    rec.live = await state();
    if (before) assert.equal(rec.live.badge, '1');
    else assert.deepEqual(rec.live, cleared);
    await shot('live');
    const refreshed = rowResponse();
    release();
    await refreshed;
    await frames();
    rec.after = await state();
    if (!before) assert.deepEqual(rec.after, cleared);
    phase = 'reread';
    const again = rowResponse();
    (await control({ method: 'navigation_topics', topics: [{ id: id + '-more', workspace_id, title: 'One more' }] })).forEach(committed);
    await again;
    await frames();
    rec.reread = await state();
    if (!before) assert.deepEqual(rec.reread, cleared);
    rec.listReads = rec.views.filter(([p, name]) => p === 'change' && name === 'workspace_topics').map(v => v[2]).sort();
    assert.deepEqual(rec.listReads, filed ? ['folder', 'root'] : ['root']);
    console.log(engine, key, rec.live, rec.listReads);
  } finally {
    release();
    await page.close();
  }
}

let browser;
try {
  const ready = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const filed of [true, false]) for (const archive of [false, true]) await check(browser, ready, filed, archive);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
