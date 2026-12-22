// Exercise the installed Conversation rail, including both adapters, against
// interrupted /api/view requests. Run the same driver from either checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const [out, engine = 'chromium', variant = 'src', only] = process.argv.slice(2);
const controlRun = variant === 'control';
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const source = execFileSync('git', ['log', '-1', '--format=%H %T'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const topic = (await api.view('conversation', { workspace_id: 'w1' })).conversation.topic_id;
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = width + '-' + look, phone = width === 390;
    if (only && only !== label) continue;
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: phone,
      hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const record = { label, errors: [], cases: [] };
    results.push(record);
    const gate = Promise.withResolvers(), held = Promise.withResolvers(), frame = Promise.withResolvers();
    let run;
    const capture = state => page.screenshot({ path: join(out, label + '-' + state + '.png'), animations: 'disabled' });
    page.on('pageerror', error => record.errors.push(error.message));
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.route('**/api/view*', async route => {
        const data = route.request().postDataJSON();
        if (!run || data.name !== 'pipeline' || data.args.section !== 'now') return route.continue();
        const attempt = run.attempts.push({ at: Date.now(), args: data.args });
        if (run.status === 500 && run.failures === 1 && attempt === 2) await frame.promise;
        if (run.hold) {
          held.resolve();
          await gate.promise;
        }
        if (attempt > run.failures) return route.continue().catch(() => {});
        if (!run.status) return route.abort('failed');
        if (run.status === 502) return route.fulfill({ status: 502, body: 'Bad Gateway' });
        return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      record.mode = await page.evaluate(async () => {
        const { panes } = await import('/panes.mjs');
        const rail = panes.things, api = rail.handles.api;
        const fetcher = api.fetcher.bind(api), view = api.view.bind(api);
        window.railCheck = { rail, notices: api.readNotices, added: [], calls: [] };
        const state = window.railCheck;
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes) {
            if (node.matches?.('.read-notice')) state.added.push({ words: node.textContent, at: Date.now() });
          }
        }).observe(document, { childList: true, subtree: true });
        api.view = (name, args, opts) => {
          if (name === 'pipeline' && args.section === 'now') {
            state.owner = opts.whileBusy;
            state.calls.push({ trigger: opts.openingTrigger, readClass: opts.readClass,
              current: opts.whileBusy?.() ?? false, signal: opts.signal === rail.readScope.signal });
          }
          return view(name, args, opts);
        };
        api.fetcher = (url, init) => {
          if (url.startsWith('/api/view')) {
            const { name, args } = JSON.parse(init.body);
            if (name === 'pipeline' && args.section === 'now') state.wire = init.signal;
          }
          return fetcher(url, init);
        };
        return rail.readingVisible() ? 'foreground' : 'background';
      });
      const row = page.locator('.read-notice').filter({ hasText: 'Couldn’t refresh the pipeline.' });
      const button = row.getByRole('button', { name: 'Try again', exact: true });
      const retry = () => phone ? button.tap() : button.click();
      async function start(status, failures, hold = false) {
        run = { status, failures, hold, attempts: [] };
        record.cases.push(run);
        await page.evaluate(() => {
          const state = window.railCheck;
          state.calls = []; state.added = []; state.done = false; state.wire = null;
          // Use the same serialization as a live invalidation. Reconnecting
          // can enqueue a commit refresh while the original read is out.
          state.rail.reload('recorded').then(() => { state.done = true; state.value = !state.rail.otherReadFailed; });
        });
      }
      async function finish() {
        await page.waitForFunction(() => window.railCheck.done);
        Object.assign(run, await page.evaluate(() => {
          const { added, calls, value } = window.railCheck;
          return { added, calls, value };
        }));
        assert.ok(run.value);
        assert.equal(await row.count(), 0);
        assert.equal(run.calls[0].trigger, 'recorded');
        for (const call of run.calls) {
          assert.ok(['recorded', 'commit'].includes(call.trigger));
          assert.equal(call.readClass, record.mode);
          assert.equal(call.current, !controlRun);
          assert.equal(call.signal, !controlRun);
        }
      }
      for (const status of [502, 0, 500]) {
        await start(status, 1);
        if (status === 500) {
          await page.waitForFunction(() => window.railCheck.notices.rows.size > 0);
          await capture('quiet');
          frame.resolve();
        }
        if (controlRun) {
          await page.waitForFunction(() => window.railCheck.done || window.railCheck.added.length);
          if (await row.count()) await retry();
        }
        await finish();
        assert.ok(run.attempts.length >= 2);
        if (!controlRun) assert.deepEqual(run.added, []);
      }
      // Exercise another display read and a suspended live call through this
      // page's own manager. The live refresh is retried by its next pass.
      record.other = await page.evaluate(async () => {
        const { LiveReads, displayRead } = await import('/read-notices.mjs');
        const { AttemptError } = await import('/api.mjs');
        const state = window.railCheck, notices = state.notices;
        state.added = [];
        const values = await Promise.all([502, 0, 500].map(async status => {
          const once = () => {
            let first = true;
            return async () => {
              if (!first) return status;
              first = false;
              throw new AttemptError('read', status, status === 500 ? { error: { code: 'REQUEST_UNCONFIRMED' } } : null);
            };
          };
          const display = displayRead({ readNotices: notices }, 'knowledge', { status }, once());
          const live = new LiveReads(notices, once(), () => true);
          const refresh = read => read('topic_messages', { status });
          await live.run(refresh).catch(error => { if (error.status !== status) throw error; });
          const value = await live.run(refresh);
          return [await display, value];
        }));
        return { added: state.added, values };
      });
      assert.deepEqual(record.other.values, [[502, 502], [0, 0], [500, 500]]);
      assert.equal(record.other.added.length, controlRun ? 6 : 0);
      await start(500, 100);
      await row.waitFor();
      run.words = await row.innerText();
      await capture('sustained');
      const before = run.attempts.length;
      assert.equal(before, controlRun ? 1 : 3);
      await retry();
      await page.waitForFunction(n => window.railCheck.calls.length === n + 1, before);
      await page.locator('.read-notice button[aria-disabled=true]').waitFor({ state: 'detached' });
      assert.equal(await row.count(), 1);
      run.failures = before + 1;
      await retry();
      await finish();
      assert.equal(run.attempts.length, before + 2);
      assert.equal(run.added.length, 1);
      if (!controlRun) assert.ok(run.added[0].at - run.attempts[0].at >= 2000);
      assert.ok(run.attempts.every(a => JSON.stringify(a.args) === JSON.stringify(run.attempts[0].args)));
      await capture('recovered');
      await start(502, 0, true);
      await page.waitForFunction(() => window.railCheck.wire);
      await Promise.race([held.promise, delay(5000, null, { ref: false }).then(() => assert.fail('no pipeline request'))]);
      run.retired = await page.evaluate(() => {
        const state = window.railCheck;
        state.rail.retireReads();
        return { aborted: state.wire.aborted, current: state.owner?.() ?? null };
      });
      gate.resolve();
      await finish();
      assert.equal(run.attempts.length, 1);
      assert.deepEqual(run.retired, controlRun ? { aborted: false, current: null } : { aborted: true, current: false });
      assert.deepEqual(run.added, []);
      assert.deepEqual(record.errors, []);
      console.log(engine, label, variant, 'passed', record.mode, record.cases.map(c => c.added.length));
    } catch (error) {
      record.failure = error.stack;
      await capture('error').catch(() => {});
      console.error(label, error.message.slice(0, 350));
    } finally { frame.resolve(); gate.resolve(); await context.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ source, engine, version, results, ended, stderr: errors() }, null, 2));
}
assert.ok(results.length && results.every(r => !r.failure), 'inspect report.json');
