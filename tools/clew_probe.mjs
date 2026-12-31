// Each function sent to the browser is self-contained. No early Playwright-
// only injections: WebDriver and Chromium see exactly the same instrumentation.
export function weight(resources, side, stamp) {
  const prefix = '/b/' + stamp + '/';
  const bundle = resources.some(r => r.path === prefix + 'startup-app.mjs' ||
    (side === 'clew' && r.path.endsWith('/startup-app.mjs')) ||
    /^\/c\/startup-app\.[0-9a-f]{12}\.mjs$/.test(r.path));
  if (!['today', 'clew'].includes(side) || bundle !== (side === 'today')) {
    throw new Error('Invalid startup-app.mjs on ' + side + ' — discard the run');
  }
  // Only today's page serves content-named modules. Every response still
  // belongs to the fixture's expected build, including late imports.
  const entry = resources.some(r => r.path === prefix + 'app.mjs' ||
    (side === 'today' && /^\/c\/app\.[0-9a-f]{12}\.mjs$/.test(r.path)));
  if (!stamp || !entry || resources.some(r => r.stamp !== stamp ||
      (r.path.startsWith('/b/') && !r.path.startsWith(prefix)) ||
      (side === 'clew' && r.path.startsWith('/c/')))) throw new Error('Unexpected asset build');
  function sum(ext) {
    const entries = resources.filter(r => ext.test(r.path));
    if (!entries.length || entries.some(r => !Number.isFinite(r.bytes) || r.bytes <= 0)) {
      throw new Error('Missing cold script or style sizes');
    }
    return {requests: entries.length, bytes: entries.reduce((n, r) => n + r.bytes, 0)};
  }
  return {bundle, scripts: sum(/\.m?js$/), styles: sum(/\.css$/)};
}

export function installProbe({topic, link, box, card, fold, reader, side = 'today'}) {
  const now = () => performance.now();
  const mark = name => performance.mark('speedtest:' + name).startTime;
  const painted = callback => requestAnimationFrame(() => requestAnimationFrame(callback));
  const sized = node => node?.isConnected && node.getBoundingClientRect().height > 0 &&
    node.getBoundingClientRect().width > 0 && getComputedStyle(node).visibility === 'visible';
  const visible = node => {
    if (!sized(node)) return false;
    const r = node.getBoundingClientRect();
    return r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  };
  const cards = () => Array.from(document.querySelectorAll(card));
  const state = window.speedtest = {
    timeOrigin: performance.timeOrigin, hidden: document.hidden, keys: [], updates: [], folds: [], maxCards: 0, pictures: 0,
    maxLoaded: 0, samples: 0, viewport: [innerWidth, innerHeight, devicePixelRatio],
  };
  document.addEventListener('visibilitychange', () => { state.hidden ||= document.hidden; });
  window.addEventListener('error', e => { state.fault = e.message || 'script failure'; });
  window.addEventListener('unhandledrejection', () => { state.fault = 'unhandled rejection'; });
  let ids, pendingKey, pendingLive, pendingFold, run, operation, openingFrame = false;
  const sampleRecords = () => {
    const count = window[Symbol.for('theseus.topicWorkingSet')]?.()?.fullRecords;
    if (!Number.isSafeInteger(count) || count < 1) {
      state.fault = 'Missing retained message count';
      return;
    }
    state.loaded = count;
    state.maxLoaded = Math.max(count, state.maxLoaded);
    ++state.samples;
  };
  const responses = Response.prototype.json;
  Response.prototype.json = async function(...args) {
    const value = await responses.apply(this, args);
    if (state.press == null) return value;
    if (value?.kind === 'performance.record' && operation && value.operation_id === operation) {
      state.committed = value.status === 'committed' && value.recorded === true;
    }
    const feed = value?.feed ?? value;
    if (value?.topic_id === topic && value.feed?.items?.length && !ids) {
      state.answer = mark('opening-read-answered');
      ids = new Set(feed.items.map(m => m.id));
      state.returned = ids.size;
    }
    if (run?.gaps.size && Array.isArray(feed?.items)) {
      for (const item of feed.items) {
        const root = item.stack_position?.root_id ?? item.stack_position_ref;
        if (!root || root !== run.root || item.topic_id !== topic) continue;
        // A protected message may be new to the page but stay after closing.
        if (item.acts?.starred || item.question?.waiting_on?.includes(reader) ||
            (item.unread && item.author_id !== reader)) run.fetched.delete(item.id);
        else run.fetched.add(item.id);
      }
    }
    if (pendingLive && !pendingLive.id && Array.isArray(feed?.items)) {
      const message = feed.items.find(m => m.topic_id === topic && (m.body ?? m.preview)?.includes(pendingLive.body));
      if (message) Object.assign(pendingLive, {id: message.id, answer: now()});
    }
    return value;
  };
  const stringify = JSON.stringify;
  JSON.stringify = function(value, ...args) {
    if (state.press != null && value?.kind === 'performance.record') {
      // A failed Clew switch deliberately redacts its topic. Match only
      // after the target feed answered and keep the original receipt intact.
      const record = value.args?.records?.find(row => row.kind === 'topic_open' && (row.topic_id === topic ||
        (side === 'clew' && ids && row.page === 'clew' && row.opening === 'switch' &&
          row.outcome === 'failed' && row.topic_id === null)));
      if (record) {
        if (operation && operation !== value.operation_id) state.fault = 'Ambiguous opening receipt';
        state.record = record;
        operation = value.operation_id;
      }
    }
    return stringify.call(this, value, ...args);
  };
  document.addEventListener('pointerdown', e => {
    if (e.isTrusted && e.target.closest(link) && state.press == null) state.press = now();
  }, true);
  // The current app removes listeners owned by the outgoing page on a rail
  // switch. Attach the input and fold observers to the incoming page.
  function observeIncoming() {
    sampleRecords();
    let openedButton;
    state.opened = () => {
      if (!openedButton?.isConnected || openedButton.getAttribute('aria-expanded') !== 'true') {
        throw new Error('Opened fold was replaced or closed');
      }
      const path = [];
      for (let el = openedButton; el.parentElement; el = el.parentElement) {
        const index = Array.from(el.parentElement.children).indexOf(el);
        path.unshift(':nth-child(' + (index + 1) + ')');
      }
      return ':root > ' + path.join(' > ');
    };
    document.addEventListener('visibilitychange', () => { state.hidden ||= document.hidden; });
    window.addEventListener('error', e => { state.fault = e.message || 'script failure'; });
    window.addEventListener('unhandledrejection', () => { state.fault = 'unhandled rejection'; });
    document.addEventListener('pointerdown', e => {
      const button = e.target.closest(fold);
      if (e.isTrusted && button && state.shown != null) {
        const start = now();
        if (openedButton && button !== openedButton) state.fault = 'Closing a different fold';
        openedButton ??= button;
        const y = button.getBoundingClientRect().top;
        const shown = cards().filter(sized);
        const open = button.getAttribute('aria-expanded') === 'false';
        if (side === 'clew') {
          if (open) {
            const known = new Set(shown.map(n => n.dataset.id));
            const hidden = new Set();
            for (const n of runCards(button)) if (!known.has(n.dataset.id)) hidden.add(n.dataset.id);
            // Fetching a gap inserts fresh IDs after an already visible
            // opener. Only count inserts bracketed by the same original
            // messages. Never infer history from a new tail or a label.
            const gaps = new Map();
            for (const n of runCards(button)) {
              const gap = n.nextElementSibling;
              const right = gap?.nextElementSibling;
              if (gap?.matches('.history-gap') && gap.dataset.after === n.dataset.id && right?.matches(card)) {
                gaps.set(n.dataset.id, right.dataset.id);
              }
            }
            run = {known, hidden, gaps, root:button.dataset.root, fetched:new Set(), history:new Set()};
          } else if (!run || !rememberHistory(button, run)) state.fault = 'Missing history before refold';
        }
        pendingFold = {button, start, sameButton: button === openedButton, y, before: shown.length, open, run};
      }
    }, true);
    // Keep a single incident per affected arm, separate from invalid runs.
    // Do not save any text. The original node may have been replaced.
    const geometry = field => {
      const {x,y,width,height} = field.getBoundingClientRect();
      return {x,y,width,height,connected:field.isConnected,focused:document.activeElement === field,
        visibility:getComputedStyle(field).visibility};
    };
    let typed, clicked;
    document.addEventListener('pointerdown', e => {
      if (e.isTrusted && e.target.matches(box)) clicked = geometry(e.target);
    }, true);
    function incident(reason, key) {
      if (state.typingFailure) return;
      const current = document.querySelector(box);
      state.typingFailure = {kind:'typing', reason, key:key.index, clicked, before:key.before,
        after:geometry(key.field), replacement:current && current !== key.field ? geometry(current) : null};
    }
    // Unlike a failed driver command, a trusted keydown with no input
    // actually reached the field. Preserve that slot without inventing a paint.
    function missing() {
      if (!pendingKey) return;
      incident('missing', pendingKey);
      state.keys.push({start:pendingKey.start, missing:true, end:now()});
      pendingKey = null;
    }
    window.addEventListener('keyup', e => { if (e.isTrusted && e.key.length === 1) missing(); }, true);
    window.addEventListener('keydown', e => {
      if (state.answer != null && e.isTrusted && e.target.matches(box) && e.key.length === 1) {
        missing();
        pendingKey = {start:now(), index:state.keys.length + 1, field:e.target,
          before:geometry(e.target), expected:e.target.value + e.key};
        if (typed != null && e.target.value !== typed) incident('changed', pendingKey);
      }
    }, true);
    window.addEventListener('input', e => {
      if (!e.isTrusted || !e.target.matches(box)) return;
      if (!pendingKey || e.target !== pendingKey.field) {
        state.fault ??= 'input without matching keydown';
        return;
      }
      const key = pendingKey;
      pendingKey = null;
      if (key.index === 1) state.ready = mark('reply-box-ready');
      const value = e.target.value;
      if (value !== key.expected) incident('unexpected', key);
      typed = value;
      const sample = {start:key.start, input:now()};
      state.keys.push(sample);
      painted(() => {
        if (!e.target.value.startsWith(value)) incident('lost', key);
        else if (!visible(e.target)) incident('hidden', key);
        sample.ms = now() - key.start;
      });
    }, true);
  }
  function* runCards(button) {
    for (let n = button.nextElementSibling; n && !n.matches(fold); n = n.nextElementSibling) {
      if (n.matches(card) && n.dataset.id) yield n;
    }
  }
  function* historyCards(button, run) {
    // Stars and outstanding questions stay visible within a fold.
    let pastKnown = false, right;
    const inserted = [];
    const group = [...runCards(button)];
    // Clew keeps the three messages preceding unread mail (or the end).
    const unread = group.findIndex(n => n.matches('.unread:not(.taken)'));
    const keepFrom = (unread < 0 ? group.length : unread) - 3;
    const target = document.querySelector('#reply')?.dataset.replyTarget;
    for (const [i, n] of group.entries()) {
      const id = n.dataset.id;
      if (run.known.has(id)) {
        if (right === id) yield* inserted;
        inserted.length = 0;
        right = run.gaps.get(id);
        pastKnown = true;
      } else if (sized(n)) {
        if (!pastKnown || run.hidden.has(id)) yield n;
        else if (right && i < keepFrom && run.fetched.has(id) && id !== target) inserted.push(n);
      }
    }
  }
  function rememberHistory(button, run) {
    // Capture at first paint and again before refolding for late rows.
    let found = false;
    for (const n of historyCards(button, run)) {
      run.history.add(n.dataset.id);
      found = true;
    }
    return found;
  }
  function foldReady({button, open, run}) {
    if (!run) return !open || (sized(button.previousElementSibling) &&
      !button.previousElementSibling.classList.contains('stack-run-more'));
    const first = historyCards(button, run).next().value;
    if (open) return visible(first) && first.getBoundingClientRect().top >= button.getBoundingClientRect().bottom;
    // A moved or recreated message can still be laid out elsewhere.
    return !first && !cards().some(n => run.history.has(n.dataset.id) && sized(n));
  }
  const measureShift = (row, node, y) => {
    // Only live updates may reacquire a card by ID. Follow the original fold button.
    if (row.id && node.dataset.id) node = document.querySelector(card + '[data-id="' + node.dataset.id + '"]');
    if (!sized(node)) { row.lostAnchor = true; return; }
    row.endOffset = node.getBoundingClientRect().top - y;
    row.shift = Math.max(row.shift ?? 0, Math.abs(row.endOffset));
  };
  const checkContent = change => {
    if (change.button.getAttribute('aria-expanded') !== String(change.open)) state.fault = 'fold reverted';
    if (change.run && !foldReady(change)) state.fault = 'fold content reverted';
  };
  const settle = (row, node, y, change) => {
    measureShift(row, node, y);
    const end = now() + 1250;
    const sample = () => {
      measureShift(row, node, y);
      if (now() < end) requestAnimationFrame(sample);
      else {
        if (change?.run) checkContent(change);
        row.settled = true;
      }
    };
    requestAnimationFrame(sample);
  };
  // A folded first row makes scrollIntoView a no-op. Keep focus in the
  // editor and scroll back as a reader would, on both pages.
  state.reading = () => {
    const first = cards().find(sized);
    if (!first) throw new Error('No displayed message for reading');
    first.scrollIntoView({block:'center', behavior:'instant'});
  };
  state.arm = (body, typing) => {
    const field = document.querySelector(box);
    if (!sized(field)) throw new Error('Missing reply box before live update');
    if (typing && (document.activeElement !== field || !visible(field))) throw new Error('No focused reply box in view');
    if (!typing && visible(field)) throw new Error('Reply box still in view while reading');
    const anchor = typing ? field : cards().find(n => visible(n.querySelector('.message-words') ?? n));
    if (!visible(anchor)) throw new Error('No visible reading anchor');
    pendingLive = {body, typing, anchor, y: anchor.getBoundingClientRect().top, start: now()};
  };
  const changed = () => {
    if (!ids) return;
    if (state.shown != null) sampleRecords();
    const items = cards();
    state.maxCards = Math.max(state.maxCards, items.length);
    if (!openingFrame && !state.shown && items.some(n => ids.has(n.dataset.id) && visible(n))) {
      openingFrame = true;
      painted(() => {
        openingFrame = false;
        if (cards().some(n => ids.has(n.dataset.id) && visible(n))) {
          state.shown = mark('first-message-shown');
          observeIncoming();
        }
      });
    }
    if (pendingLive?.id) {
      const update = pendingLive;
      const node = items.find(n => n.dataset.id === update.id && sized(n) && n.textContent.includes(update.body));
      if (node) {
        pendingLive = null;
        painted(() => {
          if (!sized(node)) state.fault = 'live card disappeared';
          const row = {id: update.id, typing: update.typing, answer: update.answer,
            ms: now() - update.answer, start: update.start};
          state.updates.push(row);
          settle(row, update.anchor, update.y);
        });
      }
    }
    checkFold();
  };
  function checkFold() {
    const change = pendingFold;
    if (!change || change.button.getAttribute('aria-expanded') !== String(change.open)) return;
    if (!foldReady(change)) {
      // A style change can show or hide a card without another observed mutation.
      // Sample only while Clew is changing the history layout.
      if (change.run && change.frame == null) {
        change.frame = requestAnimationFrame(() => {
          change.frame = null;
          if (pendingFold === change) checkFold();
        });
      }
      return;
    }
    pendingFold = null;
    painted(() => {
      const row = {open: change.open, sameButton: change.sameButton, ms: now() - change.start, before: change.before,
          after: cards().filter(sized).length};
      checkContent(change);
      if (change.run && change.open) rememberHistory(change.button, change.run);
      state.folds.push(row);
      settle(row, change.button, change.y, change);
    });
  }
  new MutationObserver(changed).observe(document.body, {subtree: true, childList: true,
    attributes: true, attributeFilter: ['aria-expanded', 'hidden', 'data-id']});
  state.scroll = () => {
    let el = cards().find(sized)?.parentElement;
    while (el && !(el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) {
      el = el.parentElement;
    }
    el ??= document.scrollingElement;
    const distance = el.scrollHeight - el.clientHeight;
    if (distance <= 0) throw new Error('No scrollable history');
    const frames = [];
    let start, last;
    function step(t) {
      sampleRecords();
      start ??= t;
      if (last != null) frames.push(t - last);
      last = t;
      el.scrollTop = Math.round(distance * Math.min(1, (t - start) / 5000));
      if (t - start < 5000) requestAnimationFrame(step);
      else state.scrollResult = {frames, distance, moved: el.scrollTop, duration: t - start};
    }
    el.scrollTop = 0;
    requestAnimationFrame(step);
  };
  state.snapshot = () => {
    if (state.shown != null) sampleRecords();
    const {arm, reading, scroll, snapshot, opened, ...data} = state;
    if (pendingKey) data.fault ??= 'missing input at key ' + (state.keys.length + 1);
    if (window.stressHistory) data.stressRecords = window.stressHistory.messages.size;
    data.pictures = Array.from(document.images).filter(i => i.src.startsWith('blob:') && i.naturalWidth > 1).length;
    return data;
  };
}
