import assert from 'node:assert/strict';

const starViews = ['stars', 'memory_stars', 'outline_star_pages'];

export function instrument({ instance, actor, delayed }) {
  delayed ??= sessionStorage.getItem('release-speed-delay-editor') === '1';
  localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ every: true, marks: {} }));
  const trace = window.speedTrace = { reads: [], opens: [], action: null, endpoint: null };
  const send = window.fetch;
  window.fetch = async (url, init) => {
    const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const open = payload?.kind === 'performance.record' && payload.args.records.find(record => record.kind === 'topic_open');
    if (open) trace.opens.push(open);
    if (!payload?.name) return send(url, init);
    const editorDelay = delayed && trace.action?.kind === 'reader' && payload.name === 'editor_state' &&
      payload.args?.source_ref?.id === trace.action.id ? 80 : 0;
    const row = { name: payload.name, args: payload.args, started: performance.now(), editorDelay };
    trace.reads.push(row);
    // Triage's fixed view latency, with a separate Reader editor-only comparison.
    await new Promise(resolve => setTimeout(resolve, 25 + editorDelay));
    try {
      const response = await send(url, init);
      row.status = response.status;
      return response;
    } finally { row.finished = performance.now(); }
  };
  const visible = node => {
    if (!node || getComputedStyle(node).visibility !== 'visible') return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
  };
  const visibleWindowCard = card => {
    const scrollport = card.closest('.message-window-body');
    const panel = scrollport?.closest('[data-cross-topic-window]');
    if (!panel || !card.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const bounds = card.getBoundingClientRect();
    let left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right);
    let top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
    // The card can have a nonempty client rect inside an entirely clipped window.
    for (const clip of [scrollport, panel]) {
      const box = clip.getBoundingClientRect();
      const x = box.left + clip.clientLeft, y = box.top + clip.clientTop;
      left = Math.max(left, x);
      right = Math.min(right, x + clip.clientWidth);
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + clip.clientHeight);
    }
    return right > left && bottom > top;
  };
  const start = event => {
    const action = trace.action;
    if (!action || action.started != null) return;
    if (action.kind === 'window') {
      if (!event.isTrusted || !event.altKey || event.defaultPrevented || event.type !== action.eventType ||
          (event.type === 'keydown' && event.key !== 'Enter') || !event.target.closest(action.selector)) return;
    } else if (event.type === 'keydown' && (action.kind !== 'reader' || event.key !== 'Enter')) return;
    action.started = performance.now();
    const frame = () => {
      if (trace.action !== action) return;
      const card = document.querySelector(`#messages .message-card[data-id="${action.id}"]`);
      const body = document.querySelector('#reader[open] #source-body');
      const landed = action.kind === 'window' ? [...document.querySelectorAll(action.cards)].some(visibleWindowCard)
        : action.kind === 'jump' ? visible(card) && document.activeElement === card
        : action.kind === 'reader' ? visible(body) && body.textContent.includes('Speed fixture resident dossier')
        : visible(card) && new URLSearchParams(location.search).get('topic') === action.topic;
      if (action.kind === 'reader') {
        const editor = document.querySelector('#reader[open] #writing-body');
        const editorState = trace.reads.find(row => row.name === 'editor_state' && row.started >= action.started &&
          row.args?.source_ref?.id === action.id);
        const editorReady = visible(editor) && !editor.disabled && !editor.readOnly && !editor.closest('[inert]');
        action.editorStateSettled = editorState?.finished != null;
        if (editorReady) {
          if (!action.editorStateSettled) action.editorReadyEarly = true;
          action.editorReady ??= performance.now();
        }
      }
      if (landed && trace.endpoint == null) trace.endpoint = performance.now();
      if (trace.endpoint == null || action.kind === 'reader' && action.editorReady == null) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  document.addEventListener('click', start, true);
  document.addEventListener('keydown', start, true);
}

async function openTrace(page, topic, opening) {
  await page.waitForFunction(({ topic, opening }) => window.speedTrace.opens.some(x => x.topic_id === topic && x.opening === opening),
    { topic, opening });
  const open = await page.evaluate(({ topic, opening }) => window.speedTrace.opens.find(x => x.topic_id === topic && x.opening === opening),
    { topic, opening });
  assert.equal(open.dropped_reads, 0, `The ${opening} read inventory overflowed`);
  assert.ok(open.reads.some(row => row.view === 'topic_opening'), `${opening} used the fenced topic snapshot`);
  for (const key of ['first_card_ms', 'burst_ms', 'ready_ms']) assert.ok(Number.isFinite(open[key]), key);
  assert.ok(open.first_card_ms >= open.burst_ms);
  assert.equal(await page.locator('#messages').evaluate(el => el.inert), false, 'the topic is ready for writing');
  return open;
}

async function settledStars(page, since, expected) {
  await page.waitForFunction(({ since, expected, starViews }) => {
    const stars = window.speedTrace.reads.filter(row => row.started >= since && starViews.includes(row.name));
    if (expected && !stars.length) return false;
    return stars.every(row => row.finished != null) && performance.now() - (stars.at(-1)?.finished ?? since) >= 350;
  }, { since, expected, starViews });
  return page.evaluate(({ since, starViews }) => window.speedTrace.reads.filter(row =>
    row.started >= since && starViews.includes(row.name)).length, { since, starViews });
}

async function revealTopicFold(area) {
  if (await area.getAttribute('data-topic-fold') === null ||
      await area.getAttribute('data-topic-revealed') !== null ||
      await area.getAttribute('data-topic-keys') !== null) return;
  const projected = await area.getAttribute('data-topic-current') !== null;
  const peek = area.locator(projected ? 'a[data-topic-id][aria-current="page"]' : 'a[data-rail-fold="peek"]');
  await peek.hover();
  await area.locator('xpath=self::*[@data-topic-revealed]').waitFor();
}

async function action(page, kind, id, button, { topic = null, keyboard = false } = {}) {
  if (!keyboard && (kind === 'jump' || kind === 'switch')) {
    const clipped = await button.evaluate(node => {
      const list = node.closest('.ol-topic-list');
      return list?.parentElement.matches('.ol-own[data-topic-fold]:not([data-topic-keys],[data-topic-revealed])') &&
        node.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom;
    });
    if (clipped) await revealTopicFold(button.locator('xpath=ancestor::div[contains(@class,"ol-own")][1]'));
  }
  await button.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await page.evaluate(({ kind, id, topic }) => {
    window.speedTrace.action = { kind, id, topic }; window.speedTrace.endpoint = null;
  }, { kind, id, topic });
  if (kind === 'reader') {
    await button.hover({ position: { x: 20, y: 10 } });
    await page.keyboard.press('Enter');
  } else if (keyboard) await button.press('Enter');
  else if (kind === 'jump') await button.click({ position: { x: 4, y: 8 } });
  else await button.click();
  try {
    await page.waitForFunction(() => {
      const { action, endpoint } = window.speedTrace;
      return endpoint != null && (action.kind !== 'reader' || action.editorReady != null);
    });
  } catch (error) {
    const state = await page.evaluate(() => ({
      action: window.speedTrace.action, readerOpen: document.querySelector('#reader')?.open,
      readerBody: document.querySelector('#source-body')?.textContent.slice(0, 100),
      active: document.activeElement?.outerHTML.slice(0, 160), topic: location.search,
      recentReads: window.speedTrace.reads.slice(-8).map(row => row.name),
    }));
    throw new Error(`${kind} did not reach its endpoint: ${JSON.stringify(state)}`, { cause: error });
  }
  return page.evaluate(() => {
    const { action, endpoint, reads } = window.speedTrace;
    return { start: action.started, topic: action.topic, ms: endpoint - action.started,
      editorReadyEarly: Boolean(action.editorReadyEarly), editorStateSettled: Boolean(action.editorStateSettled),
      ...(action.kind === 'reader' ? {
        editorReadyMs: action.editorReady - action.started,
        openReads: reads.filter(r => r.started >= action.started && r.started <= Math.max(action.editorReady, endpoint)),
      } : {}),
      reads: reads.filter(r => r.started >= action.started && r.started <= endpoint) };
  });
}

export async function sample(browser, server, delayed = false) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(instrument, { instance: server.instance, actor: server.actor, delayed });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    return await samplePage(page, server, delayed);
  } finally { await context.close(); }
}

export async function samplePage(page, server, delayed, { keyboardJump = false } = {}) {
  await page.goto(server.origin + '/?topic=' + server.target_topic);
  const cold = await openTrace(page, server.target_topic, 'cold');
  const star = page.locator(`#outline a[data-dossier-id="${server.resident}"] .ol-dossier-words`);
  const resident = page.locator(`#messages .message-card[data-id="${server.resident}"]`);
  const passage = resident.locator(':scope > .message-preview .md-p').last();
  const topicLink = page.locator(`#outline a[data-topic-id="${server.medium_topic}"]`).first();
  const authored = page.getByRole('link', { name: 'Open the comparison topic', exact: true });
  await star.waitFor();
  await resident.waitFor();
  const coldStars = await settledStars(page, 0, true);
  // In the concurrent fixture the full rail can clip the resident star.
  // Return still has to land on and focus the exact same resident dossier.
  const jump = await action(page, 'jump', server.resident, keyboardJump ? star.locator('..') : star,
    { keyboard: keyboardJump });
  const reader = await action(page, 'reader', server.resident, passage);
  assert.equal(reader.editorStateSettled, true, 'the Reader completed its editor-state read');
  assert.equal(reader.editorReadyEarly, false, 'the Reader composer waited for its editor state');
  if (delayed) {
    assert.ok(reader.openReads.some(read => read.editorDelay === 80), 'the delayed Reader run held its editor state');
    return reader;
  }
  await page.locator('#reader-close').click();
  await page.locator('#reader[open]').waitFor({ state: 'detached' });
  const switched = await action(page, 'switch', server.medium, topicLink, { topic: server.medium_topic });
  const switchedOpen = await openTrace(page, server.medium_topic, 'switch');
  const switchStars = await settledStars(page, switched.start, false);
  await page.goBack();
  await page.waitForFunction(topic => new URLSearchParams(location.search).get('topic') === topic, server.target_topic);
  await authored.waitFor();
  await page.locator('body[data-ready=true]').waitFor();
  const link = await action(page, 'link', server.medium, authored, { topic: server.medium_topic });
  return { cold, coldStars, switchStars, jump, reader, switchedOpen, link };
}

function measureOpening({ instance, actor, topic, windowIds, outcome }) {
  const result = window.speedOpening = outcome
    ? { titlePainted: null, cardsAttached: null, navigationShown: null, firstCard: null, ready: null }
    : { topicReady: null, restoreStart: null, firstCard: null, ready: null };
  if (windowIds.length) {
    const storageKey = 'theseus-message-windows:' + JSON.stringify([instance, actor]);
    const layout = windowIds.map((id, index) => ({
      id, dossier: id, x: 24 + index * 410, y: 84,
      width: 390, height: 350, seen: Date.now(), folded: false,
    }));
    localStorage.setItem(storageKey, JSON.stringify({ [topic]: layout }));
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      if (this === localStorage && key === storageKey) result.restoreStart ??= performance.now();
      return getItem.apply(this, arguments);
    };
  }
  const shown = node => {
    if (!node || getComputedStyle(node).visibility !== 'visible') return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth
      && box.bottom > 0 && box.top < innerHeight;
  };
  const paint = () => {
    const cards = outcome ? '.outcome-topic-cards a.outcome-topic-card' : '#messages .message-card';
    if (outcome) {
      if (document.querySelector('#topic-title')?.textContent?.trim()) result.titlePainted ??= performance.now();
      if (document.querySelector(cards)) result.cardsAttached ??= performance.now();
      const navigation = document.querySelector('#topic-navigation');
      if (navigation && !navigation.hidden) result.navigationShown ??= performance.now();
      if (Array.from(document.querySelectorAll(cards)).some(shown)) result.firstCard ??= performance.now();
      if (document.body?.dataset.ready === 'true') result.ready ??= performance.now();
    } else {
      const topicReady = document.body?.dataset.ready === 'true' && !document.querySelector('#messages')?.inert;
      if (topicReady) result.topicReady ??= performance.now();
      const windows = windowIds.filter(id => shown(document.querySelector(
        `.message-window[data-window-message="${CSS.escape(id)}"] .message-card`))).length;
      const firstCard = windowIds.length ? windows > 0 : Array.from(document.querySelectorAll(cards)).some(shown);
      if (firstCard) result.firstCard ??= performance.now();
      if (windows === windowIds.length && topicReady) result.ready ??= performance.now();
    }
    const complete = outcome
      ? [result.titlePainted, result.cardsAttached, result.navigationShown, result.firstCard, result.ready]
          .every(mark => mark != null)
      : result.firstCard != null && result.ready != null;
    if (!complete) requestAnimationFrame(paint);
  };
  requestAnimationFrame(paint);
}

async function quietViews(page) {
  await page.waitForFunction(() => {
    const reads = window.speedTrace.reads;
    return reads.every(read => read.finished != null)
      && performance.now() - (reads.at(-1)?.finished ?? 0) >= 350;
  });
}

async function openingSample(browser, server, { windowIds = [], outcome = false } = {}) {
  const { instance, actor, target_topic: topic } = server;
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(instrument, { instance, actor });
    await context.addInitScript(measureOpening, { instance, actor, topic, windowIds, outcome });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(server.origin + (outcome ? '/?workspace=w' : '/?topic=' + topic));
    try {
      await page.waitForFunction(outcome => {
        const marks = window.speedOpening;
        return outcome
          ? [marks.titlePainted, marks.cardsAttached, marks.navigationShown, marks.firstCard, marks.ready]
              .every(mark => mark != null)
          : marks.firstCard != null && marks.ready != null;
      }, outcome);
    } catch (error) {
      const endpoint = await page.evaluate(() => ({
        ...window.speedOpening,
        topicReadyAttr: document.body.dataset.ready,
        feedCards: document.querySelectorAll('#messages .message-card').length,
        outcomeCards: document.querySelectorAll('.outcome-topic-cards a.outcome-topic-card').length,
        windows: [...document.querySelectorAll('[data-window-message]')].map(panel => ({
          id: panel.dataset.windowMessage, cards: panel.querySelectorAll('.message-card').length,
        })),
      }));
      throw Error(`Opening was incomplete: ${JSON.stringify({ windowIds, outcome, endpoint })}`, { cause: error });
    }
    const times = await page.evaluate(() => window.speedOpening);
    if (outcome) {
      const end = Math.max(times.firstCard, times.ready);
      await page.waitForFunction(end => window.speedTrace.reads
        .every(read => read.started > end || read.finished != null), end);
      const reads = await page.evaluate(end => window.speedTrace.reads
        .filter(read => read.started <= end)
        .map(({ name, started, finished, status }) => ({ name, started, finished, status })), end);
      const finishedReads = reads.filter(read => read.finished != null && read.finished <= times.firstCard);
      const burst = finishedReads.length ? Math.max(...finishedReads.map(read => read.finished)) : 0;
      return { ...times, burst, afterReads: Math.max(0, times.firstCard - burst), reads };
    }

    const cold = await openTrace(page, topic, 'cold');
    if (windowIds.length) {
      assert.ok(Number.isFinite(times.restoreStart) && times.restoreStart >= 0, 'window restore start was recorded');
      await quietViews(page);
    }
    const windowReads = await page.evaluate(({ ids, restoreStart }) => window.speedTrace.reads.filter(read =>
      read.name === 'topic_messages' && (restoreStart == null || read.started >= restoreStart) &&
      (ids.includes(read.args?.dossier_id) ||
        Array.isArray(read.args?.message_ids) && read.args.message_ids.some(id => ids.includes(id)))),
      { ids: windowIds, restoreStart: times.restoreStart });
    const reading = {
      opening: { ...times, burst: cold.burst_ms, topicFirstCard: cold.first_card_ms, topicReadyMs: cold.ready_ms, windowReads },
    };
    if (!windowIds.length) return reading;

    const before = await page.evaluate(() => window.speedTrace.reads.length);
    const update = await server.commitWindowEdit();
    await page.locator(`[data-floating-entry][data-id="${update.message_id}"]`)
      .getByText(update.body, { exact: true }).waitFor({ state: 'attached' });
    await quietViews(page);
    reading.commit = update.revision;
    reading.views = await page.evaluate(before => window.speedTrace.reads.slice(before), before);
    return reading;
  } finally {
    await context.close();
  }
}

export async function sampleWindowSpeed(browser, server) {
  assert.equal(new Set(server.window_roots).size, 3, 'three distinct same-topic window roots');
  const noWindows = await openingSample(browser, server);
  const withWindows = await openingSample(browser, server, { windowIds: server.window_roots });
  const outcome = await openingSample(browser, server, { outcome: true });
  return { noWindows, withWindows, outcome };
}

export async function sampleUnreadWindow(browser, server) {
  const { actor, instance, origin, unread_topic: topic, unread_root: root, unread_window_gesture: native } = server;
  assert.ok(topic && root, 'the fixture has an unread dossier for the window probe');
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(instrument, { instance, actor });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const panel = `[data-cross-topic-window="${topic}"][data-window-dossier="${root}"]`;
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    if (native) await server.markUnread();
    await page.goto(origin + '/?topic=' + server.target_topic);
    await ready();
    const railRow = `#outline .ol-own a[data-topic-id="${topic}"]`;
    const bubble = '.unread-count[data-lands="unread"]';
    const railBubble = page.locator(railRow + ' ' + bubble);

    async function open(selector, key = false) {
      const control = page.locator(selector);
      await control.scrollIntoViewIfNeeded();
      if (key) await control.focus();
      await quietViews(page);
      const priorURL = page.url();
      assert.equal(await page.locator(panel).count(), 0, 'the requested window is closed at the start');
      await page.evaluate(({ selector, key, cards }) => {
        window.speedTrace.endpoint = null;
        window.speedTrace.action = { kind: 'window', selector, cards, eventType: key ? 'keydown' : 'click' };
      }, { selector, key, cards: panel + ' .message-card' });
      if (key) await page.keyboard.press('Alt+Enter');
      else await control.click({ modifiers: ['Alt'] });
      await page.waitForFunction(() => window.speedTrace.endpoint != null);
      assert.equal(page.url(), priorURL, 'opening the window preserves the page');
      const reading = await page.evaluate(topic => {
        const { action, endpoint, reads } = window.speedTrace;
        return { started: action.started, firstCard: endpoint, reads: reads.filter(read =>
          read.started >= action.started && read.started <= endpoint &&
          (read.args?.topic_id === topic || read.args?.scope?.id === topic)) };
      }, topic);
      const snapshot = reading.reads.find(read => read.name === 'topic_messages' &&
        read.args.dossier_id === root && read.args.window_snapshot === true);
      assert.ok(snapshot?.finished <= reading.firstCard, 'the card came from the requested bounded snapshot');
      assert.equal(reading.reads.some(read => read.name === 'topic_unread' && read.args.window_target === true), native,
        'the native gesture resolves the unread dossier before opening it');
      return reading;
    }

    if (!native) {
      await page.getByRole('tab', { name: 'Agents', exact: true }).click();
      await page.locator('[data-team-actor=worker]').getByRole('button', { name: 'worker', exact: true }).click();
      const selector = `[data-agent-view=worker] [data-dossier="${root}"] a[href*="message="]`;
      return { reference: await open(selector) };
    }
    await railBubble.waitFor();
    const click = await open(railRow + ' ' + bubble);
    await server.markUnread();
    await page.goto(origin + '/?workspace=w');
    await ready();
    const outcomeRow = `a.outcome-topic-card[data-topic-id="${topic}"]`;
    await page.locator(outcomeRow + ' ' + bubble).waitFor();
    return { click, keyboard: await open(outcomeRow, true) };
  } finally { await context.close(); }
}
