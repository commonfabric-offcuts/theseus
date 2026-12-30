// Use the real shell, drawer, placement, contact handling and request queues.
// Only the star endpoint answers are scripted. Playwright advances long waits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', build = 'src'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const checks = [], faults = [];
let browser, page;
try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  const topics = ['Shipping', 'Maintenance', 'Writing', 'Notebook', 'Testing', 'Navigation', 'Photography', 'Planning', 'Reading']
    .map((title, i) => ({ id: 'rail-' + i, title }));
  await control({ method: 'navigation_topics', topics });
  const result = (items = [], next_cursor = null) => ({ instance_id, items, next_cursor });
  const star = (topic_id, n) => ({ topic_id, star: n, dossier: { name: n === 9 ? 'Morning notes' : 'Older notes', id: 'd' + n } });
  const batch = ids => result(ids.map(topic_id => topic_id !== 't1'
    ? { topic_id, stars: result(), memory_stars: result(), image_stars: result() }
    : { topic_id, stars: result([star(topic_id, 9)], 9),
      memory_stars: result([{ topic_id, item_id: 'n1', title: 'Reading list', star: 8 }]),
      image_stars: result([{ topic_id, star: 7, attachment_id: 'p1', attachment: { id: 'p1', name: 'Sunrise.png' },
        source_ref: { kind: 'message', id: 'm1' } }]) }));
  browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const [width, look, failures] of [[1440, 'paper', 1], [1440, 'black', 4], [390, 'paper', 4],
    [390, 'black', 3], [390, 'black', 4], [1440, 'paper', 4]]) {
    const phone = width === 390, calls = [];
    const run = { width, look, failures, calls, scoped: [] };
    checks.push(run);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 980 },
      colorScheme: look === 'paper' ? 'light' : 'dark', isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    await context.addInitScript(({ scope, look }) => {
      localStorage.setItem('theseus-look', look);
      sessionStorage.setItem('aim-next.outline-open.' + scope, JSON.stringify({ w1: true }));
      sessionStorage.setItem('aim-next.topic-fold.' + scope + ':w1', 'open');
    }, { scope: JSON.stringify([instance_id, actor]), look });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => faults.push(error.message));
    await page.clock.install();
    const shot = label => page.screenshot({ path: resolve(out, [width, look, failures, label].join('-') + '.png') });
    let failing = true, moreFails = true, holdMinute;
    await page.route('**/api/view*', async route => {
      const req = route.request(), { name, args } = req.postDataJSON();
      const lane = req.headers()['x-aim-read-class'];
      const more = name === 'stars' && args.cursor === 9;
      if (!more && name !== 'outline_star_pages') {
        // A later sidebar invalidation must see the same first page as
        // the batch endpoint, including the cursor used by More.
        if (['stars', 'memory_stars', 'image_stars'].includes(name) && args.topic_id === 't1' && args.cursor == null) {
          run.scoped.push({ name, args, lane, failing });
          if (!failing) return route.fulfill({ json: batch(['t1']).items[0][name] });
        }
        return route.continue();
      }
      const fails = more ? moreFails : failing;
      calls.push({ name, args, lane, failing: fails });
      if (holdMinute && !more && lane === 'background') {
        const release = holdMinute;
        holdMinute = null;
        await release.promise;
        return route.fulfill({ json: { instance_id, error: { code: 'SERVER_BUSY', retryable: true } } });
      }
      if (fails) return failures === 3
        ? route.fulfill({ status: 503, json: { error: { message: 'Restart in progress' } } })
        : route.fulfill({ json: { instance_id, error: { code: 'RESOURCE_NOT_CURRENT' } } });
      return route.fulfill({ json: name === 'stars' ? result([star(args.topic_id, 8)]) : batch(args.topic_ids) });
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#rail-open').tap();
    const boxes = '#outline .ol-dossiers';
    const settled = async () => {
      await page.waitForFunction(selector => document.querySelector(selector + '[data-loaded]') &&
        !document.querySelector(selector + '[aria-busy=true]'), boxes);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    };
    const local = page.locator(boxes + ' [data-retry]');
    const line = page.locator('#outline .ol-topics > .ol-star-retry');
    const trigger = async (delay, lane) => {
      const before = calls.length;
      const read = page.waitForRequest(req => req.url().includes('/api/view') && req.postDataJSON().name === 'outline_star_pages');
      if (delay) await page.clock.fastForward(delay + 50);
      else if (phone) await line.locator('button').tap();
      else await line.locator('button').click();
      await read;
      await settled();
      assert.equal(calls.length, before + 1, JSON.stringify(calls));
      assert.equal(calls.at(-1).lane, lane);
      if (!run.away) assert.deepEqual(new Set(calls.at(-1).args.topic_ids), new Set(run.topics));
    };
    await settled();
    await shot('start');
    run.localErrors = await local.count();
    run.topics = [...new Set(calls.flatMap(c => c.args.topic_ids))];
    if (build === 'control') {
      assert.ok(run.localErrors > 0);
      await context.close();
      continue;
    }
    assert.equal(run.localErrors, 0);
    assert.equal(await line.count(), 0);
    assert.ok(calls.length && calls.every(c => c.lane === 'background' && c.args.topic_ids.length <= 20));
    if (!phone) assert.ok(run.topics.length >= 10, JSON.stringify(run));
    if (failures === 3) {
      // Clip the real topics scrollport, then scroll its first row fully
      // away. Both the topic and its empty child boxes must leave the view.
      run.away = await page.locator('#outline .ol-topics:visible').first().evaluate(el => {
        el.style.cssText += ';max-height:160px;overflow-y:auto';
        el.scrollTop = el.scrollHeight;
        return el.querySelector('a[data-topic-id]').dataset.topicId;
      });
      await settled();
    }
    for (const [i, delay] of [2000, 8000, 30000].entries()) {
      failing = i + 1 < failures;
      await trigger(delay, 'background');
      assert.equal(await local.count(), 0);
      if (i < 2 || !failing) assert.equal(await line.count(), 0);
      if (!failing) break;
    }
    if (run.away) {
      assert.ok(!calls.at(-1).args.topic_ids.includes(run.away));
      const again = page.waitForRequest(req => req.url().includes('/api/view') &&
        req.postDataJSON().args?.topic_ids?.includes(run.away));
      await page.locator('#outline .ol-topics:visible').first().evaluate(el => {
        el.style.removeProperty('max-height');
        el.style.removeProperty('overflow-y');
        el.scrollTop = 0;
      });
      await again;
      await settled();
    }
    if (failing) {
      assert.equal(await line.count(), 1);
      assert.equal(await line.textContent(), "Starred items didn't load · Retry");
      run.line = await line.evaluate(el => ({ width: el.clientWidth, content: el.scrollWidth, button: el.querySelector('button').offsetHeight }));
      assert.ok(run.line.width >= run.line.content && run.line.button >= (phone ? 44 : 28));
      await line.scrollIntoViewIfNeeded();
      await shot('retry');
      if (phone === (look === 'paper')) {
        // Let the minute retry reach the server, then press twice while
        // its response is held. The foreground lane is already healthy.
        const release = holdMinute = Promise.withResolvers();
        const before = calls.length;
        const waitForBatch = lane => page.waitForRequest(req => req.url().includes('/api/view') &&
          req.postDataJSON().name === 'outline_star_pages' && req.headers()['x-aim-read-class'] === lane);
        const minute = waitForBatch('background');
        await page.clock.fastForward(60050);
        await minute;
        failing = false;
        for (let i = 0; i < 2; i++) {
          if (phone) await line.locator('button').tap(); else await line.locator('button').click();
        }
        assert.equal(holdMinute, null);
        assert.equal(calls.length, before + 1);
        const manual = waitForBatch('foreground');
        release.resolve();
        await manual;
        await settled();
        const followUp = calls.slice(before + 1).filter(c => c.lane === 'foreground');
        assert.equal(followUp.length, 1);
        assert.deepEqual(new Set(followUp[0].args.topic_ids), new Set(calls[before].args.topic_ids));
        run.overlap = { presses: 2, foreground: followUp.length, topics: followUp[0].args.topic_ids.length };
      } else {
        await trigger(0, 'foreground');
        assert.equal(await line.count(), 1);
        failing = false;
        await trigger(60000, 'background');
      }
    }
    const picture = page.locator('#outline .ol-image');
    await picture.waitFor();
    await picture.scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#outline [data-dossier-id=d9]').count(), 1);
    assert.equal(await page.locator('#outline .ol-page[data-page-id=n1]').count(), 1);
    assert.equal(await line.count(), 0);
    await shot('recovered');
    const more = page.locator(boxes + '[data-parent-topic-id="t1"] > button').filter({ hasText: /^More starred dossiers$/ });
    if (phone) await more.tap(); else await more.click();
    const inline = page.locator(boxes + ' .ol-star-retry');
    await inline.waitFor();
    assert.equal(await inline.textContent(), "Couldn't load more · Retry");
    await inline.scrollIntoViewIfNeeded();
    await shot('more');
    moreFails = false;
    if (phone) await inline.locator('button').tap(); else await inline.locator('button').click();
    await page.locator('#outline [data-dossier-id=d8]').waitFor();
    assert.deepEqual(calls.filter(c => c.name === 'stars').map(c => [c.args.cursor, c.lane]),
      [[9, 'foreground'], [9, 'foreground']]);
    await context.close();
  }
  assert.deepEqual(faults, []);
} catch (error) {
  faults.push(error.stack);
  await page?.screenshot({ path: resolve(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(resolve(out, 'report.json'), JSON.stringify({ engine, build, checks, faults, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
