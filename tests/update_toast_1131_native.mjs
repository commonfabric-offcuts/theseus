import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, widthText = '1280', look = 'black', only] = process.argv.slice(2);
const width = Number(widthText), phone = width < 760;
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
  for (const mode of ['502', 'refused']) for (const seconds of [2, 5, 25, 70]) {
    const name = mode + '-' + seconds;
    if (only && only !== name && (only !== 'startup' || name !== '502-2')) continue;
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      colorScheme: look === 'paper' ? 'light' : 'dark', hasTouch: phone, isMobile: phone });
    const report = { name, opening: [], commandsInGap: [], warnings: [] };
    evidence.cases.push(report);
    const page = await context.newPage();
    let opening = true, down = false;
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (opening && path.startsWith('/api/')) report.opening.push(request.postDataJSON()?.name ?? path);
      if (down && path === '/api/command') report.commandsInGap.push(request.postDataJSON()?.kind);
    });
    let live = false;
    page.on('websocket', socket => socket.on('framereceived', frame => {
      let state;
      try { state = JSON.parse(frame.payload); } catch { return; }
      if (Number.isSafeInteger(state.seq)) live = true;
    }));
    const notice = page.locator('.connection-toast');
    const writing = page.locator('#inline-writing-body');
    const press = locator => phone ? locator.tap() : locator.click();
    try {
      const { origin, token } = await control({ method: 'ready' });
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await page.clock.install();
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      opening = false;
      assert.equal(report.opening.filter(path => path === '/api/build').length, 0);
      if (only === 'startup') { report.passed = true; continue; }
      for (let attempt = 0; !live && attempt < 30; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(live, true);
      const reading = page.locator('#outline .ol-row').first();
      const health = page.locator('#health-link');
      await page.waitForFunction(() => document.querySelector('#health-link').textContent === 'Health');
      const oldHealth = await health.getAttribute('class');
      const oldRail = await reading.evaluate(row => row.getBoundingClientRect().top);
      const oldBuild = await page.locator('script[type=module][src]').first().getAttribute('src');
      await page.evaluate(() => { globalThis.keptDocument = true; });
      const words = 'Writing kept during ' + name;
      await writing.fill(words);
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 150));
      if (mode === '502') await page.route('**/api/**', route => route.fulfill({ status: 502, body: '' }));
      await control({ method: 'server_stop' });
      down = true;
      await page.locator('html[data-reconnecting]').waitFor();
      await page.clock.runFor(2000);
      assert.equal(await notice.count(), 0, 'nothing shows in the first two seconds');
      if (seconds > 2) {
        await page.clock.runFor(1050);
        assert.match(await notice.locator('[role=status]').textContent(), /Theseus is updating… Your writing is kept\./);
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
      if (seconds >= 25) {
        await page.clock.runFor(20000);
        assert.match(await notice.locator('[role=status]').textContent(), /Still updating\. This one is taking longer than usual\./);
      }
      if (seconds === 70) {
        await page.clock.runFor(40000);
        assert.match(await notice.locator('[role=status]').textContent(), /Can’t reach Theseus\. Trying again by itself\./);
        await press(notice.getByRole('button', { name: 'Try now' }));
      }
      if (seconds === 5) {
        await press(page.locator('#inline-send'));
        assert.equal(report.commandsInGap.filter(kind => kind === 'message.send').length, 0);
      }
      if (mode === '502') await page.unroute('**/api/**');
      await control({ method: 'server_start', ...(seconds === 70 ? { web: alternate } : {}) });
      down = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.clock.resume();
      await page.waitForFunction(token => document.querySelector('meta[name=aim-next-session]').content !== token, token, { timeout: 18000 });
      await page.locator('html:not([data-reconnecting])').waitFor({ state: 'attached' });
      assert.equal(await page.evaluate(() => globalThis.keptDocument), true);
      if (seconds === 5) {
        await page.locator('#messages').getByText(words, { exact: true }).waitFor();
        assert.equal(await page.locator('#messages').getByText(words, { exact: true }).count(), 1);
      } else assert.equal(await writing.inputValue(), words);
      if (seconds === 70) {
        assert.equal(await notice.getByRole('status').innerText(), phone ? 'Updated.' : 'Theseus is updated.');
        assert.ok(await notice.getByRole('link', { name: 'What changed' }).isVisible());
        const reload = notice.getByRole('button', { name: 'Reload', exact: true });
        assert.ok(await reload.isVisible());
        await page.screenshot({ path: join(output, name + '-updated.png') });
        await press(reload);
        await page.locator('body[data-ready=true]').waitFor();
        await page.waitForFunction(() => !globalThis.keptDocument);
        assert.notEqual(await page.locator('script[type=module][src]').first().getAttribute('src'), oldBuild);
        await page.waitForFunction(words => document.querySelector('#inline-writing-body').value === words, words);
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
