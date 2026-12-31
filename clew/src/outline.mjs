import { topicList } from './topic-list.mjs';

const get = id => document.getElementById(id);
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

function makeLink(id) {
  const link = document.createElement('a');
  link.href = '/clew/?' + new URLSearchParams({ topic: id });
  link.dataset.topicId = id;
  link.append(document.createElement('span'), document.createElement('small'));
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
  link.title = item.title;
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
  if (Math.abs(y - top) < 24) {
    return start + ' C' + turn + ' ' + y + ' ' + turn + ' ' + top + ' ' + to + ' ' + top;
  }
  const radius = Math.max(0, Math.min(9, turn - from, to - turn));
  const bend = Math.sign(top - y) * radius;
  return start + ' H' + (turn - radius) +
    ' Q' + turn + ' ' + y + ' ' + turn + ' ' + (y + bend) + ' V' + (top - bend) +
    ' Q' + turn + ' ' + top + ' ' + (turn + radius) + ' ' + top + ' H' + to;
}

// A single animation frame measures both paths without touching message rows.
function connector(rail, signal) {
  const line = get('topic-line'), title = get('topic-title'), outcome = get('outcome-mark');
  const thread = get('thread-line'), name = get('thread-title'), active = get('current-thread');
  const panel = get('thread-panel');
  let current, frame;
  function topicPath() {
    const row = current?.getBoundingClientRect(), box = rail.getBoundingClientRect();
    const head = title.getBoundingClientRect(), start = outcome.getBoundingClientRect();
    const y = row && row.top + row.height / 2;
    if (!row?.width || !start.width || y < box.top || y > box.bottom || head.bottom < 0) return;
    const end = current.firstChild.getBoundingClientRect().right + 9;
    const top = head.top + parseFloat(getComputedStyle(title).lineHeight) / 2;
    return route(start.right, start.top + start.height / 2, box.left + 62, y, row.left + 23) +
      ' ' + route(end, y, box.right - 11, top, head.left - 10);
  }
  function threadPath() {
    const box = panel.getBoundingClientRect();
    if (!box.width || name.hidden) return;
    const from = firstLine(name), to = firstLine(active.firstElementChild);
    if (!from || !to || from.y < 0 || from.y > innerHeight ||
        to.y < Math.max(0, box.top) || to.y > Math.min(innerHeight, box.bottom)) return;
    return route(from.right + 10, from.y, box.left + 15, to.y, to.left - 8);
  }
  function draw() {
    frame = null;
    const desktop = get('topic-connector').getBoundingClientRect().width > 0;
    const paths = [desktop && topicPath(), desktop && threadPath()];
    for (const [i, node] of [line, thread].entries()) {
      if (!paths[i]) node.removeAttribute('d');
      else if (node.getAttribute('d') !== paths[i]) node.setAttribute('d', paths[i]);
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
  const size = new ResizeObserver(schedule);
  for (const node of [rail, title, outcome, panel, name, active, title.parentElement]) size.observe(node);
  // A rename can change the first line end without resizing the heading.
  const words = new MutationObserver(schedule);
  for (const node of [name, active]) words.observe(node, { childList: true, characterData: true, subtree: true });
  for (const node of [window, rail, panel]) node.addEventListener('scroll', schedule, { signal, passive: true });
  window.addEventListener('resize', schedule, { signal });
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

function panels(signal) {
  const page = get('clew'), narrow = matchMedia('(max-width: 1199px)');
  const phone = get('phone-nav');
  const targets = [get('topic-panel'), get('thread-panel')];
  const content = [...page.children].filter(node => node.tagName !== 'HEADER');
  const body = [...content, ...[...page.querySelector('header').children].filter(node => !targets.includes(node))];
  let open;
  function close(restore = false) {
    if (!open) return;
    const trigger = open;
    open = null;
    delete page.dataset.panel;
    document.documentElement.classList.remove('panel-open');
    trigger.setAttribute('aria-expanded', 'false');
    for (const node of body) node.inert = false;
    if (restore) trigger.focus({ preventScroll: true });
  }
  phone.addEventListener('click', event => {
    const button = event.target.closest('[aria-controls]');
    if (!button || !narrow.matches) return;
    open = button;
    const panel = get(button.getAttribute('aria-controls'));
    page.dataset.panel = panel.id;
    document.documentElement.classList.add('panel-open');
    button.setAttribute('aria-expanded', 'true');
    for (const node of body) node.inert = true;
    panel.querySelector('button').focus({ preventScroll: true });
    panel.querySelector('a[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, { signal });
  for (const node of targets) node.querySelector('button').addEventListener('click', () => close(true), { signal });
  document.addEventListener('keydown', event => {
    if (open && !event.isComposing && event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    }
  }, { signal });
  narrow.addEventListener('change', () => close(), { signal });
  signal.addEventListener('abort', () => close(), { once: true });
  return close;
}

export function mountOutline(session, signal, expired) {
  const rail = get('outline'), retry = get('retry-topics'), more = get('more-topics');
  const links = new Map(), join = connector(rail, signal), close = panels(signal);
  let selected, current, pending, pointing = false;
  function mark(id) {
    const link = links.get(id);
    if (selected !== link) {
      selected?.removeAttribute('aria-current');
      selected = link;
      link?.setAttribute('aria-current', 'page');
      if (link && !pointing) link.scrollIntoView({ block: 'nearest' });
    }
    join(link);
  }
  function order(items) {
    const focused = document.activeElement;
    let before = rail.firstElementChild;
    for (const item of items) {
      const link = links.get(item.id);
      if (link !== before) rail.insertBefore(link, before);
      before = link.nextElementSibling;
    }
    if (focused?.isConnected && focused !== document.activeElement && rail.contains(focused)) {
      focused.focus({ preventScroll: true });
    }
    join(selected);
  }
  rail.addEventListener('pointerenter', event => { pointing = event.pointerType !== 'touch'; }, { signal });
  rail.addEventListener('pointerleave', () => {
    pointing = false;
    if (pending) order(pending);
    pending = null;
  }, { signal });
  const list = topicList({ ...session,
    paint(items, name, hasMore) {
      const ids = new Set(items.map(item => item.id));
      for (const [id, link] of links) if (!ids.has(id)) {
        link.remove();
        links.delete(id);
      }
      for (const item of items) {
        if (!links.has(item.id)) {
          const link = makeLink(item.id);
          links.set(item.id, link);
          rail.append(link);
        }
        describe(links.get(item.id), item);
      }
      text(get('outcome-name'), name);
      text(get('outcome-mark'), name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase());
      text(get('topic-path'), name);
      more.hidden = !hasMore;
      pending = pointing ? items : null;
      if (!pointing) order(items);
      mark(current);
      if (!current) {
        text(get('reader-status'), items.length ? 'Choose a topic.' : 'No topics available.');
        get('messages').removeAttribute('aria-busy');
      }
    },
    busy(active) { retry.disabled = more.disabled = active; },
    failed(error) {
      if (error && expired(error)) return;
      retry.hidden = !error;
      if (!current) get('messages').removeAttribute('aria-busy');
    },
  });
  retry.addEventListener('click', list.refresh, { signal });
  more.addEventListener('click', list.more, { signal });
  return {
    select(id) {
      close();
      current = id;
      mark(id);
      if (selected) {
        text(get('topic-title'), selected.title);
        document.title = selected.title + ' · Clew';
      }
      if (!id) {
        get('messages').removeAttribute('aria-busy');
        text(get('reader-status'), links.size ? 'Choose a topic.' : '');
        return list.show();
      }
    },
    clear() {
      close();
      list.clear();
      retry.hidden = true;
    },
    close, show: list.show, refresh: list.refresh,
  };
}
