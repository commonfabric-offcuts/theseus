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

// The connector follows the actual type and scrolling rows. It has no
// hit area, and its one scheduled read never walks the message column.
function connector(rail, signal) {
  const line = get('topic-line'), title = get('topic-title'), outcome = get('outcome-mark');
  let current, frame;
  function draw() {
    frame = null;
    const row = current?.getBoundingClientRect(), box = rail.getBoundingClientRect();
    const head = title.getBoundingClientRect(), start = outcome.getBoundingClientRect();
    const y = row && row.top + row.height / 2;
    if (!row?.width || !start.width || y < box.top || y > box.bottom || head.bottom < 0) {
      line.removeAttribute('d');
      return;
    }
    const left = row.left, end = current.firstChild.getBoundingClientRect().right + 9;
    const x = box.right - 11, top = head.top + parseFloat(getComputedStyle(title).lineHeight) / 2;
    const center = start.top + start.height / 2;
    const bend = Math.sign(top - y) * Math.min(9, Math.abs(y - top) / 2);
    line.setAttribute('d', 'M' + start.right + ' ' + center +
      ' C' + left + ' ' + center + ' ' + (left - 6) + ' ' + y + ' ' + (left + 12) + ' ' + y +
      ' H' + (left + 23) + ' M' + end + ' ' + y + ' H' + (x - 9) +
      ' Q' + x + ' ' + y + ' ' + x + ' ' + (y + bend) + ' V' + (top - bend) +
      ' Q' + x + ' ' + top + ' ' + (x + 9) + ' ' + top + ' H' + (head.left - 10));
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
  const size = new ResizeObserver(schedule);
  for (const node of [rail, title, outcome]) size.observe(node);
  for (const node of [window, rail]) node.addEventListener('scroll', schedule, { signal, passive: true });
  window.addEventListener('resize', schedule, { signal });
  signal.addEventListener('abort', () => { size.disconnect(); cancelAnimationFrame(frame); }, { once: true });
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
