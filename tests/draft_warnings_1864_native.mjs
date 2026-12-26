// Run with either checkout as cwd. Change only the network order on a
// small loopback fixture. Reconnect through the page's real background read.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, size, ...modes] = process.argv.slice(2);
const width = Number(size), phone = width === 390;
assert.ok(out && [390, 1280].includes(width) && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['app-session.mjs', 'command-checks.mjs', 'in-place-navigation.mjs', 'open-dossiers.mjs', 'toast-tray.mjs']);
const report = { engine, width, commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] } : {});
  report.version = browser.version();
  for (const mode of modes.length ? modes : ['direct', 'intervening']) {
    // Pass note for the desktop Reader case, which never sends a message.
    const intervening = mode === 'intervening', note = mode === 'note', blocked = note ? 1 : 17;
    const a = 'garden-' + mode, b = 'library-' + mode;
    const topics = [{ id: a, title: 'Garden plans' }, { id: b, title: 'Library hours' }];
    for (const result of await control({ method: 'navigation_topics', topics })) assert.equal(result.status, 'committed');
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
    page.setDefaultTimeout(10000);
    const row = { mode, checks: [], attempts: [], sends: [], errors: [], samples: [] };
    report.cases.push(row);
    page.on('pageerror', error => row.errors.push(error.message));
    const field = page.locator('#inline-writing-body'), editor = note ? page.locator('#reader[open] #writing-body') : field;
    const sign = page.locator(note ? '#save-state' : '#inline-save-state');
    const corner = page.locator('.draft-save-warning'), gap = page.locator('.reconnect-status');
    const press = element => phone ? element.tap() : element.click();
    const ready = async id => {
      await page.waitForURL(url => url.searchParams.get('topic') === id);
      await page.locator('body[data-ready=true]').waitFor();
      await field.waitFor();
    };
    const visit = async id => {
      if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] > .ol-row .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      await press(page.locator('#outline a[data-topic-id="' + id + '"]:visible').first());
      await ready(id);
    };
    const shot = phase => page.screenshot({ path: join(out, mode + '-' + phase + '.png'), animations: 'disabled' });
    const contact = () => page.evaluate(async () => {
      const entry = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
      const { shell } = await import(new URL('in-place-navigation.mjs', entry).href);
      await shell.handles.view('health_light', {}, 'background');
    });
    const snapshot = () => page.evaluate(() => ({
      gap: document.querySelector('.reconnect-status')?.textContent,
      checks: document.querySelectorAll('.command-check').length,
      warning: document.querySelector('.draft-save-warning')?.textContent,
      total: document.querySelectorAll('.reconnect-status,.command-check,.draft-save-warning').length,
      rail: document.body.innerText.includes('Could not load Dossiers.'),
    }));
    const words = 'Shall we plant rosemary by the gate?';
    let original, pending, failedRead, down = false, restoring = false;
    // A freshly reopened live socket must not heal the gap before the
    // held frame is inspected. HTTP remains the route back to contact.
    await page.routeWebSocket('**/api/live', socket => {
      if (!original || restoring) socket.connectToServer();
    });
    try {
      await page.goto(origin + '/?topic=' + a);
      await ready(a);
      report.build ??= await verifyPencilBuild(page, build);
      const intercept = async route => {
        const data = route.request().postDataJSON();
        if (data.kind === 'message.send') row.sends.push(data.operation_id);
        if (!restoring && (note ? data.kind === 'note.save' : data.kind === 'draft.save' && data.args.topic_id === a)) {
          original ??= data;
          assert.deepEqual(data, original);
          row.attempts.push(data.operation_id);
          pending = route;
          return;
        }
        if (data.name === 'operation' && original && data.args.operation_id === original.operation_id) {
          row.checks.push({ failed: !!failedRead, attempt: row.attempts.length });
          if (failedRead) {
            failedRead = false;
            return route.abort('connectionreset');
          }
        }
        return down ? route.abort('connectionreset') : route.continue();
      };
      await page.route(url => ['/api/command', '/api/view'].includes(url.pathname), route => intercept(route).catch(error => {
        row.errors.push(error.stack);
        return route.abort().catch(() => {});
      }));
      if (note) {
        await page.locator('#messages .message-card:visible').first().click({ button: 'right', position: { x: 6, y: 6 } });
        await press(page.getByText('Reader', { exact: true }).filter({ visible: true }).first());
        await editor.waitFor();
        await press(page.locator('#plus-button'));
        await press(page.locator('#toggle-note'));
        await page.locator('#note-chip').waitFor();
      }
      await editor.fill(words);
      const take = async () => {
        for (let i = 0; i < 300 && !pending; ++i) await sleep(40);
        assert.ok(pending, 'expected the same journaled save');
        const route = pending; pending = null;
        return route;
      };
      for (let attempt = 1; attempt <= blocked; ++attempt) {
        const route = await take();
        if (intervening) await contact();
        down = true; failedRead = intervening;
        await route.abort('connectionreset');
        await gap.waitFor();
        assert.equal(failedRead, false);
        const sample = await snapshot();
        row.samples.push(sample);
        if (attempt === 1) await shot('held');
        assert.match(sample.gap, /Reconnecting · your writing is kept/);
        assert.equal(sample.checks, 0);
        assert.equal(sample.total, 1);
        assert.equal(sample.rail, false);
        down = false;
        await contact();
        await gap.waitFor({ state: 'detached' });
        assert.ok((await snapshot()).total <= 1);
      }
      // The next identical retry can reach Core, but its answer won't
      // reach this editor before the person switches topics.
      const last = await take();
      await sign.filter({ hasText: 'not yet saved to Theseus' }).waitFor();
      assert.equal((await snapshot()).total, 0);
      await shot('editor');
      assert.equal(row.attempts.length, blocked + 1);
      assert.equal(new Set(row.attempts).size, 1);
      assert.equal(row.checks.filter(check => check.failed).length, intervening ? 17 : 0);
      if (note) {
        await press(page.locator('#reader-close'));
        await corner.waitFor();
      }
      await visit(b);
      assert.equal(await field.inputValue(), '');
      await corner.waitFor();
      assert.match(await corner.innerText(), note ? /Fixture conversation|Garden plans/ : /Garden plans/);
      assert.equal((await snapshot()).total, 1);
      if (phone) {
        // The summary arrives after the composer in this short topic.
        // Check the actual hit target before a tap could scroll it into view.
        await page.locator('#feed-wheelhouse .wh-clear').waitFor();
        const clear = await page.waitForFunction(() => {
          const warning = document.querySelector('.draft-save-warning').getBoundingClientRect();
          const composer = document.getElementById('inline-composer').getBoundingClientRect();
          const tab = document.getElementById('inline-kind-message'), box = tab.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          if (!tab.contains(hit) || (warning.bottom > composer.top && warning.top < composer.bottom)) return false;
          return { tab: tab.id, warningBottom: warning.bottom, composerTop: composer.top };
        });
        row.phone = await clear.jsonValue();
        await clear.dispose();
      }
      await shot('away');
      restoring = true;
      const accepted = await last.fetch();
      assert.equal((await accepted.json()).status, 'committed');
      await last.fulfill({ response: accepted });
      await press(corner.getByRole('button', { name: 'Open draft' }));
      await ready(a);
      if (note) {
        await editor.waitFor();
        await page.locator('#note-chip').waitFor();
        assert.equal(await editor.inputValue(), words);
        assert.equal(await field.inputValue(), '');
        assert.equal(row.sends.length, 0);
        await corner.waitFor({ state: 'detached' });
        await shot('returned');
        assert.deepEqual(row.errors, []);
        row.passed = true;
        continue;
      }
      assert.equal(await field.inputValue(), words);
      await sign.filter({ hasText: /^Saved to Theseus$/ }).waitFor();
      assert.equal((await snapshot()).total, 0);
      await shot('returned');
      const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON().kind === 'message.send');
      await press(page.locator('#inline-send'));
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.operation_id, row.sends[0]);
      await page.locator('#messages').getByText(words, { exact: true }).filter({ visible: true }).first().waitFor();
      const copies = async id => (await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id: id } })).items.filter(m => m.body === words).length;
      row.copies = [await copies(a), await copies(b)];
      assert.deepEqual(row.copies, [1, 0]);
      assert.equal(row.sends.length, 1);
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack;
      row.last = await snapshot().catch(() => null);
      row.sign = await sign.textContent({ timeout: 500 }).catch(() => null);
      await shot('failed').catch(() => {});
    } finally {
      await page.close();
      await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
      console.log(mode, row.attempts.length, row.checks.length, row.passed ? 'passed' : [row.failure, row.last, row.sign, row.errors]);
    }
  }
  assert.ok(report.cases.every(row => row.passed));
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.ok(report.browserClosed);
  assert.deepEqual(report.fixture, { code: 0, signal: null }, errors());
}
