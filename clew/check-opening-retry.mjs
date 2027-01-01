// Verify the read recovery paths against a disposable local board.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { openingFailuresKey, openingOfflineWords, openingTeamWords, openingTopicWords } from './src/opening-retry.mjs';

const [fixture, scratch, checkout] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_CAPTURE_DIR, CLEW_RETRY_ENGINES } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const outageMs = 30_000;
const poll = (page, predicate, value) => page.waitForFunction(predicate, value, { timeout: 53_000 });
const ready = page => page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached', timeout: 53_000 });

function requestType({ name, args }) {
  if (['topic_opening', 'workspaces', 'workspace_topics', 'workspace_team'].includes(name)) return name;
  if (name === 'changes' && args.windows?.some(row => row.scope.kind === 'workspace' && !row.cursor))
    return 'workspace_baseline';
  return null;
}

async function exercise(browser, { origin, instance }, width) {
  const phone = width === 390;
  const engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone });
  const errors = [];
  async function tab() {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(9000);
    await page.addInitScript(() => {
      let hidden = false, online = true;
      Object.defineProperty(navigator, 'onLine', { get: () => online });
      window.setTestOnline = value => {
        online = value;
        window.dispatchEvent(new Event(value ? 'online' : 'offline'));
      };
      Object.defineProperty(document, 'hidden', { get: () => hidden });
      Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
      window.setTestVisibility = value => {
        hidden = !value;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    return page;
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const open = (page, topic) => page.goto(origin + '/clew/?topic=' + topic, { waitUntil: 'domcontentloaded' });
  const press = locator => phone ? locator.tap() : locator.click();
  const notice = (page, words = openingTopicWords) => page.getByText(words, { exact: false })
    .and(page.locator(':visible')).first();
  const captures = name => CLEW_CAPTURE_DIR && join(CLEW_CAPTURE_DIR, engine + '-' + width + '-' + name + '.png');
  const screenshot = async (page, name) => {
    const path = captures(name);
    if (path) await page.screenshot({ path });
  };
  const data = new Map();
  let until = 0;
  const permanent = new Map();
  async function intercept(page, allowed) {
    const state = { counts: new Map(), inFlight: new Set(), failed: [], all: [] };
    data.set(page, state);
    await page.route(origin + '/api/view', async route => {
      const query = route.request().postDataJSON(), view = requestType(query);
      if (!allowed.includes(view)) return route.continue();
      const key = view + ':' + (query.args.topic_id ?? 'sidebar');
      state.all.push(key);
      const code = permanent.get(page)?.(view, query.args);
      const temp = until && Date.now() < until;
      if (!temp && !code) return route.continue();
      if (state.inFlight.has(key)) errors.push('Duplicate in-flight ' + key);
      state.inFlight.add(key);
      const attempt = (state.counts.get(key) ?? 0) + 1;
      state.counts.set(key, attempt);
      try {
        // Stay in flight across subsequent JS events so overlapping retries
        // cannot hide behind an instantaneous route response.
        await sleep(65);
        state.failed.push({ key, at: Date.now() });
        if (code) return await route.fulfill({ status: code === 'FORBIDDEN' ? 403 : 401,
          json: { instance_id: instance, error: { code, message: 'Synthetic private message' } } });
        if (attempt % 3 === 2) return await route.abort('failed');
        if (attempt % 3 === 0) return await route.fulfill({ status: 502, body: 'Temporary response' });
        return await route.fulfill({ status: 503,
          json: { instance_id: instance, error: { code: 'DATABASE_BUSY', message: 'Synthetic private topic' } } });
      } finally {
        state.inFlight.delete(key);
      }
    });
    return state;
  }

  try {
    const [orchard, trail, harbor, team] = await Promise.all(Array.from({ length: 4 }, tab));
    await open(team, 'orchard');
    await ready(team);
    await press(team.locator('.open-team:visible'));
    const cards = team.locator('#team-list a').filter({ hasText: /^Cards$/ });
    await cards.waitFor();
    const topics = [[orchard, 'orchard'], [trail, 'trail'], [harbor, 'harbor']];
    for (const [page] of topics) await intercept(page, ['topic_opening', 'workspace_topics', 'workspace_baseline',
      ...(page === orchard ? ['workspaces'] : [])]);
    const teamState = await intercept(team, ['workspace_team']);
    until = Date.now() + outageMs;
    await Promise.all([press(cards), ...topics.map(([page, topic]) => open(page, topic))]);
    await Promise.all([...topics.map(([page]) => notice(page).waitFor()), notice(team, openingTeamWords).waitFor()]);
    await screenshot(orchard, 'empty-topic');
    await screenshot(team, 'empty-team');
    for (const [page] of topics) assert(await page.locator('#topics-failure').isHidden());

    await harbor.evaluate(() => setTestVisibility(false));
    const hidden = data.get(harbor);
    await sleep(300);
    const before = hidden.all.length;
    await sleep(2700);
    assert.equal(hidden.all.length, before, 'a hidden tab dispatched a retry');
    await harbor.evaluate(() => setTestVisibility(true));

    const button = orchard.locator('#retry');
    const outstanding = await orchard.evaluate(key => JSON.parse(sessionStorage.getItem(key)).length, openingFailuresKey);
    await press(button);
    await poll(orchard, expected => {
      const rows = JSON.parse(sessionStorage.getItem('clew.opening-failures') ?? '[]');
      return rows.length > expected;
    }, outstanding);

    await Promise.all(topics.map(async ([page]) => {
      await ready(page);
      await page.locator('#outline a[data-topic-id]').first().waitFor({ state: 'attached', timeout: 53_000 });
    }));
    await team.locator('#clew-team-cards .team-agent-card[data-team-actor=worker]')
      .waitFor({ timeout: 53_000 });
    await orchard.locator('#outcomes button[data-outcome]').first().waitFor({ state: 'attached', timeout: 53_000 });
    assert(data.get(orchard).counts.get('workspaces:sidebar') >= 3);
    assert(Date.now() >= until, 'the fixture recovered before the 30 s outage');
    assert(teamState.failed.length >= 3);
    for (const page of [orchard, trail, harbor, team]) {
      const rows = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), openingFailuresKey);
      assert(rows.length >= 3);
      assert(rows.every(row => Number.isInteger(row.at_ms) && Object.keys(row).sort().join() === 'at_ms,code' &&
        ['DATABASE_BUSY', 'CONNECTION_INTERRUPTED', 'HTTP_502'].includes(row.code)));
    }
    console.log(engine + ' ' + width + ': topics, sidebar and Team Cards recovered');
    await Promise.all([orchard, trail, harbor, team].map(page => page.close()));

    const directory = await tab();
    const directoryState = await intercept(directory, ['workspaces']);
    until = Infinity;
    await open(directory, 'orchard');
    await ready(directory);
    await directory.locator('#outline a[data-topic-id=orchard]').waitFor({ state: 'attached' });
    if (phone) await press(directory.locator('#phone-nav [aria-controls=topic-panel]'));
    const directoryRetry = directory.locator('#retry-outcomes');
    await directoryRetry.waitFor();
    assert(await directoryRetry.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      const panel = button.parentElement.getBoundingClientRect();
      const style = getComputedStyle(button);
      const retry = getComputedStyle(document.getElementById('retry'));
      return bounds.height >= 44 && bounds.right <= panel.right - 10 &&
        style.backgroundColor === retry.backgroundColor && style.color === retry.color;
    }), 'Directory Retry has the shared style and fits the topic panel');
    await screenshot(directory, 'empty-directory');
    assert.equal(await directory.locator('#outcomes button[data-outcome]').count(), 0);
    assert(directoryState.failed.length >= 2);
    until = 0;
    await press(directoryRetry);
    await directory.locator('#outcomes button[data-outcome]').first().waitFor({ state: 'attached' });
    assert(await directoryRetry.isHidden());
    await directory.close();

    const offline = await tab();
    await open(offline, 'trail');
    await ready(offline);
    await offline.locator('#outline a[data-topic-id=orchard]').waitFor({ state: 'attached' });
    let offlineReads = 0, briefReads = 0, reachableReads = 0, offlineFailure = true;
    await offline.route(origin + '/api/view', route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'topic_opening' && args.topic_id === 'orchard') {
        offlineReads++;
        if (offlineFailure) return route.abort('failed');
      }
      if (name === 'topic_opening' && args.topic_id === 'trail') reachableReads++;
      if (name === 'topic_opening' && args.topic_id === 'harbor' && ++briefReads === 1) {
        return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY' } } });
      }
      return route.continue();
    });
    await offline.evaluate(() => {
      setTestOnline(false);
      history.pushState(null, '', '/clew/?topic=orchard');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await notice(offline, openingOfflineWords).waitFor();
    assert.equal((await offline.locator('#topic-title').textContent()).trim(), 'orchard');
    await screenshot(offline, 'offline');
    assert(offlineReads > 0);
    const manual = offline.waitForRequest(req => req.url() === origin + '/api/view' &&
      req.postDataJSON()?.name === 'topic_opening' && req.postDataJSON()?.args.topic_id === 'orchard');
    await press(offline.locator('#retry'));
    await manual;
    offlineFailure = false;
    await offline.evaluate(() => setTestOnline(true));
    await offline.locator('#clew[data-topic=orchard] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    await offline.evaluate(() => {
      window.reachableNotice = false;
      const page = document.getElementById('clew');
      const noticeAttribute = 'data-opening-retry';
      new MutationObserver(changes => {
        window.reachableNotice ||= page.hasAttribute(noticeAttribute) ||
          changes.some(change => change.oldValue !== null);
      }).observe(page, { attributes: true, attributeOldValue: true, attributeFilter: [noticeAttribute] });
      setTestOnline(false);
      history.pushState(null, '', '/clew/?topic=trail');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await offline.locator('#clew[data-topic=trail] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    assert.equal(reachableReads, 1, 'the board answered despite the browser reporting offline');
    assert.equal(await offline.evaluate(() => window.reachableNotice), false,
      'the reachable board opened without showing an offline notice');
    await offline.evaluate(words => {
      setTestOnline(true);
      window.openingFlashed = false;
      const status = document.getElementById('reader-status');
      new MutationObserver(() => {
        if (status.textContent === words) window.openingFlashed = true;
      }).observe(status, { childList: true, subtree: true, characterData: true });
      history.pushState(null, '', '/clew/?topic=harbor');
      dispatchEvent(new PopStateEvent('popstate'));
    }, openingTopicWords);
    await offline.locator('#clew[data-topic=harbor] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    assert.equal(briefReads, 2);
    assert.equal(await offline.evaluate(() => window.openingFlashed), false);
    await offline.close();

    const [denied, signedOut, leave, slow, renewed] = await Promise.all(Array.from({ length: 5 }, tab));
    // Token sessions renew from the root shell and People sessions check
    // bootstrap first. Neither endpoint can renew a genuinely signed-out tab.
    await signedOut.route(origin + '/', route => route.fulfill({
      contentType: 'text/html', body: '<meta name="theseus-sign-in" content="required">',
    }));
    let authenticated = false;
    await signedOut.route(origin + '/api/bootstrap', route => {
      if (!authenticated) { authenticated = true; return route.continue(); }
      return route.fulfill({ status: 401, json: { error: { code: 'PERSON_SESSION_REQUIRED' } } });
    });
    let slowReads = 0, renewalReads = 0;
    await slow.route(origin + '/api/view', async route => {
      if (route.request().postDataJSON().name === 'topic_opening') {
        slowReads++;
        await sleep(9000);
      }
      return route.continue();
    });
    await renewed.route(origin + '/api/view', route => {
      if (route.request().postDataJSON().name === 'topic_opening' && ++renewalReads === 1) {
        return route.fulfill({ status: 401, json: { error: { code: 'SESSION_REQUIRED' } } });
      }
      return route.continue();
    });
    const slowReady = (async () => {
      await open(slow, 'trail');
      await ready(slow);
      assert.equal(slowReads, 1, 'a nine-second opening response was retried instead of painted');
    })();
    const renewalReady = (async () => {
      await open(renewed, 'trail');
      await ready(renewed);
      assert.equal(renewalReads, 2, 'the renewed reader did not confirm its opening once');
    })();
    const parallel = Promise.all([slowReady, renewalReady]);
    void parallel.catch(() => {}); // The shared assertion below reports these results.
    for (const [page, code] of [[denied, 'FORBIDDEN'], [signedOut, 'PERSON_SESSION_REQUIRED']]) {
      permanent.set(page, view => view === 'topic_opening' && code);
      await intercept(page, ['topic_opening']);
      await open(page, 'orchard');
    }
    const leaving = await intercept(leave, ['topic_opening']);
    until = Date.now() + outageMs;
    await open(leave, 'orchard');
    await notice(leave).waitFor();
    const outlineTitle = await leave.locator('#outline a[data-topic-id=orchard]').evaluate(el => el.firstChild.textContent);
    await poll(leave, title => document.getElementById('topic-title').textContent === title, outlineTitle);
    await screenshot(leave, 'known-topic-name');
    // Allow Harbor through but keep Orchard refused until the old visit retires.
    permanent.set(leave, (view, args) => view === 'topic_opening' && args.topic_id === 'orchard' && 'DATABASE_BUSY');
    until = 0;
    await leave.evaluate(() => {
      history.pushState(null, '', '/clew/?topic=harbor');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await ready(leave);
    const countOrchard = () => leaving.all.filter(key => key === 'topic_opening:orchard').length;
    const retired = countOrchard();
    await sleep(2250);
    assert.equal(countOrchard(), retired, 'the retired visit retried');
    for (const page of [denied, signedOut]) {
      assert.equal(data.get(page).all.length, 1, 'an access refusal reissued the opening');
      assert.equal(await notice(page).count(), 0);
    }
    await parallel;
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, outageMs, cases: ['three topics and sidebars', 'Team cards',
      'manual Retry', 'hidden/resumed', 'offline/online', 'reachable while offline', 'single refusal without notice', 'left', 'forbidden',
      'signed out', 'slow', 'renewed'], tries: [...data.values()].map(value => value.failed.length) }));
  } finally {
    await context.close();
  }
}

if (CLEW_CAPTURE_DIR) await mkdir(CLEW_CAPTURE_DIR, { recursive: true });
const boardDir = await mkdtemp(join(scratch, 'opening-retry.'));
const board = spawn('/usr/bin/python3', ['-IB', join(checkout, 'clew/check-team.py'), fixture, checkout, boardDir],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(board, 'exit');
try {
  const lines = createInterface({ input: board.stdout });
  const [line] = await once(lines, 'line');
  const connection = JSON.parse(line);
  for (const engine of [chromium, webkit]) {
    if (CLEW_RETRY_ENGINES && !CLEW_RETRY_ENGINES.split(',').includes(engine.name())) continue;
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1280]) await exercise(browser, connection, width);
    } finally { await browser.close(); }
  }
} finally {
  board.stdin.end();
  await exited;
  await rm(boardDir, { recursive: true, force: true });
}
