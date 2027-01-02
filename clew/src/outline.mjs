import { railActions } from './menu-targets.mjs';
import { mountNewTopic } from './new-topic.mjs';
import { mountOutcomes } from './outcomes.mjs';
import { topicList } from './topic-list.mjs';

const get = id => document.getElementById(id);
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

function makeLink(id) {
  const link = document.createElement('a');
  link.href = '/clew/?' + new URLSearchParams({ topic: id });
  link.dataset.topicId = id;
  link.append(document.createElement('span'), railActions(document), document.createElement('small'));
  return link;
}

function describe(link, item) {
  const counts = item.wait_counts;
  const asks = counts ? counts.questions + counts.to_accept : item.rail_badges?.asks;
  const badge = asks > 0 ? 'Ask' : item.unread > 0 ? String(item.unread) : '';
  text(link.firstChild, item.title);
  text(link.lastChild, badge);
  link.lastChild.classList.toggle('ask', asks > 0);
  link.classList.toggle('fresh', !!badge);
  link.dataset.unread = String(item.unread ?? 0);
  link.toggleAttribute('data-conversation', item.kind === 'conversation');
  if (item.kind === 'conversation') link.removeAttribute('aria-keyshortcuts');
  else link.setAttribute('aria-keyshortcuts', 'Shift+F10');
}

// Only measure the name under the pointer. Rows are reused, and a live edit or
// resize can change whether the text fits without moving the pointer.
function railTips(signal) {
  const page = get('clew');
  let row;
  function update() {
    if (!row) return;
    const label = row.firstElementChild;
    if (!label?.isConnected || !label.clientWidth) return point(null);
    if (label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight) {
      row.title = label.textContent;
    } else row.removeAttribute('title');
  }
  const size = new ResizeObserver(update), words = new MutationObserver(update);
  function point(next) {
    if (row === next) return;
    size.disconnect();
    words.disconnect();
    row?.removeAttribute('title');
    row = next;
    page.toggleAttribute('data-rail-hover', !!row);
    if (!row) return;
    if (row.firstElementChild) size.observe(row.firstElementChild);
    words.observe(row, { childList: true, characterData: true, subtree: true });
    update();
  }
  for (const rail of [get('outline'), get('thread-panel'), get('all-threads')]) {
    rail.addEventListener('pointerover', event => {
      if (event.pointerType !== 'touch') point(event.target.closest('a[data-topic-id], a[data-thread-id], #current-thread'));
    }, { signal });
    rail.addEventListener('pointerleave', () => point(null), { signal });
  }
  signal.addEventListener('abort', () => point(null), { once: true });
}

// Measure the first painted line, even when the title wraps.
function firstLine(node) {
  if (!node?.firstChild) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  // WebKit can give each word its own fragment on the same line.
  let line;
  for (const rect of range.getClientRects()) {
    if (!rect.width) continue;
    if (!line) line = { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    if (rect.top > line.y) break;
    line.left = Math.min(line.left, rect.left);
    line.right = Math.max(line.right, rect.right);
  }
  return line;
}

function route(from, y, turn, top, to) {
  const start = 'M' + from + ' ' + y;
  const radius = Math.max(0, Math.min(9, Math.abs(top - y) / 2, turn - from, to - turn));
  const bend = Math.sign(top - y) * radius;
  return start + ' H' + (turn - radius) +
    ' Q' + turn + ' ' + y + ' ' + turn + ' ' + (y + bend) + ' V' + (top - bend) +
    ' Q' + turn + ' ' + top + ' ' + (turn + radius) + ' ' + top + ' H' + to;
}

// The browser can move a sticky row between scroll events. Keep its arm
// in the row, and clip the two fixed vertical strokes at the moving bend.
function titleArm(id, signal) {
  const arm = document.createElement('div');
  arm.className = 'title-arm';
  arm.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.id = id + '-arm';
  svg.append(path);
  arm.append(svg, document.createElement('span'), document.createElement('span'));
  signal.addEventListener('abort', () => arm.remove(), { once: true });
  return geometry => {
    if (!geometry) return arm.remove();
    const { row, box, x, y, turn, railY, bend, radius } = geometry;
    const dir = id === 'thread' ? 1 : -1;
    const local = turn - box.left, middle = y - box.top;
    const d = 'M' + (x - box.left) + ' ' + middle + ' H' + (local - dir * radius) +
      ' Q' + local + ' ' + middle + ' ' + local + ' ' + (middle + bend);
    if (path.getAttribute('d') !== d) path.setAttribute('d', d);
    arm.style.setProperty('--turn', turn + 'px');
    arm.style.setProperty('--joint', (middle + bend) + 'px');
    arm.style.setProperty('--rail', (railY - bend) + 'px');
    // The held copy paints over the left gutter. Give the topic arm the
    // same sticky origin as the header, above both opaque backgrounds.
    if (id === 'topic') {
      if (arm.nextSibling !== row) row.before(arm);
    } else if (arm.parentNode !== row) row.append(arm);
  };
}

// Measure both paths together without touching message rows.
function connector(rail, signal) {
  const line = get('topic-line'), title = get('topic-title'), outcome = get('outcomes');
  const thread = get('thread-line'), name = get('thread-title'), active = get('current-thread');
  const panel = get('thread-panel'), pinRail = get('pins-rail');
  const held = get('held'), heldTitle = held.querySelector('.held-title span');
  const normalLine = get('topic-connector'), heldLine = get('held-connector');
  const draft = get('new-thread-title'), writing = get('writing-thread');
  const header = title.closest('header'), inline = get('thread-head');
  const drawTopic = titleArm('topic', signal), drawThread = titleArm('thread', signal);
  let current, frame;
  // The topic rail is on the left, the thread rail on the right. Each
  // rail keeps its half of the bend in fixed viewport coordinates.
  function toTitle(row, x, y, turn, railX, railY, prefix = '') {
    const radius = Math.max(0, Math.min(9, Math.abs(y - railY) / 2, Math.abs(x - turn), Math.abs(railX - turn)));
    const bend = Math.sign(railY - y) * radius;
    const corner = ' Q' + turn + ' ' + railY + ' ';
    const d = row === header
      ? prefix + 'M' + railX + ' ' + railY + ' H' + (turn - radius) + corner + turn + ' ' + (railY - bend)
      : 'M' + turn + ' ' + (railY - bend) + corner + (turn + radius) + ' ' + railY + ' H' + railX;
    return { d, arm: { row, box: row.getBoundingClientRect(), x, y, turn, railY, bend, radius } };
  }
  function topicPath() {
    const summary = current === get('outcome-name');
    const row = current?.getBoundingClientRect(), box = rail.getBoundingClientRect();
    const target = get('knowledge-topic-title') ?? get('team-topic-title') ?? get('pins-topic-title') ?? (get('all-threads').hidden ? title : get('overview-title'));
    const head = target.getBoundingClientRect(), start = outcome.querySelector('[aria-pressed=true] span')?.getBoundingClientRect();
    const y = row && row.top + row.height / 2;
    if (!row?.width || !start?.width || start.top < outcome.getBoundingClientRect().top ||
        start.bottom > outcome.getBoundingClientRect().bottom || !summary && (y < box.top || y > box.bottom) || head.bottom < 0) return;
    const label = current.firstChild.getBoundingClientRect();
    const top = head.top + parseFloat(getComputedStyle(target).lineHeight) / 2;
    // Turn beyond the row edge so the vertical line clears other rows’ menus.
    const prefix = route(start.right, start.top + start.height / 2, box.left + 62, y, label.left - 9) + ' ';
    if (target === title && header.classList.contains('held-header')) {
      return toTitle(header, head.left - 10, top, box.right + 4, label.right + 9, y, prefix);
    }
    return { d: prefix + route(label.right + 9, y, box.right + 4, top, head.left - 10) };
  }
  function threadPath() {
    const box = panel.getBoundingClientRect();
    if (!box.width || !get('all-threads').hidden || get('clew').dataset.summary) return;
    const composing = panel.closest('[data-new-thread]');
    if (!composing && name.hidden) return;
    const clip = composing ? box : get('threads').getBoundingClientRect();
    const words = held.hidden ? name.firstElementChild : heldTitle;
    const from = firstLine(composing ? draft : words);
    const to = firstLine(composing ? writing : active.firstElementChild);
    if (!from || !to || from.y < 0 || from.y > innerHeight ||
        to.y < Math.max(0, clip.top) || to.y > Math.min(innerHeight, clip.bottom)) return;
    const start = !composing && words.offsetHeight <= 25 ? words.parentElement.getBoundingClientRect().right + 8 : from.right + 10;
    if (!composing && header.classList.contains('held-header')) {
      return toTitle(held.hidden ? inline : held, start, from.y, box.left + 15, to.left - 8, to.y);
    }
    return { d: route(start, from.y, box.left + 15, to.y, to.left - 8) };
  }
  function draw() {
    frame = null;
    const desktop = normalLine.getBoundingClientRect().width > 0;
    const paths = [desktop && topicPath(), desktop && threadPath()];
    // Draw in the visible title's layer, above its opaque background
    // and behind its actions. The two rails share the same path.
    const layer = desktop && !held.hidden && heldLine.getBoundingClientRect().width ? heldLine : normalLine;
    // The held title also covers the vertical turn from the topic rail.
    // Overlays hide that title and keep their own topic heading visible.
    const topicLayer = layer === heldLine && getComputedStyle(heldLine).visibility === 'visible' ? heldLine : normalLine;
    if (line.parentNode !== topicLayer) topicLayer.append(line);
    if (thread.parentNode !== layer) layer.append(thread);
    drawTopic(paths[0]?.arm);
    drawThread(paths[1]?.arm);
    for (const [i, node] of [line, thread].entries()) {
      if (!paths[i]) node.removeAttribute('d');
      else if (node.getAttribute('d') !== paths[i].d) node.setAttribute('d', paths[i].d);
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
  pinRail.addEventListener('pins-layout', schedule, { signal });
  const size = new ResizeObserver(schedule);
  for (const node of [rail, title, outcome, panel, pinRail, name, active, draft, writing, title.parentElement, get('overview-title')]) size.observe(node);
  // A short list can move without resizing when the name field opens.
  size.observe(get('topic-form'));
  // A rename can change the first line end without resizing the heading.
  const words = new MutationObserver(schedule);
  for (const surface of [get('team-list'), get('knowledge'), get('pins-gallery')]) {
    size.observe(surface);
    surface.addEventListener('scroll', schedule, { signal, passive: true });
    words.observe(surface, { childList: true, characterData: true, subtree: true });
  }
  words.observe(header, { attributes: true, attributeFilter: ['class'] });
  words.observe(held, { attributes: true, attributeFilter: ['hidden', 'inert'], childList: true, subtree: true });
  for (const node of [name, active, get('threads')]) words.observe(node, { childList: true, characterData: true, subtree: true });
  for (const node of [window, rail, panel, outcome, get('threads'), get('all-threads')]) node.addEventListener('scroll', schedule, { signal, passive: true });
  window.addEventListener('resize', schedule, { signal });
  get('all-threads').addEventListener('toggle', schedule, { signal });
  document.fonts.ready.then(() => { if (!signal.aborted) schedule(); });
  signal.addEventListener('abort', () => {
    words.disconnect();
    size.disconnect();
    cancelAnimationFrame(frame);
  }, { once: true });
  return link => {
    if (current !== link) {
      if (current) size.unobserve(current.firstChild);
      current = link;
      if (current) size.observe(current.firstChild);
    }
    schedule();
  };
}

function panels(signal, dismiss) {
  const page = get('clew'), narrow = matchMedia('(max-width: 1199px)');
  const phone = get('phone-nav');
  const targets = [get('topic-panel')];
  const content = [...page.children].filter(node => node.tagName !== 'HEADER');
  const body = [...content, ...[...page.querySelector('header').children].filter(node => !targets.includes(node))];
  let open, covered;
  function close(restore = false) {
    if (!open) return;
    dismiss();
    const trigger = open;
    open = null;
    delete page.dataset.panel;
    document.documentElement.classList.remove('panel-open');
    trigger.setAttribute('aria-expanded', 'false');
    for (const node of covered) node.inert = false;
    if (restore) trigger.focus({ preventScroll: true });
  }
  function show(button) {
    if (button?.getAttribute('aria-controls') !== 'topic-panel' || !narrow.matches || button === open) return;
    close();
    open = button;
    const panel = get(button.getAttribute('aria-controls'));
    page.dataset.panel = panel.id;
    document.documentElement.classList.add('panel-open');
    button.setAttribute('aria-expanded', 'true');
    covered = body.filter(node => !node.inert);
    for (const node of covered) node.inert = true;
    panel.querySelector('button').focus({ preventScroll: true });
    panel.querySelector('a[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }
  phone.addEventListener('click', event => show(event.target.closest('[aria-controls]')), { signal });
  for (const node of targets) node.querySelector('button').addEventListener('click', () => close(true), { signal });
  document.addEventListener('keydown', event => {
    if (open && !event.defaultPrevented && !event.isComposing && event.key === 'Escape' && !event.target.closest('dialog[open]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    }
  }, { signal });
  narrow.addEventListener('change', () => close(), { signal });
  signal.addEventListener('abort', () => close(), { once: true });
  // The same keyboard move must reveal the pane before assigning focus.
  // On a phone the other two columns are hidden or inert.
  function reveal(row) {
    if (!row) return;
    if (row.closest('#thread-panel') && (narrow.matches || page.hasAttribute('data-cover-side'))) {
      if (row.closest('[inert]')) return;
      close();
      if (get('all-threads').hidden) phone.querySelector('[aria-controls=all-threads], [aria-controls=summary-latest]').click();
      return;
    }
    if (!narrow.matches) return;
    const panel = row.closest('#topic-panel');
    if (!panel) return close();
    if (!row.closest('[hidden], [inert], [aria-hidden="true"]')) {
      show(phone.querySelector('[aria-controls="' + panel.id + '"]'));
    }
  }
  return { close, reveal };
}

export function mountOutline(session, signal, openTopic, expired, listFailed) {
  const rail = get('outline'), retry = get('retry-topics'), more = get('more-topics');
  railTips(signal);
  const links = new Map(), join = connector(get('topic-scroll'), signal);
  const creation = mountNewTopic(session, signal, openTopic, () => list.refresh());
  const { close, reveal } = panels(signal, creation.dismiss);
  let selected, current, pending, pointing = false, reading;
  let menus, choices = [], summary, loading, returnAfterHome;
  // Leaving and returning to the same card still cancels a pending Left.
  const cancelReturn = () => { returnAfterHome = null; };
  function paintMore(button) {
    const id = button.dataset.more ?? null;
    const paging = loading?.some(action => action.more === id) ?? false;
    // Keep keyboard focus while the page is in flight, just like Retry.
    button.setAttribute('aria-disabled', String(paging));
    text(button, paging ? 'Loading…' : 'More topics');
  }
  function loadMore(button) {
    if (button.getAttribute('aria-disabled') !== 'true') void list.more(button.dataset.more);
  }
  function paintCounts() {
    const counts = summary && summary.id === list.id && list.names ? summary.collect(list.names) : null;
    for (const button of rail.querySelectorAll('button[data-folder]')) {
      const count = button.getAttribute('aria-expanded') === 'false' && counts?.get(button.dataset.folder);
      const opening = loading?.some(action => action.folder === button.dataset.folder);
      if (opening) button.setAttribute('aria-busy', 'true');
      else button.removeAttribute('aria-busy');
      text(button.lastChild, opening ? 'Loading…' : count ? String(count) : '');
      button.classList.toggle('fresh', !!count);
    }
  }
  const key = row => row.folder ? 'f:' + row.folder.id : row.more ? 'm:' + row.more :
    JSON.stringify([row.parentFolder, row.id]);
  const directory = mountOutcomes(session, signal, id => {
    pending = null;
    pointing = false;
    void list.show(id);
  }, () => mark(current), expired);
  function breadcrumb() {
    const path = list.path(current);
    text(get('topic-path'), path);
    if (!get('all-threads').hidden) text(get('overview-path'), path);
  }
  function mark(id) {
    const name = get('outcome-name'), summary = get('clew').dataset.summary;
    const link = id ? [...links.values()].find(node => node.dataset.topicId === id) :
      summary && name.dataset.workspaceId === summary ? name : null;
    if (selected !== link) {
      selected?.removeAttribute('aria-current');
      selected = link;
      link?.setAttribute('aria-current', 'page');
      if (link && !pointing && !rail.contains(document.activeElement) && document.activeElement !== more)
        link.scrollIntoView({ block: 'nearest' });
    }
    join(link);
  }
  function order(items) {
    const focused = document.activeElement;
    let before = rail.firstElementChild;
    for (const item of items) {
      const link = links.get(key(item));
      if (link !== before) rail.insertBefore(link, before);
      before = link.nextElementSibling;
    }
    if (focused?.isConnected && focused !== document.activeElement && rail.contains(focused)) {
      focused.focus({ preventScroll: true });
    }
    join(selected);
  }
  // A tap can synthesize mouse entry without a matching leave when the
  // action sheet closes. Only a real hovering pointer may hold a reorder.
  rail.addEventListener('pointerenter', event => {
    pointing = event.pointerType !== 'touch' && matchMedia('(any-hover: hover)').matches;
  }, { signal });
  rail.addEventListener('pointerleave', () => {
    pointing = false;
    if (pending) order(pending);
    pending = null;
  }, { signal });
  rail.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    pointing = false;
    pending = null;
    if (button.dataset.folder) void list.toggle(button.dataset.folder);
    if (button.dataset.more) loadMore(button);
  }, { signal });
  const list = topicList({ ...session, selected: () => current,
    first: directory.first, lookup: directory.lookup, changes: directory.changed,
    paint(items, name, hasMore) {
      creation.workspace(name ? list.id : null);
      choices = items.filter(item => !item.folder && !item.more && item.kind !== 'conversation');
      const ids = new Set(items.map(key));
      // When the last page replaces a focused More button, follow its
      // first new topic at that level. Never follow a request after focus left.
      const focus = document.activeElement;
      const level = focus?.dataset.more;
      const leaving = focus === more ? !hasMore : level && rail.contains(focus) && !ids.has('m:' + level);
      let replacement;
      if (leaving) {
        const siblings = items.filter(item => item.id && item.parentFolder === level);
        replacement = siblings.find(item => !links.has(key(item))) ?? siblings.at(-1) ??
          items.find(item => item.folder && item.folder.id === level) ?? items[0];
      }
      for (const [id, link] of links) if (!ids.has(id)) {
        link.remove();
        links.delete(id);
      }
      for (const item of items) {
        const id = key(item);
        let link = links.get(id);
        if (!link) {
          if (item.folder || item.more) {
            link = document.createElement('button');
            link.type = 'button';
            if (item.more) link.className = 'rail-heading';
          } else link = makeLink(item.id);
          links.set(id, link);
          rail.append(link);
        }
        link.style.setProperty('--depth', String(item.depth ?? 0));
        // An alias belongs to its rendered parent, which may differ from its home.
        const parent = item.folder?.parent_id ?? item.parentFolder ?? item.more;
        if (parent) link.dataset.parentFolder = parent;
        else delete link.dataset.parentFolder;
        if (item.folder) {
          link.dataset.folder = item.folder.id;
          link.setAttribute('aria-expanded', String(item.expanded));
          if (!link.firstChild) link.append(document.createElement('span'), document.createElement('small'));
          text(link.firstChild, item.folder.name);
        } else if (item.more) {
          link.dataset.more = item.more;
          paintMore(link);
        } else describe(link, item);
      }
      menus?.topics(choices);
      if (name) {
        directory.select(list.id);
        text(get('outcome-name').firstChild, name);
        if (!current || reading === list.id) breadcrumb();
      }
      paintCounts();
      more.hidden = !hasMore;
      if (pointing && !rail.matches(':hover')) pointing = false;
      pending = pointing ? items : null;
      if (!pointing) order(items);
      mark(current);
      if (replacement) links.get(key(replacement)).focus();
      if (returnAfterHome && !list.locating) {
        const resume = returnAfterHome;
        returnAfterHome = null;
        resume();
      }
      if (!current && !get('clew').dataset.summary) {
        text(get('reader-status'), items.length ? 'Choose a topic.' : 'No topics available.');
        get('messages').removeAttribute('aria-busy');
      }
    },
    busy(active, retryable = false, actions = null) {
      // A sleeping background check must never disable manual paging.
      if (loading !== actions) {
        loading = actions;
        paintCounts();
        paintMore(more);
        for (const button of rail.querySelectorAll('button[data-more]')) paintMore(button);
      }
      // Native disabled blurs Retry in Chromium, so the next Enter misses it.
      retry.setAttribute('aria-disabled', String(active && !retryable));
    },
    failed(error) {
      if (error) returnAfterHome = null;
      if (error && expired(error)) return;
      listFailed(Boolean(error));
      if (!current) get('messages').removeAttribute('aria-busy');
    },
  });
  async function showRail(id, returning) {
    // The selected outcome can differ from the topic in the reading column.
    const workspace = returning?.piece.workspace ?? id;
    if (workspace) directory.select(workspace);
    await list.show(workspace, returning?.piece);
    if (!returning?.current() || workspace !== list.id) return;
    const { piece } = returning;
    if (piece.name === 'New topic') return creation.restore(piece);
    // Wait for the original level and its links before opening the menu.
    // A missing row must not substitute the current topic or another alias.
    const link = links.get(key({ id: piece.topic, parentFolder: piece.parentFolder }));
    if (!link || link.hasAttribute('data-conversation')) return;
    reveal(link);
    link.scrollIntoView({ block: 'nearest' });
    menus?.resume(piece, link);
  }
  retry.addEventListener('click', () => {
    if (retry.getAttribute('aria-disabled') !== 'true') void list.retry();
  }, { signal });
  more.addEventListener('click', () => loadMore(more), { signal });
  return {
    get workspace() { return list.id; },
    topicPlace(link) {
      const row = choices.find(item => links.get(key(item)) === link);
      if (row) return { workspace: row.workspace_id, parentFolder: row.parentFolder, pages: list.loaded(row.parentFolder) };
    },
    summaryCounts(id, collect) {
      summary = collect ? { id, collect } : null;
      paintCounts();
    },
    bindMenus(next, visit) {
      menus = next;
      menus.topics(choices);
      visit.addEventListener('abort', () => { if (menus === next) menus = null; }, { once: true });
    },
    select(id, summary, returning) {
      returnAfterHome = null;
      creation.dismiss();
      close();
      current = id;
      if (!id || ![...links.values()].some(node => node.dataset.topicId === id)) text(get('topic-path'), '');
      mark(id);
      if (summary) {
        reading = summary;
        return showRail(summary, returning);
      }
      if (selected) {
        const name = selected.firstChild.textContent;
        text(get('topic-title'), name);
        document.title = name + ' · Clew';
      }
      if (!id) {
        get('messages').removeAttribute('aria-busy');
        text(get('reader-status'), links.size ? 'Choose a topic.' : '');
        return showRail(null, returning);
      }
    },
    clear() {
      returnAfterHome = null;
      close();
      choices = [];
      menus?.topics(choices);
      list.clear();
      directory.clear();
      text(get('topic-path'), '');
      listFailed(false);
    },
    close, reveal,
    topicFolder(resume) {
      // A Search result can open before its containing folder is known.
      // Defer this Left instead of sending it to the first unrelated row.
      if (list.locating) {
        returnAfterHome = resume;
        document.addEventListener('blur', cancelReturn, { capture: true, once: true, signal });
        document.addEventListener('focusin', cancelReturn, { capture: true, once: true, signal });
        return false;
      }
      for (const folder of list.ancestors(current)) {
        const button = links.get('f:' + folder.id);
        if (button?.getAttribute('aria-expanded') === 'false') return button;
      }
    },
    show(id, returning) {
      reading = id;
      if (list.id === id) breadcrumb();
      return showRail(id, returning);
    },
    refresh: list.refresh,
  };
}
