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
const row = ({ id }) => `#outline a[data-topic-id="${id}"]`;
const report = { engine, reads: [], errors: [] };
let unblock;
try {
  const { origin } = await control({ method: 'ready' });
  const made = await control({ method: 'navigation_topics', topics: [a, b, c] });
  assert.ok(made.every(answer => answer.status === 'committed'));
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  const calls = [], opening = Promise.withResolvers(), released = Promise.withResolvers();
  unblock = released.resolve;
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
    await page.waitForFunction(({ id, title }) => new URL(location.href).searchParams.get('topic') === id &&
      document.body?.dataset.ready === 'true' && document.getElementById('topic-title')?.textContent === title &&
      document.querySelector('#messages .message-card')?.textContent.includes(id), target);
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
    if (body?.name !== 'topic_opening' || body.args?.topic_id !== b.id || opening.taken) return route.fallback();
    opening.taken = true;
    const answer = await route.fetch();
    assert.equal(answer.status(), 200, 'the held response came from the real fixture');
    opening.resolve();
    await released.promise;
    await route.fulfill({ response: answer }).catch(() => {});
  });
  calls.length = 0;
  await page.locator(row(b)).click();
  await opening.promise;
  await delay(170);
  report.held = await page.evaluate(() => ({
    address: new URL(location.href).searchParams.get('topic'),
    title: document.getElementById('topic-title').textContent,
    card: document.querySelector('#messages .message-card')?.textContent ?? '',
    indicator: document.getElementById('topic-switch-status')?.textContent ?? '',
    sendPaused: getComputedStyle(document.getElementById('inline-send')).pointerEvents === 'none',
  }));
  const clickedC = performance.now();
  await page.locator(row(c)).click();
  await Promise.all([
    delay(320).then(() => {
      report.cStartedBeforeRelease = Number.isFinite(sentC);
      report.cDispatchMs = sentC && sentC - clickedC;
      released.resolve();
    }),
    (async () => {
      await ready(c);
      const editor = page.locator('#inline-writing-body');
      await page.locator('#new-message').click();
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
  report.skippedFrames = afterC.filter(frame => frame.title === b.title || frame.card.includes(b.id)).length;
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
    assert.match(report.held.card, new RegExp(a.id));
    assert.match(report.held.indicator, /Opening Skipped topic B/);
    assert.equal(report.held.sendPaused, true);
    assert.ok(report.sample.frames.filter(frame => frame.at >= report.sample.clicks[0].at &&
      frame.at < newestClick.at).every(frame => frame.title === a.title && frame.card.includes(a.id)));
    assert.equal(report.cStartedBeforeRelease, true);
    assert.equal(report.skippedOpenings, 1);
    assert.equal(report.skippedFrames, 0);
    assert.equal(report.skippedHistory, 0);
    assert.equal(report.back, a.id);
    assert.equal(report.forward, c.id);
    assert.ok(report.clickToCardMs >= 0 && report.clickToTypingMs >= report.clickToCardMs);
    assert.ok(report.clickToFocusMs >= report.clickToCardMs && report.clickToTypingMs >= report.clickToFocusMs);
    assert.equal(report.sample.editorFocused, true);
    assert.ok(!calls.some(row => row.name === 'message.send' || row.name === 'submission.prepare'));

    const denied = calls.length;
    await control({ method: 'read_fault', name: 'topic_opening', status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'This topic is no longer available.' } } });
    await page.locator(row(b)).click();
    await page.locator('#topic-navigation-status').waitFor();
    assert.match(await page.locator('#topic-navigation-status').textContent(), /no longer available/);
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
    await page.evaluate(() => { window.sessionProbe = true; });
    await control({ method: 'read_fault', name: 'topic_opening', status: 401,
      body: { error: { code: 'SESSION_REQUIRED', message: 'This browser session expired.' } } });
    await page.locator(row(c)).click();
    await page.waitForFunction(() => !window.sessionProbe);
    await ready(b);
    report.sessionRefusal = { address: new URL(page.url()).searchParams.get('topic'), reloaded: true };
    assert.deepEqual(report.errors, []);
  }
} finally {
  unblock?.();
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  await browser.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
