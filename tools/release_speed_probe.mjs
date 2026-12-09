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
  const start = event => {
    const action = trace.action;
    if (!action || action.started != null || (event.type === 'keydown' && (action.kind !== 'reader' || event.key !== 'Enter'))) return;
    action.started = performance.now();
    const frame = () => {
      if (trace.action !== action) return;
      const card = document.querySelector(`#messages .message-card[data-id="${action.id}"]`);
      const body = document.querySelector('#reader[open] #source-body');
      const landed = action.kind === 'jump' ? visible(card) && document.activeElement === card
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
    await context.addInitScript(instrument, { ...server, close: undefined, delayed });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    return await samplePage(page, server, delayed);
  } finally { await context.close(); }
}

export async function archiveOpen(browser, server) {
  const { origin, actor, instance, archive_topic } = server;
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  try {
    await context.addInitScript(instrument, { actor, instance });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(origin + '/?topic=' + archive_topic);
    return await openTrace(page, archive_topic, 'cold');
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
