// Use the same large topic before and after a question arrives. Holding
// page two makes the ordering check independent of the machine's speed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['single-dossier.mjs', 'wheelhouse.mjs', 'wheelhouse-map.mjs', 'wheelhouse.css']);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  const today = 'today';
  const [one] = await control({ method: 'navigation_topics', topics: [
    { id: 'one', title: 'Trail plans', participants: [agent] }, { id: today, title: 'Today', participants: [agent] },
    { id: 'away', title: 'Equipment', participants: [agent] }] });
  await control({ method: 'archive_history', topic_id: today });
  const headline = 'The north trail is clear.';
  const pulse = await control({ method: 'agent_pulse', operation_id: crypto.randomUUID(), topic_id: today,
    sender: agent, revision: 0, args: { headline } });
  assert.equal(pulse.status, 'committed', JSON.stringify(pulse.error));
  const first = await api.view('topic_open_dossiers', { topic_id: today, one_dossier: true, limit: 40 });
  assert.equal(first.counts.open, 655);
  // Compare both the first-page fallback and a question in the opening eight.
  for (const question of [false, 'page', 'resident']) {
    const resident = question === 'resident';
    const topic = resident ? 'one' : today;
    const root = resident ? one.result.message_id : first.items[8].root_id;
    if (question) {
      const text = question === 'resident' ? 'Which trail is open?' : 'Which route should we take?';
      const ask = await control({ method: 'agent_message', operation_id: crypto.randomUUID(), topic_id: topic,
        sender: agent, body: text, whole_topic: true, read: true, post_args: { reply_to: root,
          reply_without_quote: 'Choose the route for the whole trail.', intent: 'ask', addressees: [actor],
          ask_wait: { root_id: root, cover_revision: 0, questions: [
            { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null }] } } });
      assert.equal(ask.status, 'committed', JSON.stringify(ask.error));
    }
    for (const engine of ['chromium', 'webkit']) {
      browser = await drivers[engine].launch({ executablePath:
        engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
      for (const scenario of ['normal', 'normal', 'normal', ...(resident ? [] : ['held']),
        ...(!question && mode !== 'control' ? ['phone', 'retry', 'leave'] : [])]) {
        const held = scenario !== 'normal';
        const phone = scenario === 'phone';
        const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
          hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
        const press = target => phone ? target.tap() : target.click();
        const positions = () => page.evaluate(() => Object.fromEntries(
          ['.wh-headline', '.wh-chart', '.wh-map', '.wh-people', '#new-message-sheet'].map(selector => {
            const box = document.querySelector(selector).getBoundingClientRect();
            return [selector, [box.top, box.height]];
          })));
        let before;
        const preview = engine + (phone ? '-phone' : '');
        page.setDefaultTimeout(15000);
        const faults = [];
        page.on('pageerror', error => faults.push(error.message));
        await page.addInitScript(({ topic, root, held, scenario }) => {
          const original = window.fetch;
          const gate = new Promise(resolve => { window.releaseList = resolve; });
          window.fetch = async function(input, init) {
            const r = window.sample;
            if (!r || !String(input).endsWith('/api/view')) return original.apply(this, arguments);
            const { name, args } = JSON.parse(init.body);
            if (args.topic_id !== topic) return original.apply(this, arguments);
            const now = () => Math.round(performance.now() - r.start);
            if (name === 'topic_open_dossiers') {
              r.pages++;
              if (!args.cursor) r.firstRead ??= now();
              else if (r.secondRead === undefined) {
                r.secondRead = now();
                if (held) await gate;
                r.secondSent = now();
              }
            }
            if (name === 'topic_pulse') {
              r.pulses.push(now());
              if (scenario === 'retry' && r.pulses.length === 1)
                return new Response(JSON.stringify({ topic_id: 'another-topic' }), { status: 200 });
            }
            const response = await original.apply(this, arguments);
            if (name === 'topic_open_dossiers') r.lastResponse = now();
            return response;
          };
          document.addEventListener('click', event => {
            if (event.target.closest('#outline a[data-topic-id]')?.dataset.topicId !== topic) return;
            const r = window.sample = { start: performance.now(), pages: 0, pulses: [] };
            const tick = () => {
              const elapsed = Math.round(performance.now() - r.start);
              const center = document.querySelector('#messages [data-center-dossier]');
              if (center?.dataset.dossier === root && center.getClientRects().length) {
                r.center ??= elapsed;
                const field = document.getElementById('reply-' + root + '-writing-body');
                if (field?.getClientRects().length && !field.closest('[inert]') && !field.disabled && !field.readOnly)
                  r.reply ??= elapsed;
              }
              if (document.querySelector('#messages .wh-headline')?.getClientRects().length) r.headline ??= elapsed;
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }, true);
        }, { topic, root, held, scenario });
        try {
          await page.goto(origin + '/?topic=away');
          await verifyPencilBuild(page, build);
          await page.locator('#messages .wheelhouse:visible').waitFor();
          if (phone) await press(page.locator('#rail-open'));
          const toggle = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure').first();
          if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
          await press(page.locator('#outline a[data-topic-id="' + topic + '"]:visible').first());
          await page.waitForURL(url => url.searchParams.get('topic') === topic);
          const heading = page.locator('#messages .wh-headline');
          const reply = page.locator('#reply-' + root + '-writing-body');
          if (held && mode === 'control') await page.evaluate(() => window.releaseList());
          if (question) {
            await reply.waitFor();
            if (held) await reply.fill('Take the north trail');
            assert.equal(await page.locator('#messages .one-dossier-caught-up').count(), 0);
          } else if (scenario === 'leave') {
            await heading.waitFor();
            await page.locator('#outline a[data-topic-id="away"]:visible').first().click();
            await page.waitForURL(url => url.searchParams.get('topic') === 'away');
            await page.evaluate(() => window.releaseList());
            await page.locator('#messages .wh-empty:visible').waitFor();
            assert.equal(await heading.count(), 0);
            assert.deepEqual(faults, []);
            continue;
          } else if (scenario === 'retry') {
            await page.locator('#messages .one-dossier-caught-up:visible').waitFor();
          } else {
            await heading.waitFor();
            assert.equal(await heading.textContent(), headline);
            if (held && mode !== 'control') {
              const caught = page.locator('.one-dossier-caught-up h2');
              assert.equal(await caught.textContent(), 'You’re all caught up');
              assert.equal(await page.locator('.one-dossier-caught-up p').count(), 0);
              await caught.evaluate(node => node.focus({ preventScroll: true }));
              assert.equal(await caught.evaluate(node => document.activeElement === node), true);
              assert.equal(await page.locator('.wh-dossiers .wh-label').textContent(), 'Dossiers · 655');
              assert.match(await page.locator('.wh-open-count').textContent(), /655 open dossiers/);
              assert.equal(await page.locator('.wh-map[aria-hidden=true] .wh-tile').count(), 10);
              assert.equal(await page.locator('.wh-map :is(a,button)').count(), 0);
              before = await positions();
              await page.screenshot({ path: join(out, preview + '-held.png') });
            }
          }
          if (held && mode !== 'control') await page.evaluate(() => window.releaseList());
          if (!phone) await page.locator('#things [data-open-dossier="' + root + '"]').waitFor({ state: 'attached' });
          if (!question) await page.locator('.wh-map button.wh-more').waitFor();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          if (before) {
            assert.equal(await page.locator('.one-dossier-caught-up h2:focus').count(), 1);
            await page.screenshot({ path: join(out, preview + '-complete.png') });
            // This archive reaches the activity cap. Even the trailing + belongs on the figure's line.
            const stats = await page.locator('.wh-counts .wh-box').evaluateAll(boxes => boxes.map(box => {
              const figure = box.querySelector('b');
              return { text: figure.textContent, fits: box.scrollWidth <= box.clientWidth,
                lines: Math.round(figure.getBoundingClientRect().height / parseFloat(getComputedStyle(figure).lineHeight)) };
            }));
            assert.equal(stats.length, 3);
            assert.match(stats[0].text, /^3\D?000\+$/);
            assert.ok(stats.every(stat => stat.lines === 1 && stat.fits), JSON.stringify(stats));
            assert.equal(await page.locator('.wh-map a.wh-tile').count(), 9);
            assert.deepEqual(await positions(), before);
            // A manual move can put the tallest dossier in the last slot.
            await page.locator('.wh-map').evaluate(grid => {
              const large = grid.querySelector('[data-size=large]');
              const last = grid.querySelectorAll('a')[8];
              large.dataset.size = last.dataset.size;
              last.dataset.size = 'large';
            });
            assert.deepEqual(await positions(), before);
          }
          const row = { engine, question, held, scenario, before, ...await page.evaluate(() => window.sample) };
          results.push(row);
          console.log(JSON.stringify(row));
          if (!resident) assert.ok(row.pages >= 17);
          if (question) {
            assert.ok(row.reply >= row.center);
            assert.deepEqual(row.pulses, []);
            if (held) assert.equal(await reply.inputValue(), 'Take the north trail');
          } else if (mode !== 'control') {
            assert.equal(row.pulses.length, scenario === 'retry' ? 2 : 1);
            assert.ok(row.pulses[0] <= row.secondRead);
            if (before) assert.ok(row.headline < row.secondSent);
            assert.equal(await heading.textContent(), headline);
          }
          assert.deepEqual(faults, []);
        } catch (error) {
          console.error(engine, question, held, await page.evaluate(() => window.sample), faults);
          await page.screenshot({ path: join(out, 'failure.png') });
          throw error;
        } finally { await page.close(); }
      }
      await browser.close();
      browser = null;
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
