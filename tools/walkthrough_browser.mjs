// Native input only. Never print Playwright diagnostics, DOM text, URLs or selectors.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { instrument } from './release_speed_probe.mjs';

const plan = JSON.parse(readFileSync(0, 'utf8'));
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const origin = new URL(plan.origin);
if (origin.hostname !== '127.0.0.1' || origin.protocol !== 'http:' || origin.origin !== plan.origin) throw Error();
let phase = 'launch', browser, context, page;
const moves = [];
const member = (key, value) => '[' + key + '="' + value + '"]';
const topicLink = id => '#outline a' + member('data-topic-id', id);
const starLink = id => '#outline a' + member('data-dossier-id', id);
const folderBox = id => '#outline .ol-folder' + member('data-folder-id', id);
const card = id => '#messages .message-card' + member('data-id', id);
const section = '#messages .reply-stack' + member('data-dossier', plan.card);
const composer = section + ' .card-reply-composer';
const editor = composer + ' textarea:not([readonly])';
const reply = 'Measuring the reply editor while typing a few words. '.repeat(4);

function observe() {
  const pending = window.walk = { requests: [], current: null, commits: [], errors: 0 };
  const send = window.fetch;
  window.fetch = async (url, init) => {
    const path = new URL(url, location.href).pathname;
    if (!['/api/view', '/api/command'].includes(path)) return send(url, init);
    const headers = new Headers(init.headers);
    const row = { seq: pending.requests.length + 1, start: performance.now(), end: null };
    headers.set('X-Replay-Request', String(row.seq));
    pending.requests.push(row);
    const before = speedTrace.reads.length;
    try {
      const result = send(url, { ...init, headers });
      const read = speedTrace.reads[before];
      const response = await result;
      if (read) {
        row.start = read.started;
        row.end = read.finished;
      }
      row.status = response.status;
      if (path === '/api/command') {
        const operation = JSON.parse(init.body).kind;
        response.clone().json().then(value => {
          if (value.status === 'committed') pending.commits.push({ operation, start: row.start });
        }).catch(() => {});
      }
      return response;
    } finally {
      row.end ??= performance.now();
      row.status ??= 0;
    }
  };
  const visible = el => {
    if (!el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = el.getBoundingClientRect();
    if (!(rect.width && rect.height && rect.top < innerHeight && rect.bottom > 0 && rect.right > 0 && rect.left < innerWidth)) return false;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowY === 'visible') continue;
      const box = parent.getBoundingClientRect();
      if (rect.top >= box.bottom || rect.bottom <= box.top) return false;
    }
    return true;
  };
  const shown = selector => Array.from(document.querySelectorAll(selector)).some(visible);
  const old = () => shown('#messages .message-card, .for-you-list-row, .topic-agents-list, .topic-knowledge-home');
  function matches(a) {
    if (a.topic) {
      if (new URLSearchParams(location.search).get('topic') !== a.topic) return false;
      return [...document.querySelectorAll('#messages .message-card[data-id]')].some(el =>
        a.ids.has(el.dataset.id) && visible(el) && (!a.focus || document.activeElement === el));
    }
    if (a.typing) return Boolean(document.querySelector(a.selector)?.value);
    if (a.sent) return [...document.querySelectorAll(a.selector)].some(el => visible(el) && el.textContent.includes(a.sent));
    if (a.absent) return !shown(a.absent) && shown(a.selector);
    return shown(a.selector);
  }
  const start = event => {
    const a = pending.current;
    if (!a || a.start != null || (a.typing ? 'keydown' : 'click') !== event.type) return;
    a.start = performance.now();
    if (a.cards) a.ids = new Set(a.cards);
    const frame = () => {
      if (pending.current !== a) return;
      const now = performance.now();
      a.first_frame_ms ??= now - a.start;
      if (matches(a)) a.first_card_ms ??= now - a.start;
      if (a.first_card_ms == null) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    setTimeout(() => {
      a.sample_ms = performance.now() - a.start;
      a.frame = matches(a) ? 'immediate_draw' : old() ? 'stale_old_view' : 'blank';
    }, 120);
  };
  document.addEventListener('click', start, true);
  document.addEventListener('keydown', start, true);
  pending.visible = visible;
  pending.matches = matches;
}

async function quiet(active = false) {
  await page.evaluate(async active => {
    const until = performance.now() + 24000;
    const settled = () => {
      const { current: a, requests, commits, matches } = walk;
      if (active && (a.start == null || !a.frame || a.first_card_ms == null || (!a.sent && !matches(a)) ||
          a.command && !commits.some(c => c.start >= a.start && c.operation === a.command))) return false;
      const last = Math.max(active ? a.start + a.first_card_ms : 0, ...requests.map(r => r.end ?? Infinity));
      return performance.now() - last >= 320;
    };
    while (!settled()) {
      if (performance.now() > until) throw Error('No stable endpoint');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }, active);
}

async function move(name, locator, target, action) {
  phase = name;
  if (!target.typing) {
    phase = name + "_visible";
    await locator.waitFor();
    phase = name + "_scroll";
    await locator.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    phase = name + "_trial";
    await locator.click({ trial: true });
  }
  phase = name + "_quiet";
  await quiet();
  phase = name;
  await page.evaluate(t => { walk.current = t; }, target);
  if (action) await action();
  else await locator.click();
  if (target.typing) await page.evaluate(() => { walk.current.typed = performance.now(); });
  await quiet(true);
  const value = await page.evaluate(() => {
    const { current: a, requests, visible } = walk;
    const finish = Math.max(a.start + a.first_card_ms, a.typed ?? 0, ...requests.map(r => r.end));
    const result = { start: a.start, stop: performance.now(), first_frame_ms: a.first_frame_ms,
      first_card_ms: a.first_card_ms, frame: a.frame, sample_ms: a.sample_ms, settled_ms: finish - a.start };
    if (a.topic) {
      const cards = [...document.querySelectorAll('#messages .message-card[data-id]')]
        .filter(el => a.ids.has(el.dataset.id) && visible(el)).map(el => el.dataset.id);
      result.visible_count = cards.length;
      result.linked_count = cards.filter(id => a.linked?.includes(id)).length;
      // Ordinals within the private plan, compared locally then dropped before export.
      if (!a.focus) result.slots = cards.map(id => a.cards.indexOf(id));
    }
    if (a.typing) result.typing_ms = a.typed - a.start;
    walk.current = null;
    return result;
  });
  moves.push({ name, ...value });
}

async function showDossier(id) {
  // In single-dossier mode the other sections remain in the DOM but hidden.
  // Select the existing dock row without changing the reader's preference.
  const row = page.locator('button' + member('data-open-dossier', id) + ':visible').first();
  const group = page.locator('#messages .reply-stack' + member('data-dossier', id));
  if (!await group.isVisible() && await row.count()) {
    await row.click();
    await group.waitFor();
    await quiet();
  }
}

async function navigate() {
  // Some readers open the outline with their own default stack folds.
  const toggle = page.locator('#messages .reply-stack' + member('data-dossier', plan.route) + ' > .stack-toggle');
  // Use authored, same-origin links so rail paging is outside switch timings.
  for (const [index, target] of plan.topics.entries()) {
    phase = 'dock_' + index;
    await showDossier(plan.route);
    const link = page.locator(card(plan.route) + ' a[href$="topic=' + target.topic + '"]').first();
    if (!await link.count()) {
      phase = 'links_' + index + '_' + await page.locator(card(plan.route)).count() + '_' +
        await page.locator(card(plan.route) + ' a').count();
      throw Error();
    }
    if (!await link.isVisible() && await toggle.isVisible()) {
      phase = 'expand_' + index;
      await toggle.click();
      await quiet();
    }
    await move('switch_' + index, link, target);
    if (index < plan.topics.length - 1) {
      phase = 'return_' + index;
      await page.locator(topicLink(plan.home) + ':visible').first().click();
      await link.waitFor({ state: 'attached' });
      await quiet();
    }
  }
  if (plan.topics.length) await move('return_from_switches', page.locator(topicLink(plan.home) + ':visible').first(),
    { topic: plan.home, cards: [plan.route, plan.card, plan.ask] });
}

async function gestures() {
  const folder = page.locator(folderBox(plan.folder) + ' > button.ol-folder-name');
  const entry = folderBox(plan.folder) + ' a' + member('data-topic-id', plan.filed);
  await move('open_folder', folder, { selector: entry });
  phase = 'close_folder';
  await folder.click();
  await page.locator(entry).waitFor({ state: 'hidden' });
  await move('reopen_folder', folder, { selector: entry });

  phase = 'locate_subject';
  await showDossier(plan.card);
  const subject = page.locator(card(plan.card));
  const head = subject.locator('.stack-head').first();
  await head.hover();
  const star = subject.locator('.stack-star[role=button]').first();
  await move('star', star, { selector: starLink(plan.card), command: 'message.star' });
  await move('star_here', page.locator(starLink(plan.card) + ' .ol-dossier-words').first(),
    { topic: plan.home, cards: [plan.card], focus: true });
  phase = 'locate_thumb';
  await head.hover();
  await move('thumb', subject.locator('button.reaction-first').first(),
    { selector: card(plan.card) + ' button.reaction-count[data-react=thumb][aria-pressed=true]', command: 'message.thumb' });
  phase = 'reply_button';
  await head.hover();
  const field = page.locator(editor);
  await move('reply', subject.locator(':scope > .message-preview .md-p').first(), { selector: editor + ':focus' });
  await field.click();
  await move('typing', field, { typing: true, selector: editor, command: 'draft.save' }, async () => {
    const started = performance.now();
    for (let i = 0; performance.now() - started < 12000; i++) {
      await page.keyboard.press(reply[i % reply.length]);
      await page.waitForTimeout(100);
    }
  });
  const words = await field.inputValue();
  if (!words || !reply.startsWith(words)) throw Error();
  await move('send', page.locator(composer + ' .compose-send:enabled').first(),
    { selector: section + ' .message-preview', sent: words.trim(), command: 'message.send' });
  const toggle = page.locator(section + ' > .stack-toggle');
  phase = 'fold_setup';
  for (let i = 0; i < 3 && await toggle.getAttribute('data-state') !== 'open'; i++) {
    await toggle.click();
    await quiet();
  }
  const state = await toggle.getAttribute('data-state');
  if (state !== 'open') throw Error();
  await move('fold', toggle, { selector: section + ' > .stack-toggle:not(' + member('data-state', state) + ')', command: 'stack.level' });
  const ask = '#messages .reply-stack' + member('data-dossier', plan.ask);
  const choice = ask + ' .dossier-cover button[data-option]';
  phase = 'verify_choices';
  await showDossier(plan.ask);
  const options = await page.locator(choice).evaluateAll(buttons => buttons.map(b => b.dataset.option));
  if (JSON.stringify(options) !== JSON.stringify(plan.options)) throw Error();
  await move('for_you', page.locator('.topic-header-wait:visible').first(),
    { selector: '.for-you-window .for-you-list-row' + member('data-dossier', plan.ask) });
  await page.locator('.for-you-window').getByRole('button', { name: 'Minimize', exact: true }).click();
  await move('answer', page.locator(choice).first(), { absent: choice, selector: ask, command: 'message.choose' });
  await move('star_elsewhere', page.locator(starLink(plan.other) + ' .ol-dossier-words').first(),
    { topic: plan.away, cards: [plan.other], focus: true });
  await move('agents', page.getByRole('tab', { name: /^Agents/ }).first(), { selector: '.topic-agents-list' });
  await move('knowledge', page.getByRole('tab', { name: /^Knowledge/ }).first(), { selector: '#topic-knowledge .knowledge-eyebrow, #topic-knowledge .knowledge-card-field, #topic-knowledge .knowledge-new-wiki, #topic-knowledge .knowledge-status' });
}

try {
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--disable-sync', '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  context = await browser.newContext({ viewport: { width: 1600, height: 960 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.route('**/*', route => new URL(route.request().url()).origin === plan.origin ? route.continue() : route.abort());
  await context.routeWebSocket('**/*', socket => {
    if (new URL(socket.url()).origin === plan.origin.replace('http:', 'ws:')) socket.connectToServer();
    else socket.close();
  });
  // Scope this substitution to the original probe's deliberate 25 ms view delay.
  const init = JSON.stringify({ instance: plan.instance, actor: plan.actor, delayed: false });
  await context.addInitScript({ content: '((setTimeout)=>(' + instrument.toString() + ')(' + init +
    '))(queueMicrotask);(' + observe.toString() + ')();' });
  page = await context.newPage();
  page.setDefaultTimeout(24000);
  phase = 'startup';
  await page.goto(plan.origin + '/?topic=' + plan.home);
  await page.locator('body[data-ready=true]').waitFor();
  await quiet();
  const close = page.locator('.for-you-window').getByRole('button', { name: 'Minimize', exact: true });
  if (await close.isVisible()) await close.click();
  const hide = page.locator('.for-you-window').getByRole('button', { name: 'Close window', exact: true });
  if (await hide.isVisible()) await hide.click();
  // Exercise the feed on both builds so the sample spans message cards
  // even when a topic would otherwise open on a selected cover alone.
  const feed = page.locator('.dock-view-button[data-view=feed][aria-pressed=false]:visible').first();
  if (await feed.count()) {
    phase = 'feed';
    await feed.click();
    await page.locator('.dock-view-button[data-view=feed][aria-pressed=true]:visible').first().waitFor();
    await quiet();
  }
  await page.locator(card(plan.route)).first().waitFor({ state: 'attached' });
  await navigate();
  await gestures();
  await quiet();
  const requests = await page.evaluate(() => walk.requests);
  process.stdout.write(JSON.stringify({ moves, requests }));
} catch {
  const diagnostics = page && await page.evaluate(route => {
    const a = window.walk?.current;
    const cards = [...document.querySelectorAll('#messages .message-card[data-id]')];
    const link = cards.find(el => el.dataset.id === route)?.querySelector('a[href*="topic="]');
    const group = link?.closest('.reply-stack');
    const flags = [link, link?.closest('.message-card'), group, document.querySelector('#messages')].flatMap(el => el
      ? [!!el.closest('[hidden]'), el.checkVisibility(), el.clientHeight, Math.round(el.getBoundingClientRect().top)] : [-1]);
    const geometry = cards.filter(el => !el.closest('[hidden]')).slice(0, 3).flatMap(el =>
      [el.checkVisibility(), el.offsetHeight, Math.round(el.getBoundingClientRect().top), walk.visible(el)]);
    return [document.querySelectorAll('.dock-view-button[data-view=feed][aria-pressed=true]').length,
      [...document.querySelectorAll('#messages .dossier-cover')].filter(walk.visible).length, ...geometry,
      document.querySelectorAll('button[data-open-dossier]').length,
      [...document.querySelectorAll('button[data-open-dossier]')].filter(el => el.dataset.openDossier === route && el.checkVisibility()).length,
      group?.hidden === true, !!group?.parentElement?.closest('[hidden]'), ...flags, group?.dataset.headOpen === 'false', !!group?.querySelector('.stack-toggle'),
      walk.requests.length, walk.requests.filter(r => !r.end).length, a?.topic === new URLSearchParams(location.search).get('topic'),
      cards.filter(el => a?.ids?.has(el.dataset.id)).length, cards.filter(walk.visible).length,
      cards.filter(el => a?.ids?.has(el.dataset.id) && walk.visible(el)).length, !!a, a?.start != null, a?.first_card_ms != null, !!a?.frame,
      !!a?.command && walk.commits.some(c => c.operation === a.command && c.start >= a.start),
      ...['#reader[open]', '#writing-body:focus', '.topic-header-wait','#messages .message-card', '#outline a[data-topic-id]', '.stack-star', 'button.reaction-first',
        '.card-reply-composer', 'button[data-option]', '.ol-for-you', '.for-you-window', '.for-you-window[data-folded=false]', 'dialog[open]',
        '#messages:not([hidden])', '#messages .message-card:not([hidden])', '#messages a[href*="topic="]', '#messages .message-preview a[href*="topic="]', '#messages a[href*="topic="]:not([hidden])'].map(s => document.querySelectorAll(s).length)];
  }, plan.route).catch(() => []);
  process.stdout.write(JSON.stringify({ failed: phase, diagnostics }));
  process.exitCode = 1;
} finally {
  try { await context?.close(); } finally { await browser?.close(); }
}
