// node tests/instant_send_1730_native.mjs OUTPUT chromium|webkit [case ...]
// Run the same gestures on a control by invoking this file from that checkout.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Api } from '../web/api.mjs';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, ...only] = process.argv.slice(2);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(output, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const build = pencilBuild(['reader.mjs', 'inline-composer.mjs', 'card-replies.mjs', 'panes.mjs', 'pending-sends.mjs', 'direct-messages.mjs']);
const cases = ['inline', 'sheet', 'hosted', 'center', 'card', 'reader', 'dm', 'dm-recovery', 'unconfirmed', 'archived', 'other', 'refused'];
// Keep both sides of the one-hour break even when running just the dm case.
const trials = (only.length ? only : cases).flatMap(mode => mode === 'dm' ? ['dm', 'dm-recent'] : [mode]);
const results = [];
try {
  for (const label of trials) {
    const mode = label === 'dm-recent' ? 'dm' : label;
    const gapMinutes = mode === 'dm' ? (label === 'dm' ? 60 : 59) : undefined;
    const recovery = mode === 'dm-recovery';
    const direct = mode === 'dm' || recovery;
    const person = direct || mode === 'other';
    const child = spawn('/usr/bin/python3', ['-IB', ...(person ? ['tests/fixtures/person_pages.py', ...(direct ? ['--bubbles'] : [])]
      : ['tests/fixtures/ui_http.py', '--freshness', '--live'])],
      gapMinutes ? { env: { ...process.env, TZ: 'UTC' } } : {});
    const fixture = fixtureControl(child);
    const page = await browser.newPage({ viewport: { width: 1360, height: 880 }, reducedMotion: 'reduce',
      timezoneId: gapMinutes ? 'UTC' : undefined });
    page.setDefaultTimeout(6000);
    const log = { mode: label, gapMinutes, errors: [], commands: [], destinations: [] };
    results.push(log);
    page.on('pageerror', e => log.errors.push(e.message));
    const guarded = ['unconfirmed', 'archived', 'other'].includes(mode);
    let releaseReads, releaseWrites, sending = false;
    const reads = new Promise(resolve => { releaseReads = resolve; });
    const writes = new Promise(resolve => { releaseWrites = resolve; });
    try {
      const facts = await fixture.control({ method: 'ready' });
      const topic = person ? facts.dm : 'send-' + mode;
      const centered = ['hosted', 'center'].includes(mode);
      const opening = !person && (await fixture.control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Notes', participants: [facts.agent] }] }))[0];
      const id = opening && opening.result.message_id;
      if (centered) {
        const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
          { ...init, headers: { ...init.headers, Origin: facts.origin } }));
        const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
        const receipt = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: randomUUID(),
          kind: 'dossier_order.set', target: {}, args: { enabled: true },
          expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
        assert.equal(receipt.status, 'committed');
        const update = await fixture.control({ method: 'agent_message', operation_id: randomUUID(), topic_id: topic,
          whole_topic: true, body: 'The next report is ready.', post_args: {
            intent: 'tell', addressees: [facts.actor], reply_to: id, reply_without_quote: 'Another report.',
          } });
        assert.equal(update.status, 'committed');
      }
      let blockPlacement = recovery;
      if (recovery) await page.routeWebSocket('**/api/live', socket => socket.close());
      await page.route(url => url.pathname === '/api/view', async route => {
        const { name } = route.request().postDataJSON();
        if (name === 'reply_destination') {
          log.destinations.push(sending ? 'send' : 'open');
          if (mode === 'unconfirmed' || sending) await reads;
          if (mode === 'archived') {
            const response = await route.fetch(), json = await response.json();
            json.topic.archived = true;
            return route.fulfill({ response, json });
          }
        } else if (sending) await reads;
        if (blockPlacement && log.sentId && name === 'topic_messages') {
          log.failedPlacement = true;
          return route.fulfill({ status: 503, json: { error: 'Fixture failed to load the sent message' } });
        }
        await route.continue();
      });
      await page.route(url => url.pathname === '/api/command', async route => {
        const c = route.request().postDataJSON();
        if (['draft.save', 'submission.prepare', 'message.send'].includes(c.kind)) {
          log.commands.push([c.kind, c.operation_id, c.expected?.reply_archive_confirmed, c.args?.send_operation_id]);
          await writes;
          if (direct && c.kind === 'message.send') {
            // These cases hold or fail the canonical read. Request a receipt
            // without an inline placement so that read is actually required.
            const headers = await route.request().allHeaders();
            delete headers['x-aim-send-placement'];
            const response = await route.fetch({ headers });
            log.sentId = (await response.json()).result.message_id;
            return route.fulfill({ response });
          }
          if (mode === 'refused' && c.kind === 'submission.prepare') {
            return route.fulfill({ json: { instance_id: c.instance_id, operation_id: c.operation_id, kind: c.kind,
              recorded: true, status: 'rejected', error: { code: 'FORBIDDEN', message: 'Only the author can post here.' } } });
          }
        }
        await route.continue();
      });
      if (gapMinutes) {
        log.sendMs = await fixture.control({ method: 'bubble_send_clock', gap_minutes: gapMinutes });
        // Keep native timers, animation frames and ResizeObserver for the first-paint check.
        await page.addInitScript(ms => {
          window.Date = class extends Date {
            constructor(...args) { super(...(args.length ? args : [ms])); }
            static now() { return ms; }
          };
        }, log.sendMs);
      }
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (results.length === 1) await verifyPencilBuild(page, build);
      let field = page.locator('#inline-writing-body');
      const sheet = page.locator('#new-message-sheet[open]');
      const card = page.locator('#messages .message-card[data-id="' + id + '"]');
      if (centered) await page.locator('[data-single-dossier-view] [data-center-dossier]').waitFor();
      if (centered || mode === 'sheet' || mode === 'refused') {
        await page.locator('#new-message').click();
        await sheet.waitFor();
        if (mode === 'hosted') {
          await sheet.getByRole('tab', { name: 'Reply', exact: true }).click();
          field = sheet.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]');
        }
      } else if (mode === 'reader') {
        await card.locator(':scope > .message-preview').click({ button: 'right' });
        await page.getByText('Reader', { exact: true }).filter({ visible: true }).first().click();
        await page.locator('#reader[open]').waitFor();
        field = page.locator('#writing-body');
      } else if (mode === 'other') {
        await page.locator('#person-waiting').click();
        const entry = page.locator('.person-waiting [data-ask="' + facts.shared + '"]');
        await entry.locator('.wh-reply').click();
        field = entry.locator('textarea[id$="-writing-body"]');
      } else if (mode === 'card' || guarded) {
        await card.locator(':scope > .message-preview').hover();
        await page.locator('.reply-stack:has(.message-card[data-id="' + id + '"]) > .stack-tools [data-tool=reply]').click();
        field = page.locator('#reply-' + id + '-writing-body');
      }
      const words = 'Send this ' + mode + ' message once.';
      await field.fill(words);
      if (['card', 'reader', 'hosted', 'archived'].includes(mode)) await page.waitForTimeout(250);
      await field.evaluate((input, { words, direct }) => {
        document.addEventListener('keydown', event => {
          if (window.firstFrame || !event.isTrusted || !event.metaKey || event.key !== 'Enter') return;
          const pressed = event.timeStamp;
          const measure = () => {
            const frameAt = performance.now();
            const card = [...document.querySelectorAll('[data-pending-send]')].find(el => el.textContent.includes(words));
            const box = card?.getBoundingClientRect();
            const dock = document.querySelector('.dm-dock')?.getBoundingClientRect();
            window.firstFrame = { pressToFrameMs: frameAt - pressed, value: input.value, sheet: document.querySelector('#new-message-sheet').open,
              reader: document.querySelector('#reader').open,
              readerOpacity: getComputedStyle(document.querySelector('#reader')).opacity, focus: document.activeElement.id || document.activeElement.className,
              pending: !!box && box.height > 0 && box.top < innerHeight && box.bottom > 0, top: box?.top, bottom: box?.bottom,
              width: box?.width, height: box?.height, header: !!card?.querySelector('.message-author'),
              time: card?.previousElementSibling?.matches('.dm-time') ? card.previousElementSibling.innerText : null,
              statusShown: !!card?.nextElementSibling?.matches('.dm-status:not([hidden])'),
              dock: dock?.top, focused: document.activeElement === input || card === document.activeElement };
          };
          requestAnimationFrame(() => {
            if (!direct) return measure();
            // The capture listener runs before the DM's own scroll callback.
            // Sample after layout but before paint, and fail if a frame slips.
            const observer = new ResizeObserver(() => {
              observer.disconnect();
              measure();
            });
            observer.observe(document.documentElement);
            requestAnimationFrame(() => {
              observer.disconnect();
              window.firstFrame ??= { missed: true };
            });
          });
        }, { capture: true });
      }, { words, direct });
      sending = true;
      await page.keyboard.down('Meta');
      await page.keyboard.down('Enter');
      // Keep the normal page CSP. Playwright's waitForFunction can require eval.
      log.frame = await page.evaluate(() => new Promise(resolve => {
        const deadline = performance.now() + 6000;
        const check = () => window.firstFrame || performance.now() >= deadline ? resolve(window.firstFrame) : requestAnimationFrame(check);
        check();
      }));
      assert(log.frame, 'missing first paint');
      assert(!log.frame.missed, 'DM layout was not sampled before the first paint');
      await page.screenshot({ path: join(output, label + '-held.png') });
      if (mode === 'reader') {
        if (log.frame.reader) assert.equal(log.frame.readerOpacity, '0');
        await page.locator('#reader[open]').waitFor({ state: 'hidden', timeout: 1500 });
      }
      if (recovery) {
        await page.keyboard.up('Enter');
        await page.keyboard.up('Meta');
        releaseWrites();
        const pending = page.locator('[data-send-state=confirmed]');
        await pending.waitFor();
        const show = page.locator('.pending-send-check');
        assert.equal(await show.isVisible(), false);
        releaseReads();
        await show.waitFor();
        assert(log.failedPlacement);
        const line = page.locator('.dm-pending.dm-mine');
        // WebKit adds a layout newline after the button in the row's innerText.
        // Check the visible label and require the entire row to contain only it.
        assert.equal(await show.innerText(), 'Show sent message');
        assert.equal(await line.textContent(), 'Show sent message');
        await page.screenshot({ path: join(output, 'dm-recovery-action.png') });
        blockPlacement = false;
        await show.click();
        const original = page.locator('.dm-bubble[data-id="' + log.sentId + '"]');
        await original.waitFor();
        assert((await original.innerText()).includes(words));
        assert(await original.evaluate(node => document.activeElement === node));
        assert.equal(await line.count(), 0);
        assert.equal(await pending.count(), 0);
        assert.equal(log.commands.filter(([kind]) => kind === 'submission.prepare').length, 1);
        assert.equal(log.commands.filter(([kind]) => kind === 'message.send').length, 1);
        await page.screenshot({ path: join(output, 'dm-recovery-placed.png') });
        continue;
      }
      if (guarded) {
        assert(log.destinations.includes('send'));
        assert.equal(log.frame.value, words);
        assert.equal(log.frame.pending, false);
        assert(!log.commands.some(([kind]) => kind === 'submission.prepare'));
        releaseReads();
        if (mode !== 'unconfirmed') {
          const dialog = page.locator('#reply-target-confirm[open]');
          await dialog.waitFor();
          assert.equal(await field.inputValue(), words);
          assert.match(await dialog.innerText(), mode === 'archived' ? /archived topic/ : /different topic/);
          await dialog.locator('[value=cancel]').click();
          assert.equal(await field.inputValue(), words);
          assert(!log.commands.some(([kind]) => kind === 'submission.prepare'));
          continue;
        }
      } else {
        assert.equal(log.frame.value, '');
        assert.equal(log.frame.sheet, false);
        assert.equal(log.frame.pending, true);
        assert(!log.destinations.includes('send'));
        assert(log.frame.focused);
        if (mode === 'dm') {
          assert(log.frame.bottom <= log.frame.dock);
          assert(!log.frame.header && !log.frame.statusShown);
          if (gapMinutes === 60) assert.match(log.frame.time, /^Today /);
          else assert.equal(log.frame.time, null, 'no time break below an hour');
          const status = page.locator('[data-pending-send] + .dm-status.dm-mine');
          await status.filter({ hasText: 'Sending…' }).waitFor();
          await page.screenshot({ path: join(output, label + '-waiting.png') });
        }
        // Native auto-repeat may target the feed once the sheet closes.
        await page.keyboard.down('Enter');
        assert.equal(await sheet.count(), 0);
      }
      await page.keyboard.up('Enter');
      await page.keyboard.up('Meta');
      if (mode === 'dm') {
        // Let the receipt land while the canonical read is still held.
        releaseWrites();
        const local = page.locator('[data-send-state=confirmed] + .dm-pending');
        await local.waitFor({ state: 'attached' });
        assert.equal(await local.isVisible(), false);
        await page.screenshot({ path: join(output, label + '-receipt.png') });
      }
      releaseReads();
      releaseWrites();
      if (mode === 'refused') {
        await page.locator('[data-send-state=refused]').filter({ hasText: words }).waitFor();
        const restored = page.locator('#inline-writing-body');
        const deadline = Date.now() + 6000;
        while (await restored.inputValue() !== words && Date.now() < deadline) await page.waitForTimeout(25);
        assert.equal(await restored.inputValue(), words);
        assert(!log.commands.some(([kind]) => kind === 'message.send'));
      } else {
        await page.locator('#messages .message-card:not([data-pending-send])').filter({ hasText: words }).first().waitFor();
        const sends = log.commands.filter(([kind]) => kind === 'message.send');
        const prepares = log.commands.filter(([kind]) => kind === 'submission.prepare');
        assert.equal(prepares.length, 1);
        assert.equal(sends.length, 1);
        assert.equal(sends[0][1], prepares[0][3]);
        if (['card', 'reader', 'hosted', 'unconfirmed'].includes(mode)) assert.equal(prepares[0][2], false);
        if (mode === 'dm') {
          const bubble = page.locator('.dm-bubble:not([data-pending-send])').filter({ hasText: words });
          const { width, height } = await bubble.boundingBox();
          log.confirmed = { width, height, time: await bubble.evaluate(el =>
            el.previousElementSibling?.matches('.dm-time') ? el.previousElementSibling.innerText : null) };
          assert.equal(log.confirmed.time, log.frame.time, 'the receipt preserves the first-frame time break');
          assert(Math.abs(log.frame.height - height) < 1 && Math.abs(log.frame.width - width) < 1);
          assert.equal(await page.locator('.dm-pending').count(), 0);
          await page.screenshot({ path: join(output, label + '-confirmed.png') });
        }
        if (['inline', 'sheet', 'dm'].includes(mode)) {
          if (mode === 'sheet') await page.locator('#new-message').click();
          const again = 'A second ' + mode + ' message.';
          await field.fill(again);
          await page.keyboard.press('Meta+Enter');
          await page.locator('#messages .message-card:not([data-pending-send])').filter({ hasText: again }).first().waitFor();
          const ids = log.commands.filter(([kind]) => kind === 'message.send').map(c => c[1]);
          assert.equal(ids.length, 2);
          assert.equal(new Set(ids).size, 2);
        }
      }
    } catch (error) {
      log.failure = error.message;
      await page.screenshot({ path: join(output, label + '-failure.png') });
    } finally {
      releaseReads(); releaseWrites();
      await page.unrouteAll({ behavior:'wait' });
      await page.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
      console.log(JSON.stringify(log));
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
assert.deepEqual(results.filter(r => r.failure || r.errors.length).map(r => r.mode), []);
