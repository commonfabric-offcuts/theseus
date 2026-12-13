import { showLine } from './lines.mjs';
import { routeHref } from './topic-navigation.mjs';

const titleCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function fitTopicTitle(title, full) {
  title.textContent = full;
  const range = title.ownerDocument.createRange();
  const width = title.getBoundingClientRect().width;
  const fits = () => {
    range.selectNodeContents(title);
    return range.getBoundingClientRect().width <= width;
  };
  if (fits()) return;

  const breaks = Array.from(titleCharacters.segment(full), part => part.index);
  const shortened = length => full.slice(0, breaks[length]).trimEnd() + '…';
  let low = 0, high = breaks.length - 1;
  while (low < high) {
    const length = Math.ceil((low + high) / 2);
    title.textContent = shortened(length);
    if (fits()) low = length;
    else high = length - 1;
  }
  title.textContent = shortened(low);
}

export function showAgentSendReceipt(notice, { agent, topic, message, open, hold = paint => paint() }) {
  const doc = notice.ownerDocument, win = doc.defaultView;
  const receipt = doc.createElement('span');
  receipt.className = 'agent-send-receipt';
  const fullDestination = doc.createElement('span');
  fullDestination.className = 'sr-only';
  fullDestination.textContent = `Sent to ${agent} in “${topic.title}”.`;
  const destination = doc.createElement('span');
  destination.className = 'agent-send-destination';
  destination.setAttribute('aria-hidden', 'true');
  const name = doc.createElement('span');
  name.textContent = name.title = agent;
  const title = doc.createElement('span');
  title.title = topic.title;
  destination.append('Sent to\u00a0', name, '\u00a0in\u00a0“', title, '”.');

  const reply = doc.createElement('span');
  const link = doc.createElement('a');
  link.textContent = 'Open ›';
  link.href = routeHref({ kind: 'topic', id: topic.id, message, land: 'dossier' });
  link.onclick = event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    if (event.altKey) win.open(link.href, '_blank', 'noopener');
    else open(topic.id, message, link);
  };
  reply.append('The reply comes back in that dossier. ', link);
  receipt.append(fullDestination, destination, ' ', reply);
  showLine(notice, receipt);
  const fitTitle = () => fitTopicTitle(title, topic.title);
  fitTitle();

  // The rail can change the composer's room without resizing the window.
  const composer = notice.parentElement;
  let composerWidth = composer.clientWidth;
  const resize = new win.ResizeObserver(() => {
    const nextWidth = composer.clientWidth;
    if (nextWidth === composerWidth) return;
    composerWidth = nextWidth;
    fitTitle();
  });
  resize.observe(composer);

  const events = new AbortController();
  const options = { signal: events.signal };
  let hover = win.matchMedia('(any-hover: hover)').matches && notice.matches(':hover');
  let focus = notice.contains(doc.activeElement);
  let remaining = 10_000, timer = null, deadline = 0, fade = null;

  const clear = () => {
    events.abort();
    resize.disconnect();
    win.clearTimeout(timer);
    fade?.cancel();
    if (receipt.parentNode === notice) hold(() => showLine(notice, ''));
  };
  const expire = () => {
    timer = null;
    remaining = 0;
    if (receipt.parentNode !== notice || win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      clear();
      return;
    }
    fade = notice.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' });
    fade.onfinish = clear;
  };
  const updateTimer = () => {
    if (hover || focus) {
      if (timer !== null) {
        remaining = Math.max(0, deadline - win.performance.now());
        win.clearTimeout(timer);
        timer = null;
      }
      fade?.cancel();
      fade = null;
    } else if (timer === null && !fade) {
      deadline = win.performance.now() + remaining;
      timer = win.setTimeout(expire, remaining);
    }
  };
  notice.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'touch') { hover = true; updateTimer(); }
  }, options);
  notice.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'touch') { hover = false; updateTimer(); }
  }, options);
  notice.addEventListener('focusin', () => { focus = true; updateTimer(); }, options);
  notice.addEventListener('focusout', event => { focus = notice.contains(event.relatedTarget); updateTimer(); }, options);
  win.addEventListener('pagehide', clear, options);
  updateTimer();
  return clear;
}
