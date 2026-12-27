// Run this same harness from either checkout against its own disposable server.
// Give each run a fresh output prefix so fixture teardown can be verified.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode = 'combined', engine = 'chromium', delay = '0'] = process.argv.slice(2);
assert.ok(output && ['combined', 'separate'].includes(mode));
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', output + '-cleanup.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { mode, engine, delay: Number(delay), trials: [], errors: [] };
const fallback = ['topic_dossiers', 'memory_items', 'workspace'];
let browser, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const a = { id: 't-' + 'a'.repeat(32), title: 'Planning' };
  const b = { id: 't-' + 'b'.repeat(32), title: 'Garden shifts' };
  const topics = await control({ method: 'navigation_topics', topics: [a, b] });
  assert.ok(topics.every(result => result.status === 'committed'));
  let serial = 0;
  const post = async (topic, body, options = {}) => {
    const result = await control({ method: 'agent_message', operation_id: 'garden-' + ++serial, topic_id: topic.id,
      sender: agent, read: true, body, ...options, ...(options.reply_to
        ? { reply_without_quote: 'New details for the volunteers.' }
        : { source: 'topic', divergence_reason: 'Plan a separate shift.' }) });
    assert.equal(result.status, 'committed', JSON.stringify(result.error));
    return result.result.message_id;
  };
  const root = await post(b, 'Morning shift at the south gate.', { join: true });
  const message = await post(b, 'Bring the spare key.', { reply_to: root });
  // The addressed dossier is older than the eight most recent previews.
  for (let i = 1; i <= 10; ++i) await post(b, 'Afternoon shift ' + i + '. Water the raised beds and collect tools.');
  const star = await control({ method: 'stack_act', operation_id: 'garden-star', sender: actor,
    kind: 'message.star', message_id: root, args: { starred: true } });
  assert.equal(star.status, 'committed');
  const link = await post(a, 'See ' + origin + '/?topic=' + b.id + '&message=' + message, { join: true });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const phone = width === 390;
    // A fresh page per trial keeps an unrelated reload from canceling reads
    // still in progress after the prior landing.
    for (const pass of [1, 2]) for (const kind of ['message', 'star']) {
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, reducedMotion: 'reduce' });
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => report.errors.push(error.message));
      let trial;
      page.on('request', request => {
        if (!trial || new URL(request.url()).pathname !== '/api/view') return;
        const { name, args } = request.postDataJSON();
        const lane = request.headers()['x-aim-read-class'];
        trial.reads.push({ name, lane, ...(name === 'topic_opening' ? { args } : {}) });
      });
      // Optional equal latency on both paths, without changing a response or
      // delaying any background, command, build or bootstrap request.
      if (report.delay) await page.route('**/api/view', async route => {
        const request = route.request();
        if (trial && request.headers()['x-aim-read-class'] !== 'background' &&
            ['source', 'topic', 'topic_opening', ...fallback].includes(request.postDataJSON().name))
          await new Promise(resolve => setTimeout(resolve, report.delay));
        await route.continue();
      });
      await page.goto(origin + '/?topic=' + a.id);
      await page.locator('body[data-ready="true"] #topic-title').filter({ hasText: a.title }).waitFor();
      if (kind === 'star') {
        if (phone) await page.locator('#rail-open').tap();
        const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
        await disclosure.waitFor();
        if (await disclosure.getAttribute('aria-expanded') !== 'true') {
          if (phone) await disclosure.tap(); else await disclosure.click();
        }
      }
      const target = kind === 'star' ? page.locator('#outline a[data-dossier-id="' + root + '"]')
        : page.locator('#messages [data-id="' + link + '"] a.words-link').first();
      await target.waitFor();
      await page.evaluate(({ root, message, title, kind }) => {
        addEventListener('click', () => {
          const start = performance.now();
          const timing = window.linkTrial = {};
          const visible = node => {
            const box = node?.getBoundingClientRect();
            return box?.height > 0 && box.bottom > 0 && box.top < innerHeight;
          };
          function tick() {
            const elapsed = Math.round(performance.now() - start);
            const reader = document.querySelector('#reader[open]');
            const active = document.activeElement;
            const card = active.closest('[data-id]');
            const onTopic = document.getElementById('topic-title')?.textContent.includes(title);
            const onCard = card?.dataset.id === (kind === 'star' ? root : message) && visible(card);
            const inReader = kind === 'message' && reader?.contains(active) &&
              reader.querySelector('#source-body')?.textContent.includes('Bring the spare key.');
            if (onTopic && (inReader || [...document.querySelectorAll('#messages .message-card')].some(visible)))
              timing.firstCard ??= elapsed;
            if (onTopic && (onCard || inReader) && timing.firstCard !== undefined) {
              timing.focus = inReader ? 'reader' : 'card';
              timing.landed = elapsed;
              timing.top = Math.round((inReader ? reader : card).getBoundingClientRect().top);
            } else requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        }, { capture: true, once: true });
      }, { root, message, title: b.title, kind });
      trial = { kind, width, pass, reads: [] };
      report.trials.push(trial);
      if (phone) await target.tap(); else await target.click();
      await page.waitForFunction(() => window.linkTrial?.focus);
      Object.assign(trial, await page.evaluate(() => window.linkTrial));
      const foreground = trial.reads.filter(read => read.lane !== 'background');
      const openings = foreground.filter(read => read.name === 'topic_opening');
      const burst = foreground.filter(read => fallback.includes(read.name)).map(read => read.name);
      console.log(width, pass, kind, trial.firstCard, trial.landed, trial.focus, burst);
      if (mode === 'combined') {
        assert.equal(openings.length, 1);
        assert.equal(openings[0].args.topic_id, b.id);
        assert.equal(openings[0].args.message_id, kind === 'star' ? root : message);
        assert.deepEqual(burst, []);
      } else {
        assert.equal(openings.length, 0);
        assert.ok(fallback.every(name => burst.includes(name)));
      }
      await page.screenshot({ path: output + '-' + [width, kind, pass].join('-') + '.png' });
      await page.close();
    }
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  if (page && !page.isClosed()) {
    report.failure = await page.evaluate(() => ({ timing: window.linkTrial,
      title: document.getElementById('topic-title')?.textContent, focus: document.activeElement.outerHTML.slice(0, 220),
      reader: document.querySelector('#reader[open] #source-body')?.textContent.slice(0, 100) }));
    await page.screenshot({ path: output + '-failed.png' });
  }
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.exit = await exit;
  await writeFile(output + '.json', JSON.stringify(report, null, 2));
  assert.equal(report.exit.code, 0, errors());
}
