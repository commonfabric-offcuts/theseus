// Document-start observer shared by Chrome for Testing and the system WKWebView.
// Preserve only synthetic identifiers and counts. Never retain request bodies.
(async function observe({origin, boards, count, paired, delays, stress, exercise, width}) {
  if (window !== top || location.origin !== origin) return;
  const send = value => window.dossierSpeed ? window.dossierSpeed(value)
    : window.webkit.messageHandlers.speed.postMessage(value);
  const now = () => performance.now();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const [cold, next] = Object.keys(boards);
  const rows = [], openings = new Map();
  const begin = (topic, clicks) => {
    const row = {topic, clicks, reads: [], queued: [], marks: [], serial: 0, first: {}, filled: {}, width: innerWidth};
    rows.push(row);
    return row;
  };
  let current = begin(cold, 0), requested = false, interrupted = false, stressTarget, clicks = 0;
  const focused = document.hasFocus();
  const changed = () => {
    if (document.visibilityState !== 'visible' || focused !== document.hasFocus()) interrupted = true;
  };
  const visible = node => node && node.isConnected && node.getClientRects().length &&
    getComputedStyle(node).visibility === 'visible' && node.offsetHeight && node.offsetWidth;
  const whole = card => card.dataset.folded !== 'true' && card.dataset.earlier !== 'true' && visible(card);
  const headerBottom = () => Math.max(0, ...Array.from(document.querySelectorAll(
    '#main .topic-header, .topic-header-bar, .phone-header-controls')).filter(visible)
    .map(node => node.getBoundingClientRect().bottom));
  function reading(row, same = null) {
    const top = headerBottom(), bottom = innerHeight;
    let first = null;
    for (const card of document.querySelectorAll('#messages:not([inert]) .reply-stack[data-stack] > .stack-replies .message-card[data-id]')) {
      const id = card.dataset.id, root = card.closest('.reply-stack').dataset.stack;
      if (same && (same.id !== id || same.root !== root)) continue;
      if (!boards[row.topic].replies[root]?.includes(id) || !whole(card)) continue;
      const box = card.getBoundingClientRect();
      if (box.top < top || box.bottom > bottom || box.left < 0 || box.right > innerWidth ||
          box.height <= 0 || box.width <= 0) continue;
      if (first && same) return null;
      if (!first || box.top < first.top) first = {root, id, top: box.top, bottom: box.bottom,
        left: box.left, right: box.right, header: top};
    }
    return first;
  }
  const interacting = ['middle', 'typing'].includes(exercise);
  let interaction, field;
  async function position(row) {
    // Hold the real page before decode. A deliberate scroll changes the reading
    // position, so retain the queue snapshot and take a second baseline here.
    const root = boards[row.topic].roots.at(-3), id = boards[row.topic].replies[root][29];
    await frame();
    if (exercise === 'middle') {
      const card = document.querySelector('#messages .stack-replies .message-card[data-id="' + id + '"]');
      if (!card || !whole(card)) throw Error('Missing marked reply 30');
      card.scrollIntoView({block: 'center', behavior: 'instant'});
      await frame();
      const from = scrollY;
      for (let i = 0; i < 3; i++) {
        window.scrollBy({top: card.getBoundingClientRect().top - headerBottom() - 4, behavior: 'instant'});
        await frame();
      }
      row.scrolled = Math.abs(scrollY - from);
    } else {
      await send({typing: root});
      field = document.getElementById('reply-' + root + '-writing-body');
    }
    await sleep(200);
    await frame();
    const before = reading(row);
    if (!before || (exercise === 'middle' && before.id !== id)) throw Error('Wrong reading position');
    if (exercise === 'typing') {
      if (!field || !visible(field) || field !== document.activeElement || field.value !== 'typing' ||
          field.selectionStart !== 2 || field.selectionEnd !== 4) throw Error('Missing focused draft selection');
      row.typing = true;
    }
    for (const q of row.queued) q.resumed = before;
    row.resume = {at: now(), seq: ++row.serial, before};
  }
  function observePosition(row, drawn) {
    if (!row.queued.length || (interacting && !row.resume)) return;
    const seen = new Map();
    for (const q of row.queued) {
      const before = q.resumed ?? q.before;
      if (!before) { q.lost = true; continue; }
      if (!seen.has(before.id)) seen.set(before.id, reading(row, before));
      const current = seen.get(before.id);
      if (!current) { q.lost = true; continue; }
      q.peak = Math.max(q.peak, Math.abs(current.top - before.top));
      if (q.previous && drawn[q.root] && complete(row, q.root, drawn[q.root]))
        q.after ??= {...current, at: now()};
      q.previous = Boolean(drawn[q.root] && complete(row, q.root, drawn[q.root]));
      q.last = current;
    }
    if (exercise === 'typing' && (!field?.isConnected || field !== document.activeElement ||
        field.value !== 'typing' || field.selectionStart !== 2 || field.selectionEnd !== 4)) row.typing = false;
  }
  function complete(row, root, {ids, view}) {
    const {replies, defaults} = boards[row.topic], expected = defaults.views[root];
    const selected = replies[root].slice(-(expected === 'chat' ? count : 2));
    const recent = ids.filter(id => selected.includes(id));
    return (!paired || view === expected) && new Set(ids).size === ids.length &&
      ids.every(id => replies[root].includes(id)) && selected.every((id, i) => recent[i] === id);
  }
  // Every synthetic reply is plain text. Check its actual presentation,
  // independently of the mode saved on the surrounding section.
  function presentation(card) {
    const surface = card.querySelector(':scope > .chat-surface');
    if (!surface && !card.hasAttribute('data-chat-bubble')) return 'cards';
    if (visible(surface) && ['own', 'peer'].includes(card.dataset.chatBubble)) return 'chat';
    return 'incomplete';
  }
  function inspect(row) {
    const drawn = {};
    for (const section of document.querySelectorAll('#messages:not([inert]) .reply-stack[data-stack]')) {
      const root = section.dataset.stack, replies = boards[row.topic].replies[root];
      if (!replies || !visible(section)) continue;
      const cards = Array.from(section.querySelectorAll(':scope > .stack-replies .message-card[data-id]'))
        .filter(whole);
      const ids = cards.map(card => card.dataset.id);
      if (drawn[root]) throw Error('Duplicate mounted dossier');
      const view = section.dataset.view ?? null;
      if (paired && view !== boards[row.topic].defaults.views[root]) row.wrongView = true;
      const rendered = paired ? cards.map(presentation) : [];
      if (rendered.some(mode => mode !== view)) row.wrongView = true;
      drawn[root] = {ids, view, rendered};
      if (!ids.length) continue;
      row.first[root] ??= {at: now(), ...drawn[root]};
      if (complete(row, root, drawn[root])) row.filled[root] ??= {at: now(), ...drawn[root]};
    }
    observePosition(row, drawn);
    return drawn;
  }
  function snapshot(row, previous) {
    const drawn = inspect(row);
    const full = Object.keys(boards[row.topic].replies).every(root => drawn[root] && complete(row, root, drawn[root]));
    if (!full) return null;
    if (previous && JSON.stringify(previous.drawn) === JSON.stringify(drawn)) {
      row.candidate = previous;
      row.common = drawn;
      row.painted = now();
    }
    return {at: now(), drawn};
  }
  async function until(test) {
    const end = now() + 5000;
    while (!test()) {
      if (now() > end) throw Error('Mode-switch precondition timed out');
      await frame();
    }
  }
  async function press(node) {
    if (!node || node.disabled) throw Error('Missing or disabled native control');
    if (!node.closest('.message-menu-list')) node.scrollIntoView({block: 'center', inline: 'nearest'});
    await frame();
    const box = node.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (!node.contains(document.elementFromPoint(x, y))) throw Error('Covered native control');
    stressTarget = node;
    send({x, y});
    await until(() => !stressTarget);
  }
  async function switchTrial() {
    // Use a separate short topic. Fifty fully expanded long dossiers would
    // overflow the app's 300-record window and measure evictions instead.
    const {topic, roots} = stress, root = roots.at(-1);
    current = {reads: [], queued: [], marks: [], serial: 0};
    await press(document.querySelector('#outline a[data-topic-id="' + topic + '"]'));
    const mounted = () => Array.from(document.querySelectorAll('#messages:not([inert]) .reply-stack[data-stack]'))
      .filter(visible);
    const sections = () => mounted().filter(section => roots.includes(section.dataset.stack));
    const state = () => {
      const work = window[Symbol.for('theseus.topicWorkingSet')]();
      // Preserve duplicates and parentage for comparison with the host's seed.
      const drawn = mounted().map(section => ({
        root: section.dataset.stack,
        heads: Array.from(section.querySelectorAll(':scope > .message-card[data-id]')).filter(visible)
          .map(card => card.dataset.id),
        replies: Array.from(section.querySelectorAll(':scope > .stack-replies .message-card[data-id]'))
          .filter(whole).map(card => card.dataset.id),
      }));
      return {seeded: roots.length, loaded: roots.filter(id => work.loaded.includes(id)).length,
        painted: drawn.length, loaded_ids: work.loaded, drawn,
        runs: work.runs, gaps: work.gaps, pressure: work.pressure};
    };
    await until(() => sections().length && document.body.dataset.ready === 'true');
    const older = () => document.querySelector('button[data-window-gap="dossiers"]');
    while (sections().length < roots.length) {
      const before = sections().length;
      await until(() => older() && !older().disabled);
      await press(older());
      await until(() => sections().length > before);
    }
    const states = [state()];
    if (paired) {
      const target = () => sections().find(s => s.dataset.stack === root);
      const initial = target()?.querySelector('.stack-replies .message-card[data-id]');
      if (target()?.dataset.view !== 'cards' || !visible(initial) || presentation(initial) !== 'cards')
        throw Error('Wrong stress starting mode');
      for (const view of ['chat', 'cards']) {
        // The view choices live in a transient menu outside the section.
        const menu = target().querySelector(':scope > .stack-tools [data-tool="menu"]');
        menu?.focus({preventScroll: true});
        await press(menu);
        const choice = () => document.querySelector('.message-menu-list [data-dossier-view="' + view + '"]');
        await until(() => visible(choice()));
        const control = choice();
        const anchor = target().querySelector('.stack-replies .message-card[data-id]');
        if (!anchor) throw Error('Missing reply for switch anchor');
        // Keep the page fixed while picking from the floating menu.
        await frame();
        const id = anchor.dataset.id, top = anchor.getBoundingClientRect().top;
        await press(control);
        await until(() => target()?.dataset.view === view);
        await frame();
        const elapsed_ms = now() - current.clicked;
        const landed = target().querySelector('.stack-replies .message-card[data-id="' + id + '"]');
        if (!visible(landed) || presentation(landed) !== view) throw Error('Lost or mispainted reply on switch');
        const drift = Math.abs(landed.getBoundingClientRect().top - top);
        await sleep(350);
        await frame();
        const settled = target().querySelector('.stack-replies .message-card[data-id="' + id + '"]');
        if (!visible(settled) || target().dataset.view !== view) throw Error('Switch did not settle');
        states.push({...state(), view, rendered: presentation(settled), elapsed_ms,
          drift_px: Math.max(drift, Math.abs(settled.getBoundingClientRect().top - top))});
      }
    }
    changed();
    if (interrupted || current.queued.length) throw Error('Interrupted or unexpected fill in short dossiers');
    return states;
  }
  try {
    const key = 'aim-next.outline-open.' + JSON.stringify(['scale-1250', 'reader']);
    localStorage.setItem(key, JSON.stringify({every: true, marks: {}}));
    for (const name of ['focus', 'blur', 'visibilitychange']) window.addEventListener(name, changed);
    document.addEventListener('click', event => {
      clicks++;
      if (exercise === 'typing' && event.isTrusted && interaction && !current.resume) return;
      if (stressTarget && event.isTrusted && stressTarget.contains(event.target)) {
        current.clicked = now();
        stressTarget = null;
        return;
      }
      if (requested && event.isTrusted && event.target.closest('a[data-topic-id]')?.dataset.topicId === next) {
        current = begin(next, 1);
        requested = false;
      } else interrupted = true;
    }, true);
    window[Symbol.for('theseus.dossierMilestone')] = (topic, name, start, at) => {
      current.marks.push({topic, name, start, at, seq: ++current.serial});
    };
    window[Symbol.for('theseus.dossierFillQueued')] = (topic, root) => {
      const q = {topic, root, at: now(), seq: ++current.serial, peak: 0};
      current.queued.push(q);
      if (current.topic) q.before = reading(current);
    };
    // Agent identity and message edit histories are unrelated to defaults.
    const leaksHistory = value => value && typeof value === 'object' && Object.entries(value).some(
      ([key, item]) => (/history/i.test(key) && !/^(?:reply_to_)?author_history$|^edit_history/i.test(key)
        && item != null) || (key === 'after_seq' && 'view' in value) || leaksHistory(item));
    const dispatch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (body?.kind === 'performance.record') {
        for (const record of body.args.records) {
          if (record.kind === 'topic_open') openings.set(record.id, record);
        }
      }
      const endpoint = new URL(url, location.href).pathname;
      const view = endpoint === '/api/bootstrap' ? 'bootstrap' : endpoint === '/api/view' ? body?.name : null;
      if (!view) return dispatch(url, init);
      const {topic_id: topic, dossier_id: root, limit, cursor, exchange_layout: layout} = body?.args ?? {};
      const row = current;
      const read = {view, topic, root, limit, cursor, layout, held: 0};
      if (view === 'outline_star_pages') read.topic_ids = body.args?.topic_ids;
      row.reads.push(read);
      if (read.view === 'topic_opening' && delays[topic]) {
        const began = now();
        await sleep(delays[topic]);
        read.held = now() - began;
      }
      const fill = view === 'topic_messages';
      read.read_class = new Headers(init?.headers).get('X-AIM-Read-Class') || 'foreground';
      read.at = now();
      read.dispatch_seq = ++row.serial;
      const response = await dispatch(url, init);
      read.bytes = Number(response.headers.get('content-length'));
      read.status = response.status;
      const decode = response.json.bind(response);
      response.json = async () => {
        if (fill && interacting) await (interaction ??= position(row));
        const value = await decode();
        read.end = now();
        if (fill) read.decode_seq = ++row.serial;
        read.error = value?.error?.code;
        const page = value?.feed ?? value;
        if (view === 'outline_star_pages') {
          read.ids = page?.items?.map(item => item.topic_id);
          read.next_cursor = page?.next_cursor;
        } else if (Array.isArray(page?.items)) read.ids = page.items.map(item => item.id);
        if (read.view === 'topic_opening' && page?.dossiers) {
          read.open = page.counts.open;
          read.page = page.dossiers.map(d => ({root: d.root_id, cursor: d.message_cursor}));
          if (paired) read.defaults = {count: page.reply_count, revision: page.default_revision,
            default_view: page.default_view,
            views: Object.fromEntries(page.dossiers.map(d => [d.root_id, d.view])),
            rawHistory: Boolean(leaksHistory(value))};
        }
        return value;
      };
      return response;
    };
    const report = {rows, focused, agent: navigator.userAgent, timeOrigin: performance.timeOrigin,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, scale: devicePixelRatio};
    for (const topic of exercise ? [cold] : [cold, next]) {
      const until = now() + 20000;
      if (topic === next) {
        const link = document.querySelector('#outline a[data-topic-id="' + next + '"]');
        if (!link) throw Error('Missing switch link');
        link.scrollIntoView({block: 'nearest', inline: 'nearest'});
        const box = link.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        if (!link.contains(document.elementFromPoint(x, y))) throw Error('Clipped switch link');
        requested = true;
        send({x, y});
        while (requested && now() < until) await sleep(10);
        if (requested) throw Error('Missing trusted click');
      }
      const row = current;
      let pending, previous = null;
      do {
        await frame();
        if (document.body && !row.painted) previous = snapshot(row, previous);
        else if (row.painted && row.queued.length) inspect(row);
        row.record = Array.from(openings.values()).find(r => r.topic_id === topic);
        pending = !row.record || !row.painted || document.body?.dataset.ready !== 'true';
      } while (pending && now() < until);
      const settle = now() + 350;
      while (now() < settle) {
        await frame();
        if (row.queued.length) inspect(row);
      }
      row.final = inspect(row);
      row.working = window[Symbol.for('theseus.topicWorkingSet')]?.();
      changed();
      row.valid = !pending && !interrupted && openings.size === rows.length &&
        new URLSearchParams(location.search).get('topic') === topic &&
        innerWidth === width && innerHeight === 950 && report.scale === devicePixelRatio &&
        report.reduced === matchMedia('(prefers-reduced-motion: reduce)').matches &&
        document.querySelectorAll('link[rel=modulepreload]').length === 1;
      if (!row.valid) break;
    }
    if (stress && rows.length === 2 && rows.every(row => row.valid)) report.stress = await switchTrial();
    report.clicks = clicks;
    send({result: JSON.stringify(report)});
  } catch (error) {
    send({error: String(error)});
  }
})
