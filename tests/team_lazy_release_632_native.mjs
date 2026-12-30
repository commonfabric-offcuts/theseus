import { servedGraph, assetPath } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = ''] = process.argv.slice(2);
await mkdir(output);
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const views = { Agents: 'team-agent-cards.js', Day: 'team-agent-day.js', New: 'agent-creation.mjs' };
const results = [];
let browser;

async function check(engine, width, theme, action, failure) {
  const name = [engine, theme, action, failure].join('-');
  if (selected && !new RegExp(selected).test(name)) return;
  const result = { name, requests: [], errors: [] };
  results.push(result);
  if (!browser) browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  const phone = width === 390;
  const directTeam = action === 'TeamNew';
  const asset = directTeam ? views.New : views[action];
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, isMobile: phone, hasTouch: phone });
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const original = await servedGraph(origin);
    let current = original;
    const start = origin + (directTeam ? '/?team=w1&member=agent-a' : '/?topic=t1');
    const url = directTeam ? start : start + '&view=agents';
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => result.errors.push(error.message));
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (path === '/api/build' || Object.values(views).some(file => [original, current].some(graph => path === assetPath(graph, file))))
        result.requests.push({ path, url: response.url(), status: response.status() });
    });
    const press = target => phone ? target.tap() : target.click();
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    const grid = page.locator('#team-page .team-grid');
    const card = grid.locator('[data-team-actor="agent-a"]');
    const day = page.locator('[data-agent-view="agent-a"]');
    const add = page.getByRole('button', { name: directTeam ? '+ New agent' : 'New agent…', exact: true });
    const form = page.locator('.agent-creation-card');
    const agents = page.locator('#topic-team-link');
    const all = page.getByRole('radio', { name: /^All agents · / });
    await page.goto(start);
    await ready();
    const markEntry = () => page.evaluate(() => {
      history.replaceState({ ...history.state, testEntry: 'kept' }, '');
      return { length: history.length, state: history.state };
    });
    // Team must preserve its original entry through both All agents and New
    // agent. Only the topic tab opens a new history entry of its own.
    const teamEntry = directTeam ? await markEntry() : null;
    const initialLength = await page.evaluate(() => history.length);
    if (action !== 'Agents' && !directTeam) { await press(agents); await card.waitFor(); }
    const showShelf = async () => {
      const shelf = page.locator('.topic-roster-toggle');
      if (await shelf.getAttribute('aria-expanded') === 'false') await press(shelf);
    };
    if (action === 'New' || failure === 'superseded') await showShelf();
    if (directTeam) await press(all);
    const open = () => press(action === 'Agents' ? agents : action === 'Day' ? card.getByRole('button', { name: 'Builder', exact: true }) : add);
    const shown = () => (action === 'Agents' ? card : action === 'Day' ? day : form).waitFor();
    if (failure === 'current') {
      result.requests.length = 0;
      await open();
      await shown();
      if (action === 'Day') { await day.getByRole('button', { name: '‹ Agents', exact: true }).click(); await card.waitFor(); }
      assert.equal(result.requests.filter(r => r.path === '/api/build').length, 0, 'a healthy import does not ask for the build');
    } else if (['release', 'superseded', 'cancelled', 'accepted', 'replacement-retry'].includes(failure)) {
      result.release = await fixture.control({ method: 'publish-web-build', change_views: true });
      current = await servedGraph(origin);
      assert.equal(original.build, result.release.before);
      assert.equal(current.build, result.release.after);
      assert.notEqual(assetPath(original, asset), assetPath(current, asset));
      let refusedReplacement = false;
      if (failure === 'replacement-retry') {
        await page.route(origin + assetPath(current, views.Agents), route => {
          if (refusedReplacement) return route.continue();
          refusedReplacement = true;
          return route.fulfill({ status: 503, body: 'Fixture temporary failure on the replacement page' });
        });
      }
      let releaseCreation;
      if (failure === 'superseded') {
        const delayed = new Promise(resolve => { releaseCreation = resolve; });
        let creationRequested;
        const started = new Promise(resolve => { creationRequested = resolve; });
        await page.route(origin + assetPath(original, views.New), async route => {
          creationRequested();
          await delayed;
          await route.continue();
        });
        await press(add);
        await started;
      }
      const [failedAsset] = await Promise.all([
        page.waitForResponse(r => r.url() === origin + assetPath(original, asset)),
        open(),
      ]);
      assert.equal(failedAsset.status(), 404, 'the actual adapter refuses a prior build asset');
      const notice = page.locator('.team-load-failure:visible');
      await notice.getByText('Theseus updated.', { exact: true }).waitFor();
      assert.equal(await notice.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
      await page.screenshot({ path: join(output, name + '.png') });
      if (releaseCreation) {
        releaseCreation();
        await page.waitForFunction(() => document.querySelector('.team-add-agent')?.disabled === false);
        assert.equal(await notice.count(), 1, 'a late form failure does not replace the selected day');
        assert.equal(result.requests.filter(r => r.path === '/api/build').length, 1);
      }
      assert.equal(page.url(), url);
      const historyBefore = teamEntry ?? await markEntry();
      if (directTeam) assert.deepEqual(await page.evaluate(() => ({ length: history.length, state: history.state })), teamEntry);
      assert.equal(historyBefore.length, initialLength + (directTeam ? 0 : 1));
      const reload = notice.getByRole('button', { name: 'Reload', exact: true });
      const confirmReload = async accepted => {
        await page.evaluate(() => window.addEventListener('beforeunload', event => {
          event.preventDefault();
          event.returnValue = '';
        }, { once: true }));
        const dialog = page.waitForEvent('dialog');
        const pressed = press(reload);
        const guard = await dialog;
        assert.equal(guard.type(), 'beforeunload');
        if (accepted) await guard.accept();
        else await guard.dismiss();
        await pressed;
      };
      if (failure === 'cancelled') {
        await confirmReload(false);
        assert.equal(page.url(), url);
        // Browser chrome can refresh the document without dispatching an
        // interaction event to it after the canceled navigation.
        await page.reload();
        await ready();
        assert.equal(page.url(), url);
        // The durable tab address survives. Only the marked reload can reopen the day.
        await card.waitFor();
        assert.equal(await agents.getAttribute('aria-expanded'), 'true');
        await day.waitFor({ state: 'hidden' });
      } else {
        await Promise.all([page.waitForNavigation(), failure === 'accepted' ? confirmReload(true) : press(reload)]);
        await ready();
        assert.equal(page.url(), url);
        assert.deepEqual(await page.evaluate(() => ({ length: history.length, state: history.state })), historyBefore);
        assert.equal(await page.evaluate(() => sessionStorage.getItem('agents-reload')), null);
        if (failure === 'replacement-retry') {
          assert.ok(refusedReplacement);
          await press(notice.getByRole('button', { name: 'Try again', exact: true }));
        }
        await shown();
        assert.ok(result.requests.some(r => r.path === assetPath(current, asset)));
        if (action === 'Agents') {
          await showShelf();
          await page.getByRole('heading', { name: /^In this topic · \d+$/ }).waitFor();
          await add.waitFor();
        }
        if (action === 'Day') {
          await form.waitFor({ state: 'hidden' });
          await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
          await card.waitFor();
        }
        if (directTeam) {
          assert.equal(await all.getAttribute('aria-checked'), 'true');
          const outcome = form.locator('[data-outcome=w1]');
          await outcome.waitFor();
          assert.equal(await outcome.getAttribute('aria-pressed'), 'false');
        }
      }
    } else {
      let refused = 0;
      await page.route(url => url.pathname === assetPath(original, asset), route => {
        refused++;
        return refused === 1 ? route.fulfill({ status: 503, body: 'Fixture temporary module failure' }) : route.continue();
      });
      if (failure === 'offline') await page.route('**/api/build', route => route.fulfill({ status: 503, body: 'Fixture interrupted build check' }));
      await open();
      const notice = page.locator('.team-load-failure');
      const retry = notice.getByRole('button', { name: 'Try again', exact: true });
      await retry.waitFor();
      assert.equal(await notice.getByRole('button', { name: 'Reload', exact: true }).count(), 0);
      if (!directTeam && action !== 'Day') {
        await notice.getByRole('button', { name: '‹ Feed', exact: true }).waitFor({ state: 'hidden' });
        await page.getByRole('tab', { name: 'Feed', exact: true }).waitFor();
      }
      assert.ok(await retry.evaluate(node => node.classList.contains('choice-chip')));
      if (phone) assert.ok((await retry.boundingBox()).height >= 44);
      await page.screenshot({ path: join(output, name + '.png') });
      await press(retry);
      await shown();
      assert.equal(refused, 2, 'retry makes a fresh module request');
      assert.equal(page.url(), url);
    }
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
  } finally {
    await context.close();
    child.stdin.end();
    result.fixtureExit = await fixture.exit;
  }
}

try {
  for (const [engine, width] of [['webkit', 390], ['chromium', 1280]]) {
    try {
      for (const theme of ['light', 'dark']) {
        for (const action of Object.keys(views)) await check(engine, width, theme, action, 'release');
        await check(engine, width, theme, 'Agents', 'same');
      }
      await check(engine, width, 'light', 'Agents', 'current');
      await check(engine, width, 'light', 'Day', 'current');
      await check(engine, width, 'light', 'Day', 'offline');
      await check(engine, width, 'dark', 'New', 'same');
      await check(engine, width, 'light', 'TeamNew', 'release');
      await check(engine, width, 'light', 'TeamNew', 'replacement-retry');
      await check(engine, width, 'light', 'Day', 'superseded');
      if (engine === 'chromium') {
        await check(engine, width, 'light', 'Day', 'cancelled');
        await check(engine, width, 'light', 'Day', 'accepted');
      }
    } finally {
      await browser?.close();
      browser = null;
    }
  }
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2));
}
assert.ok(results.length);
assert.deepEqual(results.filter(result => !result.passed).map(result => [result.name, result.failure]), []);
