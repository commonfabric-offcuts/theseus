import { actorId, actorName, nameForId } from '../../web/actor-names.mjs';
import { messageTarget, openForRefresh, pinRequest, refreshActions } from './refresh-action.mjs';
import { faceTone, initials } from './cards.mjs';

const minute = 60_000;

export function elapsed(ms) {
  const n = Math.floor(ms / minute);
  if (n < 1) return 'just now';
  if (n < 60) return n + ' min';
  if (n < 1440) return Math.floor(n / 60) + ' hr';
  return n < 2880 ? '1 day' : Math.floor(n / 1440) + ' days';
}

// Core alone knows which turn received this exact request. Only the two
// deadlines can change the displayed phase without a new act.
export function refreshState(request, revision, viewer, now) {
  if (!request?.recipient || !request.request_id || request.observed_revision !== revision) return null;
  if (request.state === 'completed' && request.completion === 'unchanged' && now < request.expires_ms) {
    return { phase: 'up_to_date', at: request.completed_ms, retry: false };
  }
  if (request.state !== 'pending' || !Number.isFinite(request.at_ms)) return null;
  const phase = request.phase === 'updating' ? 'updating' :
    request.phase === 'quiet' || request.quiet_at_ms != null && now >= request.quiet_at_ms ? 'quiet' : 'asked';
  return { phase, at: request.at_ms, retry: phase === 'quiet' && viewer !== request.recipient };
}

function label(name, phase) {
  if (phase === 'updating') return name + ' is updating this';
  if (phase === 'quiet') return 'No answer from ' + name + ' yet';
  if (phase === 'up_to_date') return name + ' checked, nothing to change';
  return 'Asked ' + name;
}

// One visit clock for active lines only. Never refetch the piece or replace
// the words, selection, reply field, or a focused retry to advance the time.
export function refreshLines(signal, session, views, tell) {
  const { actor } = session.bootstrap;
  const { permitted, send, coverCheck } = refreshActions(signal, session, views, tell, tick);
  const personFor = id => views().participants.find(p => actorId(p) === id);
  const phaseOf = target => refreshState(target.refresh,
    target.type === 'cover' ? target.refresh?.observed_revision : target.revision, actor, Date.now());
  const mayRetry = target => phaseOf(target)?.retry && permitted(target, personFor(target.refresh.recipient));
  function menuTarget(item, choice) {
    const position = item.stack_position;
    return choice === 'update' ? messageTarget(item) : { type: 'cover', id: item.id,
      revision: item.acts?.cover_revision ?? position?.cover_revision,
      refresh: item.acts?.cover_refresh ?? position?.cover_refresh ?? position?.cover?.refresh,
      refresh_revision: item.acts?.cover_refresh_revision ?? position?.cover_refresh_revision ?? position?.cover?.refresh_revision };
  }
  function canAsk(item, choice) {
    const target = menuTarget(item, choice);
    if (!target || !openForRefresh(views())) return false;
    const request = target.refresh;
    if (!request) return true;
    if (request.state === 'pending') return mayRetry(target);
    if (phaseOf(target)?.phase !== 'up_to_date') return true;
    return request.recipient !== actor && permitted(target, personFor(request.recipient));
  }
  const lines = new Map();
  let timer, due = Infinity;
  function tick() {
    clearTimeout(timer);
    due = Infinity;
    for (const [host, row] of lines) {
      if (!host.isConnected || row.line.parentNode !== host) lines.delete(host);
      else draw(host, row.target, row.onExpire, true);
    }
  }
  signal.addEventListener('abort', () => { clearTimeout(timer); lines.clear(); }, { once: true });
  function draw(host, target, onExpire, ticking = false) {
    const { id, refresh: request } = target ?? {};
    const old = lines.get(host);
    if (signal.aborted || !old && !request) return;
    const now = Date.now();
    const state = id && phaseOf(target);
    if (!state) {
      if (old) {
        lines.delete(host);
        old.line.remove();
        host.classList.remove('has-refresh');
        if (ticking) onExpire?.();
      }
      return;
    }
    const { phase, at } = state;
    const who = request.recipient, person = personFor(who);
    const allowed = (state.retry || phase === 'up_to_date') && who !== actor && permitted(target, person);
    const retry = state.retry && allowed;
    const name = person ? actorName(person) : nameForId(who);
    let row = old;
    if (!row || row.line.parentNode !== host || row.phase !== phase || row.name !== name ||
        row.target.refresh.request_id !== request.request_id || row.target.id !== id || row.retry !== retry) {
      const doc = host.ownerDocument;
      const line = doc.createElement('div'), face = doc.createElement('span');
      const words = doc.createElement('span'), stamp = doc.createElement('time');
      line.className = 'refresh-line';
      line.dataset.phase = phase;
      face.className = 'message-face';
      face.dataset.tone = faceTone(who);
      face.setAttribute('aria-hidden', 'true');
      face.textContent = initials(name);
      words.textContent = label(name, phase);
      words.setAttribute('role', 'status');
      line.append(face, words);
      if (retry) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = 'Ask again';
        button.onclick = async () => {
          button.disabled = true;
          try {
            await send(doc, row.target, current => button.isConnected && !button.closest('[hidden], [inert]') &&
              current.refresh.request_id === row.target.refresh.request_id &&
              current.refresh_revision === row.target.refresh_revision &&
              (row.target.revision == null || current.revision === row.target.revision) && mayRetry(current));
          }
          finally { button.disabled = false; }
        };
        line.append(button);
      }
      stamp.dateTime = new Date(at).toISOString();
      stamp.title = new Date(at).toLocaleString();
      line.append(stamp);
      if (old?.line.parentNode === host) old.line.replaceWith(line);
      else host.append(line);
      host.classList.add('has-refresh');
      row = { line, stamp, phase, name, retry };
      lines.set(host, row);
    }
    row.target = target;
    row.onExpire = onExpire;
    const words = elapsed(now - at);
    if (row.stamp.textContent !== words) row.stamp.textContent = words;
    const next = Math.min(now + minute - Math.max(0, now - at) % minute,
      phase === 'asked' ? request.quiet_at_ms ?? Infinity : phase === 'up_to_date' ? request.expires_ms : Infinity);
    if (next < due) {
      clearTimeout(timer);
      due = next;
      timer = setTimeout(tick, next - now);
    }
  }
  return {
    message: (host, item) => draw(host, item.acts?.message_refresh && messageTarget(item)),
    cover: (host, id, cover, expired) => draw(host, cover && { ...cover, type: 'cover', id }, expired),
    pin: (host, pin) => draw(host, pinRequest(pin)),
    canAsk,
    prepareCoverMenu(item) {
      if (!canAsk(item, 'cover')) return coverCheck(menuTarget(item, 'cover').refresh);
    },
    recheck() { if (lines.size) tick(); },
    menu(doc, item, choice, latest, reload) {
      if (!canAsk(item, choice)) return;
      const target = menuTarget(item, choice);
      // A live completion does not have to change the words. Check both
      // the menu's original request and its revision after the access read.
      const current = () => {
        const next = latest();
        if (!next) return false;
        const candidate = menuTarget(next, choice);
        return candidate?.id === target.id && candidate.revision === target.revision &&
          candidate.refresh_revision === target.refresh_revision &&
          candidate.refresh?.request_id === target.refresh?.request_id && candidate.refresh?.state === target.refresh?.state &&
          canAsk(next, choice);
      };
      if (current()) return send(doc, target, current, reload);
    },
  };
}
