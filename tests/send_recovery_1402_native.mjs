// Drive the page against the real HTTP fixture. Drop the request before
// it reaches Core, or only its response after the server commits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
try {
  await mkdir(output, { recursive: true });
  const facts = await control({ method: 'ready' });
  for (const [engine, launcher] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
    try {
      for (const width of [1280, 390]) {
        const phone = width < 760, name = engine + '-' + width;
        const context = await browser.newContext({ viewport: { width, height: 860 }, hasTouch: phone, isMobile: phone });
        const page = await context.newPage();
        const result = { engine, width, errors: [], sends: [], checks: [], decisions: [] };
        results.push(result);
        const press = locator => phone ? locator.tap() : locator.click();
        page.setDefaultTimeout(7500);
        page.on('pageerror', error => {
          // WebKit reports a cancelled pagehide timing upload as a browser
          // error even when ActionTimings catches the rejection. Identify
          // that exact request by its stack, not by a generic network error.
          if (engine === 'webkit' && error.stack?.includes('departingTimingReport') &&
              error.stack.startsWith('Fetch API cannot load ' + facts.origin + '/api/command due to access control checks.')) {
            result.departureDiagnostic = error.stack;
            return;
          }
          result.errors.push({ message: error.message, stack: error.stack });
        });
        await page.exposeFunction('reportUnhandled', message => result.errors.push({ unhandled: message }));
        await page.addInitScript(() => {
          // Label the best-effort telemetry call only. Every fetch still
          // reaches the browser, and all unhandled errors still fail the test.
          let leaving = false;
          window.addEventListener('pagehide', () => { leaving = true; }, true);
          const fetch = window.fetch.bind(window);
          function departingTimingReport(url, init) { return fetch(url, init); }
          window.fetch = (url, init) => {
            if (leaving && url === '/api/command' && JSON.parse(init.body).kind === 'performance.record')
              return departingTimingReport(url, init);
            return fetch(url, init);
          };
          window.addEventListener('error', event => window.reportUnhandled(event.message));
          window.addEventListener('unhandledrejection', event => window.reportUnhandled(String(event.reason)));
        });
        const shot = label => page.screenshot({ path: join(output, name + '-' + label + '.png'), animations: 'disabled' });
        try {
          const { topic_id: topic } = await control({ method: 'agent_topic', operation_id: 'recover-' + name,
            title: 'Workshop notes', body: 'A place for workshop notes.' });
          const read = (view, args) => control({ method: 'agent_view', actor: facts.actor, name: view, args });
          const messages = async words => (await read('topic_messages', { topic_id: topic })).items.filter(item => item.body === words);
          await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'black' : 'paper');
          const field = page.locator('#inline-writing-body');
          const compose = async () => {
            if (await field.isVisible()) return;
            if (phone) await press(page.locator('#things-open'));
            await press(page.locator('#new-message'));
            await field.waitFor();
          };
          await page.goto(facts.origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          await compose();
          let cut = 'before';
          const commands = url => url.pathname === '/api/command';
          await page.route(commands, async route => {
            const envelope = route.request().postDataJSON();
            if (envelope.kind !== 'message.send') return route.continue();
            if (cut === 'unconfirmed') return route.fulfill({ status: 500,
              json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'Could not confirm delivery.', retryable: false } } });
            if (cut === 'after') {
              const response = await route.fetch();
              assert.equal((await response.json()).status, 'committed');
            }
            if (cut) return route.abort('connectionreset');
            return route.continue();
          });
          page.on('request', request => {
            if (new URL(request.url()).pathname === '/api/command') {
              const envelope = request.postDataJSON();
              if (envelope.kind === 'submission.resolve') result.decisions.push(envelope.args.send_operation_id);
              if (envelope.kind === 'message.send') result.sends.push(envelope.operation_id);
            }
            if (new URL(request.url()).pathname !== '/api/view') return;
            const data = request.postDataJSON();
            if (data?.args?.operation_id) result.checks.push(data.args.operation_id);
          });
          const words = 'Please bring the workshop notes on Thursday.';
          await field.fill(words);
          await press(page.locator('#inline-send'));
          await page.locator('#inline-save-state').filter({ hasText: "Didn't send. Send again." }).waitFor({ state: 'attached' });
          assert.equal(await field.inputValue(), words);
          await field.waitFor();
          result.reopened = true;
          await page.locator('#inline-save-state').filter({ hasText: "Didn't send. Send again." }).waitFor();
          result.retryFits = await page.locator('#inline-save-state').evaluate(el =>
            el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);
          await shot('failed');
          assert.ok(result.retryFits, 'the whole retry instruction fits');
          if (phone) {
            const row = await page.locator('#inline-save-state').evaluate(el => {
              const rect = el.getBoundingClientRect(), line = parseFloat(getComputedStyle(el).lineHeight);
              const audience = document.getElementById('inline-writing-to').getBoundingClientRect();
              return { below: rect.top >= audience.bottom, oneLine: rect.height <= line + 1,
                fullRow: el.parentElement.clientWidth >= document.getElementById('inline-composer').clientWidth - 46,
                dot: parseFloat(getComputedStyle(el, '::before').width) > 0 };
            });
            assert.deepEqual(row, { below: true, oneLine: true, fullRow: true, dot: true });
          }
          assert.equal((await messages(words)).length, 0);
          assert.equal(await page.getByRole('button', { name: /^(Check confirmation|Review .*repl|Set aside \d)/ }).count(), 0);
          assert.equal(await page.locator('#inline-send').isEnabled(), true);
          assert.deepEqual(result.decisions, [result.sends[0]]);
          cut = null;
          await press(page.locator('#inline-send'));
          await page.locator('#messages .message-card[data-id]').filter({ hasText: words }).first().waitFor({ state: 'attached' });
          assert.equal((await messages(words)).length, 1);
          await compose();
          assert.equal(await field.inputValue(), '');
          const second = 'The meeting room has a projector.';
          cut = 'after';
          await field.fill(second);
          await press(page.locator('#inline-send'));
          await page.locator('#messages .message-card[data-id]').filter({ hasText: second }).first().waitFor({ state: 'attached' });
          await page.locator('[data-pending-send]').first().waitFor({ state: 'detached' });
          await shot('committed');
          await compose();
          assert.equal(await field.inputValue(), '');
          assert.equal((await messages(second)).length, 1);
          assert.equal((await messages(words)).length, 1);
          assert.equal(result.sends.length, 3);
          assert.equal(new Set(result.sends).size, 3);
          assert.ok(result.checks.includes(result.sends[0]) && result.checks.includes(result.sends[2]));
          assert.equal(result.decisions.length, 1);
          // Leave while the first receipt read is still offline. The
          // returning tab must recover its own send without publishing it.
          const third = 'Bring an extra copy of the notes.';
          cut = 'unconfirmed';
          const lookup = page.waitForResponse(response => response.url().endsWith('/api/view') &&
            response.request().postDataJSON()?.args?.operation_id && response.status() === 503);
          const hold = async route => {
            if (!route.request().postDataJSON()?.args?.operation_id)
              return route.continue();
            return route.fulfill({ status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY', retryable: true } } });
          };
          const views = url => url.pathname === '/api/view';
          await page.route(views, hold);
          await field.fill(third);
          await press(page.locator('#inline-send'));
          await (await lookup).finished();
          // Reconnect before reloading. Keep observing every send.
          await page.unroute(views, hold);
          await page.unroute(commands);
          await page.reload();
          await page.locator('body[data-ready=true]').waitFor();
          await compose();
          await page.locator('#inline-save-state').filter({ hasText: "Didn't send. Send again." }).waitFor();
          assert.equal(await field.inputValue(), third);
          assert.equal((await messages(third)).length, 0);
          assert.equal(result.sends.length, 4);
          assert.deepEqual(result.decisions, [result.sends[0], result.sends[3]]);
          result.reloaded = true;
          assert.deepEqual(result.errors, []);
          result.passed = true;
        } catch (error) {
          result.error = error.stack;
          await shot('failure').catch(() => {});
        } finally {
          await context.close();
          console.log(JSON.stringify(result));
          await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
        }
      }
    } finally { await browser.close(); }
  }
  assert.equal(results.filter(r => r.passed).length, 4);
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
