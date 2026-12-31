// Cold assets on one disposable board. This is a validity check, never a speed score.
import assert from 'node:assert/strict';
import { checkThreads } from './check-threads.mjs';
import { checkWords } from './check-words.mjs';
import { checkMessages } from './check-messages.mjs';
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

async function visit(browser, origin, build, clew) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    const requests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      const url = new URL(request.url());
      if (/\.(?:m?js|css)$/.test(url.pathname)) requests.push(request);
    });
    const response = await page.goto(origin + (clew ? '/clew/' : '/') + '?topic=trail');
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['cache-control'], 'no-store');
    if (clew) await page.locator('#clew[data-ready="true"]').waitFor({ state: 'attached' });
    else await page.waitForFunction(() => performance.getEntriesByType('resource')
      .some(entry => entry.name.endsWith('/startup-app.mjs')));
    await page.waitForLoadState('networkidle');
    assert.deepEqual(errors, []);
    const totals = { script: { requests: 0, bytes: 0, encoded: 0 }, css: { requests: 0, bytes: 0, encoded: 0 } };
    const assets = [];
    for (const request of requests) {
      const { pathname } = new URL(request.url());
      const asset = await request.response();
      assert.equal(asset?.status(), 200, pathname);
      const result = totals[pathname.endsWith('.css') ? 'css' : 'script'];
      const bytes = (await asset.body()).length;
      const encoded = Number(asset.headers()['content-length']);
      assert(bytes && encoded, pathname);
      result.requests++;
      result.bytes += bytes;
      result.encoded += encoded;
      assets.push({ pathname, bytes, encoded });
    }
    const paths = assets.map(asset => asset.pathname);
    assert.equal(paths.some(path => path.endsWith('/startup-app.mjs')), !clew);
    assert(totals.css.requests && totals.script.requests);
    const stamp = paths.find(path => path.endsWith('/app.mjs'))?.split('/')[2];
    assert(stamp);
    if (clew) {
      assert.notEqual(stamp, build);
      assert(paths.every(path => path.startsWith('/b/' + stamp + '/')));
    } else assert.equal(stamp, build);
    return { stamp, totals, assets };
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
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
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
    await page.goto(origin + '/clew/');
    await page.locator('#passkey-action:enabled').waitFor();
    await checkControls(page, ['#passkey-action'], '#passkey-error');
    await page.route(url => url.pathname === '/clew/' && url.search === link.slice(1),
      route => route.fulfill({ contentType: 'text/html', body: template.replaceAll('__THESEUS_BUILD__', stamp) }),
      { times: 1 });
    await page.goto(origin + '/clew' + link);
    await page.locator('#passkey-action').click();
    await page.locator('#clew[data-ready="true"]').waitFor({ state: 'attached' });
    assert.equal(returned, link);
    assert.equal(page.url(), origin + '/clew' + link);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// Externally supplied instrumentation remains outside the application.
async function exercise(browser, origin, probe, nextBody) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = [], socketEvents = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', socket => socket.on('framereceived', () => socketEvents.push(true)));
  const card = '#messages .message-card[data-id]';
  const link = id => '#outline a[data-topic-id="' + id + '"]';
  // waitForFunction uses eval under some Playwright versions. Keep the real CSP.
  const observed = async check => {
    const deadline = Date.now() + 8000;
    while (!await page.evaluate(check)) {
      if (Date.now() > deadline) throw Error('Probe did not settle.');
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done())));
    }
  };
  const opened = async id => {
    await page.locator('#clew[data-topic="' + id + '"] ' + card).first().waitFor();
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator(link(id) + '[aria-current=page]').waitFor();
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
    // Exercise both explicit retry and an online event at the same commit.
    let busyOpening = true, busyList = true, openingReads = 0;
    const injectBusy = route => {
      const name = route.request().postDataJSON().name;
      if (name === 'topic_opening') openingReads++;
      if (name === 'topic_opening' && busyOpening || name === 'workspace_topics' && busyList) {
        if (name === 'topic_opening') busyOpening = false;
        return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', retryable: true } } });
      }
      return route.continue();
    };
    await page.route(origin + '/api/view', injectBusy);
    const retry = page.locator('#retry-topics');
    for (const mode of ['manual', 'online']) {
      busyList = true;
      await page.goto(origin + '/clew/?topic=trail');
      await page.locator(card).first().waitFor();
      await retry.waitFor();
      const reads = openingReads;
      busyList = false;
      if (mode === 'manual') await retry.click();
      else await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await opened('trail');
      assert(await retry.isHidden());
      if (mode === 'manual') assert.equal(openingReads, reads);
    }
    await page.unroute(origin + '/api/view', injectBusy);
    const trail = await opened('trail');
    if (probe) await page.evaluate(probe, { topic: 'orchard', link: link('orchard'), box: '#inline-writing-body',
      card, fold: '#messages button.stack-run' });
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.locator(link('orchard')).click();
    const orchard = await opened('orchard');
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
    if (probe) await page.evaluate(body => window.speedtest.arm(body, false), nextBody);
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
      assert(!state.fault && state.answer >= state.press && state.shown >= state.answer);
      assert.equal(state.updates[0].id, change.id);
    } else {
      assert.deepEqual(marks, []);
    }
    await page.goBack();
    await opened('trail');
    assert.equal(await entry.count(), 0);
    await page.goForward();
    await opened('orchard');
    await entry.waitFor();
    await page.goto(origin + '/clew/?topic=orchard&message=' + encodeURIComponent(change.id));
    await opened('orchard');
    await entry.waitFor();
    const root = await page.locator('#messages').getAttribute('data-thread-id');
    const alternative = page.locator('#threads a').first();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await alternative.evaluate(a => a.getBoundingClientRect().height), 44);
    const otherRoot = await alternative.getAttribute('data-thread-id');
    assert(otherRoot && otherRoot !== root);
    await alternative.click();
    await page.locator('#messages[data-thread-id="' + otherRoot + '"]').waitFor();
    await opened('orchard');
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
    await page.goBack();
    await entry.waitFor();
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), root);
    await page.goto(origin + '/clew/');
    await page.locator(link('harbor')).waitFor();
    await page.locator(link('harbor')).click();
    const harbor = await opened('harbor');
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
    await page.locator(link('orchard')).click();
    await observed(() => typeof window.releaseOpening === 'function');
    await page.locator(link('trail')).click();
    await opened('trail');
    await page.evaluate(() => {
      window.releaseOpening();
      return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
    assert.equal(await page.locator('#clew').getAttribute('data-topic'), 'trail');
    assert.equal(await entry.count(), 0);

    // Simulate a people session in this synthetic client only. A cross-tab
    // identity notice must retire the entire page, including its writer.
    await page.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, person: true } });
    });
    await page.goto(origin + '/clew/?topic=trail');
    await opened('trail');
    await page.evaluate(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'theseus-people-session-change' }));
    });
    await page.locator('#load-error').waitFor();
    assert.equal(await page.locator('#messages > *, #reply > *, #outline > *, #threads > *').count(), 0);
    assert(!await page.evaluate(() => Boolean(window[Symbol.for('theseus.topicWorkingSet')])));
    assert.deepEqual(errors, []);
    return { trail, orchard, harbor, marks, scope, live: true, busyRecovery: ['opening', 'manual', 'online'], lateRead: 'ignored', identityChange: 'cleared',
      threadSwitch: true, nextBody: elsewhere.nextBody };
  } catch (error) {
    console.error(errors, await page.locator('body').innerText().then(text => text.slice(0, 250)),
      await page.locator('#reply').getAttribute('data-journal'), await page.evaluate(() => window.speedtest?.fault));
    throw error;
  } finally {
    await context.close();
  }
}

try {
  const probe = process.env.CLEW_PROBE && (await import(process.env.CLEW_PROBE)).installProbe;
  let { origin, build, topics, instance, nextBody } = JSON.parse((await lines.next()).value);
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
      const threads = await checkThreads(browser, origin);
      const words = await checkWords(browser, origin);
      const reader = await exercise(browser, origin, probe, nextBody);
      nextBody = reader.nextBody;
      console.log(JSON.stringify({ reader, style, messages, threads, words, signIn: 'synthetic pass', engine: engine.name(), version: browser.version(), topics, today, clew }));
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
