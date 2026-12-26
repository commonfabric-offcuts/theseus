// Run against either checkout's real startup bundle. Only the loopback
// fixture receives writes. Drop HTTP answers, never edit journal contents.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, size = '1280', look = 'paper', ...only] = process.argv.slice(2);
const width = Number(size), phone = width === 390;
assert.ok(out && [390, 1280].includes(width) && ['paper', 'black'].includes(look));
await mkdir(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['app-session.mjs', 'session.mjs']);
const report = { width, look, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, token } = await control({ method: 'ready' });
  const read = (name, args) => control({ method: 'agent_view', actor, name, args });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] });
  report.browser = browser.version();
  const options = { viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' };
  for (const mode of only.length ? only : ['switch', 'stay', 'newer', 'blocked', 'conflict', 'gap']) {
    const a = 'garden-' + mode, b = 'library-' + mode;
    const topics = [{ id: a, title: 'Garden plans' }, { id: b, title: 'Library hours' }];
    for (const result of await control({ method: 'navigation_topics', topics })) assert.equal(result.status, 'committed');
    const page = await browser.newPage(options);
    page.setDefaultTimeout(8000);
    const row = { mode, saves: [], reads: [], sends: [], errors: [] };
    report.cases.push(row);
    page.on('pageerror', e => row.errors.push(e.message));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const field = page.locator('#inline-writing-body'), sign = page.locator('#inline-save-state');
    const shot = phase => page.screenshot({ path: join(out, mode + '-' + phase + '.png'), animations: 'disabled' });
    const ready = async id => {
      await page.waitForURL(url => url.searchParams.get('topic') === id);
      await page.locator('body[data-ready=true]').waitFor();
      await field.waitFor();
    };
    const visit = async id => {
      const press = element => phone ? element.tap() : element.click();
      if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] > .ol-row .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      await press(page.locator('#outline a[data-topic-id="' + id + '"]:visible').first());
      await ready(id);
    };
    const words = 'Let’s plant rosemary by the gate.', later = words + ' I can bring it on Friday.';
    const saved = async (value, timeout = 8000) => {
      await sign.filter({ hasText: /^Saved to Theseus$/ }).waitFor({ timeout });
      assert.equal(await field.inputValue(), value);
      row.final = await sign.textContent();
    };
    const snapshot = () => page.evaluate(id => new Promise((resolve, reject) => {
      setTimeout(() => reject(Error('Journal inspection timed out')), 3500);
      const open = indexedDB.open('aim-next-pending');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const all = db.transaction('editors').objectStore('editors').getAll();
        all.onerror = () => reject(all.error);
        all.onsuccess = () => {
          db.close();
          const rows = all.result.flatMap(box => box.pending ?? [box]);
          const data = rows.find(item => item.snapshot?.context?.topicId === id && item.snapshot.context.kind === 'reply')?.snapshot;
          resolve(data && { ack: data.ackVersion, local: data.localVersion, body: data.draft.body,
            conflict: data.conflict?.error?.code, attempts: (data.attempts ?? []).map(entry => ({
              id: entry.envelope.operation_id, version: entry.ticket?.localVersion, dispatched: entry.dispatched,
              error: entry.error?.code, receipt: entry.receipt?.status })) });
        };
      };
    }), a);
    const until = async predicate => {
      for (let i = 0; i < 200 && !predicate(); i++) await sleep(40);
      assert.ok(predicate(), JSON.stringify(row));
    };
    const switching = ['switch', 'newer', 'gap'].includes(mode);
    const release = Promise.withResolvers(), nextSave = Promise.withResolvers();
    let phase = 'initial', original;
    try {
      await page.goto(origin + '/?topic=' + a);
      await ready(a);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      report.build ??= await verifyPencilBuild(page, build);
      const intercept = async route => {
        const body = route.request().postDataJSON();
        if (body.kind === 'message.send') row.sends.push(body.operation_id);
        if (body.name === 'operation' && original && body.args.operation_id === original.operation_id) {
          const failed = (phase === 'return' && row.reads.filter(r => r.phase === 'return').length < (mode === 'gap' ? 5 : mode === 'switch' ? 1 : 0))
            || mode === 'stay' && row.reads.length < 3;
          row.reads.push({ phase, at: Date.now(), failed });
          // A second transport attempt inside one API call is independent
          // of the editor timer. Return a known gap at the HTTP boundary.
          if (failed) return route.fulfill({ status: 503, json: {
            error: { code: 'REQUEST_UNCONFIRMED', message: 'Restart in progress', retryable: true } } });
        }
        if (body.kind !== 'draft.save') return route.continue();
        assert.equal(body.args.topic_id, a);
        if (original && body.operation_id === original.operation_id) {
          // The connection gate may replay a transport failure once. Hold
          // the same gap through that attempt, without hiding a new save.
          assert.deepEqual(body, original);
          row.replayed = (row.replayed ?? 0) + 1;
          return route.abort('connectionreset');
        }
        row.saves.push(body.operation_id);
        if (original) {
          await nextSave.promise;
          return route.continue();
        }
        original = body;
        if (mode === 'blocked') return route.fulfill({ status: 400, json: { recorded: false,
          error: { code: 'INVALID_ARGUMENT', retryable: false, message: 'The save was refused.' } } });
        if (mode === 'conflict') {
          // Reserve this draft ID in a different cycle. Same-generation
          // writes are ordered by commit and would both succeed.
          const other = { ...body, operation_id: crypto.randomUUID(),
            args: { ...body.args, generation: crypto.randomUUID(), body: 'Another writer’s draft' } };
          const winner = await fetch(origin + '/api/command', { method: 'POST', body: JSON.stringify(other),
            headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
          assert.equal((await winner.json()).status, 'committed');
        }
        const response = await route.fetch(), receipt = await response.json();
        assert.equal(receipt.operation_id, body.operation_id);
        assert.equal(receipt.recorded, true);
        row.outcome = receipt.status;
        if (mode === 'conflict') {
          assert.equal(receipt.error.code, 'REVISION_CONFLICT');
          return route.fulfill({ response });
        }
        assert.equal(receipt.status, 'committed');
        if (switching) await release.promise;
        if (mode === 'stay') return route.fulfill({ status: 503, json: {
          error: { code: 'REQUEST_UNCONFIRMED', message: 'Receipt lost', retryable: true } } });
        return route.abort('connectionreset');
      };
      await page.route(url => ['/api/command', '/api/view'].includes(url.pathname), route => intercept(route).catch(error => {
        row.errors.push(error.stack);
        return route.abort().catch(() => {});
      }));
      await field.fill(words);
      if (switching) {
        await until(() => row.outcome === 'committed');
        await visit(b);
        assert.equal(await field.inputValue(), '');
        phase = 'away';
        const lost = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === '/api/command'
          && request.postDataJSON().operation_id === original.operation_id);
        release.resolve();
        await lost;
        await sleep(250);
        row.before = await snapshot();
        const attempt = row.before.attempts.find(entry => entry.id === original.operation_id);
        assert.ok(attempt.dispatched && !attempt.error && !attempt.receipt);
        phase = 'return';
        await visit(a);
        if (mode === 'newer') {
          await field.fill(later);
          await until(() => row.saves.length === 2);
          row.during = await snapshot();
          assert.equal(row.during.ack, attempt.version);
          assert.ok(row.during.local > row.during.ack);
          assert.equal(row.during.body, later);
          assert.notEqual(await sign.textContent(), 'Saved to Theseus');
          assert.notEqual(row.saves[0], row.saves[1]);
          nextSave.resolve();
        }
      }
      if (mode === 'blocked' || mode === 'conflict') {
        if (mode === 'blocked') await sign.filter({ hasText: /not yet saved to Theseus/ }).waitFor();
        else await sign.filter({ hasText: /^Saved on this device$/ }).waitFor();
        await sleep(1200);
        row.after = await snapshot();
        assert.ok(row.after.local > row.after.ack);
        assert.equal(await field.inputValue(), words);
        row.final = await sign.textContent();
        if (mode === 'blocked') {
          assert.match(row.final, /not yet saved to Theseus/);
          assert.equal(row.after.attempts.at(-1).error, 'INVALID_ARGUMENT');
          const clean = await browser.newPage(options);
          try {
            await clean.goto(origin + '/?topic=' + a);
            await clean.locator('body[data-ready=true]').waitFor();
            assert.equal(await clean.locator('#inline-writing-body').inputValue(), '');
          } finally { await clean.close(); }
        } else {
          assert.equal(row.after.conflict, 'REVISION_CONFLICT');
          assert.equal(row.final, 'Saved on this device');
        }
        assert.deepEqual(row.reads, []);
      } else {
        await saved(mode === 'newer' ? later : words, mode === 'gap' ? 24000 : 8000);
        const checks = row.reads.filter(r => r.phase === (switching ? 'return' : 'initial'));
        assert.ok(checks.length && !checks.at(-1).failed);
        if (mode === 'stay') assert.equal(checks.filter(r => r.failed).length, 3);
        if (mode === 'gap') {
          // Cleanup may verify a committed receipt again after recovery.
          const recovered = checks.findIndex(r => !r.failed);
          row.intervals = checks.slice(1, recovered + 1).map((r, i) => r.at - checks[i].at);
          assert.equal(row.intervals.length, 5);
          [700, 1400, 2800, 5000, 5000].forEach((ms, i) => assert.ok(row.intervals[i] >= ms - 40, JSON.stringify(row.intervals)));
        }
      }
      assert.equal(row.saves.length, mode === 'newer' ? 2 : 1);
      await field.scrollIntoViewIfNeeded();
      await shot('status');
      if (mode === 'switch') {
        await page.locator('#inline-send').click();
        await until(() => row.sends.length > 0);
        await page.locator('#messages').getByText(words, { exact: true }).first().waitFor();
        const copies = async id => (await read('topic_messages', { topic_id: id })).items.filter(m => m.body === words).length;
        assert.deepEqual([await copies(a), await copies(b)], [1, 0]);
        assert.equal(row.sends.length, 1);
      }
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack;
      row.sign = await sign.textContent({ timeout: 500 }).catch(() => null);
      row.journal = await snapshot().catch(() => null);
      await shot('failed').catch(() => {});
    } finally {
      release.resolve();
      nextSave.resolve();
      await page.close();
      await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
      console.log(mode, row.passed ? 'passed' : JSON.stringify(row));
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
