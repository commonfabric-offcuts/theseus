import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { probeOpeningVisibility } from './fixtures/opening_visibility_2164.mjs';

// Pause only A's second timing frame. The outline, the page lifecycle and B's
// frames still use the browser, including when the first feed is retired.
async function holdSecondFrame({ moduleUrl, from, to }) {
  const { TopicOpeningTiming } = await import(moduleUrl);
  const proto = TopicOpeningTiming.prototype, show = proto.cardsShown;
  const probe = window.switchProbe = { origin: performance.timeOrigin, marks: {} };
  proto.cardsShown = function (id) {
    if (this.kind !== 'switch' || this.firstCard || (id !== from && id !== to)) return show.call(this, id);
    const mark = probe.marks[id] = { start: this.start };
    if (id === from) {
      const paint = this.paint;
      this.paint = first => paint(() => {
        mark.frameOne = performance.now();
        this.paint = second => {
          this.paint = paint;
          probe.release = () => paint(second);
        };
        first();
      });
    } else proto.cardsShown = show;
    mark.before = performance.now();
    show.call(this, id);
    mark.after = performance.now();
    void this.firstCard.then(at => { mark.frameTwo = at; });
  };
}

const { AIM_PLAYWRIGHT_CORE: playwright, AIM_CHROME_FOR_TESTING: chrome, AIM_WEBKIT: webkit } = process.env;
const engine = process.env.AIM_BROWSER ?? 'chromium', evidence = process.argv[2];
assert.ok(evidence && playwright && ['chromium', 'webkit'].includes(engine));
const api = await import(pathToFileURL(resolve(playwright, 'index.mjs')));
const browser = await api[engine].launch({ executablePath: engine === 'chromium' ? chrome : webkit });
const { AIM_TOPIC_OPENING_SEED: _seed, ...env } = process.env;
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--outline-return', '--trace-topic-reads'],
  { env: { ...env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'] });
const exit = once(fixture, 'exit');
const replies = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
const receive = async () => {
  const reply = JSON.parse((await replies.next()).value);
  assert.equal(reply.error, undefined, JSON.stringify(reply.error));
  return reply;
};
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 850 } });
try {
  const { origin, viewer, topics, message } = await receive();
  fixture.stdin.write(JSON.stringify({ operation: 'return_session', person: viewer }) + '\n');
  const { value: cookie } = await receive();
  await context.addCookies([{ url: origin, name: '__Host-theseus-session', value: cookie, secure: true, httpOnly: true,
    sameSite: 'Lax' }]);
  const page = await context.newPage(), posted = [], reads = [];
  page.setDefaultTimeout(20_000);
  page.on('request', request => {
    const url = new URL(request.url());
    if (!['/api/view', '/api/bootstrap', '/api/build'].includes(url.pathname)) return;
    const payload = request.method() === 'POST' ? request.postDataJSON() : null;
    reads.push({ path: url.pathname, view: payload?.name ?? url.pathname.split('/').at(-1),
      readClass: request.headers()['x-aim-read-class'], at: performance.now() });
  });
  page.on('response', async response => {
    const request = response.request();
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/command') return;
    const command = request.postDataJSON();
    if (command?.kind !== 'performance.record') return;
    const rows = command.args.records.filter(row => row.kind === 'topic_open');
    if (!rows.length) return;
    const receipt = await response.json();
    for (const row of rows) posted.push({ row, status: response.status(), receipt });
  });
  const busy = topics['Busy fixture topic'], other = topics['Fixture topic'];
  await page.addInitScript(({ otherId, viewer }) => {
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify(['passkeys-fixture', viewer]),
      JSON.stringify({ every: true, marks: {} }));
    globalThis.openingReady = [];
    document.addEventListener('click', event => {
      if (event.target.closest('a[data-topic-id]')?.dataset.topicId === otherId)
        globalThis.openingSwitchStarted = performance.now();
    }, true);
    // Timestamp the DOM write itself. The mutation callback can run several
    // milliseconds later while WebKit drains other work in the current task.
    const dataset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'dataset');
    const instrumented = new WeakMap();
    Object.defineProperty(HTMLElement.prototype, 'dataset', {
      ...dataset,
      get() {
        const value = dataset.get.call(this);
        if (this !== document.body) return value;
        if (!instrumented.has(value)) instrumented.set(value, new Proxy(value, {
          set(fields, key, next) {
            if (key === 'ready' && next === 'true') globalThis.openingReady.push(performance.now());
            return Reflect.set(fields, key, next);
          },
        }));
        return instrumented.get(value);
      },
    });
  }, { otherId: other.id, viewer });

  const waitRecord = async (kind, after = 0) => {
    for (let attempt = 0; attempt < 100; ++attempt) {
      const matching = posted.slice(after).filter(e => e.row.opening === kind);
      if (matching.length) {
        assert.equal(matching.length, 1);
        assert.equal(matching[0].status, 200);
        assert.equal(matching[0].receipt.status, 'committed', JSON.stringify(matching[0].receipt.error));
        return matching[0].row;
      }
      await pause(50);
    }
    throw Error(`No ${kind} opening sample was posted`);
  };
  await page.goto(origin + '/?topic=' + busy.id, { waitUntil: 'commit' });
  await page.locator('body[data-ready=true]').waitFor();
  await page.locator('#messages .message-card').first().waitFor({ state: 'attached' });
  const cold = await waitRecord('cold');
  const browserClock = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      origin: performance.timeOrigin, nav: nav.responseEnd, ready: openingReady[0],
      phases: {
        document_dns_ms: nav.domainLookupEnd - nav.domainLookupStart,
        document_connect_ms: nav.connectEnd - nav.connectStart,
        document_tls_ms: nav.secureConnectionStart > 0 ? nav.connectEnd - nav.secureConnectionStart : null,
        document_request_start_ms: nav.requestStart - nav.startTime,
        document_response_start_ms: nav.responseStart - nav.startTime,
        document_response_end_ms: nav.responseEnd - nav.startTime,
      },
    };
  });
  assert.equal(cold.topic_id, busy.id);
  assert.equal(cold.messages, busy.messages);
  assert.equal(cold.document_ms, browserClock.nav);
  for (const [key, value] of Object.entries(browserClock.phases)) assert.equal(cold[key], value, key);
  assert.ok(Number.isFinite(cold.script_ran_ms) && cold.script_ran_ms >= 0);
  assert.ok(Number.isFinite(cold.script_loaded_ms) && cold.script_loaded_ms >= 0);
  assert.ok(cold.reads.some(row => row.view === 'bootstrap' && row.end_ms >= row.start_ms));
  assert.ok(cold.reads.some(row => row.view === 'topic_opening' && row.end_ms >= row.start_ms));
  assert.ok(Math.abs(cold.ready_ms - browserClock.ready) <= browserClock.ready * 0.1);
  const starViews = new Set(['stars', 'memory_stars', 'outline_star_pages']);
  const coldStars = reads.filter(row => starViews.has(row.view));
  assert.ok(coldStars.some(row => row.view === 'outline_star_pages' && row.readClass === 'background'),
    `a real opening sends the deferred star batch through background admission: ${JSON.stringify(coldStars)}`);
  assert.equal(cold.star_reads, coldStars.length, 'the opening counts actual star requests');

  const disclosure = page.locator('#outline button.ol-disclosure[aria-controls="ol-topics-fixture"]');
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
  const link = page.locator(`#ol-topics-fixture a[data-topic-id="${other.id}"]`);
  const beforeSwitch = reads.length;
  await link.click();
  await page.waitForURL(url => url.searchParams.get('topic') === other.id);
  await page.locator('body[data-ready=true]').waitFor();
  const warm = await waitRecord('switch');
  assert.equal(warm.visible_at_start, true);
  assert.equal(warm.hidden_ms, 0);
  assert.equal(warm.topic_id, other.id);
  assert.equal(warm.messages, other.messages);
  assert.equal(warm.document_ms, null);
  for (const key of Object.keys(browserClock.phases)) assert.equal(Object.hasOwn(warm, key), false, key);
  assert.ok(warm.reads.some(row => row.view === 'topic_opening' && row.end_ms >= row.start_ms));
  assert.equal(warm.star_reads, reads.slice(beforeSwitch).filter(row => starViews.has(row.view)).length);
  const switchClock = await page.evaluate(() => ({ origin: performance.timeOrigin,
    clicked: openingSwitchStarted, ready: openingReady.at(-1) }));
  assert.equal(switchClock.origin, browserClock.origin);
  const applicationStart = warm.started_ms - switchClock.origin;
  // The route request can follow the browser click across a task boundary.
  assert.ok(applicationStart - switchClock.clicked >= -1 && applicationStart - switchClock.clicked < 30);
  const observedDuration = switchClock.ready - applicationStart;
  assert.ok(Math.abs(warm.ready_ms - observedDuration) <= observedDuration * 0.1,
    `recorded switch ready ${warm.ready_ms} ms, independently observed ${observedDuration} ms`);
  for (const row of [cold, warm]) {
    const phases = [0, row.document_ms, row.script_loaded_ms, row.script_ran_ms, row.burst_ms,
      row.first_card_ms, row.ready_ms].filter(value => value !== null).sort((a, b) => a - b);
    assert.ok(row.first_card_ms > 0 && row.burst_ms > 0);
    assert.ok(Number.isFinite(row.cards_shown_ms) && row.cards_shown_ms >= 0 && row.cards_shown_ms <= row.first_card_ms);
    assert.ok(Math.abs(phases.at(-1) - row.elapsed_ms) <= row.elapsed_ms * 0.1);
    assert.equal(row.dropped_reads, 0);
    assert.equal(row.browser, engine);
    assert.equal(row.device, 'desktop');
  }
  await pause(200);
  assert.equal(posted.length, 2);

  const moduleUrl = await page.evaluate(() =>
    new URL('action-timing.mjs', document.querySelector('script[type="module"][src]').src).href);
  // Both observations survive a topic switch. The separate fence case drops its own sample.
  const offset = posted.length;
  await page.evaluate(holdSecondFrame, { moduleUrl, from: busy.id, to: other.id });
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
  await page.locator(`#ol-topics-fixture a[data-topic-id="${busy.id}"]`).click();
  await page.waitForURL(url => url.searchParams.get('topic') === busy.id);
  await page.waitForFunction(() => window.switchProbe?.release && document.body.dataset.ready === 'true');
  await link.click();
  await page.waitForURL(url => url.searchParams.get('topic') === other.id);
  const current = await waitRecord('switch', offset);
  assert.equal(current.topic_id, other.id);
  assert.equal(posted.length, offset + 1);
  await page.evaluate(() => { window.switchProbe.release(); });
  const retired = await waitRecord('switch', offset + 1);
  const overlap = await page.evaluate(() => {
    const { origin, marks } = window.switchProbe;
    delete window.switchProbe;
    return { origin, marks };
  });
  assert.equal(posted.length, offset + 2);
  assert.notEqual(retired.id, current.id);
  assert.ok(overlap.marks[busy.id].frameOne <= overlap.marks[other.id].start);
  assert.ok(retired.ready_ms <= overlap.marks[other.id].start - overlap.marks[busy.id].start);
  assert.ok(overlap.marks[other.id].frameTwo < overlap.marks[busy.id].frameTwo);
  for (const [row, topic] of [[retired, busy], [current, other]]) {
    const mark = overlap.marks[topic.id];
    assert.equal(row.topic_id, topic.id);
    assert.equal(row.messages, topic.messages);
    assert.equal(row.started_ms, Math.round(overlap.origin + mark.start));
    assert.equal(row.first_card_ms, mark.frameTwo - mark.start);
    assert.ok(Number.isFinite(row.ready_ms));
    assert.equal(row.elapsed_ms, Math.max(row.ready_ms, row.first_card_ms));
    assert.ok(Number.isFinite(row.cards_shown_ms) && row.cards_shown_ms >= mark.before - mark.start &&
      row.cards_shown_ms <= mark.after - mark.start);
    assert.equal(row.visible_at_start, true);
    assert.equal(row.hidden_ms, 0);
  }

  // A message link draws the feed and then shows the addressed source in the
  // Reader. Both paths call cardsShown, but only one report should commit.
  const linkOffset = posted.length;
  await page.goto(origin + '/?topic=' + other.id + '&message=' + message, { waitUntil: 'commit' });
  await page.locator('#reader[open] #source-body').filter({ hasText: 'A private fixture message.' }).waitFor();
  const linked = await waitRecord('cold', linkOffset);
  assert.equal(linked.topic_id, other.id);
  const source = linked.reads.find(read => read.view === 'source' && read.trigger === 'linked_reader');
  assert.ok(source, 'the Reader loaded the linked message');
  assert.ok(Number.isFinite(linked.first_card_ms) && Number.isFinite(linked.cards_shown_ms));
  assert.ok(linked.cards_shown_ms >= 0 && linked.cards_shown_ms <= linked.first_card_ms);
  assert.ok(linked.cards_shown_ms <= source.start_ms, 'showing the Reader preserves the earlier feed timestamp');
  assert.equal(linked.elapsed_ms, Math.max(linked.ready_ms, linked.first_card_ms));
  assert.equal(posted.length, linkOffset + 1);

  // Exercise missing, zero and equal marks through a fresh load and its committed report.
  await page.addInitScript(() => {
    const entries = performance.getEntriesByType.bind(performance);
    performance.getEntriesByType = kind => kind === 'navigation' ? [{
      type: 'navigate', startTime: 0, domainLookupStart: null, domainLookupEnd: 0,
      connectStart: 0, connectEnd: 0, secureConnectionStart: 0,
      requestStart: 0, responseStart: 1, responseEnd: 1,
    }] : entries(kind);
  });
  await page.goto(origin + '/?topic=' + busy.id, { waitUntil: 'commit' });
  const controlled = await waitRecord('cold', linkOffset + 1);
  assert.equal(controlled.document_ms, 1);
  assert.equal(controlled.document_dns_ms, null);
  assert.equal(controlled.document_connect_ms, 0);
  assert.equal(controlled.document_tls_ms, null);
  assert.equal(controlled.document_request_start_ms, 0);
  assert.equal(controlled.document_response_start_ms, 1);
  assert.equal(controlled.document_response_end_ms, 1);
  assert.equal(posted.length, linkOffset + 2);
  const visibility = await page.evaluate(probeOpeningVisibility, moduleUrl);

  await writeFile(evidence, JSON.stringify({ engine, cold, warm, controlled, browserClock, switchClock, reads, visibility,
    overlap, retired, current, linked }, null, 2) + '\n');
} finally {
  await context.close();
  await browser.close();
  fixture.stdin.end();
  assert.equal((await exit)[0], 0);
}
