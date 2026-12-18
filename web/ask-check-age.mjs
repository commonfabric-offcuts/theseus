import { clock } from './times.mjs';

export const checkFreshLimit = 4 * 60 * 60 * 1000;
export const checkDayLimit = 24 * 60 * 60 * 1000;
const wakes = new WeakMap();

export function askSinceMs(wait) {
  if (Number.isFinite(wait?.confirmed_ms)) return wait.confirmed_ms;
  return Number.isFinite(wait?.edited_ms) ? wait.edited_ms : wait?.sent_ms;
}

export function askCheckTier(item, now) {
  if (item?.release || !item?.wait?.ask_id) return null;
  const since = askSinceMs(item.wait);
  const age = Number.isFinite(since) ? Math.max(0, now - since) : 0;
  if (age < checkFreshLimit) return 'fresh';
  return age < checkDayLimit ? 'outlined' : 'yellow';
}

export function watchAskReviewAge(doc, ...edges) {
  if (!doc.defaultView) return;
  const now = clock.now();
  let state = wakes.get(doc);
  if (!state) {
    state = { times: new Set(), timer: null, next: Infinity };
    wakes.set(doc, state);
  }
  for (const edge of edges) if (Number.isFinite(edge) && edge > now) state.times.add(edge);
  scheduleReviewWake(doc, state);
}

function scheduleReviewWake(doc, state) {
  const first = Math.min(...state.times);
  if (first === state.next) return;
  if (state.timer !== null) clock.clearTimeout(state.timer);
  state.next = first;
  state.timer = Number.isFinite(first) ? clock.setTimeout(() => {
    const now = clock.now();
    for (const edge of state.times) if (edge <= now) state.times.delete(edge);
    state.next = Infinity;
    state.timer = null;
    doc.dispatchEvent(new Event('ask-review-age'));
    scheduleReviewWake(doc, state);
  }, Math.max(16, first - clock.now())) : null;
}
