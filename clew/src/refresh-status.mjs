import { actorId, actorName, nameForId } from '../../web/actor-names.mjs';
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

export function pinRequest(pin) {
  if (pin.gone || pin.moved) return null;
  if (pin.kind === 'picture') return [pin.update_message?.id, 'update', pin.update_message?.acts?.message_refresh];
  if (pin.kind === 'message') return [pin.id, 'update', pin.refresh];
  if (pin.kind === 'cover' || pin.kind === 'dossier') return [pin.root_id, 'cover', pin.refresh];
  return null;
}

function label(name, phase) {
  if (phase === 'updating') return name + ' is updating this';
  if (phase === 'quiet') return 'No answer from ' + name + ' yet';
  if (phase === 'up_to_date') return name + ' checked, nothing to change';
  return 'Asked ' + name;
}

// One visit clock for active lines only. Never refetch the piece or replace
// the words, selection, reply field, or a focused retry to advance the time.
export function refreshLines(signal, actor, participants, askAgain) {
  const lines = new Map();
  let timer, due = Infinity;
  function tick() {
    clearTimeout(timer);
    due = Infinity;
    for (const [host, row] of lines) {
      if (!host.isConnected || row.line.parentNode !== host) lines.delete(host);
      else draw(host, ...row.args);
    }
  }
  signal.addEventListener('abort', () => { clearTimeout(timer); lines.clear(); }, { once: true });
  function draw(host, id, key, request, revision = request?.observed_revision) {
    const old = lines.get(host);
    if (signal.aborted || !old && !request) return;
    const now = Date.now();
    // A cover can gain an owner's Done mark without changing its words.
    // Core retains the request in that case. Retry against the current revision.
    const state = id && refreshState(request, key === 'cover' ? request?.observed_revision : revision, actor, now);
    if (!state) {
      if (old) {
        lines.delete(host);
        old.line.remove();
        host.classList.remove('has-refresh');
      }
      return;
    }
    const { phase, at, retry } = state;
    const who = request.recipient, person = participants().find(p => actorId(p) === who);
    const name = person ? actorName(person) : nameForId(who);
    let row = old;
    if (!row || row.line.parentNode !== host || row.phase !== phase || row.name !== name ||
        row.args[3].request_id !== request.request_id || row.args[0] !== id || row.args[4] !== revision) {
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
          try { await askAgain(button, id, key, revision); }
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
      row = { line, stamp, phase, name };
      lines.set(host, row);
    }
    row.args = [id, key, request, revision];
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
    message: (host, item) => draw(host, item.id, 'update', !item.withdrawal && item.acts?.message_refresh, item.revision),
    cover: (host, id, cover) => draw(host, id, 'cover', cover?.refresh, cover?.revision),
    pin: (host, pin) => draw(host, ...pinRequest(pin) ?? []),
  };
}
