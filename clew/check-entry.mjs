// Cold assets on one disposable board. This is a validity check, never a speed score.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openingFailuresKey } from './src/opening-retry.mjs';
import { watchPage } from './check-page-errors.mjs';
import { checkFolds } from './check-folds.mjs';
import { checkHistory } from './check-history.mjs';
import { checkThreads } from './check-threads.mjs';
import { checkWords } from './check-words.mjs';
import { checkMessages } from './check-messages.mjs';
import { checkRefusal } from './check-refusal.mjs';
import { checkControls, checkStyle } from './check-style.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

const [fixture, scratch, ...options] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const checkout = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(join(scratch, 'entry-'));
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory, ...options],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

// Confirm what the authenticated server accepted. No timings are
// synthesized in the application or in the externally injected probe.
function openingReport(page, origin, kind, topic) {
  return page.waitForResponse(response => {
    if (response.url() !== origin + '/api/command') return false;
    const body = response.request().postDataJSON();
    return body.kind === 'performance.record' && body.args.records.some(row =>
      row.kind === 'topic_open' && row.opening === kind && row.topic_id === topic);
  }, { timeout: 10000 });
}

// Reading a thread without an eligible public target must still finish the
// opening. Never offer a writer for the neighbouring public thread.
async function checkReadOnly(browser, origin, stamp) {
  const page = await browser.newPage();
  const records = [];
  page.on('request', request => {
    if (request.url() === origin + '/api/command' && request.postDataJSON().kind === 'performance.record') {
      records.push(...request.postDataJSON().args.records.filter(row => row.kind === 'topic_open'));
    }
  });
  try {
    await page.route(origin + '/api/view', async route => {
      if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
      const response = await route.fetch(), json = await response.json();
      json.feed = expandPositions(json.feed);
      const pair = json.feed.items.slice(-2);
      assert.equal(pair.length, 2);
      for (const item of pair) {
        item.reply_to = null;
        item.stack_position = { ...item.stack_position, root_id: item.id };
      }
      Object.assign(pair[1], { removal: { kind: 'retracted' }, body: '' });
      json.feed.items = pair;
      await route.fulfill({ response, json });
    });
    const cold = openingReport(page, origin, 'cold', 'orchard');
    await page.goto(origin + '/clew/?topic=orchard');
    await verifiedOpening(await cold, stamp, 'cold');
    assert.equal(await page.locator('#reply').getAttribute('data-journal'), 'read-only');
    assert.equal(await page.locator('#inline-writing-body').count(), 0);
    assert.equal(await page.locator('#threads a').count(), 1);
    assert.equal(records.length, 1);
    const next = openingReport(page, origin, 'switch', 'orchard');
    await page.locator('#threads a').click();
    await verifiedOpening(await next, stamp, 'switch');
    assert.equal(await page.locator('#reply').getAttribute('data-journal'), 'ready');
    assert.equal(records.length, 2);
  } finally {
    await page.close();
  }
}

async function verifiedOpening(response, stamp, kind) {
  const receipt = await response.json();
  const request = response.request().postDataJSON();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  assert.equal(receipt.recorded, true);
  assert.equal(receipt.operation_id, request.operation_id);
  const row = request.args.records.find(row => row.kind === 'topic_open');
  assert.equal(row.page, 'clew');
  assert.equal(row.build, stamp);
  assert.equal(row.opening, kind);
  assert(row.reads.some(read => read.view === 'topic_opening' && read.transport.tries >= 1));
  assert.equal(row.reads.some(read => read.view === 'bootstrap'), kind === 'cold');
  assert.equal(typeof row.cards_shown_ms, 'number');
  assert(row.burst_ms <= row.cards_shown_ms && row.cards_shown_ms <= row.first_card_ms);
  assert(Object.hasOwn(row, 'visible_at_start') && Object.hasOwn(row, 'hidden_ms'));
  if (kind === 'switch') {
    assert.equal(row.visible_at_start, true);
    assert.equal(row.hidden_ms, 0);
  }
  return { kind, stamp, committed: true, visibility: row.visible_at_start, hidden: row.hidden_ms, cards: true };
}

async function visit(browser, origin, build, clew) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    const requests = [];
    const visits = watchPage(page);
    page.on('request', request => {
      const url = new URL(request.url());
      if (/\.(?:m?js|css)$/.test(url.pathname)) requests.push(request);
    });
    const opening = clew && openingReport(page, origin, 'cold', 'trail');
    const response = await visits.goto(origin + (clew ? '/clew/' : '/') + '?topic=trail');
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['cache-control'], 'no-store');
    const { imports, meta } = await page.evaluate(() => ({
      imports: JSON.parse(document.querySelector('script[type="importmap"]').textContent).imports,
      meta: document.querySelector('meta[name="aim-next-build"]')?.content,
    }));
    const stamp = imports['/'].match(/^\/b\/([0-9a-f]{20})\/$/)?.[1];
    assert(stamp);
    if (clew) assert.notEqual(stamp, build);
    else assert.equal(stamp, build);
    if (meta !== undefined) assert.equal(meta, stamp);
    const content = !clew && meta !== undefined;
    const app = content ? imports['/app.mjs'] : imports['/'] + 'app.mjs';
    const startup = content ? imports['/startup-app.mjs'] : imports['/'] + 'startup-app.mjs';
    if (content) {
      assert.match(app, /^\/c\/app\.[a-f0-9]{12}\.mjs$/);
      assert.match(startup, /^\/c\/startup-app\.[a-f0-9]{12}\.mjs$/);
    }
    if (clew) await page.locator('#clew[data-ready="true"]').waitFor({ state: 'attached' });
    else await page.waitForFunction(url => performance.getEntriesByName(url, 'resource').length, origin + startup);
    await page.waitForLoadState('networkidle');
    assert.deepEqual(visits.failures(), []);
    const totals = { script: { requests: 0, bytes: 0, encoded: 0 }, css: { requests: 0, bytes: 0, encoded: 0 } };
    const assets = [];
    for (const request of requests) {
      const { pathname, origin: source } = new URL(request.url());
      assert.equal(source, origin);
      const asset = await request.response();
      assert.equal(asset?.status(), 200, pathname);
      const result = totals[pathname.endsWith('.css') ? 'css' : 'script'];
      const body = await asset.body();
      const bytes = body.length;
      if (content && result === totals.script) {
        const [, name, digest, extension] = pathname.match(/^\/c\/(.+)\.([a-f0-9]{12})\.(m?js)$/) || [];
        assert.equal(digest, createHash('sha256').update(body).digest('hex').slice(0, 12), pathname);
        assert.equal(imports['/' + name + '.' + extension], pathname);
      } else assert(pathname.startsWith(imports['/']), pathname);
      const encoded = Number(asset.headers()['content-length']);
      assert(bytes && encoded, pathname);
      result.requests++;
      result.bytes += bytes;
      result.encoded += encoded;
      assets.push({ pathname, bytes, encoded });
    }
    const paths = assets.map(asset => asset.pathname);
    assert(paths.includes(app));
    if (clew) assert(!paths.some(path => /\/startup-app(?:\.[a-f0-9]{12})?\.mjs$/.test(path)));
    else assert(paths.includes(startup));
    assert(totals.css.requests && totals.script.requests);
    const record = clew ? await verifiedOpening(await opening, stamp, 'cold') : undefined;
    if (clew) {
      const reports = [];
      await page.route(origin + '/api/bootstrap', async route => {
        const response = await route.fetch();
        const data = await response.json();
        assert.equal(data.clew_build, stamp);
        await route.fulfill({ response, json: { ...data, clew_build: build } });
      });
      page.on('request', request => {
        if (request.url() === origin + '/api/command' &&
            request.postDataJSON().kind === 'performance.record') reports.push(true);
      });
      await visits.reload();
      await page.locator('#clew[data-topic="trail"] #reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.waitForLoadState('networkidle');
      assert.deepEqual(reports, [], 'A different build must not receive an opening report.');
      assert.deepEqual(visits.failures(), []);
    }
    return { stamp, totals, assets, record };
  } finally {
    await context.close();
  }
}

// The fixture is loopback only. Exercise the phone page's browser wiring
// with synthetic options and a stub credential, never a real authenticator.
async function signIn(browser, origin, stamp) {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const visits = watchPage(page);
    const template = await readFile(new URL('./public/passkey-sign-in.html', import.meta.url), 'utf8');
    const topic = 't-' + '1'.repeat(32), message = 'm-' + '2'.repeat(32);
    const link = '/?topic=' + topic + '&message=' + message;
    let returned;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'credentials', { value: {
        get: async () => ({ toJSON: () => ({ id: 'synthetic' }) })
      } });
    });
    await page.route(origin + '/clew/', route => route.fulfill({ contentType: 'text/html',
      body: template.replaceAll('__THESEUS_BUILD__', stamp) }));
    await page.route(origin + '/api/auth/sign-in/options', route => route.fulfill({
      json: { challenge_ticket: 'fixture', options: { challenge: 'AA' } }
    }));
    await page.route(origin + '/api/auth/sign-in/verify', route => {
      returned = route.request().postDataJSON().return;
      return route.fulfill({ json: { location: returned } });
    });
    await visits.goto(origin + '/clew/');
    await page.locator('#passkey-action:enabled').waitFor();
    await checkControls(page, ['#passkey-action'], '#passkey-error');
    await page.route(url => url.pathname === '/clew/' && url.search === link.slice(1),
      route => route.fulfill({ contentType: 'text/html', body: template.replaceAll('__THESEUS_BUILD__', stamp) }),
      { times: 1 });
    await visits.goto(origin + '/clew' + link);
    await page.locator('#passkey-action').click();
    await page.locator('#clew[data-ready="true"]').waitFor({ state: 'attached' });
    assert.equal(returned, link);
    assert.equal(page.url(), origin + '/clew' + link);
    assert.deepEqual(visits.failures(), []);
  } finally {
    await context.close();
  }
}

// Externally supplied instrumentation remains outside the application.
async function exercise(browser, origin, probe, nextBody, stamp, actor) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  const socketEvents = [];
  page.setDefaultTimeout(8000);
  const visits = watchPage(page);
  page.on('websocket', socket => socket.on('framereceived', () => socketEvents.push(true)));
  const card = '#messages .message-card[data-id]';
  const link = id => '#outline a[data-topic-id="' + id + '"]';
  // waitForFunction uses eval under some Playwright versions. Keep the real CSP.
  const observed = async (check, arg) => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const value = await page.evaluate(check, arg);
      if (value) return value;
      if (Date.now() > deadline) throw Error('Probe did not settle.');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done())));
    }
  };
  const opened = async id => {
    await page.locator('#clew[data-topic="' + id + '"] ' + card).first().waitFor();
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator(link(id) + '[aria-current=page]').waitFor({ state: 'attached' });
    const count = await page.locator(card).count();
    const set = await page.evaluate(() => window[Symbol.for('theseus.topicWorkingSet')]());
    assert.equal(set.canonicalDOM, count);
    assert.equal(set.loaded.length, set.fullRecords);
    assert(count > 0 && count <= set.fullRecords && set.fullRecords <= set.budget);
    const visible = await page.locator(card).evaluateAll(nodes => nodes.map(n => n.dataset.id));
    assert.equal(new Set(visible).size, count);
    assert(visible.every(id => set.loaded.includes(id)));
    return count;
  };
  try {
    // A successful message read must not mask an unavailable topic list.
    // Exercise automatic retry and an online wake without reopening the topic.
    let busyOpening = true, busyList = true, openingReads = 0, listRefusals = 0;
    const injectBusy = route => {
      const name = route.request().postDataJSON().name;
      if (name === 'topic_opening') openingReads++;
      if (name === 'topic_opening' && busyOpening || name === 'workspace_topics' && busyList) {
        if (name === 'topic_opening') busyOpening = false;
        else listRefusals++;
        return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', retryable: true } } });
      }
      return route.continue();
    };
    await page.route(origin + '/api/view', injectBusy);
    const retry = page.locator('#retry-topics');
    const isList = request => request.url() === origin + '/api/view' &&
      request.postDataJSON().name === 'workspace_topics';
    for (const mode of ['automatic', 'online']) {
      busyList = true;
      listRefusals = 0;
      const prior = mode === 'online' ? await page.evaluate(key =>
        JSON.parse(sessionStorage.getItem(key) ?? '[]').length, openingFailuresKey) : 0;
      // Five refusals put the next automatic attempt six seconds away.
      const minimumRefusals = mode === 'online' ? 5 : 1;
      const refused = page.waitForResponse(response => isList(response.request()) &&
        response.status() === 503 && listRefusals >= minimumRefusals);
      await Promise.all([refused, visits.goto(origin + '/clew/?topic=trail')]);
      await page.locator(card).first().waitFor();
      assert(await retry.isHidden(), 'the empty list retries quietly');
      const reads = openingReads;
      // Response headers can arrive before the client has scheduled its next retry.
      const failedAt = mode === 'online' && await observed(([key, start, count]) =>
        JSON.parse(sessionStorage.getItem(key) ?? '[]').slice(start)
          .filter(row => row.code === 'DATABASE_BUSY')[count - 1]?.at_ms,
        [openingFailuresKey, prior, minimumRefusals]);
      busyList = false;
      if (mode === 'online') {
        await Promise.all([
          page.waitForRequest(isList, { timeout: 4000 }),
          page.evaluate(() => window.dispatchEvent(new Event('online'))),
        ]);
        const elapsed = await page.evaluate(at => Date.now() - at, failedAt);
        assert(elapsed >= 0 && elapsed < 6000, 'online wake missed the automatic retry deadline: ' + elapsed);
      }
      await opened('trail');
      assert(await retry.isHidden());
      assert.equal(openingReads, reads, mode + ' list recovery reopened the topic');
      // Let visible-message receipts and the count refresh finish before
      // replacing the document. In-page switches still race pending reads.
      if (mode === 'automatic') await page.waitForLoadState('networkidle');
    }
    await page.unroute(origin + '/api/view', injectBusy);
    const trail = await opened('trail');
    if (probe) await page.evaluate(probe, { topic: 'orchard', link: link('orchard'), box: '#inline-writing-body',
      card, fold: '#messages button.stack-run', side: 'clew', reader: actor });
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const switching = openingReport(page, origin, 'switch', 'orchard');
    await page.locator(link('orchard')).click();
    const orchard = await opened('orchard');
    const retained = await page.evaluate(() => window[Symbol.for('theseus.topicWorkingSet')]().fullRecords);
    const record = await verifiedOpening(await switching, stamp, 'switch');
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
    if (probe) await observed(() => window.speedtest.shown != null);
    // Wait for ten distinct notifications to be classified, so a silent
    // or disconnected reader cannot pass by skipping all network traffic.
    const scope = { otherPosts: 0, changes: 0, openings: 0 };
    const count = request => {
      if (request.url() !== origin + '/api/view') return;
      const { name } = request.postDataJSON();
      if (name === 'topic_opening') scope.openings++;
      if (name === 'changes') scope.changes++;
    };
    page.on('request', count);
    let through = -1;
    for (let i = 0; i < 10; i++) {
      const classified = page.waitForResponse(async response => {
        if (response.url() !== origin + '/api/view' || response.request().postDataJSON().name !== 'changes') return false;
        if (response.request().postDataJSON().args.project) return false;
        const { windows } = await response.json();
        const actor = windows?.find(page => page.scope.kind === 'actor');
        if (!actor?.items.some(item => item.resource_kind === 'delivery')) return false;
        const topic = windows.find(page => page.scope.kind === 'topic' && page.scope.id === 'orchard');
        assert.equal(topic.checkpoint.after_seq, actor.checkpoint.after_seq);
        assert(topic.checkpoint.after_seq > through);
        through = topic.checkpoint.after_seq;
        return true;
      });
      host.stdin.write('harbor\n');
      const other = JSON.parse((await lines.next()).value);
      assert.equal(other.body, nextBody);
      nextBody = other.nextBody;
      await classified;
      scope.otherPosts++;
    }
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    page.off('request', count);
    assert.equal(scope.openings, 0);
    assert(scope.changes >= scope.otherPosts);
    assert.equal(await opened('orchard'), orchard);
    if (probe) {
      // A short folded topic can show the reply box even at the top. Open a
      // folded message to put the reader in the text before observing an update.
      const folded = page.locator(card + '[data-fold-lines] .message-link:visible').first();
      if (await folded.count()) await folded.press('x');
      await page.evaluate(() => window.speedtest.reading?.());
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await page.evaluate(body => window.speedtest.arm(body, false), nextBody);
    }
    const held = await page.locator(card + ' .message-link:visible').first().evaluateHandle(link => {
      const node = link.closest('.message-card');
      link.focus({ preventScroll: true });
      return { link, words: node.querySelector('.message-words').firstChild };
    });
    const frames = socketEvents.length;
    host.stdin.write('orchard\n');
    const change = JSON.parse((await lines.next()).value);
    assert.equal(change.body, nextBody);
    const entry = page.locator(card + '[data-id="' + change.id + '"]');
    await entry.waitFor();
    assert((await entry.textContent()).includes(change.body));
    assert(socketEvents.length > frames, 'Missing live notification');
    assert(await held.evaluate(({ link, words }) => link === document.activeElement && words.isConnected),
      'An unrelated row lost its focused link or formatted text');
    await held.dispose();
    const marks = await page.evaluate(() => performance.getEntriesByType('mark').map(m => m.name)
      .filter(name => name.startsWith('speedtest:')));
    if (probe) {
      await observed(() => window.speedtest.updates.length === 1);
      const state = await page.evaluate(() => window.speedtest.snapshot());
      assert.deepEqual(marks, ['speedtest:opening-read-answered', 'speedtest:first-message-shown']);
      assert.equal(state.committed, true);
      assert.equal(state.record.build, stamp);
      assert.equal(state.record.page, 'clew');
      assert.equal(state.returned, retained);
      assert(state.maxLoaded >= retained);
      record.returned = state.returned;
      record.maxLoaded = state.maxLoaded;
      assert(!state.fault && state.answer >= state.press && state.shown >= state.answer);
      assert.equal(state.updates[0].id, change.id);
    } else {
      assert.deepEqual(marks, []);
    }
    // Observe each receipt before leaving the document. A full navigation
    // can cancel a real upload even after the destination has painted.
    const back = openingReport(page, origin, 'switch', 'trail');
    await visits.goBack();
    await opened('trail');
    assert.equal(await entry.count(), 0);
    await verifiedOpening(await back, stamp, 'switch');
    const forward = openingReport(page, origin, 'switch', 'orchard');
    await visits.goForward();
    await opened('orchard');
    await entry.waitFor();
    await verifiedOpening(await forward, stamp, 'switch');
    await page.waitForLoadState('networkidle');
    const linked = openingReport(page, origin, 'cold', 'orchard');
    await visits.goto(origin + '/clew/?topic=orchard&message=' + encodeURIComponent(change.id));
    await opened('orchard');
    await entry.waitFor();
    await verifiedOpening(await linked, stamp, 'cold');
    const root = await page.locator('#messages').getAttribute('data-thread-id');
    const overview = await page.locator('#all-threads').count();
    const alternative = page.locator(overview ? '#day-list a:not([aria-current])' : '#threads a').first();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(overview ? '#phone-nav [aria-controls=all-threads]' : '[aria-controls=thread-panel]').click();
    const height = await alternative.evaluate(a => a.getBoundingClientRect().height);
    if (overview && await alternative.locator('p').count()) assert(height > 44);
    else assert.equal(height, 44);
    const otherRoot = await alternative.getAttribute('data-thread-id');
    assert(otherRoot && otherRoot !== root);
    const threadOpen = openingReport(page, origin, 'switch', 'orchard');
    await alternative.click();
    await page.locator('#messages[data-thread-id="' + otherRoot + '"]').waitFor();
    await opened('orchard');
    await verifiedOpening(await threadOpen, stamp, 'switch');
    assert.equal(await entry.count(), 0);
    const threadLinks = () => page.locator('#threads a').evaluateAll(links => links.map(a => a.dataset.threadId));
    const otherOrder = await threadLinks();
    const settled = page.waitForResponse(response => response.url() === origin + '/api/view' &&
      response.request().postDataJSON().name === 'topic_opening');
    host.stdin.write('orchard\n');
    const elsewhere = JSON.parse((await lines.next()).value);
    assert.equal(elsewhere.body, change.nextBody);
    await settled;
    await page.evaluate(id => { window.liveElsewhere = id; }, elsewhere.id);
    await observed(() => window[Symbol.for('theseus.topicWorkingSet')]().loaded.includes(window.liveElsewhere));
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), otherRoot);
    assert.deepEqual(await threadLinks(), otherOrder);
    assert.equal(await page.locator(card + '[data-id="' + elsewhere.id + '"]').count(), 0);
    const threadBack = openingReport(page, origin, 'switch', 'orchard');
    await visits.goBack();
    await entry.waitFor();
    await verifiedOpening(await threadBack, stamp, 'switch');
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), root);
    await page.setViewportSize({ width: 1280, height: 900 });
    await visits.goto(origin + '/clew/');
    await page.locator(link('harbor')).waitFor();
    const selected = openingReport(page, origin, 'switch', 'harbor');
    await page.locator(link('harbor')).click();
    const harbor = await opened('harbor');
    await verifiedOpening(await selected, stamp, 'switch');
    assert.equal(await entry.count(), 0);
    // Hold an actual decoded response across the next navigation. This
    // deliberately ignores the transport abort to exercise the visit guard.
    await page.evaluate(() => {
      const json = Response.prototype.json;
      Response.prototype.json = async function(...args) {
        const value = await json.apply(this, args);
        if (value?.topic_id === 'orchard' && value.feed) {
          Response.prototype.json = json;
          await new Promise(resolve => { window.releaseOpening = resolve; });
        }
        return value;
      };
    });
    const outcomes = [];
    const observe = request => {
      if (request.url() !== origin + '/api/command') return;
      const body = request.postDataJSON();
      if (body.kind === 'performance.record') {
        for (const row of body.args.records) if (row.kind === 'topic_open') outcomes.push(row.topic_id);
      }
    };
    page.on('request', observe);
    await page.locator(link('orchard')).click();
    await observed(() => typeof window.releaseOpening === 'function');
    const winner = openingReport(page, origin, 'switch', 'trail');
    await page.locator(link('trail')).click();
    await opened('trail');
    await verifiedOpening(await winner, stamp, 'switch');
    await page.evaluate(() => {
      window.releaseOpening();
      return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
    page.off('request', observe);
    assert.deepEqual(outcomes, ['trail']);
    assert.equal(await page.locator('#clew').getAttribute('data-topic'), 'trail');
    assert.equal(await entry.count(), 0);

    await page.waitForLoadState('networkidle');
    // A same-token session check can reveal a different build. Simulate
    // this on loopback before retiring the writer on an identity change.
    let changedBuild = false;
    await page.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch();
      const data = await response.json();
      assert.equal(data.clew_build, stamp);
      await route.fulfill({ response, json: { ...data, person: true,
        clew_build: changedBuild ? data.build : stamp } });
    });
    const beforeChange = openingReport(page, origin, 'cold', 'trail');
    await visits.goto(origin + '/clew/?topic=trail');
    await opened('trail');
    await verifiedOpening(await beforeChange, stamp, 'cold');
    changedBuild = true;
    const renewal = page.waitForResponse(origin + '/api/bootstrap');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await renewal;
    await page.locator('#clew').waitFor();
    outcomes.length = 0;
    page.on('request', observe);
    await page.locator(link('orchard')).click();
    await opened('orchard');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    page.off('request', observe);
    assert.deepEqual(outcomes, [], 'A renewed build must not receive the old module’s record.');
    await page.evaluate(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'theseus-people-session-change' }));
    });
    await page.locator('#load-error').waitFor();
    assert.equal(await page.locator('#messages > *, #reply > *, #outline > *, #threads > *').count(), 0);
    assert(!await page.evaluate(() => Boolean(window[Symbol.for('theseus.topicWorkingSet')])));
    assert.deepEqual(visits.failures(), []);
    return { trail, orchard, harbor, marks, record, scope, live: true, busyRecovery: ['opening', 'automatic', 'online'], lateRead: 'ignored', changedBuild: 'silent', identityChange: 'cleared',
      threadSwitch: true, nextBody: elsewhere.nextBody };
  } catch (error) {
    console.error(visits.failures(), await page.locator('body').innerText().then(text => text.slice(0, 250)),
      await page.locator('#reply').getAttribute('data-journal'), await page.evaluate(() => window.speedtest?.fault));
    throw error;
  } finally {
    await context.close();
  }
}

try {
  const probe = process.env.CLEW_PROBE && (await import(process.env.CLEW_PROBE)).installProbe;
  let { origin, build, topics, instance, nextBody, actor } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      const today = await visit(browser, origin, build, false);
      const clew = await visit(browser, origin, build, true);
      await signIn(browser, origin, clew.stamp);
      const style = await checkStyle(browser, origin, clew.stamp);
      const messages = await checkMessages(browser, origin);
      await checkReadOnly(browser, origin, clew.stamp);
      const threads = await checkThreads(browser, origin);
      const words = await checkWords(browser, origin);
      const refusals = await checkRefusal(browser, origin, clew.stamp);
      const reader = await exercise(browser, origin, probe, nextBody, clew.stamp, actor);
      nextBody = reader.nextBody;
      const folds = await checkFolds(browser, origin);
      const history = await checkHistory(browser, origin, async () => {
        host.stdin.write('orchard\n');
        const added = JSON.parse((await lines.next()).value);
        assert.equal(added.body, nextBody);
        nextBody = added.nextBody;
      });
      console.log(JSON.stringify({ reader, history, folds, refusals, style, messages, threads, words, signIn: 'synthetic pass', engine: engine.name(), version: browser.version(), topics, today, clew }));
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  const [code] = await exited;
  assert.equal(code, 0);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
