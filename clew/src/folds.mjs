import { restoreByline } from './cards.mjs';
import { foldLabel, historyGroup, watchTotal } from './fold-state.mjs';
import { mountSingleFolds } from './single-fold.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

export function mountFolds(host, signal, { api, bootstrap }, topicId) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const single = mountSingleFolds(host, signal, bootstrap, topicId);
  const reply = doc.getElementById('reply'), states = new Map();
  let views, timer;
  const near = new win.IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      near.unobserve(entry.target);
      void states.get(entry.target.dataset.root)?.count.nearby();
    }
  }, { rootMargin: '300px' });

  function create(root) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'stack-run';
    button.dataset.root = root;
    button.append(doc.createElement('strong'), doc.createElement('span'));
    const state = { button, expanded: false, root };
    state.count = watchTotal({ api, bootstrap, signal, root, topicId, update(total) {
      state.total = total;
      if (state.thread) draw(state);
    } });
    button.addEventListener('click', () => {
      state.expanded = !state.expanded;
      draw(state);
    });
    states.set(root, state);
    return state;
  }

  // The same row always precedes the revealed cards. Neither a live
  // update nor a delayed count can replace the control under the pointer.
  function draw(state) {
    const { button, thread, cards, total } = state;
    const pins = new Set([reply.dataset.replyTarget, doc.activeElement?.closest('.message-card')?.dataset.id]);
    const { count, hidden } = historyGroup(thread.messages, views.reader, total, pins);
    state.hidden = hidden;
    if (count === 0) {
      near.unobserve(button);
      button.remove();
      state.expanded = false;
    } else {
      const first = cards.values().next().value;
      if (first.previousElementSibling !== button) first.before(button);
      button.setAttribute('aria-expanded', String(state.expanded));
      text(button.firstChild, foldLabel(count, state.expanded));
      const held = thread.messages.filter(item => hidden.has(item.id));
      const range = count && held.length > 1 && count === held.length ?
        time.format(held[0].sent_ms) + ' to ' + time.format(held.at(-1).sent_ms) : '';
      text(button.lastChild, range);
      if (count == null) near.observe(button);
    }
    let afterHidden = false;
    for (const [id, card] of cards) {
      const hide = !state.expanded && hidden.has(id);
      if (card.hidden !== hide) card.hidden = hide;
      if (!hide) restoreByline(card, afterHidden);
      afterHidden = hide;
    }
    single.update(views.messages, reply.dataset.replyTarget, cards.values());
  }

  // Refold only on reaching the cover or the end from inside history.
  // Restoring a place, or opening the row in a short viewport, is not a scroll.
  win.addEventListener('scroll', () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      if (single.busy()) return;
      for (const state of states.values()) {
        if (!state.thread || !state.expanded) continue;
        const { cards, hidden, button } = state;
        const inside = [...hidden].some(id => {
          const box = cards.get(id).getBoundingClientRect();
          return box.bottom > 0 && box.top < win.innerHeight;
        });
        if (inside) continue;
        const last = cards.get(state.thread.messages.at(-1).id);
        const atEnd = last.getBoundingClientRect().bottom <= win.innerHeight;
        if (!atEnd && button.getBoundingClientRect().top < 0) continue;
        const before = last.getBoundingClientRect().top;
        state.expanded = false;
        draw(state);
        if (atEnd) win.scrollBy({ top: last.getBoundingClientRect().top - before, behavior: 'instant' });
      }
    }, 250);
  }, { signal, passive: true });
  const observer = new win.MutationObserver(() => {
    for (const state of states.values()) if (state.thread) draw(state);
  });
  observer.observe(reply, { attributes: true, attributeFilter: ['data-reply-target'] });
  signal.addEventListener('abort', () => {
    win.clearTimeout(timer);
    near.disconnect();
    observer.disconnect();
    states.clear();
  }, { once: true });

  return (current, opening, target) => {
    views = current;
    const groups = new Map();
    for (const card of host.querySelectorAll('.message-card')) {
      const item = views.messages.get(card.dataset.id);
      const root = item.stack_position?.root_id || item.id;
      if (!groups.has(root)) groups.set(root, new Map());
      groups.get(root).set(item.id, card);
    }
    for (const state of states.values()) if (!groups.has(state.root)) {
      near.unobserve(state.button);
      state.button.remove();
      state.thread = state.cards = null;
    }
    const rows = new Map(opening.feed.dossiers.map(row => [row.root_id, row]));
    for (const [id, cards] of groups) {
      const state = states.get(id) ?? create(id);
      const messages = [...cards.keys()].map(key => views.messages.get(key));
      state.thread = { id, messages, newest: Math.max(...messages.map(item => item.seq)) };
      state.cards = cards;
      state.total = state.count.observe(state.thread, rows.get(id) ?? { message_cursor: null }, opening.commit);
      if (target && cards.has(target) && historyGroup(messages, views.reader, state.total).hidden.has(target)) {
        state.expanded = true;
      }
      draw(state);
    }
  };
}
