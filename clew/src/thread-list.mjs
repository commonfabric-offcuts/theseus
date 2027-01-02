import { faceTone, initials } from './face.mjs';
import { byHands, clearHands, handOf, heldGroups, nextForYou, nextHandCheck, stateLine, watchHands } from './thread-hands.mjs';
import { pieceFailed } from './recovery.mjs';
import { pagedThreads, railActions } from './menu-targets.mjs';
import { loadOverview, overview } from './overview-load.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { calendarHeadings } from '../../web/dossier-calendar.mjs';
import { watchDays } from '../../web/times.mjs';
import { glyph } from '../../web/glyphs.mjs';
import { typingField } from '../../web/writing-input.mjs';

export function threadPinCounts(pieces) {
  const counts = new Map();
  for (const pin of pieces) {
    if (!pin.root_id || pin.gone || pin.moved || pin.trashed) continue;
    counts.set(pin.root_id, (counts.get(pin.root_id) || 0) + 1);
  }
  return counts;
}

// Keep the existing Ask or unread node in place. The overview's optional
// preview remains the fourth child, including while a pin is added or lost.
function markThread(node, count) {
  const slot = node.children[2];
  const marked = slot.tagName !== 'STRONG';
  if (!count) {
    if (marked) slot.replaceWith(slot.firstElementChild);
    return;
  }
  const label = count === 1 ? 'Pinned' : count + ' pinned';
  if (marked) {
    const words = slot.lastElementChild.lastChild;
    if (words.data !== label) words.data = label;
    return;
  }
  const doc = node.ownerDocument;
  const flags = doc.createElement('div'), pin = doc.createElement('i');
  flags.className = 'thread-flags';
  pin.className = 'thread-pin';
  pin.append(glyph('pin', doc, 16), label);
  slot.replaceWith(flags);
  flags.append(slot, pin);
}

function badge(node) {
  const slot = node.children[2];
  return slot.tagName === 'STRONG' ? slot : slot.firstElementChild;
}

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
const sections = ['Done', 'Archived', 'Trash'];

export function shelfTotals(counts) {
  // Core's archived count includes the Done fold.
  const { done = 0, archived = 0, trashed = 0 } = counts ?? {};
  return { Done: done, Archived: Math.max(0, archived - done), Trash: trashed };
}

export function byDay(threads, now) {
  const heading = calendarHeadings(now), days = new Map();
  for (const row of threads) {
    const { group, showTime, ms } = heading(row.ms);
    if (!days.has(group)) days.set(group, { group, ms: ms ?? -1, items: [] });
    // Rank day headings by time. Within a day keep the reader's order,
    // including when a reply arrives in a thread lower down the list.
    days.get(group).items.push({ ...row, date: showTime || ms == null ? '' : date.format(ms) });
  }
  return [...days.values()].sort((a, b) => b.ms - a.ms);
}

// Additional lists belong to one visit. An arrival can replace the opening
// while a fold is loading. Never append a page to a different snapshot.
export function threadList(doc, signal, session, preview) {
  const full = doc.getElementById('all-threads'), days = doc.getElementById('day-list');
  const past = doc.getElementById('past-list');
  const topic = doc.getElementById('topic-list'), openRows = doc.getElementById('topic-active');
  const finished = doc.getElementById('topic-finished'), newThread = doc.getElementById('topic-new');
  const pastRows = doc.getElementById('topic-past');
  let focusPending = true, includeKept;
  const overviewPage = overview(doc, signal, paint);
  const page = doc.getElementById('clew');
  const nav = doc.getElementById('threads'), current = doc.getElementById('current-thread');
  const opened = new Map(), pages = new Map(), nodes = new Map();
  const next = doc.getElementById('next-for-you');
  const clear = doc.querySelectorAll('.hands-clear');
  let views, items, active, counts, more, nameOf, grouped, layout, pointer, keyboard, navigating;
  const schedule = watchHands(doc, signal, session.checkHands);
  let deferred = false;
  function rowAt(target) {
    return target?.closest?.('[data-thread-id], #current-thread');
  }
  // Keep both pointer and keyboard targets still across live refreshes.
  // On exit paint the newest model, never a queued intermediate update.
  function release() {
    if (deferred) queueMicrotask(paint);
  }
  // The opening may still be waiting for Keep or filed rows. A press
  // or edit anywhere in this visit takes precedence, even if its menu
  // has closed by the time the rows arrive.
  for (const type of ['click', 'input']) {
    doc.addEventListener(type, () => { focusPending = false; }, { signal, capture: true, once: true });
  }
  // Tab moves focus after keydown. Pane shortcuts move it synchronously.
  // A restored selection and the focus left by tapping a link are not holds.
  doc.addEventListener('keydown', event => {
    focusPending = false;
    navigating = /^(Tab|ArrowUp|ArrowDown|ArrowRight|ArrowLeft|Home|End)$/.test(event.key);
  }, { signal, capture: true });
  doc.addEventListener('keyup', () => { navigating = false; }, { signal, capture: true });
  doc.addEventListener('pointerdown', event => {
    focusPending = false;
    navigating = false;
    keyboard = null;
    if (event.pointerType !== 'mouse') pointer = null;
    release();
  }, { signal, capture: true });
  for (const host of [nav, days, openRows, next]) {
    host.addEventListener('pointerover', event => {
      if (event.pointerType === 'mouse') pointer = rowAt(event.target);
    }, { signal });
    host.addEventListener('pointerout', event => {
      if (event.pointerType !== 'mouse' || rowAt(event.relatedTarget) === pointer) return;
      pointer = null;
      release();
    }, { signal });
    host.addEventListener('focusin', event => {
      if (navigating) keyboard = rowAt(event.target);
    }, { signal });
    host.addEventListener('focusout', () => {
      keyboard = null;
      release();
    }, { signal });
  }
  let pins = new Map();
  // Late summaries update only the affected marks, never the row order,
  // keyboard focus or paging cursors. Newly opened folds use the same map.
  doc.getElementById('pins-rail').addEventListener('thread-pins', event => {
    const before = pins;
    pins = threadPinCounts(event.detail);
    if (!pins.size && !before.size) return;
    function patch(node, id) {
      if (pins.get(id) !== before.get(id)) markThread(node, pins.get(id));
    }
    if (current.firstChild) patch(current, session.threadRows.get(current)?.id);
    for (const [key, node] of nodes) {
      if (node.dataset.threadId && !key.includes('Trash:')) patch(node, node.dataset.threadId);
    }
  }, { signal });
  function element(key, tag) {
    if (!nodes.has(key)) nodes.set(key, doc.createElement(tag));
    return nodes.get(key);
  }
  // Bold can wrap a title above a held link. Measure before painting
  // any changes. Preserve the row height even when old facts disappear
  // and keep a one-line title from pushing its state out of the row.
  const fixed = new Set();
  function holdHeights(held, refilling) {
    if (!held.length && !refilling) {
      for (const node of fixed) {
        node.style.minHeight = node.style.maxHeight = '';
        node.style.overflow = '';
        node.firstChild.style.webkitLineClamp = '';
        node.removeAttribute('data-held');
      }
      fixed.clear();
      return;
    }
    const heights = [];
    for (const host of [nav, openRows, days]) {
      if (!refilling && !held.some(row => row.parentNode === host)) continue;
      for (const node of host.children) {
        if (fixed.has(node) || !session.threadRows.has(node)) continue;
        const { height, lineHeight } = doc.defaultView.getComputedStyle(node);
        if (parseFloat(height)) heights.push([node, height,
          node.firstChild.getBoundingClientRect().height <= parseFloat(lineHeight) + 1]);
      }
    }
    for (const [node, height, single] of heights) {
      if (single) node.firstChild.style.webkitLineClamp = '1';
      node.style.minHeight = node.style.maxHeight = height;
      node.style.overflow = 'clip';
      fixed.add(node);
    }
  }
  function link(row, key, wide = false) {
    // While composing a new thread the previous selection is a normal link.
    const away = session.away?.(views.topic.id, row.id);
    const selected = !away && row.id === active && !page.hasAttribute('data-new-thread');
    const node = selected && key === 'Open' && !wide ? current : element((wide === 'topic' ? 'topic:' : wide ? 'full:' : '') + key + ':' + row.id, 'a');
    if (key === 'Open') session.threadRows.set(node, row);
    if (node === current) node.tabIndex = -1;
    if (node !== current) {
      node.dataset.threadId = row.id;
      if (row.menuTarget) pagedThreads.set(node, row.menuTarget);
      else pagedThreads.delete(node);
      node.setAttribute('aria-keyshortcuts', 'Shift+F10');
      node.href = '/clew/?' + new URLSearchParams({ topic: views.topic.id, message: row.id });
    }
    if (!node.firstChild) {
      node.append(doc.createElement('span'), doc.createElement('small'), doc.createElement('strong'));
      if (node !== current) node.append(railActions(doc));
    }
    const slot = grouped && key === 'Open';
    const hand = slot ? row.hand : null;
    const mark = node.children[1], detail = badge(node);
    text(node.firstChild, row.title);
    // Update existing words in place. New labels and faces wait for
    // release. A count never borrows the time or portrait column.
    const held = fixed.has(node);
    if (held) node.setAttribute('data-held', row.waiting ? 'ask' : '');
    const showDetail = !held || !!detail.textContent;
    const showAway = away && (!held || node.hasAttribute('data-away'));
    const news = row.arrivals || (row.count ? row.count + ' new' : '');
    const agent = hand?.hands === 'theirs' && hand.who;
    if (slot) node.dataset.hands = hand?.hands ?? 'none';
    else delete node.dataset.hands;
    node.toggleAttribute('data-away', Boolean(showAway));
    if (agent && !away && (!held || mark.classList.contains('message-face'))) {
      mark.className = 'message-face';
      mark.dataset.tone = faceTone(agent);
      mark.setAttribute('aria-hidden', 'true');
      text(mark, initials(nameOf(agent)));
    } else {
      mark.className = '';
      delete mark.dataset.tone;
      mark.removeAttribute('aria-hidden');
      let when = row.date || row.time || '';
      if (!slot && !when && Number.isSafeInteger(row.ms)) {
        const { group, showTime } = calendarHeadings(Date.now())(row.ms);
        when = !showTime ? date.format(row.ms) : group === 'Today' ? clock.format(row.ms) : group;
      }
      text(mark, showAway ? 'in its own window' : slot ? '' : when);
    }
    const owned = hand && hand.hands !== 'none';
    detail.classList.toggle('ask', Boolean(showDetail && !owned && row.waiting));
    if (!showDetail) text(detail, '');
    else if (hand?.hands === 'theirs' && !agent) {
      if (!detail.lastElementChild) {
        const extra = doc.createElement('i');
        extra.className = 'sr-only';
        extra.textContent = ', no one has picked it up yet';
        detail.replaceChildren('Sent', extra);
      }
    } else text(detail, owned ? stateLine(hand, nameOf) :
      row.waiting ? 'Ask' : news);
    if (pins.size || detail !== node.children[2]) markThread(node, key !== 'Trash' && pins.get(row.id));
    if (wide) {
      if (selected) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    node.classList.toggle('fresh', row.count > 0);
    return node;
  }
  function heading(label, count, expanded, wide = false) {
    const button = element((wide ? 'full-heading:' : 'heading:') + label, 'button');
    if (!button.firstChild) {
      button.type = 'button';
      button.className = 'rail-heading';
      button.dataset.group = label;
      button.append(doc.createTextNode(label), doc.createElement('small'));
    }
    text(button.lastChild, String(count));
    button.setAttribute('aria-expanded', String(expanded));
    return button;
  }
  function pager(group, wide = false) {
    const button = element((wide === 'topic' ? 'topic-more:' : wide ? 'full-more:' : 'more:') + group, 'button');
    button.type = 'button';
    button.className = 'rail-more';
    button.dataset.more = group;
    const page = pages.get(group);
    button.disabled = !!page?.loading;
    text(button, page?.error ? 'Couldn’t load threads. Retry' : page?.loading ? 'Loading…' : wide === 'topic' ? 'More' : 'More threads');
    return button;
  }
  let flatTopic;
  function awaitingKeptRows() {
    return includeKept && !active && !openRows.querySelector('a[data-thread-id]');
  }
  function showTopic(all, groups, hasMore, totals, holdingRows) {
    topic.hidden = !!active;
    if (active) return;
    // On a new visit the sparse opening omits Keep rows. Wait for the
    // inclusive order before exposing tap targets that would move.
    if (awaitingKeptRows() && pages.get('Open')?.loading) {
      finished.hidden = newThread.hidden = true;
      reconcile(openRows, [pager('Open', 'topic')]);
      return;
    }
    // The plain topic follows page order, which can differ from the
    // calendar. Keep its own slots across arrivals and ownership changes.
    if (grouped) flatTopic = undefined;
    else flatTopic = holdingRows && flatTopic ? heldGroups(flatTopic, all) : [{ items: [...all.values()] }];
    const rows = [];
    for (const { group, items } of flatTopic ?? groups) {
      if (grouped) {
        const title = element('topic-heading:' + group, 'h2');
        text(title, group);
        rows.push(title);
      }
      for (const row of items) rows.push(link(row, 'Open', 'topic'));
    }
    const empty = !rows.length && !hasMore;
    if (hasMore) rows.push(pager('Open', 'topic'));
    finished.hidden = !empty || !(totals.Done || totals.Archived);
    newThread.hidden = !empty || doc.getElementById('new-thread').hidden;
    reconcile(openRows, rows);
    const past = [];
    if (empty) for (const group of ['Done', 'Archived']) {
      if (!totals[group]) continue;
      const title = element('topic-heading:' + group, 'h2');
      text(title, group);
      past.push(title);
      if (!pages.has(group)) void load(group, true);
      const shelf = pages.get(group);
      for (const row of shelf.rows) past.push(link(row, group, 'topic'));
      if (shelf.next != null || shelf.loading || shelf.error) past.push(pager(group, 'topic'));
    }
    reconcile(pastRows, past);
    if (focusPending && !pages.get('Open')?.loading) {
      const prior = session.closed?.focus;
      const target = prior && [...topic.querySelectorAll('a')].find(node => node.dataset.threadId === prior);
      if (!target && prior && [...pages.values()].some(page => page.loading)) return;
      focusPending = false;
      navigating = false;
      if (!page.hasAttribute('data-new-thread') && full.hidden && !typingField(doc.activeElement) &&
          !doc.querySelector('dialog[open], [role=menu]:not([hidden]), [aria-modal=true]:not([hidden])'))
        (target || openRows.querySelector('a, button') || newThread).focus({ preventScroll: true });
    }
  }
  function showNext(row) {
    next.hidden = !row;
    const link = next.lastElementChild;
    text(next.children[1], row?.title || '');
    if (row) {
      link.dataset.threadId = row.id;
      link.href = '/clew/?' + new URLSearchParams({ topic: views.topic.id, message: row.id });
    } else {
      delete link.dataset.threadId;
      link.removeAttribute('href');
    }
  }
  // A slot beyond a fresh page boundary can still be open. Keep its
  // link, never a previous holder, Ask, unread count or preview.
  function slotOnly({ id, title, time, ms, newest }) {
    return { id, title, time, ms, newest, count: 0 };
  }
  function paint() {
    if (!views || signal.aborted) return;
    const visible = [], shelves = [], expanded = pages.get('Open');
    const extra = expanded?.replace ? [] : expanded?.rows ?? [];
    const all = new Map((includeKept && extra.length ? [] : items).map(item => [item.id, item]));
    for (const row of extra) {
      const old = all.get(row.id);
      if (!old) all.set(row.id, row);
      else all.set(row.id, { ...old, hand: row.hand, count: row.count, arrivals: '' });
    }
    // Only confirmed rows can supply a suggested destination or timer.
    const hands = byHands(all.values());
    const suggestion = hands && nextForYou(all.values(), active);
    schedule(nextHandCheck(all.values(), Date.now()));
    // During a refill, keep the last painted rows where they are.
    // The new opening always wins. After a failure retain only links,
    // including on Retry, until a successful page supplies fresh facts.
    const refilling = expanded?.replace && !expanded.unconfirmed;
    if (expanded?.replace && layout) {
      const pending = [];
      for (const group of layout) for (const row of group.items) {
        if (all.has(row.id)) continue;
        if (refilling) all.set(row.id, row);
        else {
          const slot = slotOnly(row);
          all.set(row.id, slot);
          pending.push(slot);
        }
      }
      if (hands && pending.length) hands.push({ group: 'Additional threads', items: pending });
    }
    const hasMore = expanded ? expanded.next != null || expanded.loading || expanded.error : more;
    const focused = keyboard === doc.activeElement ? keyboard : null;
    const targets = [pointer, focused].filter(node => node?.isConnected && session.threadRows.has(node) &&
      !node.closest('[hidden]'));
    // A cursor on the last loaded page leaves every displaced slot
    // unresolved. The grouped order can put one above the held target.
    // A completed refill without a cursor wins over the opening cursor.
    if (hasMore && layout && targets.length) {
      for (const group of layout) for (const row of group.items) {
        if (!all.has(row.id)) all.set(row.id, slotOnly(row));
      }
    }
    const held = targets.filter(node => all.has(session.threadRows.get(node).id));
    // An insertion or change in another group can move this target too.
    // Switching to or from calendar headings also moves the held row.
    const holdingRows = Boolean(layout && (held.length || refilling));
    holdHeights(held, refilling);
    deferred = holdingRows;
    if (deferred) {
      layout = heldGroups(layout, all);
    } else {
      grouped = !!hands;
      layout = hands || byDay(all.values(), Date.now());
    }
    const go = next.lastElementChild;
    if ((focused === go || pointer === go) && all.has(go.dataset.threadId)) deferred = true;
    else showNext(suggestion);
    for (const { group, items: rows } of layout) {
      const show = opened.get(group) ?? (grouped || group === 'Today' || group === 'Yesterday' || rows.some(row => row.id === active));
      visible.push(heading(group, rows.length, show));
      if (show) for (const row of rows) visible.push(link(row, 'Open'));
    }
    if (hasMore) visible.push(pager('Open'));
    const note = grouped && !hasMore && all.size ? clearHands(all.values()) : undefined;
    for (const node of clear) {
      // Do not insert a banner above a held target. If the old banner
      // becomes false, remove its words immediately but reserve its space.
      const holding = refilling || held.some(row => node.parentNode.contains(row));
      node.style.visibility = holding && note === undefined ? 'hidden' : '';
      if (!holding) node.hidden = note === undefined;
      if (!holding || note !== undefined) text(node.lastElementChild, note || '');
    }
    const totals = shelfTotals(counts);
    showTopic(all, layout, hasMore, totals, holdingRows);
    let first = true;
    for (const group of sections) {
      if (!totals[group]) continue;
      const show = !!opened.get(group);
      const button = heading(group, totals[group], show);
      button.classList.toggle('first-past', first);
      first = false;
      visible.push(button);
      const page = pages.get(group), rows = page?.rows ?? [];
      const more = page?.next != null || page?.loading || page?.error;
      if (!full.hidden) shelves.push({ group, count: totals[group], show, rows, more });
      if (!show) continue;
      for (const row of rows) visible.push(link(row, group));
      if (more) visible.push(pager(group));
    }
    reconcile(nav, visible);
    if (!full.hidden) overviewPage.draw({
      title: views.topic.title, total: Math.max(counts?.open_dossiers ?? counts?.open ?? 0, all.size),
      groups: layout, grouped, held: holdingRows, more: hasMore, shelves,
    }, { element, text, link, pager, heading, reconcile });
    // A long visit can see many more rows than are still in the feed.
    for (const [key, node] of nodes) if (!node.parentNode) nodes.delete(key);
  }
  function reconcile(nav, visible) {
    // Keep focused controls and the selected line's measurement node stable.
    const keep = new Set(visible), focus = doc.activeElement;
    // A filing receipt can remove the focused link before its command
    // callback runs. Pick its surviving neighbour in the same list.
    let replacement;
    if (focus?.parentNode === nav && !keep.has(focus) && session.threadRows.has(focus)) {
      const prior = [...nav.children], index = prior.indexOf(focus);
      const survives = node => keep.has(node) && session.threadRows.has(node);
      replacement = prior.slice(index + 1).find(survives) || prior.slice(0, index).reverse().find(survives) ||
        visible.find(node => session.threadRows.has(node)) || (!newThread.hidden && !topic.hidden ? newThread : doc.getElementById('new-thread'));
    }
    for (const node of [...nav.children]) if (!keep.has(node)) node.remove();
    let before = nav.firstElementChild;
    for (const node of visible) {
      if (before !== node) nav.insertBefore(node, before);
      before = node.nextElementSibling;
    }
    if (replacement) replacement.focus();
    else if (focus?.isConnected && nav.contains(focus) && focus !== doc.activeElement) focus.focus({ preventScroll: true });
  }
  // A refresh starts from the new cursor, but keeps the entire visible
  // snapshot until all previously requested pages can be swapped together.
  // In particular, a focused row may cross the first page boundary.
  async function load(group, refresh = false) {
    const last = pages.get(group);
    if (last?.loading && !refresh) return;
    const replace = refresh || last?.replace;
    const depth = last?.depth ?? 0;
    const page = { rows: last?.rows ?? [], next: last?.next, loading: true, depth,
      replace, unconfirmed: last?.unconfirmed };
    pages.set(group, page);
    if (!refresh) paint();
    try {
      const { listPage } = await loadOverview().catch(error => {
        if (!refresh && pages.get(group) === page) pieceFailed('Threads', signal, { group });
        throw error;
      });
      if (signal.aborted || pages.get(group) !== page) return;
      const read = async (name, args) => {
        const opening = name === 'topic_open_dossiers' && args.cursor == null && awaitingKeptRows();
        return checkedView(await session.api.view(name, args, {
          signal, readClass: opening ? 'foreground' : 'background',
        }), session.bootstrap.instance_id);
      };
      const rows = replace ? [] : [...page.rows];
      let next = !replace && page.next != null ? page.next : group === 'Open' && !includeKept ? views.threadCursor : null;
      let loaded = replace ? 0 : depth;
      do {
        const result = await listPage(read, views.topic.id, group, next, data => preview(data, session.bootstrap.actor),
          !active && (group === 'Done' || group === 'Archived') ? 10 : 24, includeKept, handOf);
        if (signal.aborted || pages.get(group) !== page) return;
        rows.push(...result.rows);
        next = result.next;
        loaded++;
      } while (next != null && loaded < depth);
      pages.set(group, { rows, next, depth: loaded });
    } catch {
      if (signal.aborted || pages.get(group) !== page) return;
      page.error = true;
      page.unconfirmed = replace;
      page.loading = false;
    }
    paint();
  }
  function toggle(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const { group, more } = button.dataset;
    if (more) return void load(more);
    if (!group) return;
    const show = button.getAttribute('aria-expanded') !== 'true';
    opened.set(group, show);
    if (show && sections.includes(group) && !pages.has(group)) void load(group);
    else paint();
  }
  full.addEventListener('toggle', () => {
    if (full.hidden) for (const [key, node] of nodes) if (!node.parentNode) nodes.delete(key);
  }, { signal });
  for (const host of [nav, days, past, topic]) host.addEventListener('click', toggle, { signal });
  doc.addEventListener('clew-windows', paint, { signal });
  const composing = new MutationObserver(paint);
  composing.observe(page, { attributes: true, attributeFilter: ['data-new-thread'] });
  const stop = watchDays({ doc, win: doc.defaultView, repaint: paint });
  signal.addEventListener('abort', () => {
    composing.disconnect();
    stop();
    showNext(null);
    for (const node of clear) {
      node.hidden = true;
      node.style.visibility = '';
    }
    topic.hidden = true;
    openRows.replaceChildren();
    pastRows.replaceChildren();
    nav.replaceChildren();
    nav.before(current);
    holdHeights([], false);
    current.replaceChildren();
    current.removeAttribute('title');
  }, { once: true });
  return (next, rows, id, displayName) => {
    nameOf = displayName;
    const changed = views !== next;
    views = next;
    active = id;
    items = rows;
    counts = views.threadCounts;
    const kept = counts?.open_dossiers > counts?.open;
    if (kept !== includeKept) pages.delete('Open');
    includeKept = kept;
    more = views.threadCursor != null;
    overviewPage.sync(active);
    if (changed) {
      const totals = shelfTotals(counts);
      for (const group of pages.keys()) {
        if (group === 'Open' ? more || includeKept : (opened.get(group) || !active) && totals[group])
          void load(group, true);
        else pages.delete(group);
      }
      if (includeKept && !pages.has('Open')) void load('Open', true);
    }
    paint();
    // The selected row and the divider describe the same open visit.
    // A count can arrive after paint, without a new list or a new card.
    const row = rows.find(item => item.id === id);
    return count => {
      if (rows !== items || !row || row.waiting) return;
      row.arrivals = count + ' new';
      if (!current.parentNode || (grouped && row.hand?.hands !== 'none') || page.hasAttribute('data-new-thread')) return;
      const detail = badge(current);
      if (!fixed.has(current) || detail.textContent) text(detail, row.arrivals);
    };
  };
}
