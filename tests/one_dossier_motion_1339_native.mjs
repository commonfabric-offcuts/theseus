import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
const headed = flags.includes('--headed');
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await type.launch({ headless: !headed, ...(engine === 'chromium' && { executablePath: process.env.AIM_CHROME }) });
  for (const scenario of ['ready', 'delayed', 'cold']) {
    const cold = scenario === 'cold';
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
    page.setDefaultTimeout(8500);
    const topic = 'swipe-' + scenario;
    const result = { scenario, errors: [] };
    results.push(result);
    const gate = Promise.withResolvers();
    page.on('pageerror', e => result.errors.push(e.message));
    try {
      const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes', participants: [agent] }] });
      assert.equal(created.status, 'committed');
      const marked = [], roots = [];
      const post = async (key, body, more) => {
        const receipt = await control({ method: 'agent_message', sender: actor, join: true, read: true, topic_id: topic,
          source: 'topic', operation_id: topic + '-' + key, body, ...more });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      for (let i = 0; i < 12; ++i) {
        const body = ['Creek crossing', 'East path', 'Lookout', 'Birch wood', 'North gate', 'Footbridge',
          'South shore', 'River bend', 'Elk meadow', 'Wetlands', 'Pine ridge', 'Sandbar'][i];
        const root = i ? await post('root' + i, body, { divergence_reason: 'A separate trail report.' }) : created.result.message_id;
        roots.push(root);
        marked.push(await post('reply' + i, body + ' is open. We will check the trail signs tomorrow.', {
          sender: agent, reply_to: root, reply_without_quote: 'Trail update.', addressees: [actor] }));
      }
      await control({ method: 'mark', operation_id: topic + '-mark', message_ids: marked, marked: true });
      // Ask Core for a one-dossier first page. Hold the real next page,
      // including a retry, until the outgoing animation has finished.
      if (cold) await page.route(url => url.pathname === '/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name === 'topic_opening') {
          const response = await route.fetch();
          const opening = await response.json();
          const feed = await route.fetch({ postData: { name: 'topic_dossiers', args: { ...request.args, limit: 1 } } });
          opening.feed = await feed.json();
          return route.fulfill({ response, json: opening });
        }
        if (request.name === 'topic_dossiers') {
          if (request.args.cursor) await gate.promise;
          request.args.limit = 1;
          return route.continue({ postData: JSON.stringify(request) });
        }
        if (request.name === 'topic_messages' && request.args.dossier_id === roots.at(-2)) {
          result.heldNext = true;
          await gate.promise;
        }
        await route.continue();
      });
      // Api binds its fetcher when it is constructed, before the first paint.
      await page.addInitScript(() => {
        const fetch = window.fetch;
        window.fetch = function (input, init) {
          if (window.countCoverRead && typeof init?.body === 'string' && init.body.includes('dossier_cover'))
            window.countCoverRead();
          return fetch.call(this, input, init);
        };
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const one = page.locator('#things button[data-view=one]');
      if (await one.getAttribute('aria-pressed') !== 'true') await one.click();
      const center = page.locator('#messages > [data-center-dossier]');
      await center.waitFor();
      const before = await center.getAttribute('data-dossier');
      const prepared = page.locator('#messages > [data-prepared-dossier]');
      if (!cold) await prepared.waitFor({ state: 'attached' });
      const next = cold ? roots.at(-2) : await prepared.getAttribute('data-dossier');
      const rows = page.locator('#things button[data-open-dossier]');
      assert.equal(await rows.count(), 12);
      const bar = center.locator('.stack-head').first();
      await bar.hover();
      await page.waitForTimeout(600);
      if (cold) {
        assert.equal(before, roots.at(-1));
        assert.equal(await prepared.count(), 0);
        assert.equal(result.heldNext, true, 'the cold destination is still loading');
      }
      const isClear = request => new URL(request.url()).pathname === '/api/command' &&
        request.postDataJSON()?.kind === 'stack.clear_new';
      if (scenario === 'delayed') await page.route(url => url.pathname === '/api/command', async route => {
        if (!isClear(route.request())) return route.continue();
        const response = await route.fetch();
        await gate.promise;
        await route.fulfill({ response });
      });
      await page.evaluate(debug => {
        let moving = false;
        const frames = [], work = {}, stacks = {};
        const record = kind => {
          if (!moving) return;
          work[kind] = (work[kind] || 0) + 1;
          if (debug) {
            const stack = new Error().stack;
            stacks[kind] ??= stack;
            if (!['messages', 'things', 'inline-composer'].includes(kind)) {
              const key = stack.split('\n').slice(2, 6).join('\n');
              stacks[key] ??= stack;
            }
          }
        };
        for (const [object, method] of [[Element.prototype, 'getBoundingClientRect'], [Element.prototype, 'getClientRects'],
          [HTMLElement.prototype, 'focus'], [KeyframeEffect.prototype, 'setKeyframes']]) {
          const original = object[method];
          object[method] = function (...args) { record(method); return original.apply(this, args); };
        }
        for (const [proto, name] of [[HTMLElement.prototype, 'offsetHeight'], [HTMLElement.prototype, 'offsetWidth'],
          [Element.prototype, 'scrollHeight'], [Element.prototype, 'clientHeight'],
          [Element.prototype, 'scrollWidth'], [Element.prototype, 'clientWidth'],
          [Element.prototype, 'scrollTop'], [Element.prototype, 'scrollLeft']]) {
          const property = Object.getOwnPropertyDescriptor(proto, name);
          if (property?.get) Object.defineProperty(proto, name, {
            ...property, get() { record(name); return property.get.call(this); },
          });
        }
        if (debug) {
          for (const method of ['append', 'replaceChildren', 'setAttribute', 'removeAttribute', 'toggleAttribute']) {
            const original = Element.prototype[method];
            Element.prototype[method] = function (...args) {
              if (moving && this.isConnected && this.closest('#things, #messages, #inline-composer'))
                record(method);
              return original.apply(this, args);
            };
          }
        }
        window.countCoverRead = () => record('cover read');
        let release;
        window.addEventListener('wheel', () => { release = performance.now(); }, { once: true, capture: true });
        const animate = Element.prototype.animate;
        window.measured = new Promise(resolve => {
          Element.prototype.animate = function (keys, options) {
            const motion = animate.call(this, keys, options);
            if (!this.matches('.shelf-ghost') || options?.duration !== 440) return motion;
            Element.prototype.animate = animate;
            const start = performance.now();
            const observer = new MutationObserver(records => {
              for (const { target } of records) {
                const scope = target.closest?.('#messages, #things, #inline-composer');
                if (scope) {
                  record(scope.id);
                  if (debug) stacks[scope.id + 'First'] ??= target.outerHTML.slice(0, 190);
                }
              }
            });
            const tick = stamp => {
              if (!moving) return;
              frames.push([stamp, performance.now()]);
              requestAnimationFrame(tick);
            };
            queueMicrotask(() => {
              moving = true;
              observer.observe(document.body, { childList: true, attributes: true, subtree: true });
              requestAnimationFrame(tick);
            });
            const end = cancelled => {
              moving = false;
              observer.disconnect();
              const end = performance.now();
              const calls = [start, ...frames.map(frame => frame[1]), end];
              const gaps = calls.slice(1).map((time, i) => time - calls[i]);
              const gapsByStamp = frames.slice(1).map((v, i) => v[0] - frames[i][0]);
              resolve({ liftToStart: start - release, start, end, frames, max: Math.max(...gaps), maxStamp: Math.max(...gapsByStamp),
                work, stacks, cancelled, keys, center: document.querySelector('#messages > [data-center-dossier]')?.dataset.dossier });
            };
            motion.finished.then(() => end(false), () => end(true));
            return motion;
          };
        });
      }, flags.includes('--debug'));
      const receipt = page.waitForResponse(response => isClear(response.request()));
      receipt.catch(() => {});
      await page.mouse.wheel(-95, 0);
      const data = await page.evaluate(() => Promise.race([window.measured, new Promise(resolve => setTimeout(() => resolve(null), 2500))]));
      gate.resolve();
      assert.ok(data, 'No 440 ms departure');
      Object.assign(result, data);
      console.log(scenario, data.frames.length, data.max, data.work, data.cancelled);
      if (cold) assert.notEqual(data.center, next, 'the outgoing copy landed before the cold read');
      else assert.equal(data.center, next, 'the preloaded dossier took over before the clear was released');
      const answer = await (await receipt).json();
      assert.equal(answer.status, 'committed');
      assert.equal(answer.result.message_id, before);
      await page.locator('#messages > [data-center-dossier][data-dossier="' + next + '"]').waitFor();
      await page.waitForTimeout(500);
      result.focus = await page.evaluate(() => document.activeElement?.closest('[data-center-dossier]')?.dataset.dossier);
      assert.equal(result.focus, next, 'focus settled on the new dossier');
      assert.equal(await page.locator('.shelf-ghost, .shelf-landing').count(), 0);
      await page.screenshot({ path: join(out, scenario + '.png') });

      // The next swipe must have its own prepared destination and receipt.
      await prepared.waitFor({ state: 'attached' });
      const third = await prepared.getAttribute('data-dossier');
      assert.ok(third && third !== next && third !== before);
      await bar.hover();
      const second = page.waitForResponse(response => isClear(response.request()));
      second.catch(() => {});
      await page.mouse.wheel(-95, 0);
      // Keep the screenshot run separate from the measured motion.
      if (flags.includes('--preview')) {
        await page.locator('.shelf-ghost').waitFor({ state: 'attached' });
        await page.waitForTimeout(125);
        await page.screenshot({ path: join(out, scenario + '-moving.png') });
      }
      const repeated = await (await second).json();
      assert.equal(repeated.status, 'committed');
      assert.equal(repeated.result.message_id, next);
      await page.locator('#messages > [data-center-dossier][data-dossier="' + third + '"]').waitFor();
      await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
      result.repeated = true;
    } catch (error) {
      result.failure = error.stack;
      console.error(scenario, error.message);
      await page.screenshot({ path: join(out, scenario + '-failed.png') });
    } finally { gate.resolve(); await page.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, headed, results }, null, 2));
}
for (const result of results) {
  assert.ifError(result.failure);
  assert.deepEqual(result.errors, []);
  assert.equal(result.cancelled, false);
  assert.ok(Number.isFinite(result.liftToStart) && result.liftToStart >= 0);
  assert.ok(result.frames.length >= 20 && result.max <= 20 && result.maxStamp <= 20,
    `${engine} ${result.scenario} exceeded 20 ms between frames (callbacks ${result.max}, timestamps ${result.maxStamp})`);
  assert.deepEqual(result.work, {});
  for (const key of result.keys.flatMap(Object.keys)) assert.ok(['transform', 'opacity', 'offset'].includes(key), key);
}
