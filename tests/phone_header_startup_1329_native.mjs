// Inspect real frames on both sides of shell.begin(), including a new run in the same document.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(child);
const observations = [], faults = [];
let browser;

function watchHeader() {
  const frames = window.headerFrames = [];
  function sample() {
    const header = document.querySelector('#main > .topic-header');
    if (header) {
      const layout = header.dataset.topicHeaderLayout;
      const phase = document.body.hasAttribute('data-starting-page') ? 'html' :
        document.body.dataset.ready ? 'ready' : layout || 'starting';
      const fallback = document.querySelector('#pipeline-page:not([hidden]), #outcome-page:not([hidden])');
      const visible = [];
      for (const id of ['rail-open', 'things-open', 'topic-team-link', 'new-message', 'outcomes-home']) {
        const el = document.getElementById(id);
        if (!el?.getClientRects().length || getComputedStyle(el).visibility !== 'visible') continue;
        if (el.closest('.phone-header-controls, .topic-header-bar')) {
          const label = el.querySelector('.rail-open-label, .things-open-label');
          if (!label?.getClientRects().length) continue;
        }
        if (id === 'outcomes-home' && el.parentElement.id === 'main') continue;
        if (fallback && (id === 'rail-open' || id === 'new-message')) continue;
        if (id === 'rail-open' && document.getElementById('start-reload')) continue;
        visible.push(id + ' ' + el.innerText.trim());
      }
      const row = { url: location.search, phase, visible };
      const last = frames.at(-1);
      if (last && row.url === last.url && row.phase === last.phase && String(row.visible) === String(last.visible)) last.count++;
      else frames.push({ ...row, count: 1 });
    }
  }
  // WebKit may defer animation frames until the entry module runs.
  window.sampleHeader = sample;
  requestAnimationFrame(function paint() { sample(); requestAnimationFrame(paint); });
}

const ticks = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
async function hold(page, pattern) {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  let held = false, expired = false;
  const timer = setTimeout(() => { expired = true; resume(); }, 12000);
  await page.route(pattern, async route => { held = true; await gate; await route.continue(); }, { times: 1 });
  return () => {
    clearTimeout(timer);
    resume();
    assert.ok(held && !expired, 'paused ' + pattern);
  };
}

async function check(width, look) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: width <= 760,
    reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => faults.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  await page.addInitScript(watchHeader);
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await ticks(page);
  };
  const shot = async name => {
    await ticks(page);
    await page.screenshot({ path: join(output, width + '-' + name + '.png') });
  };
  const record = async name => {
    const frames = await page.evaluate(() => window.headerFrames.splice(0));
    observations.push({ width, name, frames });
    console.log(width, name, JSON.stringify(frames));
    return frames;
  };
  const drawer = page.locator('#rail-open');
  const open = async () => {
    await drawer.tap();
    await page.locator('#rail.open').waitFor();
    assert.equal(await drawer.getAttribute('aria-expanded'), 'true');
  };
  const checkDrawer = async () => {
    await open();
    await page.keyboard.press('Escape');
    await page.locator('#rail-open[aria-expanded=false]:focus').waitFor();
  };
  const phone = async () => {
    await ready();
    const row = page.locator('[data-topic-header-layout="phone"] .phone-header-controls');
    await row.getByRole('button', { name: /^Outcomes and topics/ }).waitFor();
    const things = row.getByRole('button', { name: /^Pipeline & pages/ });
    await things.waitFor();
    for (const button of [drawer, things]) {
      const box = await button.boundingBox();
      assert.equal(box.width, 44);
      assert.equal(box.height, 44);
    }
    await things.tap();
    await page.locator('html[data-things-open] #things-close').tap();
    await page.locator('html[data-things-open]').waitFor({ state: 'detached' });
  };

  const releaseEntry = await hold(page, '**/app.mjs');
  const releaseBootstrap = await hold(page, '**/api/bootstrap');
  try {
    await page.goto(origin + '/?conversation=w1', { waitUntil: 'commit' });
    await page.locator('body[data-starting-page] #rail-open').waitFor({ state: 'attached' });
    await page.waitForFunction(() => [...document.querySelectorAll('link[rel=stylesheet]')].every(link => link.sheet),
      null, { polling: 20 });
    await page.evaluate(() => window.sampleHeader());
    if (engine === 'chromium') await shot('html');
    releaseEntry();
    await page.locator('html[data-rails] #things-open').waitFor({ state: 'attached' });
    await shot('rails');
  } finally {
    releaseBootstrap();
  }
  await phone();
  await shot('conversation');
  const initial = await record('conversation');
  assert.ok(initial.some(r => r.phase === 'html'), 'before app starts');
  assert.ok(initial.some(r => r.phase === 'starting' && r.count >= 2), 'before the header mounts');
  await page.evaluate(() => { window.initialHeaderDocument = document; });
  await open();
  const disclosure = page.locator('#outline .ol-outcome[data-workspace-id="w1"] .ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.tap();
  const releaseNext = await hold(page, '**/api/bootstrap');
  try {
    await page.locator('#outline a.nav-item[data-topic-id="t1"]').tap();
    await page.waitForURL(url => url.searchParams.get('topic') === 't1', { waitUntil: 'commit' });
    await page.locator('body:not([data-ready]) #things-open').waitFor({ state: 'attached' });
    await shot('moving');
  } finally { releaseNext(); }
  await phone();
  assert.ok(await page.evaluate(() => window.initialHeaderDocument === document), 'moved in the original document');
  await shot('topic');
  const moved = await record('topic');
  assert.ok(moved.some(r => r.url.startsWith('?topic=t1') && r.phase === 'starting' && r.count >= 2));

  if (width === 390) {
    for (const route of ['workspace=w1', 'pipeline=w1']) {
      await page.goto(origin + '/?' + route);
      await ready();
      await shot(route.split('=')[0]);
      await record(route);
      assert.match(await drawer.innerText(), route.startsWith('workspace') ? /Outcomes/ : /Topics/);
      await checkDrawer();
    }

    // A refused topic still offers both ways out.
    await page.goto(origin + '/?topic=missing');
    await page.locator('#app-status #start-reload').waitFor();
    await shot('refused');
    await record('refused');
    await checkDrawer();

    // A Conversation may turn into an Outcome after the right button was created.
    await page.route('**/api/view', async route => {
      const name = route.request().postDataJSON().name;
      if (name === 'conversation') {
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...await response.json(), conversation: null } });
      }
      if (name === 'changes') await ticks(page);
      await route.continue();
    });
    await page.goto(origin + '/?conversation=w1');
    await ready();
    await page.locator('#outcome-page').waitFor();
    await record('missing conversation');
    await checkDrawer();
    await page.unroute('**/api/view');
  }

  for (const path of ['/?health', '/']) {
    const release = await hold(page, '**/api/bootstrap');
    try {
      await page.goto(origin + path, { waitUntil: 'commit' });
      await page.locator('body:not([data-starting-page])').waitFor({ state: 'attached' });
      await ticks(page);
    } finally { release(); }
    await ready();
    await shot(path === '/' ? 'home' : 'health');
    await record(path);
    assert.equal(await drawer.isVisible(), false);
    if (path === '/?health') await page.locator('#main > #outcomes-home').waitFor();
  }
  await page.close();
}

async function checkDesktop() {
  const page = await browser.newPage({ viewport: { width: 960, height: 844 } });
  page.on('pageerror', error => faults.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true] [data-topic-header-layout=desktop]').waitFor();
  const things = page.locator('.eyebrow-row #things-open');
  assert.match(await things.innerText(), /Pipeline & pages/);
  await things.click();
  await page.locator('html[data-things-open] #things-close').click();
  await page.close();
}

let origin;
try {
  ({ origin } = await control({ method: 'ready' }));
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  await check(390, 'black');
  await check(834, 'paper');
  await checkDesktop();
  assert.deepEqual(faults, []);
  const flashes = observations.flatMap(({ frames }) => frames.filter(r => r.visible.length));
  assert.deepEqual(flashes, [], 'no obsolete header controls during startup or navigation');
} finally {
  await browser?.close();
  child.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'frames.json'), JSON.stringify({ observations, faults, ended }, null, 2));
  assert.deepEqual(ended, { code: 0, signal: null }, errors());
}
