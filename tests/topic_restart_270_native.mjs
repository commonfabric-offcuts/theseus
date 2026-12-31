import { servedGraph, pageGraph, modulePattern } from './served_modules.mjs';
// Topic switches and startup across real stopped and restarted HTTP fixtures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, only] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const temp = await mkdtemp(path.join(tmpdir(), 'theseus-topic-restart-'));
const alternate = path.join(temp, 'web');
await cp('web', alternate, { recursive: true });
await appendFile(path.join(alternate, 'rails.css'), '\n/* A distinct build in the restart fixture. */\n');
const topicIds = ['a', 'b', 'c', 'd'].map(letter => 't-' + letter.repeat(32));
const names = ['Retained topic A', 'Retained topic B', 'Retained topic C', 'Retained topic D'];
const cases = [
  'switch on the same build', 'switch across a build', 'Back and Forward',
  'second choice in the right rail', 'second outline choice across a build',
  'Back, Forward, then a click across a build', 'Back then a click waits for history correction',
  'idle tab', 'failed app import', 'unreachable bootstrap', 'lost document modules',
];
const evidence = { engine, cases: [] };
await mkdir(out, { recursive: true });
let browser;
try {
  browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  evidence.version = browser.version();
  for (const scenario of cases.filter(name => !only || name === only)) {
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, errors, exit } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const row = { scenario, requests: [], errors: [] };
    evidence.cases.push(row);
    try {
      const { origin } = await control({ method: 'ready' });
      const readBuild = async () => (await (await fetch(origin + '/api/build')).json()).build;
      const initial = await readBuild();
      evidence.build ??= initial;
      assert.equal(initial, evidence.build);
      const topics = [...topicIds];
      const rightRail = scenario === 'second choice in the right rail';
      let workspace = 'w1';
      if (rightRail) {
        const seeded = await control({ method: 'agent_topic', operation_id: 'restart-second-choice-agent',
          team: true, title: names[2], body: 'The topic in the right rail.' });
        workspace = seeded.workspace_id;
        topics[2] = seeded.topic_id;
        const pipeline = (name, kind, args) => control({ method: 'pipeline', kind: 'pipeline.' + kind,
          operation_id: 'restart-second-choice-' + name, workspace_id: workspace, sender: 'agent',
          target: { workspace_id: workspace }, args });
        await pipeline('on', 'configure', { enabled: true });
        await pipeline('stages', 'stages_set', { stages: [{ stage_id: 'build', name: 'Build' }] });
        const { result: { number } } = await pipeline('item', 'item_add', {
          title: names[2], size: 'small', section: 'now', sources: [{ note: 'The restart check.' }]
        });
        await pipeline('piece', 'piece_start', { numbers: [number], topic_id: topics[2], stage_id: 'build' });
      }
      const ordinary = rightRail ? topics.slice(0, 2) : topics;
      await control({ method: 'navigation_topics', topics: ordinary.map((id, i) => ({ id, title: names[i], workspace_id: workspace })) });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => row.errors.push(error.message));
      let buildProbes = 0;
      page.on('request', request => { if (new URL(request.url()).pathname === '/api/build') buildProbes++; });
      page.on('response', response => {
        const url = new URL(response.url());
        if (response.request().isNavigationRequest() || /\/api\/(build|bootstrap)$/.test(url.pathname) || modulePattern('app.mjs').test(url.pathname))
          row.requests.push({ path: url.pathname + url.search, status: response.status(), time: Date.now() });
      });
      page.on('requestfailed', request => {
        const url = new URL(request.url());
        if (request.isNavigationRequest() || ['/api/build', '/api/bootstrap'].includes(url.pathname) || modulePattern('app.mjs').test(url.pathname))
          row.requests.push({ path: url.pathname + url.search, failed: request.failure()?.errorText, time: Date.now() });
      });
      const notice = page.locator('#topic-reconnecting');
      const title = page.locator('#topic-title');
      const at = index => page.locator(`#outline a[data-topic-id="${topics[index]}"]`);
      const arrived = async index => {
        await page.locator('#topic-title', { hasText: names[index] }).waitFor();
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(new URL(page.url()).searchParams.get('topic'), topics[index]);
      };
      const stamp = async () => (await page.evaluate(pageGraph)).build;
      const stop = () => control({ method: 'server_stop' });
      const start = changed => control({ method: 'server_start', ...(changed ? { web: alternate } : {}) });
      await page.goto(origin + '/?topic=' + topics[0], { waitUntil: 'domcontentloaded' });
      await arrived(0);
      assert.equal(await stamp(), initial);
      const disclosure = page.locator('#outline li[data-workspace-id="' + workspace + '"] .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
      await at(1).waitFor();
      const previous = await page.evaluate(() => performance.timeOrigin);
      const retained = async (index, timeOrigin = previous) => {
        await notice.waitFor({ state: 'visible' });
        assert.equal(await title.textContent(), names[index]);
        const destination = scenario === 'Back and Forward' ? 'The selected page' : names[1 - index];
        assert.equal(await notice.textContent(), 'Reconnecting… ' + destination + ' opens when the server is back.');
        assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
      };
      if (rightRail || scenario === 'second outline choice across a build') {
        const chosen = rightRail ? page.locator('#things .pipe-builds a.row[href*="' + topics[2] + '"]') : at(2);
        if (rightRail) {
          const pipeline = page.locator('#things details[data-key=pipeline]');
          await pipeline.waitFor();
          if (await pipeline.getAttribute('open') === null) await pipeline.locator(':scope > summary').click();
        }
        await chosen.waitFor();
        row.navigationDuringOutage = [];
        let down = true;
        page.on('request', request => {
          if (down && request.isNavigationRequest()) row.navigationDuringOutage.push(new URL(request.url()).search);
        });
        await stop();
        await at(1).click({ noWaitAfter: true });
        await retained(0);
        await chosen.click({ noWaitAfter: true });
        await notice.filter({ hasText: names[2] }).waitFor();
        assert.equal(await notice.textContent(), 'Reconnecting… ' + names[2] + ' opens when the server is back.');
        assert.equal(await page.evaluate(() => performance.timeOrigin), previous);
        assert.equal(await title.textContent(), names[0]);
        down = false;
        const changed = !rightRail;
        await start(changed);
        await arrived(2);
        assert.equal(await stamp() !== initial, changed);
        assert.deepEqual(row.navigationDuringOutage, []);
        assert.ok(row.requests.every(request => new URL(request.path, origin).searchParams.get('topic') !== topics[1]),
          'the earlier destination never asks for a full document');
      } else if (scenario.startsWith('Back, Forward, then') || scenario.startsWith('Back then a click')) {
        const forwarded = scenario.startsWith('Back, Forward, then');
        await at(1).click();
        await arrived(1);
        await at(3).click();
        await arrived(3);
        await page.evaluate(() => history.back());
        await arrived(1);
        assert.equal(await page.evaluate(() => performance.timeOrigin), previous);

        row.corrections = [];
        page.on('console', event => {
          const match = /^history correction (-?\d+)$/.exec(event.text());
          if (match) row.corrections.push(Number(match[1]));
        });
        await page.evaluate(() => {
          const go = history.go.bind(history);
          history.go = distance => { console.info('history correction ' + distance); go(distance); };
        });
        await stop();
        await page.evaluate(() => history.back());
        await page.waitForURL(url => url.searchParams.get('topic') === topics[0]);
        await notice.waitFor({ state: 'visible' });
        if (forwarded) {
          await page.evaluate(() => history.forward());
          await page.waitForURL(url => url.searchParams.get('topic') === topics[1]);
        }
        await at(2).click({ noWaitAfter: true });
        await notice.filter({ hasText: names[2] }).waitFor();
        assert.equal(await title.textContent(), names[1]);
        assert.equal(await page.evaluate(() => performance.timeOrigin), previous);
        await start(true);
        await arrived(2);
        assert.notEqual(await stamp(), initial);
        assert.deepEqual(row.corrections, forwarded ? [] : [1]);
        const destinations = row.requests.filter(request => new URL(request.path, origin).searchParams.has('topic'));
        assert.deepEqual(destinations.map(request => new URL(request.path, origin).searchParams.get('topic')),
          [topics[0], topics[2]], 'only the newest choice requests a new document');
      } else if (scenario === 'Back and Forward') {
        await at(1).click();
        await arrived(1);
        for (const [index, history] of [[0, 'back'], [1, 'forward']]) {
          const timeOrigin = await page.evaluate(() => performance.timeOrigin);
          await stop();
          await page.evaluate(history => window.history[history](), history);
          await retained(1 - index, timeOrigin);
          await start(false);
          await arrived(index);
        }
      } else if (scenario === 'idle tab') {
        const session = await page.locator('meta[name=aim-next-session]').getAttribute('content');
        await stop();
        assert.equal(await title.textContent(), names[0]);
        await start(false);
        await page.waitForFunction(session => document.querySelector('meta[name=aim-next-session]').content !== session,
          session, { timeout: 15000 });
        await arrived(0);
        assert.equal(await page.evaluate(() => performance.timeOrigin), previous);
        assert.equal(await notice.isVisible(), false);
        assert.equal(buildProbes, 0);
        await at(1).click();
        await arrived(1);
      } else if (scenario === 'failed app import' || scenario === 'unreachable bootstrap') {
        if (scenario === 'failed app import') {
          await page.route('**/api/build', route => route.fulfill({ json: {} }), { times: 1 });
        }
        const affected = url => scenario === 'failed app import'
          ? modulePattern('app.mjs').test(url.pathname) && url.searchParams.has('place')
          : url.pathname === '/api/bootstrap';
        await page.route(affected, async route => { await stop(); await route.abort(); }, { times: 1 });
        await at(1).click({ noWaitAfter: true });
        await notice.waitFor({ state: 'visible' });
        assert.equal(await notice.textContent(), 'Reconnecting… This page finishes opening when the server is back.');
        await start(true);
        await arrived(1);
        assert.notEqual(await stamp(), initial);
      } else if (scenario === 'lost document modules') {
        await stop();
        await start(true);
        const next = await readBuild();
        assert.notEqual(next, initial);
        let disconnected = false;
        await page.route('**/api/build', route =>
          disconnected ? route.abort('connectionrefused') : route.continue());
        const graph = await servedGraph(origin);
        assert.equal(graph.build, next);
        await page.route(url => url.pathname === graph.entry, async route => {
          row.moduleInterrupted = { time: Date.now(), url: route.request().url() };
          disconnected = true;
          await stop();
          row.moduleInterrupted.serverOff = Date.now();
          await route.abort();
        }, { times: 1 });
        await at(1).click({ noWaitAfter: true });
        await notice.waitFor({ state: 'visible' });
        assert.equal(await notice.textContent(), 'Reconnecting… This page finishes opening when the server is back.');
        assert.equal(await page.locator('#app-status').isVisible(), false);
        await start(true);
        disconnected = false;
        await arrived(1);
        assert.equal(await stamp(), next);
      } else {
        await stop();
        await at(1).click({ noWaitAfter: true });
        await retained(0);
        const changed = scenario === 'switch across a build';
        await start(changed);
        await arrived(1);
        assert.equal(await stamp() !== initial, changed);
      }
      assert.equal(await notice.isVisible(), false);
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } finally {
      await context.close();
      fixture.stdin.end();
      row.fixtureExit = await exit;
      assert.deepEqual(row.fixtureExit, { code: 0, signal: null }, errors());
    }
  }
} finally {
  if (browser) await browser.close();
  await writeFile(path.join(out, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
  await rm(temp, { recursive: true, force: true });
}
console.log(engine + ' passed ' + evidence.cases.length + ' restart cases');
