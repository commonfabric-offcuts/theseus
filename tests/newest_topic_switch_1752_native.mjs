import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [engine, output, mode] = process.argv.slice(2);
const { AIM_PLAYWRIGHT_CORE: playwright, AIM_CHROME: chrome, AIM_WEBKIT: webkit } = process.env;
assert.ok(['chromium', 'webkit'].includes(engine) && output && playwright);
if (engine === 'chromium') assert.ok(chrome, 'use Chrome for Testing');
const engines = await import(playwright);
const browser = await engines[engine].launch({ executablePath: engine === 'chromium' ? chrome : webkit });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = (n, title) => ({ id: 't-' + String(n).repeat(32), title });
const [a, b, c] = [topic(1, 'Authorized topic A'), topic(2, 'Skipped topic B'), topic(3, 'Newest topic C')];
const cardText = ({ title, id }) => new RegExp('Fixture conversation (' + title + '|' + id + ')');
const row = ({ id }) => `#outline a[data-topic-id="${id}"]`;
const report = { engine, reads: [], errors: [] };
let unblock;
try {
  const { origin } = await control({ method: 'ready' });
  const made = await control({ method: 'navigation_topics', topics: [a, b, c] });
  assert.ok(made.every(answer => answer.status === 'committed'));
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  const calls = [];
  const hold = () => ({ caught: Promise.withResolvers(), release: Promise.withResolvers(), taken: false });
  let pendingB = hold();
  unblock = pendingB.release.resolve;
  let sentC;
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path !== '/api/view' && path !== '/api/command') return;
    const body = request.postDataJSON();
    const id = body.args?.topic_id ?? body.target?.topic_id;
    calls.push({ name: body.name ?? body.kind, id, at: performance.now() });
    if (body.name === 'topic_opening' && id === c.id) sentC ??= performance.now();
  });
  const href = target => origin + '/?topic=' + target.id;
  const ready = async target => {
    await page.waitForURL(url => url.searchParams.get('topic') === target.id, { waitUntil: 'commit' });
    await page.locator('body[data-ready="true"] #topic-title').filter({ hasText: target.title }).waitFor();
    await page.locator('#messages .message-card').filter({ hasText: cardText(target) }).first().waitFor();
  };
  await page.addInitScript(({ a, b, c }) => {
    const sample = window.switchSample = { clicks: [], frames: [], history: [] };
    const ids = new Set([a.id, b.id, c.id]);
    document.addEventListener('click', event => {
      const target = event.target.closest('a[data-topic-id]')?.dataset.topicId;
      if (event.isTrusted && ids.has(target)) sample.clicks.push({ target, at: performance.now() });
    }, true);
    for (const action of ['pushState', 'replaceState']) {
      const original = history[action];
      history[action] = function (...args) {
        if (args[2]) sample.history.push({ action, topic: new URL(args[2], location.href).searchParams.get('topic') });
        return original.apply(this, args);
      };
    }
    const frame = () => {
      if (sample.done) return;
      const list = document.getElementById('messages'), title = document.getElementById('topic-title')?.textContent;
      const card = list?.querySelector('.message-card');
      sample.frames.push({ at: performance.now(), title, card: card?.getClientRects().length ? card.textContent : '',
        ready: document.body?.dataset.ready === 'true', active: document.activeElement?.id,
        indicator: Boolean(document.getElementById('topic-switch-status')?.getClientRects().length),
        composerReady: document.getElementById('new-message')?.matches(':enabled') === true &&
          !document.documentElement.hasAttribute('data-topic-switch-pending') });
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, { a, b, c });
  await page.goto(href(a));
  await ready(a);
  const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
  await disclosure.waitFor();
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
  await page.locator(row(c)).waitFor();
  await page.route('**/api/view', async route => {
    const body = route.request().postDataJSON();
    const pending = pendingB;
    if (body?.name !== 'topic_opening' || body.args?.topic_id !== b.id || pending.taken) return route.fallback();
    pending.taken = true;
    const answer = await route.fetch();
    assert.equal(answer.status(), 200, 'the held response came from the real fixture');
    pending.caught.resolve();
    await pending.release.promise;
    await route.fulfill({ response: answer }).catch(() => {});
  });
  const headerTop = () => page.locator('#topic-title').evaluate(heading => heading.getBoundingClientRect().top);
  const originalTop = await headerTop();
  calls.length = 0;
  await page.locator(row(b)).click();
  await pendingB.caught.promise;
  await delay(170);
  report.held = await page.evaluate(() => ({
    address: new URL(location.href).searchParams.get('topic'),
    title: document.getElementById('topic-title').textContent,
    card: document.querySelector('#messages .message-card')?.textContent ?? '',
    indicator: document.getElementById('topic-switch-status')?.textContent ?? '',
    sendPaused: document.documentElement.hasAttribute('data-topic-switch-pending'),
    selected: document.querySelector('#outline a[data-topic-opening]')?.dataset.topicId,
    headerTop: document.getElementById('topic-title').getBoundingClientRect().top,
  }));
  const clickedC = performance.now();
  await page.locator(row(c)).click();
  await Promise.all([
    delay(320).then(() => {
      report.cStartedBeforeRelease = Number.isFinite(sentC);
      report.cDispatchMs = sentC && sentC - clickedC;
      pendingB.release.resolve();
    }),
    (async () => {
      await ready(c);
      const editor = page.locator('#inline-writing-body');
      await page.locator('#new-message').click();
      await editor.and(page.locator(':focus:enabled')).waitFor();
      await editor.evaluate(node => {
        window.switchSample.focusedAt = performance.now();
        window.switchSample.editorFocused = document.activeElement === node;
      });
      await editor.pressSequentially('Writing is on C only');
      await editor.evaluate(node => {
        if (node.value !== 'Writing is on C only') throw new Error('C did not accept the typed text.');
        window.switchSample.typedAt = performance.now();
      });
      await page.keyboard.press('Escape');
    })(),
  ]);
  report.sample = await page.evaluate(() => { window.switchSample.done = true; return window.switchSample; });
  report.reads = calls.filter(row => row.id === b.id || row.id === c.id);
  const newestClick = report.sample.clicks.findLast(click => click.target === c.id);
  assert.ok(newestClick, 'the newest choice must come from a trusted click');
  const afterC = report.sample.frames.filter(frame => frame.at >= newestClick.at);
  report.clickToCardMs = afterC.find(frame => frame.title === c.title && frame.card)?.at - newestClick.at;
  report.clickToEditorReadyMs = afterC.find(frame => frame.title === c.title && frame.ready && frame.composerReady)?.at - newestClick.at;
  report.clickToFocusMs = report.sample.focusedAt - newestClick.at;
  report.clickToTypingMs = report.sample.typedAt - newestClick.at;
  report.skippedFrames = afterC.filter(frame => frame.title === b.title || cardText(b).test(frame.card)).length;
  report.blankFrames = report.sample.frames.filter(frame => frame.at >= report.sample.clicks[0].at && !frame.card).length;
  report.skippedOpenings = report.reads.filter(read => read.name === 'topic_opening' && read.id === b.id).length;
  report.skippedHistory = report.sample.history.filter(entry => entry.topic === b.id).length;
  await page.goBack();
  report.back = new URL(page.url()).searchParams.get('topic');
  if (mode !== 'control') {
    await ready(a);
    await page.goForward();
    await ready(c);
  }
  report.forward = new URL(page.url()).searchParams.get('topic');
  if (mode !== 'control') {
    assert.equal(report.held.address, a.id);
    assert.equal(report.held.title, a.title);
    assert.ok(cardText(a).test(report.held.card));
    assert.equal(report.held.sendPaused, true);
    assert.equal(report.held.selected, b.id);
    assert.equal(report.held.headerTop, originalTop);
    const heldFrames = report.sample.frames.filter(frame => frame.at >= report.sample.clicks[0].at && frame.at < newestClick.at);
    assert.ok(heldFrames.every(frame => frame.title === a.title && cardText(a).test(frame.card)));
    assert.ok(heldFrames.filter(frame => frame.at - report.sample.clicks[0].at < 490).every(frame => !frame.indicator));
    assert.equal(report.cStartedBeforeRelease, true);
    assert.equal(report.skippedOpenings, 1);
    assert.equal(report.skippedFrames, 0);
    assert.equal(report.skippedHistory, 0);
    assert.equal(report.back, a.id);
    assert.equal(report.forward, c.id);
    assert.ok(report.clickToCardMs >= 0 && report.clickToTypingMs >= report.clickToCardMs);
    assert.ok(report.clickToFocusMs >= 0 && report.clickToTypingMs >= report.clickToFocusMs);
    assert.equal(report.sample.editorFocused, true);
    assert.ok(!calls.some(row => row.name === 'message.send' || row.name === 'submission.prepare'));

    pendingB = hold();
    unblock = pendingB.release.resolve;
    // Forward can restore the card before the source feed has stopped
    // laying out. Compare the two frames around the notice's appearance.
    await page.evaluate(() => {
      window.openingNoticeFrames = new Promise(resolve => {
        let previous;
        const frame = at => {
          const current = {
            at,
            headerTop: document.getElementById('topic-title')?.getBoundingClientRect().top,
            cardTop: document.querySelector('#messages .message-card')?.getBoundingClientRect().top,
            openingShown: Boolean(document.getElementById('topic-switch-status')?.getClientRects().length),
          };
          if (current.openingShown && previous && !previous.openingShown) {
            resolve({ before: previous, after: current });
            return;
          }
          previous = current;
          requestAnimationFrame(frame);
        };
        frame(performance.now());
      });
    });
    await page.locator(row(b)).click();
    await pendingB.caught.promise;
    const notice = page.locator('#topic-switch-status');
    await notice.waitFor();
    assert.match(await notice.textContent(), /Opening Skipped topic B/);
    const { before, after } = await page.evaluate(() => window.openingNoticeFrames);
    report.slow = { before, ...after };
    assert.ok(Number.isFinite(before.headerTop) && Number.isFinite(before.cardTop));
    assert.equal(after.headerTop, before.headerTop);
    assert.equal(after.cardTop, before.cardTop);
    if (process.env.AIM_1752_SCREENSHOT) await page.screenshot({ path: process.env.AIM_1752_SCREENSHOT });

    const attempts = calls.length;
    await page.locator('#new-message').click();
    const availableDraft = page.locator('#inline-writing-body');
    await availableDraft.and(page.locator(':focus:enabled')).waitFor();
    // Use the saved draft from the first switch. A new edit would make the
    // departure guard correctly hold this separate navigation check.
    assert.equal(await availableDraft.inputValue(), 'Writing is on C only');
    await page.keyboard.press('Meta+Enter');
    await page.locator('#new-message-sheet[open] #topic-switch-status').waitFor();
    assert.ok(!calls.slice(attempts).some(read => ['message.send', 'submission.prepare'].includes(read.name)));
    report.pausedShortcut = true;
    await page.keyboard.press('Escape');
    pendingB.release.resolve();
    await ready(b);
    await notice.waitFor({ state: 'hidden' });
    await page.goBack();
    await ready(c);

    const denied = calls.length;
    await control({ method: 'read_fault', name: 'topic_opening', status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'This topic is no longer available.' } } });
    await page.locator(row(b)).click();
    await page.getByText('This topic is no longer available.', { exact: true }).first().waitFor();
    await ready(c);
    assert.equal(calls.slice(denied).filter(read => read.name === 'topic_opening' && read.id === b.id).length, 1);
    assert.ok(!calls.slice(denied).some(read => read.name === 'topic_dossiers' && read.id === b.id));
    report.refusal = { address: new URL(page.url()).searchParams.get('topic'), notice: 'Stayed on C' };

    const fallback = calls.length;
    await control({ method: 'read_fault', name: 'topic_opening', status: 400,
      body: { error: { code: 'UNKNOWN_VIEW', message: 'Use the separate topic views.' } } });
    await page.locator(row(b)).click();
    await ready(b);
    const used = calls.slice(fallback).filter(read => read.id === b.id);
    assert.equal(used.filter(read => read.name === 'topic_opening').length, 1);
    assert.ok(used.some(read => read.name === 'topic_dossiers'));
    report.fallback = used.map(read => read.name);
    // Keep both the build response and the replacement document waiting.
    // The refused session must conceal the source before either answers.
    const buildHeld = hold(), reloadHeld = hold();
    unblock = () => { buildHeld.release.resolve(); reloadHeld.release.resolve(); };
    await page.route('**/api/build', async route => {
      if (buildHeld.taken) return route.fallback();
      buildHeld.taken = true;
      buildHeld.caught.resolve();
      await buildHeld.release.promise;
      await route.continue().catch(() => {});
    });
    await page.route(href(b), async route => {
      if (!route.request().isNavigationRequest() || reloadHeld.taken) return route.fallback();
      reloadHeld.taken = true;
      reloadHeld.caught.resolve();
      await reloadHeld.release.promise;
      await route.continue().catch(() => {});
    });
    await control({ method: 'read_fault', name: 'topic_opening', status: 401,
      body: { error: { code: 'SESSION_REQUIRED', message: 'This browser session expired.' } } });
    const releaseAfterFence = async () => {
      await buildHeld.caught.promise;
      await reloadHeld.caught.promise;
      await page.locator('body[data-people-checking]').waitFor({ state: 'attached' });
      await page.locator('#messages .message-card').first().waitFor({ state: 'hidden' });
      report.sessionRefusal = { sourceHiddenBeforeReload: true };
      unblock();
    };
    // The click can itself wait on the intercepted reload.
    await Promise.all([
      page.waitForEvent('domcontentloaded'),
      page.locator(row(c)).click(),
      releaseAfterFence(),
    ]);
    await ready(b);
    report.sessionRefusal = { address: new URL(page.url()).searchParams.get('topic'), sourceHiddenBeforeReload: true, reloaded: true };
    assert.deepEqual(report.errors, []);
  }
} finally {
  unblock?.();
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  await browser.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
