// Ordinary product check. Delay real Core answers, including the refusal of
// a send whose reservation another connection already settled.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', ...only] = process.argv.slice(2);
const launcher = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
try {
  const facts = await control({ method: 'ready' });
  const read = (name, args) => control({ method: 'agent_view', actor: facts.actor, name, args });
  const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  try {
    for (const mode of only.length ? only : ['save', 'receipt', 'lost', 'refused', 'early', 'prepare', 'storage', 'card']) {
      const a = 'original-' + mode, b = 'other-' + mode;
      const [opening] = await control({ method: 'navigation_topics', topics: [a, b].map(id => ({ id, title: 'Writing ' + id })) });
      const context = await browser.newContext({ viewport: { width: 1360, height: 880 } });
      const page = await context.newPage();
      const result = { engine, mode, errors: [], sends: [], checks: [] };
      results.push(result);
      page.setDefaultTimeout(6500);
      let leaving = false;
      result.canceledReads = [];
      // WebKit reports canceled reads on an explicit reload. Keep the
      // evidence, and fail on any other error or any canceled write.
      page.on('pageerror', e => {
        if (leaving && engine === 'webkit' && /^\/127\.0\.0\.1:\d+\/api\/(view|bootstrap) due to access control checks\.$/.test(e.message))
          result.canceledReads.push(e.message);
        else result.errors.push(e.message);
      });
      const field = page.locator('#inline-writing-body');
      const link = id => page.locator('a.nav-item[data-topic-id="' + id + '"]:visible').first();
      const ready = async id => {
        await page.waitForURL(url => url.searchParams.get('topic') === id);
        await page.locator('body[data-ready=true]').waitFor();
        await field.waitFor();
      };
      const reload = async (id, reconnect = false) => {
        leaving = true;
        try {
          if (reconnect) {
            await context.setOffline(true);
            await context.setOffline(false);
          }
          await page.reload({ waitUntil: 'commit' });
        } finally { leaving = false; }
        await ready(id);
      };
      const words = 'Writing for ' + a, other = 'A separate draft for ' + b;
      const draft = ['save', 'early', 'storage'].includes(mode);
      const card = mode === 'card', preparing = mode === 'prepare' || card;
      const sourceId = opening.result.message_id;
      const saves = [], preparations = [];
      let replyReport, dealId;
      const openReply = async () => {
        const source = page.locator('#messages .message-card[data-id="' + sourceId + '"]');
        await source.locator(':scope > .message-preview').hover();
        await page.locator('#messages .reply-stack:has(.message-card[data-id="' + sourceId + '"]) > .stack-tools [data-tool=reply]').click();
      };
      const expected = draft ? 'draft.save' : preparing ? 'submission.prepare' : 'message.send';
      const delay = draft ? 900 : 1500;
      let resolve, reject, delayed, started;
      const captured = new Promise((yes, no) => { resolve = yes; reject = no; });
      const intercept = async route => {
        const command = route.request().postDataJSON();
        if (command.kind !== expected || delayed) return route.continue();
        assert.equal(command.args.topic_id ?? command.target.topic_id, a);
        // A preparation that reached Core would reopen the card on its own.
        // Interrupt this one before delivery so the reply stays local until
        // the reader opens it. Let the retry go through to Core unchanged.
        if (card) {
          result.operation = command.operation_id;
          result.sendId = command.args.send_operation_id;
          delayed = sleep(delay).then(() => {
            result.releaseMs = Date.now() - started;
            return route.abort('connectionreset');
          });
          resolve();
          return delayed;
        }
        if (mode === 'refused') {
          const seal = { ...command, kind: 'submission.resolve', operation_id: 'resolve-' + a,
            args: { ...command.args, send_operation_id: command.operation_id } };
          const response = await fetch(facts.origin + '/api/command', { method: 'POST', body: JSON.stringify(seal),
            headers: { Origin: facts.origin, Authorization: 'Bearer ' + facts.token, 'Content-Type': 'application/json' } });
          assert.equal((await response.json()).status, 'committed');
        }
        const response = await route.fetch();
        const body = await response.json();
        assert.equal(body.operation_id, command.operation_id);
        assert.equal(body.status, mode === 'refused' ? 'rejected' : 'committed');
        result.operation = body.operation_id;
        if (!draft) result.sendId = preparing ? command.args.send_operation_id : body.operation_id;
        result.status = body.status;
        if (mode === 'refused') assert.equal(body.error.code, 'SEND_NOT_RECEIVED');
        delayed = sleep(delay).then(() => {
          result.releaseMs = Date.now() - started;
          return mode === 'lost' ? route.abort('connectionreset') : route.fulfill({ response });
        });
        resolve();
        await delayed;
      };
      try {
        await page.goto(facts.origin + '/?topic=' + a);
        await ready(a);
        const disclosure = page.locator('#outline .ol-outcome[data-workspace-id="w1"] > .ol-row .ol-disclosure');
        if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
        await link(b).waitFor();
        await page.route(url => url.pathname === '/api/command', route => intercept(route).catch(error => {
          reject(error); result.errors.push(error.message); return route.abort();
        }));
        page.on('request', request => {
          const path = new URL(request.url()).pathname;
          if (!['/api/command', '/api/view'].includes(path)) return;
          const { kind, operation_id, target, name, args } = request.postDataJSON();
          if (card && kind === 'draft.save' && (args.topic_id ?? target.topic_id) === b)
            saves.push({ operation_id, draft: target.draft_id ?? args.draft_id });
          if (card && kind === 'submission.prepare') preparations.push(operation_id);
          if (kind === 'message.send') result.sends.push([operation_id, target.topic_id]);
          if (name === 'operation') result.checks.push(args.operation_id);
          if (started && name === 'topic_opening' && args.topic_id === b) result.readMs ??= Date.now() - started;
        });
        if (mode === 'storage') {
          await page.evaluate(() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (...args) {
              if (this.name === 'editors' && this.transaction.db.name === 'aim-next-pending')
                throw new DOMException('No device space', 'QuotaExceededError');
              return put.apply(this, args);
            };
            window.reenableWriting = () => { IDBObjectStore.prototype.put = put; };
            // WebKit can report a resize as the quota warning appears.
            // End this observation at the actual click, including when
            // Playwright waits for the moving rail to settle first.
            const controller = new AbortController();
            const { signal } = controller;
            window.addEventListener('error', e => {
              if (e.message === 'ResizeObserver loop completed with undelivered notifications.')
                window.quotaResize = e.message;
            }, { signal });
            window.addEventListener('click', e => {
              if (e.isTrusted) controller.abort();
            }, { signal, capture: true });
          });
          await field.fill(words);
          await link(b).click();
          await page.getByText('Free space and try again.', { exact: false }).first().waitFor();
          assert.equal(new URL(page.url()).searchParams.get('topic'), a);
          assert.equal(await field.inputValue(), words);
          const beforeClick = await page.evaluate(() => { window.reenableWriting(); return window.quotaResize; });
          if (engine === 'webkit' && beforeClick && result.errors.includes(beforeClick)) {
            result.quotaResize = beforeClick;
            result.errors.splice(result.errors.indexOf(beforeClick), 1);
          }
          result.keptOnFailure = true;
        }
        if (card) await openReply();
        const prefix = card ? '#reply-' + sourceId + '-' : '#inline-';
        await page.locator(prefix + 'writing-body').fill(words);
        if (!draft) await page.locator(prefix + 'send').click();
        const waitForCapture = () => Promise.race([captured, sleep(6000, null, { ref: false }).then(() => { throw Error('Missing ' + expected); })]);
        if (mode !== 'early') await waitForCapture();
        started = Date.now();
        await link(b).click();
        await ready(b);
        await field.fill(other);
        result.editMs = Date.now() - started;
        if (mode === 'early') await waitForCapture();
        await delayed;
        await page.waitForTimeout(200);
        assert.equal(await field.inputValue(), other);
        assert.ok(result.readMs < result.releaseMs, JSON.stringify(result));
        assert.ok(result.editMs < result.releaseMs, JSON.stringify(result));
        if (mode === 'lost' || card) {
          await reload(b, true);
          assert.equal(await field.inputValue(), other);
        }
        await link(a).click();
        await ready(a);
        if (card) {
          // Leave again without mounting the card editor. Only the second
          // visit should look up the preparation and finish the reply.
          assert.equal(await page.locator('.card-reply-composer:visible').count(), 0);
          await link(b).click();
          await ready(b);
          assert.equal(await field.inputValue(), other);
          await link(a).click();
          await ready(a);
          assert.ok(!result.checks.includes(result.operation));
          assert.deepEqual(result.sends, []);
          // Arm only for the second opening. If reload triggers the timing
          // flush at pagehide, WebKit can cancel it before a request event.
          // Wait for the normal ten-second batch without delaying the writing checks.
          replyReport = page.waitForResponse(response => {
            if (new URL(response.url()).pathname !== '/api/command') return false;
            const { kind, args } = response.request().postDataJSON();
            return kind === 'performance.record' && args.records.some(row => row.kind === 'reply_open');
          }, { timeout: 20000 }).catch(error => { result.errors.push(error.message); });
          // The new reply also marks its stack as dealt with. Reloading
          // while that write is still in flight would cancel a second command.
          const [dealt] = await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
              response.request().postDataJSON().kind === 'message.deal'),
            openReply(),
          ]);
          assert.equal((await dealt.json()).status, 'committed');
          dealId = dealt.request().postDataJSON().operation_id;
        }
        const original = draft || mode === 'refused' ? words : '';
        await page.waitForFunction(value => document.getElementById('inline-writing-body')?.value === value, original);
        if (!draft) {
          for (let i = 0; i < 100 && (!result.checks.includes(result.operation) || !result.sends.length); i++) await sleep(40);
          await page.locator('[data-pending-send]').first().waitFor({ state: 'detached' });
          assert.ok(result.checks.includes(result.operation), 'return checked the original operation');
          if (card) {
            const reply = (await read('topic_messages', { topic_id: a })).items.find(item => item.body === words);
            assert.equal(reply?.reply_to, sourceId);
            result.replyTo = sourceId;
            result.receipts = [];
            const committed = async (kind, operation_id) => {
              assert.ok(operation_id, kind);
              const receipt = await read('operation', { operation_id });
              const evidence = { kind: receipt.kind, operation_id: receipt.operation_id,
                recorded: receipt.recorded, status: receipt.status };
              result.receipts.push(evidence);
              assert.deepEqual(evidence, { kind, operation_id, recorded: true, status: 'committed' });
              return receipt.result;
            };
            assert.ok(saves.length, 'destination draft reached Core');
            for (const { operation_id, draft } of saves) {
              assert.ok(draft, 'destination draft ID');
              const saved = await committed('draft.save', operation_id);
              assert.equal(saved.draft_id, draft);
            }
            assert.deepEqual(preparations, [result.operation, result.operation], 'retry kept the aborted preparation ID');
            const prepared = await committed('submission.prepare', result.operation);
            assert.equal(prepared.send_operation_id, result.sendId);
            const sent = await committed('message.send', result.sendId);
            assert.ok(sent.message_id && prepared.submission_id);
            assert.equal(sent.submission_id, prepared.submission_id);
            assert.equal(sent.message_id, reply.id);
            const deal = await committed('message.deal', dealId);
            assert.equal(deal.message_id, sent.message_id);
            assert.equal(deal.topic_id, a);
            assert.equal(deal.dealt, true);

            const report = await replyReport;
            assert.ok(report, 'reply_open report before reload');
            const receipt = await report.json();
            assert.equal(receipt.operation_id, report.request().postDataJSON().operation_id);
            assert.equal(receipt.kind, 'performance.record');
            assert.equal(receipt.status, 'committed');
            assert.equal(receipt.recorded, true);
            result.replyReport = receipt.operation_id;
          }
        }
        await reload(a);
        assert.equal(await field.inputValue(), original);
        const copies = async id => (await read('topic_messages', { topic_id: id })).items.filter(item => item.body === words).length;
        result.copies = [await copies(a), await copies(b)];
        assert.deepEqual(result.copies, [original ? 0 : 1, 0]);
        assert.deepEqual(result.sends, draft ? [] : [[result.sendId, a]]);
        await link(b).click();
        await ready(b);
        assert.equal(await field.inputValue(), other);
        assert.deepEqual(result.errors, []);
        result.passed = true;
      } catch (error) {
        result.failure = error.stack;
        result.location = page.url().split('?')[1];
        result.current = await field.inputValue({ timeout: 400 }).catch(() => null);
        result.links = await page.locator('a.nav-item[data-topic-id]:visible').evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
        await page.screenshot({ path: join(output, mode + '.png') }).catch(() => {});
      } finally {
        await delayed?.catch(() => {});
        await context.close();
        console.log(JSON.stringify(result));
        await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
      }
    }
  } finally { await browser.close(); }
  assert.ok(results.every(result => result.passed));
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
