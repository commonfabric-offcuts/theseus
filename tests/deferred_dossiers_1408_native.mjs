// Run against the actual opening, member and Dock reads. The question at
// position nine is outside the eight held dossiers, inside the first 40 rows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, size = '641', mode] = process.argv.slice(2);
const count = Number(size);
assert.ok(count > 8);
await mkdir(out, { recursive: true });
const build = pencilBuild(['open-dossiers.mjs', 'single-dossier.mjs']);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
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
  const [one, today] = await control({ method: 'navigation_topics', topics:
    [['one', 'Trail plans'], ['today', 'Today'], ['away', 'Equipment'], ['quiet', 'Plans for later']]
      .map(([id, title]) => ({ id, title, participants: [agent] })) });
  const roots = [today.result.message_id];
  for (let n = 1; n < count; ++n) {
    const sent = await control({ method: 'agent_message', operation_id: 'trail-' + n, topic_id: 'today',
      sender: 'person', whole_topic: true, body: 'Trip report from trail ' + n });
    assert.equal(sent.status, 'committed', JSON.stringify(sent.error));
    roots.push(sent.result.message_id);
  }
  const target = { one: one.result.message_id, today: roots.at(-9) };
  for (const [topic_id, root] of Object.entries(target)) {
    const text = 'Which trail should we open first?';
    const ask = await control({ method: 'agent_message', operation_id: 'opening-' + topic_id, topic_id,
      sender: agent, body: text, whole_topic: true, read: true,
      post_args: { reply_to: root, reply_without_quote: 'Decide the whole trail plan.',
        intent: 'ask', addressees: [actor], ask_wait: { root_id: root, cover_revision: 0, questions: [
          { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
        ] } } });
    assert.equal(ask.status, 'committed', JSON.stringify(ask.error));
  }
  const first = await api.view('topic_open_dossiers', { topic_id: 'today', one_dossier: true, limit: 40 });
  assert.equal(first.counts.open, count);
  assert.ok(first.items.some(item => item.root_id === target.today && item.wait_counts?.questions === 1));
  const opening = await api.view('topic_opening', { topic_id: 'today' });
  assert.ok(!opening.feed.dossiers.some(row => row.root_id === target.today), 'exercise a real first-page fallback');
  console.log('fixture ready', count, first.items.findIndex(row => row.root_id === target.today) + 1);
  for (const engine of ['chromium', 'webkit']) {
    browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    for (const [width, look] of [[1440, 'black'], [390, 'paper'], [1440, 'paper'], [390, 'black']]) {
      const phone = width === 390, measure = !phone && look === 'black';
      if ((mode === 'control' || count <= 40) && !measure) continue;
      const context = await browser.newContext({ viewport: { width, height: 900 },
        hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(({ look, target }) => {
        localStorage.setItem('theseus-look', look);
        const fetch = window.fetch;
        let run;
        window.fetch = async function(input, init) {
          if (run && String(input).endsWith('/api/view')) {
            const { name, args } = JSON.parse(init.body);
            const r = run;
            if (args.topic_id === r.topic && name === 'topic_open_dossiers') {
              r.pages++;
              if (!args.cursor) r.firstRead ??= performance.now() - r.start;
              else if (!r.secondRead) {
                r.secondRead = performance.now() - r.start;
                if (r.delay) await new Promise(resolve => setTimeout(resolve, r.delay));
                r.secondSent = performance.now() - r.start;
              }
            }
            if (name === 'topic_pulse' && args.topic_id === r.topic) r.pulse ??= performance.now() - r.start;
          }
          return fetch.apply(this, arguments);
        };
        document.addEventListener('click', event => {
          const topic = event.target.closest('#outline a[data-topic-id]')?.dataset.topicId;
          if (!topic) return;
          run = window.measurement = null;
          if (topic === 'away') return;
          const r = run = window.measurement = { start: performance.now(), topic, delay: window.delay, pages: 0 };
          const tick = () => {
            if (run !== r) return;
            const elapsed = performance.now() - r.start;
            const center = document.querySelector('#messages [data-center-dossier]');
            if (center?.dataset.dossier === target[topic] && center?.getClientRects().length) {
              r.center ??= elapsed;
              const field = document.getElementById('reply-' + target[topic] + '-writing-body');
              if (field?.getClientRects().length && !field.closest('[inert]') && !field.disabled && !field.readOnly)
                r.reply ??= elapsed;
            }
            if (new URL(location.href).searchParams.get('topic') === topic) {
              const rail = document.querySelector('#things [data-open-dossier="' + (target[topic] || '') + '"]');
              if (rail) r.rail ??= elapsed;
              if (document.querySelector('#messages .one-dossier-caught-up')?.getClientRects().length) r.caught ??= elapsed;
              if (document.querySelector('#messages .wheelhouse')?.getClientRects().length && r.pulse !== undefined)
                r.wheelhouse ??= elapsed;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }, true);
      }, { look, target });
      const press = node => phone ? node.tap() : node.click();
      const visit = async id => {
        if (phone) await press(page.locator('#rail-open'));
        const toggle = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure').first();
        if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
        await press(page.locator('#outline a[data-topic-id="' + id + '"]:visible').first());
        await page.waitForURL(url => url.searchParams.get('topic') === id);
      };
      try {
        await page.goto(origin + '/?topic=away');
        await verifyPencilBuild(page, build);
        const cases = count <= 40 ? ['today'] : measure ? ['one', 'today', 'quiet', 'one', 'today', 'quiet', 'one', 'today', 'quiet', 'held'] : ['held'];
        for (const name of cases) {
          const held = name === 'held', topic = held ? 'today' : name;
          await page.locator('#messages .one-dossier-caught-up:visible').waitFor();
          await page.evaluate(delay => { window.delay = delay; }, held ? 1800 : 0);
          await visit(topic);
          const reply = page.locator('#reply-' + target[topic] + '-writing-body');
          if (topic === 'quiet') {
            await page.waitForFunction(() => window.measurement?.wheelhouse !== undefined);
          } else {
            await page.waitForFunction(() => window.measurement?.reply !== undefined);
            assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 1);
            assert.equal(await page.locator('#messages .one-dossier-caught-up').count(), 0);
            if (held) {
              await reply.fill('Check the map');
              await page.evaluate(() => { window.measurement.typed = performance.now() - window.measurement.start; });
              await page.screenshot({ path: join(out, [engine, width, look].join('-') + '.png'), animations: 'disabled' });
            }
            if (!phone) await page.waitForFunction(() => window.measurement?.rail !== undefined);
            else await page.waitForFunction(n => window.measurement.pages >= n, Math.ceil(count / 40));
          }
          const row = { engine, width, look, name, ...await page.evaluate(() => window.measurement) };
          results.push(row);
          console.log(JSON.stringify(row));
          if (topic !== 'quiet') assert.equal(row.pulse, undefined);
          else if (mode !== 'control') assert.ok(row.caught <= row.pulse, 'paint the empty center before Wheelhouse');
          if (topic === 'today') {
            assert.ok(row.pages >= Math.ceil(count / 40));
            if (mode !== 'control') {
              if (!phone) assert.ok(row.center < row.rail, 'paint the center before the rail');
              if (count > 40) assert.ok(row.center <= row.secondRead, 'paint the center before requesting page two');
            }
            if (held) {
              if (mode !== 'control') assert.ok(row.typed < row.secondSent, 'Reply accepts typing while page two is held');
              assert.equal(await reply.inputValue(), 'Check the map');
              if (phone) await press(page.locator('.pinned-dock-button:visible'));
              const rail = phone ? '#open-dossiers-popup' : '#things';
              await page.waitForFunction(({ rail, count }) =>
                document.querySelectorAll(rail + ' button[data-open-dossier]').length === count, { rail, count });
            }
          }
          if (!held) await visit('away');
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        console.error(engine, width, look, await page.evaluate(() => [window.measurement,
          [...document.querySelectorAll('#inline-center-dossier-reply textarea')].map(f =>
            [f.id, f.getClientRects().length, f.readOnly, f.disabled])]), errors);
        await page.screenshot({ path: join(out, 'failed.png') });
        throw error;
      } finally { await context.close(); }
    }
    await browser.close();
    browser = null;
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}
