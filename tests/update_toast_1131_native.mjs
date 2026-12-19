import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { fixtureControl } from './fixture_control.mjs';
import { RELEASES_TOPIC } from '../web/release-toasts.mjs';

const [output, engine, widthText = '1280', look = 'black', only] = process.argv.slice(2);
const width = Number(widthText), phone = width <= 760;
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const temp = await mkdtemp(join(tmpdir(), 'theseus-update-toast-'));
const alternate = join(temp, 'web');
const evidence = { engine, width, look, cases: [] };
await mkdir(output, { recursive: true });
let browser;
try {
  await cp('web', alternate, { recursive: true });
  await appendFile(join(alternate, 'rails.css'), '\n/* A newer build on the isolated server. */\n');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const scenarios = ['502', 'refused'].flatMap(mode => [2, 5, 25, 70].map(seconds => [mode, seconds]));
  scenarios.push(['socket', 2], ['unannounced', 5]);
  for (const [mode, seconds] of scenarios) {
    const name = mode + '-' + seconds;
    const real = mode !== 'unannounced' && seconds < 25;
    if (only && only !== name && (only !== 'startup' || name !== '502-2')) continue;
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      colorScheme: look === 'paper' ? 'light' : 'dark', hasTouch: phone, isMobile: phone });
    const report = { name, opening: [], commandsInGap: [], warnings: [], recovery: [] };
    const record = (event, detail) => report.recovery.push({ event, detail, at: Date.now() });
    evidence.cases.push(report);
    const page = await context.newPage();
    // Keep the real script policy during recovery. A retried waitForFunction
    // can evaluate a string in the page and be refused by that policy.
    const waitForPage = async (predicate, value, timeout = 30000) => {
      const deadline = performance.now() + timeout;
      while (!await page.evaluate(predicate, value)) {
        assert.ok(performance.now() < deadline, 'timed out waiting for ' + predicate);
        await wait(50);
      }
    };
    let opening = true, down = false;
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (opening && path.startsWith('/api/')) report.opening.push(request.postDataJSON()?.name ?? path);
      if (path === '/api/command') {
        const envelope = request.postDataJSON();
        if (down) report.commandsInGap.push(envelope?.kind);
        if (seconds === 70 && envelope?.kind.startsWith('draft.')) record('draft request', envelope.kind);
      }
      if (!opening && (path === '/' || path === '/api/bootstrap')) record('request', path);
    });
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (!opening && (path === '/' || path === '/api/bootstrap')) record('response', response.status() + ' ' + path);
      if (seconds === 70 && path === '/api/command' && response.request().postDataJSON()?.kind.startsWith('draft.')) {
        response.json().then(receipt => record('draft response', receipt.status + ' ' + (receipt.error?.code ?? '')),
          () => record('draft response', response.status()));
      }
    });
    page.on('requestfailed', request => {
      if (!opening) record('failed', new URL(request.url()).pathname);
    });
    let routedSocket;
    if (mode === 'socket' || mode === 'unannounced') await page.routeWebSocket('**/api/live', socket => {
      if (mode === 'socket' || down) return socket.close();
      routedSocket = socket;
      socket.connectToServer();
    });
    let live = false;
    page.on('websocket', socket => {
      if (!opening) record('socket opened');
      socket.on('close', () => record('socket closed'));
      socket.on('framereceived', frame => {
        let state;
        try { state = JSON.parse(frame.payload); } catch { return; }
        if (Number.isSafeInteger(state.seq)) live = true;
        if (!opening) record('socket frame', state.end ?? state.seq);
      });
    });
    const notice = page.locator('.connection-toast');
    const writing = page.locator('#inline-writing-body');
    const press = locator => phone ? locator.tap() : locator.click();
    const sent = words => page.locator('#messages .md-block').and(page.getByText(words, { exact: true }));
    try {
      const { origin, token } = await control({ method: 'ready' });
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      if (!real) await page.clock.install();
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      if (only === 'startup') {
        await wait(1500);
        await page.waitForLoadState('networkidle');
      }
      opening = false;
      assert.equal(report.opening.filter(path => path === '/api/build').length, 0);
      if (only === 'startup') { report.passed = true; continue; }
      if (mode === 'socket') {
        const words = 'HTTP still works when the live socket is blocked.';
        await writing.fill(words);
        await press(page.locator('#inline-send'));
        await sent(words).waitFor();
        await notice.waitFor({ state: 'detached' });
        report.passed = true;
        console.log(engine, width, look, name, 'passes');
        continue;
      }
      for (let attempt = 0; !live && attempt < 30; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(live, true);
      const reading = page.locator('#outline .ol-row').first();
      const health = page.locator('#health-link');
      await waitForPage(() => document.querySelector('#health-link').textContent === 'Health');
      await page.waitForLoadState('networkidle');
      const oldHealth = await health.getAttribute('class');
      const oldRail = await reading.evaluate(row => row.getBoundingClientRect().top);
      const oldBuild = await page.locator('script[type=module][src]').first().getAttribute('src');
      await page.evaluate(() => { globalThis.keptDocument = true; });
      let words = 'Writing kept during ' + name;
      await writing.fill(words);
      if (real) await page.evaluate(() => {
        globalThis.toastChanges = [];
        const capture = (event, detail) => globalThis.toastChanges.push({ event, detail, at: Date.now() });
        new MutationObserver(() => capture('connection', document.documentElement.hasAttribute('data-reconnecting')))
          .observe(document.documentElement, { attributes: true, attributeFilter: ['data-reconnecting'] });
        new MutationObserver(() => capture('session renewed')).observe(document.querySelector('meta[name="aim-next-session"]'), { attributes: true });
        globalThis.outageNotices = 0;
        new MutationObserver(records => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (node.matches?.('.connection-toast[data-connecting]')) {
                globalThis.outageNotices++;
                capture('toast shown');
              }
            }
            for (const node of record.removedNodes) {
              if (!node.isConnected && node.matches?.('.connection-toast')) capture('toast removed');
            }
          }
        }).observe(document.body, { childList: true, subtree: true });
      });
      else await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 150));
      const faultedPath = mode === 'unannounced' ? url => url.origin === origin : '**/api/**';
      down = true;
      const proxyFailure = route => route.fulfill({ status: 502, body: '' });
      if (mode === 'unannounced') {
        await page.route(faultedPath, proxyFailure);
        await routedSocket.close();
      } else await control({ method: 'server_stop' });
      const stopped = performance.now();
      record('server stopped');
      await page.locator('html[data-reconnecting]').waitFor();
      // This case describes a 502 after a known release stop. A proxy failure
      // injected before the stop can cause Live to replace the socket before
      // it receives the stopped frame, which is the unannounced case instead.
      if (mode === '502') await page.route(faultedPath, proxyFailure);
      if (!real) await page.clock.runFor(2000);
      assert.equal(await notice.count(), 0, 'nothing shows at the start of the outage');
      if (seconds > 2) {
        if (real) await notice.waitFor();
        else await page.clock.runFor(1050);
        // A failing request can outrun the WebSocket's final frame. The
        // page only knows it is updating when the server actually said so.
        report.announced = report.recovery.some(event => event.event === 'socket frame' && event.detail === 'stopped');
        assert.equal(await notice.locator('.connection-copy').textContent(),
          report.announced ? 'Theseus is updating… Your writing is kept.' : 'Reconnecting to Theseus…');
        assert.equal(await page.locator('html').evaluate(root => getComputedStyle(root).cursor), 'progress');
        assert.notEqual(await notice.evaluate(node => getComputedStyle(node, '::after').animationName), 'none');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await notice.evaluate(node => getComputedStyle(node, '::after').animationName), 'none');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const visible = page.locator('#app-status:visible, #updates-status:visible, #topic-reconnecting:visible, .ol-own > .notice:visible, .things-read-status:visible');
        report.warnings = await visible.allTextContents();
        assert.deepEqual(report.warnings, []);
        assert.equal(await notice.count(), 1);
        assert.equal(await health.getAttribute('class'), oldHealth);
        assert.equal(await reading.evaluate(row => row.getBoundingClientRect().top), oldRail);
        assert.equal(await writing.inputValue(), words);
        await page.screenshot({ path: join(output, name + '-updating.png') });
      }
      words += ' and after the connection dropped';
      await writing.fill(words);
      assert.equal(await writing.inputValue(), words);
      if (seconds >= 25) {
        await page.clock.runFor(20000);
        assert.match(await notice.locator('.connection-copy').textContent(), /Still updating\. This one is taking longer than usual\./);
      }
      if (seconds === 70) {
        await page.clock.runFor(40000);
        assert.match(await notice.locator('.connection-copy').textContent(), /Can’t reach Theseus\. Trying again by itself\./);
        await press(notice.getByRole('button', { name: 'Try now' }));
      }
      if (seconds === 5) {
        await press(page.locator('#inline-send'));
        const attempts = report.commandsInGap.filter(kind => kind === 'message.send').length;
        assert.ok(attempts <= (mode === 'unannounced' ? 1 : 0));
      }
      if (real) await wait(Math.max(0, (seconds === 2 ? 1800 : 5000) - (performance.now() - stopped)));
      if (mode !== 'refused') await page.unroute(faultedPath);
      if (mode !== 'unannounced') await control({ method: 'server_start', ...(seconds === 70 ? { web: alternate } : {}) });
      const restored = performance.now();
      record('server started');
      report.serverGapMs = Math.round(restored - stopped);
      down = false;
      if (!real) {
        await page.clock.runFor(31000);
        await page.clock.resume();
      }
      if (mode !== 'unannounced') {
        await waitForPage(token => document.querySelector('meta[name=aim-next-session]').content !== token, token, 35000);
      }
      await page.locator('html:not([data-reconnecting])').waitFor({ state: 'attached' });
      if (real) {
        await notice.waitFor({ state: 'detached' });
        report.toastChanges = await page.evaluate(() => globalThis.toastChanges);
        const dismissed = report.toastChanges.findLast(change => seconds === 2
          ? change.event === 'connection' && !change.detail : change.event === 'toast removed');
        assert.ok(dismissed, 'the browser recorded recovery');
        const started = report.recovery.find(event => event.event === 'server started');
        report.afterServerMs = dismissed.at - started.at;
        assert.ok(report.afterServerMs <= 1000, `dismissal took ${report.afterServerMs} ms after server start`);
        if (seconds === 2) {
          assert.ok(report.serverGapMs < 3000, 'the fixture completed a short restart');
          assert.equal(await page.evaluate(() => globalThis.outageNotices), 0, 'a short restart never creates the toast');
        }
      }
      assert.equal(await page.evaluate(() => globalThis.keptDocument), true);
      if (seconds === 5) {
        await sent(words).waitFor();
        assert.equal(await sent(words).count(), 1);
      } else assert.equal(await writing.inputValue(), words);
      if (seconds === 70) {
        const copy = notice.locator('.connection-copy');
        assert.equal(await copy.isVisible(), width >= 420);
        if (width >= 420) assert.equal((await copy.innerText()).trim(), phone ? 'Updated.' : 'Theseus is updated.');
        assert.equal(await page.locator('#updates-status').isVisible(), false, 'the update message is the only one');
        const changedLink = notice.getByRole('link', { name: width < 420 ? 'Updated. What changed' : 'What changed', exact: true });
        assert.ok(await changedLink.isVisible());
        const changed = new URL(await changedLink.getAttribute('href'), origin);
        assert.equal(changed.searchParams.get('topic'), RELEASES_TOPIC);
        assert.equal(changed.searchParams.has('message'), false, 'this fixture has no verified release receipt for the new build');
        const reload = notice.getByRole('button', { name: 'Reload', exact: true });
        assert.ok(await reload.isVisible());
        await page.screenshot({ path: join(output, name + '-updated.png') });
        await press(reload);
        await page.locator('body[data-ready=true]').waitFor();
        await waitForPage(() => !globalThis.keptDocument);
        assert.notEqual(await page.locator('script[type=module][src]').first().getAttribute('src'), oldBuild);
        const review = page.locator('#inline-review-versions');
        await waitForPage(words =>
          document.querySelector('#inline-writing-body').value === words ||
          !document.querySelector('#inline-review-versions').hidden, words);
        if (await writing.inputValue() !== words) {
          // Reload can see an earlier Core save while the newer text is still
          // kept on this device. Verify that the existing recovery guard
          // preserved those exact words and can put them back in the composer.
          await press(review);
          const saved = page.locator('#review-content section').filter({ has: page.getByText(words, { exact: true }) });
          const restore = saved.getByRole('button', { name: 'Recover this version' });
          await press(restore);
          report.restoredFromDevice = true;
        }
        await waitForPage(words => document.querySelector('#inline-writing-body').value === words, words);
      } else await notice.waitFor({ state: 'detached' });
      report.passed = true;
      console.log(engine, width, look, name, 'passes');
    } catch (error) {
      report.failure = error.stack;
      await page.screenshot({ path: join(output, name + '-failure.png'), timeout: 3000 }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser?.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(evidence, null, 2) + '\n');
  await rm(temp, { recursive: true });
}
