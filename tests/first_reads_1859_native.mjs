// Run this same harness from either checkout against its own disposable server.
// Give each run a fresh output prefix so fixture teardown can be verified.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode = 'after', engine = 'chromium', look = 'paper', summary = 'normal'] = process.argv.slice(2);
assert.ok(output && ['before', 'after'].includes(mode));
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', output + '-cleanup.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { mode, engine, look, summary, head: execFileSync('git', ['rev-parse','HEAD'], { encoding: 'utf8' }).trim(), trials: [], errors: [] };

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
  // Bare IDs, unlisted topic addresses and thumbnails all start their own
  // lookups during card construction or the first visible layout.
  for (let i = 1; i <= 10; ++i) {
    const words = 'Afternoon shift ' + i + '. See ' + root + ' and ' + origin + '/?topic=t-' + 'e'.repeat(32) + ' for details.';
    await post(b, words, i === 10 ? { attachments: [{ name: 'flowers.png', png: [48, 48] }] } : {});
  }
  const star = await control({ method: 'stack_act', operation_id: 'garden-star', sender: actor,
    kind: 'message.star', message_id: root, args: { starred: true } });
  assert.equal(star.status, 'committed');
  const link = await post(a, 'See ' + origin + '/?topic=' + b.id + '&message=' + message, { join: true });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of [390, 1280]) for (const step of ['ordinary', 'star', 'message', 'failure']) {
    const kind = step === 'failure' ? 'ordinary' : step;
    const phone = width === 390;
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone,
      reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
    page.setDefaultTimeout(9500);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(({ look, title, fail, summary }) => {
      localStorage.setItem('theseus-look', look);
      const original = window.fetch;
      window.fetch = function(input, init) {
        const path = new URL(input.url || input, location.href).pathname;
        if (window.sample && path.startsWith('/api/')) {
          const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
          if (path === '/api/command') {
            const record = body.args?.records?.find?.(row => row.kind === 'topic_open' && row.opening === 'switch');
            if (record) sample.record = record;
          } else {
            sample.requests.push({ name: body.name || path, at: performance.now() });
            // Keep the independently loaded summary out of the measurement.
            if (summary === 'hold' && body.name === 'topic_pulse') {
              return new Promise(resolve => {
                window.releaseSummary = () => resolve(original.apply(this, arguments));
              });
            }
            if (fail && ['actors', 'attention', 'topic_open_dossiers'].includes(body.name)) {
              sample.failed.push(body.name);
              return new Promise(resolve => setTimeout(() => resolve(Response.json({
                error: { code: 'REQUEST_UNCONFIRMED', message: 'Late fixture failure' },
              }, { status: 503 })), 150));
            }
          }
        }
        return original.apply(this, arguments);
      };
      function observe() {
        const time = performance.now();
        if (document.getElementById('topic-title')?.textContent.includes(title)) {
          const visible = el => { const rect = el.getBoundingClientRect(); return rect.height && rect.bottom > 0 && rect.top < innerHeight; };
          const first = [...document.querySelectorAll('#messages .message-card')].find(visible);
          // An unmounted writing box has no geometry. Track the first
          // laid-out field and retain its identity when the Reader opens.
          const field = document.querySelector('#reader[open] #writing-body') ?? document.getElementById('inline-writing-body');
          const box = field?.getBoundingClientRect();
          const composer = document.getElementById('inline-composer')?.getBoundingClientRect();
          const tile = first?.querySelector('.card-image'), image = tile?.querySelector('img');
          const pending = tile && !image?.naturalWidth;
          if (first) sample.frames.push({
            time, first: first.dataset.id, top: first.getBoundingClientRect().top,
            composer: composer?.height ? composer.top : null,
            fieldOffset: box?.height && composer?.height ? box.top - composer.top : null,
            rawAddress: first.querySelector('.message-preview')?.textContent.includes(location.origin + '/?topic='),
            tile: tile && { pending, height: tile.getBoundingClientRect().height,
              background: getComputedStyle(tile).backgroundColor, border: getComputedStyle(tile).borderColor },
            field: box?.height ? field.id : null, writing: box?.height ? box.top : null,
            summary: !!document.getElementById('feed-wheelhouse')?.offsetHeight,
            notice: [...document.querySelectorAll('#page-notices .read-notice,#page-notices [role="alert"]')].some(visible),
          });
        }
        if (!sample.finished) requestAnimationFrame(observe);
      }
      window.arm = () => addEventListener('click', () => {
        window.sample = { start: performance.now(), requests: [], frames: [], failed: [] };
        requestAnimationFrame(observe);
      }, { once: true, capture: true });
    }, { look, title: b.title, summary, fail: step === 'failure' });
    await page.goto(origin + '/?topic=' + a.id);
    await page.locator('body[data-ready="true"] #topic-title').filter({ hasText: a.title }).waitFor();
    const press = el => phone ? el.tap() : el.click();
    if (kind !== 'message') {
      if (phone) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
    }
    const target = kind === 'star' ? page.locator('#outline a[data-dossier-id="' + root + '"]')
      : kind === 'ordinary' ? page.locator('#outline a[data-topic-id="' + b.id + '"]:not([data-dossier-id])').first()
      : page.locator('#messages [data-id="' + link + '"] a.words-link').first();
    await target.waitFor();
    await page.evaluate(() => window.arm());
    await press(target);
    await page.locator('body[data-ready="true"] #topic-title').filter({ hasText: b.title }).waitFor();
    await page.waitForFunction(() => Boolean(window.sample?.record));
    if (kind === 'message') await page.locator('#reader[open] #source-body').filter({ hasText: 'Bring the spare key.' }).waitFor();
    if (kind === 'star') await page.locator('#messages .message-card[data-id="' + root + '"]').waitFor();
    await page.waitForTimeout(step === 'failure' ? 3200 : 250);
    const trial = await page.evaluate(() => {
      sample.finished = true;
      const { started_ms, first_card_ms, ready_ms } = sample.record;
      const paint = started_ms - performance.timeOrigin + first_card_ms;
      const ready = started_ms - performance.timeOrigin + ready_ms;
      const pre = sample.requests.filter(read => read.at < paint);
      const first = sample.frames[0];
      // The double-rAF paint mark may land after ready. Keep that mark
      // for the read count and use the independent ready time for layout.
      const readyFrame = sample.frames.find(f => f.time >= ready);
      const writingFrame = sample.frames.find(f => f.field);
      // Pop out is suppressed on unframed cards. A hidden Show all next
      // to it must not leave a margin beneath the conversation message.
      const rows = document.querySelectorAll('#messages .reply-stack[data-unframed=true] .message-reactions');
      sample.emptyMargins = [...rows].filter(row => row.children.length === 1 &&
        row.firstElementChild.matches('.message-card-tools') && getComputedStyle(row.firstElementChild).display === 'none')
        .map(row => parseFloat(getComputedStyle(row).marginTop));
      const held = !!window.releaseSummary;
      window.releaseSummary?.();
      return { ...sample, paint, ready, pre, first, readyFrame, writingFrame, held };
    });
    report.trials.push({ width, step, ...trial });
    console.log(width, step, trial.pre.map(r => r.name).join(','), trial.requests.length,
      trial.first?.top, trial.readyFrame?.top, trial.first?.writing, trial.writingFrame?.writing, trial.readyFrame?.writing,
      trial.failed, trial.frames.some(frame => frame.notice));
    await page.close();
  }
  assert.deepEqual(report.errors, []);
  assert.equal(report.trials.length, 8);
  if (mode === 'after') for (const trial of report.trials) {
    assert.ok(trial.record.first_card_ms > 0);
    assert.ok(trial.emptyMargins.every(value => value === 0), JSON.stringify(trial.emptyMargins));
    assert.deepEqual(trial.pre.map(r => r.name).sort(), ['/api/bootstrap', '/api/build', 'topic_opening']);
    // A deferred lookup still has to run. A linked Reader can move the
    // picture out of view before its visibility callback.
    if (trial.step === 'ordinary') for (const name of ['id_links', 'topic', '/api/media/read'])
      assert.ok(trial.requests.some(read => read.name === name && read.at >= trial.paint), name);
    assert.ok(trial.first && trial.readyFrame && trial.writingFrame);
    if (trial.step === 'ordinary') {
      const tiles = trial.frames.map(f => f.tile).filter(Boolean);
      assert.ok(tiles.length);
      assert.equal(trial.frames.some(f => f.rawAddress), false);
      for (const tile of tiles) {
        assert.equal(tile.height, tiles[0].height);
        if (tile.pending) {
          assert.equal(tile.background, 'rgba(0, 0, 0, 0)');
          assert.equal(tile.border, 'rgba(0, 0, 0, 0)');
        }
      }
    }
    if (summary === 'hold') {
      assert.ok(trial.held);
      assert.equal(trial.frames.some(f => f.summary), false);
    }
    for (const frame of trial.frames) {
      if (frame.time > trial.readyFrame.time) break;
      assert.equal(frame.first, trial.first.first);
      assert.equal(frame.top, trial.first.top);
      if (frame.time >= trial.writingFrame.time) {
        assert.equal(frame.field, trial.writingFrame.field);
        assert.equal(frame.writing, trial.writingFrame.writing);
      }
    }
    assert.equal(trial.readyFrame.field, trial.step === 'message' ? 'writing-body' : 'inline-writing-body');
    assert.equal(trial.writingFrame.field, trial.readyFrame.field);
    assert.equal(trial.writingFrame.writing, trial.readyFrame.writing);
    if (trial.step === 'failure') {
      for (const name of ['actors', 'attention']) assert.ok(trial.failed.includes(name), name);
      // The phone drawer is closed. Holding the summary also holds its
      // dossier lookup, whereas desktop has a separate visible list.
      if (trial.width === 1280 || summary !== 'hold') assert.ok(trial.failed.includes('topic_open_dossiers'));
      assert.equal(trial.frames.some(frame => frame.notice), false);
    }
  }
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) report.current = await page.evaluate(() => ({ data: window.sample, text: document.body.innerText.slice(0,500) })).catch(() => null);
  if (page && !page.isClosed()) await page.screenshot({path: output+'-failed.png'}).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.exit = await exit;
  report.errorsFromFixture = errors();
  await writeFile(output + '.json', JSON.stringify(report, null, 2));
  assert.equal(report.exit.code, 0, errors());
}
