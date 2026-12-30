// Run from either checkout with the same driver and a fresh output directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { watchWikiPageErrors } from './wiki_navigation_errors.mjs';
import { instrument } from '../tools/release_speed_probe.mjs';

const [engine, out] = process.argv.slice(2);
assert(out && ['chromium', 'webkit', 'fixture'].includes(engine));
await mkdir(out, { recursive: true });
const server = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(server);
const report = { engine, cases: [], faults: [], differences: [] };
let browser, current;
try {
  const { origin, agent, actor, instance_id } = await control({ method: 'ready' });
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const extra = Array.from({ length: 15 }, (_, i) => ({ id: 'park-' + i, title: 'Regional park ' + i, team: [agent] }));
  for (const result of await control({ method: 'navigation_workspaces', workspaces: extra }))
    assert.equal(result.status, 'committed', JSON.stringify(result));
  const topics = [{ id: 'garden', title: 'Garden tasks' }, { id: 'seeds', title: 'Seeds' },
    { id: 'trails', title: 'Forest trails', workspace_id: 'park-0' }];
  for (const result of await control({ method: 'navigation_topics', topics: topics.map(t => ({ ...t, participants: [agent] })) }))
    assert.equal(result.status, 'committed', JSON.stringify(result));
  const created = await control({ method: 'folder', operation_id: 'garden-folder', kind: 'folder.create',
    target: { workspace_id: 'w1' }, args: { name: 'Planting', topic_ids: ['seeds'] } });
  assert.equal(created.status, 'committed', JSON.stringify(created));
  const folder = created.result.folder.id;
  report.fixtureIds = { actor, instance_id, folder };
  if (engine !== 'fixture') {
    const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
    browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    report.version = browser.version();
    // Exercise the guarded probe's real initializer on a new context. It
    // writes localStorage again on every document in the same tab.
    const probe = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
    await probe.addInitScript(instrument, { instance: instance_id, actor });
    const page = current = await probe.newPage();
    page.setDefaultTimeout(20000);
    report.probe = [];
    for (const visit of ['cold', 'reload', 'repeat']) {
      if (visit === 'reload') await page.reload();
      else await page.goto(origin + '/?topic=garden');
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator('#outline .ol-outcome[data-workspace-id="park-14"]').waitFor();
      await page.locator('html:not([data-rails-reading])').waitFor();
      const data = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('#outline .ol-outcome'));
        const reads = window.speedTrace.reads.map(r => ({ name: r.name, workspace: r.args?.workspace_id }));
        return { rows: rows.map(r => r.dataset.workspaceId),
          open: rows.filter(r => r.hasAttribute('data-open')).map(r => r.dataset.workspaceId), reads };
      });
      report.probe.push({ visit, ...data });
      if (data.rows.length < 16 || data.open.length !== data.rows.length)
        report.differences.push({ visit, step: 'open-all probe', rows: data.rows, open: data.open });
    }
    await probe.close();
    current = null;
  }
  for (const width of browser ? [1280, 390] : []) {
    const phone = width === 390;
    const scope = JSON.stringify([instance_id, actor]);
    const legacy = [{ name: 'aim-next.outline-open.' + scope, value: JSON.stringify({ w1: true, 'park-0': true }) },
      { name: 'aim-next.folder-open.' + scope, value: JSON.stringify({ [folder]: true }) }];
    const context = await browser.newContext({
      storageState: phone ? undefined : { cookies: [], origins: [{ origin, localStorage: legacy }] },
      viewport: { width, height: 560 }, isMobile: phone, hasTouch: phone,
      reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
    // The linked tab may already be loading when the page event arrives.
    // Cover startup and child windows until a page has its own listener.
    const watched = new WeakSet();
    context.on('weberror', event => {
      if (!watched.has(event.page())) report.faults.push(['context', event.error().stack || event.error().message]);
    });
    const sample = { width, reads: [], steps: [], messages: [] };
    report.cases.push(sample);
    const press = el => phone ? el.tap() : el.click();
    const rail = p => p.locator('#rail');
    const row = (p, id) => p.locator('#outline .ol-outcome[data-workspace-id="' + id + '"]');
    const folderButton = p => p.locator('#outline .ol-folder[data-folder-id="' + folder + '"] .ol-folder-name').first();
    const shown = async p => {
      current = p;
      await p.bringToFront();
      await p.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      if (phone && !await p.locator('#rail.open').count()) await press(p.locator('#rail-open'));
      await row(p, 'w1').waitFor();
      await row(p, 'park-0').waitFor();
      await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    };
    const opened = p => p.locator('#outline .ol-outcome[data-open]').evaluateAll(rows => rows.map(r => r.dataset.workspaceId).sort());
    const verify = (step, actual, expected) => {
      sample.steps.push({ step, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) report.differences.push({ width, step, actual, expected });
    };
    const set = async (button, open) => {
      if (await button.getAttribute('aria-expanded') !== String(open)) await press(button);
      await button.evaluate(async (el, expected) => {
        const start = performance.now();
        while (el.getAttribute('aria-expanded') !== expected) {
          if (performance.now() - start > 5000) throw Error('Disclosure did not settle: ' + el.outerHTML.slice(0, 350));
          await new Promise(requestAnimationFrame);
        }
      }, String(open));
    };
    const outcome = (p, id, open) => set(row(p, id).locator('.ol-disclosure'), open);
    // Park two documents at the real URL with only the old device folds.
    // Their first reload fetches the app, with no new tab markers installed.
    const beforeUpgrade = async () => {
      const p = await context.newPage(), url = origin + '/?topic=garden';
      await p.route(url, route => route.fulfill({ contentType: 'text/html', body: '<title>Before upgrade</title>' }), { times: 1 });
      await p.goto(url);
      assert.equal(await p.title(), 'Before upgrade');
      return p;
    };
    const start = async (name, topic, fromLink = null, existing = null) => {
      // In the outline a modified click can select a row for a folder action.
      // Use the same explicit menu command as the Open in new tab browser check.
      let p;
      if (fromLink) {
        await fromLink.click({ button: 'right' });
        const action = fromLink.page().locator('.message-menu-list:visible [data-menu-key=open-link-tab]');
        await action.waitFor();
        [p] = await Promise.all([context.waitForEvent('page', { timeout: 12000 }), action.click()]);
      } else p = existing ?? await context.newPage();
      current = p;
      p.setDefaultTimeout(12000);
      // Record every read or send fault. Only a stack-labelled performance
      // upload from the departing document may be cancelled in WebKit.
      const faults = { push: detail => report.faults.push([name, detail]) };
      let navigating = false;
      const main = r => r.isNavigationRequest() && r.frame() === p.mainFrame();
      p.on('requestfailed', r => { if (main(r)) navigating = false; });
      p.on('framenavigated', frame => { if (frame === p.mainFrame()) navigating = false; });
      await watchWikiPageErrors(p, { engine, origin, leaving: () => navigating,
        errors: faults, cancelledReads: faults });
      watched.add(p);
      p.on('request', r => {
        if (main(r)) navigating = true;
        if (new URL(r.url()).pathname !== '/api/view') return;
        const { name: view, args } = r.postDataJSON();
        sample.reads.push({ name, view, workspace: args?.workspace_id, topic: args?.topic_id, limit: args?.limit, cursor: !!args?.cursor });
      });
      if (fromLink) await p.waitForURL(url => url.searchParams.get('topic') === topic);
      else if (existing) await p.reload();
      else await p.goto(origin + '/?topic=' + topic);
      await shown(p);
      return p;
    };
    const oldTabs = phone ? [] : [await beforeUpgrade(), await beforeUpgrade()];
    const a = await start('a', 'garden', null, oldTabs[0]);
    verify('first tab', await opened(a), phone ? ['w1'] : ['park-0', 'w1']);
    await outcome(a, 'w1', true);
    if (!phone) verify('imported folder', await folderButton(a).getAttribute('aria-expanded'), 'true');
    await set(folderButton(a), true);
    await a.locator('#outline a[data-topic-id="seeds"]').first().waitFor();
    await a.screenshot({ path: join(out, width + '-arrival.png') });
    if (!phone) {
      const other = await start('upgrade', 'garden', null, oldTabs[1]);
      verify('second upgraded tab', await opened(other), ['park-0', 'w1']);
      verify('second upgraded folder', await folderButton(other).getAttribute('aria-expanded'), 'true');
      await folderButton(other).scrollIntoViewIfNeeded();
      await other.screenshot({ path: join(out, 'second-upgrade.png') });
      // Replay a different release boundary on the second tab. Its old
      // document has open rows and device folds but no per-tab choices.
      // A real topic press must leave via updated() and save a new snapshot.
      const snapshotKey = 'aim-next.outline-snapshot.v1';
      await other.evaluate(({ scope, snapshotKey }) => {
        for (const prefix of ['outline-open', 'folder-open', 'rail-folds-imported'])
          sessionStorage.removeItem('aim-next.' + prefix + '.' + scope);
        sessionStorage.removeItem(snapshotKey);
      }, { scope, snapshotKey });
      await other.addInitScript(({ scope, snapshotKey }) => {
        window.beforeTabUpgrade = {
          snapshot: Boolean(sessionStorage.getItem(snapshotKey)),
          marked: Boolean(sessionStorage.getItem('aim-next.rail-folds-imported.' + scope)),
          open: Boolean(sessionStorage.getItem('aim-next.outline-open.' + scope)),
          folder: Boolean(sessionStorage.getItem('aim-next.folder-open.' + scope)),
        };
      }, { scope, snapshotKey });
      let changedBuild = false;
      await other.route(url => url.pathname === '/api/build', route => {
        changedBuild = true;
        return route.fulfill({ json: { build: 'next-release' } });
      }, { times: 1 });
      const target = other.locator('#outline a[data-topic-id="seeds"]').first();
      await Promise.all([other.waitForURL(url => url.searchParams.get('topic') === 'seeds'), target.click()]);
      await shown(other);
      assert(changedBuild, 'the topic press checked the new build');
      assert.deepEqual(await other.evaluate(() => ({
        ...window.beforeTabUpgrade, navigation: performance.getEntriesByType('navigation')[0]?.type,
      })),
        { navigation: 'navigate', snapshot: true, marked: false, open: false, folder: false });
      verify('topic press on upgrade', await opened(other), ['park-0', 'w1']);
      verify('topic press folder', await folderButton(other).getAttribute('aria-expanded'), 'true');
      await folderButton(other).scrollIntoViewIfNeeded();
      await other.screenshot({ path: join(out, 'topic-press-upgrade.png') });
      await other.close();
      await shown(a);
      await outcome(a, 'park-0', true);
    }
    const link = phone ? null : a.locator('#outline a[data-topic-id="trails"]').first();
    const b = await start('b', 'trails', link);
    verify('fresh destination', await opened(b), ['park-0']);
    await b.screenshot({ path: join(out, width + '-fresh.png') });
    if (!phone) {
      await b.reload();
      await shown(b);
      verify('fresh destination after reload', await opened(b), ['park-0']);
    }
    await outcome(b, 'park-0', true);
    await outcome(b, 'w1', true);
    verify('fresh folder', await folderButton(b).getAttribute('aria-expanded'), 'false');
    await set(folderButton(b), false);
    const state = async p => ({ opened: await opened(p), folder: await folderButton(p).getAttribute('aria-expanded'),
      top: await rail(p).evaluate(el => el.scrollTop) });
    for (const round of [1, 2]) {
      await shown(b);
      await set(folderButton(b), round === 2);
      if (round === 2) await b.locator('#outline a[data-topic-id="seeds"]').first().waitFor();
      await rail(b).evaluate((el, top) => { el.scrollTop = top; }, round * 35);
      const before = await state(b);
      assert(before.top > 0, 'exercise a scrolled rail');
      await b.screenshot({ path: join(out, width + '-' + round + '-before.png') });
      const from = sample.reads.length;
      await shown(a);
      await set(folderButton(a), round === 2);
      await set(folderButton(a), round !== 2);
      await outcome(a, 'w1', false);
      await outcome(a, 'w1', true);
      await outcome(a, 'park-0', true);
      await outcome(a, 'park-0', false);
      await shown(b);
      await b.waitForTimeout(1300); // Include the trailing live refresh.
      verify('return ' + round, await state(b), before);
      sample.steps.push({ step: 'return reads', round, count: sample.reads.slice(from).filter(r => r.name === 'b').length });
      await b.screenshot({ path: join(out, width + '-' + round + '-after.png') });
      await b.reload();
      await shown(b);
      const after = await state(b);
      verify('reload outcomes ' + round, after.opened, before.opened);
      verify('reload folder ' + round, after.folder, before.folder);
      if (!phone) verify('reload scroll ' + round, after.top, before.top);
      await b.screenshot({ path: join(out, width + '-' + round + '-b-reloaded.png') });
      if (!phone) {
        await shown(a);
        await a.reload();
        await shown(a);
        verify('first tab reloaded ' + round, await opened(a), ['w1']);
        await outcome(a, 'w1', true);
        verify('first folder reloaded ' + round, await folderButton(a).getAttribute('aria-expanded'), String(round !== 2));
        await a.screenshot({ path: join(out, width + '-' + round + '-a-reloaded.png') });
      }
    }
    if (!phone) {
      // The Settings button lands on You. The keyboard shortcut instead
      // restores the last chosen section, even across a full page reload.
      const settings = p => p.locator('#settings-dialog[open]');
      const choose = async (p, section) => {
        await shown(p);
        await p.locator('#settings-open').click();
        await settings(p).locator('button[data-section="' + section + '"]').click();
      };
      const close = async p => {
        await settings(p).locator('.settings-close:visible').click();
        await settings(p).waitFor({ state: 'hidden' });
      };
      await choose(b, 'Reading');
      await close(b);
      await choose(a, 'Appearance');
      const look = await b.locator('html').getAttribute('data-look') === 'paper' ? 'black' : 'paper';
      await settings(a).locator('[data-switch="look"] button[data-value="' + look + '"]').click();
      await close(a);
      await b.bringToFront();
      await b.reload();
      await shown(b);
      verify('shared look', await b.locator('html').getAttribute('data-look'), look);
      await b.locator('#settings-open').focus();
      await b.keyboard.press(await b.locator('#settings-open').getAttribute('aria-keyshortcuts'));
      verify('own section', await settings(b).locator('.settings-pane > .settings-heading h2').innerText(), 'Reading');
      await b.screenshot({ path: join(out, 'settings.png') });
      await close(b);
    }
    // Join the same topic for two real sends. The second page must learn each
    // message through the live channel without navigation or a manual refresh.
    await b.goto(origin + '/?topic=garden');
    await b.locator('body[data-ready=true]').waitFor();
    await a.bringToFront();
    if (phone && await a.locator('#rail.open').count()) await a.keyboard.press('Escape');
    for (const round of [1, 2]) {
      current = a;
      // Opening the composer closes the phone's Dossiers drawer each time.
      if (phone) await set(a.locator('#things-open'), true);
      await press(a.locator('#new-message'));
      const field = a.locator('#new-message-sheet #inline-writing-body');
      const body = 'Garden report ' + width + ' round ' + round;
      await field.fill(body);
      const sent = a.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON()?.kind === 'message.send');
      if (phone) await a.locator('#new-message-sheet #inline-send').tap();
      else await field.press('Meta+Enter');
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      current = b;
      await b.bringToFront();
      await b.locator('#messages .message-card[data-id="' + receipt.result.message_id + '"]').filter({ hasText: body }).waitFor({ state: 'attached' });
      sample.messages.push(receipt.result.message_id);
      await b.screenshot({ path: join(out, width + '-' + round + '-live.png') });
      await a.bringToFront();
    }
    if (!phone) {
      // Unlike a noopener link, these actions create a blank child before
      // replacing its location. Verify that the child sheds inherited folds.
      for (const [i, action] of ['open-tab', 'open-window'].entries()) {
        const id = sample.messages[i];
        const target = origin + '/?topic=garden&message=' + id + '&land=dossier';
        await a.goto(target);
        await shown(a);
        await outcome(a, 'w1', true);
        await set(folderButton(a), true);
        await outcome(a, 'park-0', true);
        await outcome(a, 'w1', false);
        const parent = await opened(a);
        const more = a.locator('#messages > .reply-stack[data-dossier="' + id + '"]:visible > .stack-tools [data-tool=menu]').first();
        await more.focus();
        await more.click();
        const choice = key => a.locator('.message-menu-list:visible [data-menu-key="' + key + '"]');
        await choice('floating-window').click();
        await a.locator('#message-windows .message-window:visible .message-window-header .message-window-more').click();
        const [child] = await Promise.all([context.waitForEvent('page', { timeout: 10000 }), choice(action).click()]);
        current = child;
        child.setDefaultTimeout(12000);
        await child.waitForURL(target);
        await shown(child);
        verify(action + ' destination', await opened(child), ['w1']);
        await outcome(child, 'w1', true);
        verify(action + ' folder', await folderButton(child).getAttribute('aria-expanded'), 'false');
        await child.screenshot({ path: join(out, action + '.png') });
        await child.close();
        await shown(a);
        verify(action + ' parent', await opened(a), parent);
      }
    }
    await context.close();
    current = null;
  }
  assert.deepEqual(report.faults, []);
  assert.deepEqual(report.differences, []);
} catch (error) {
  report.failure = error.stack;
  await current?.screenshot({ path: join(out, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  server.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
