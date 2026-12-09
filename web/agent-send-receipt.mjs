import { showLine } from './lines.mjs';
import { routeHref } from './topic-navigation.mjs';

export function showAgentSendReceipt(notice, { agent, topic, message, open }) {
  const doc = notice.ownerDocument, win = doc.defaultView;
  const receipt = doc.createElement('span');
  receipt.className = 'agent-send-receipt';
  const destination = doc.createElement('span');
  destination.className = 'agent-send-destination';
  const name = doc.createElement('span');
  name.textContent = name.title = agent;
  const title = doc.createElement('span');
  title.textContent = title.title = topic.title;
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
  receipt.append(destination, ' ', reply);
  showLine(notice, receipt);

  const events = new AbortController();
  const options = { signal: events.signal };
  let hover = win.matchMedia('(any-hover: hover)').matches && notice.matches(':hover');
  let focus = notice.contains(doc.activeElement);
  let remaining = 10_000, timer = null, deadline = 0, fade = null;

  const clear = () => {
    events.abort();
    win.clearTimeout(timer);
    fade?.cancel();
    if (receipt.parentNode === notice) showLine(notice, '');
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
