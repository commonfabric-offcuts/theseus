// One request/activity owner for cover refreshes (738) and message updates (786).
// Core owns pending/completed; this keeps only unconfirmed exact envelopes.
import { glyph } from './glyphs.mjs';
import { linkNode } from './links.mjs';
import { notTaken, NOT_TAKEN } from './api.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { stackCover } from './stack-order.mjs';
import { clock, datedTime, timeNode } from './times.mjs';

let runtime = null;
const requests = new Map(), painters = new WeakMap(), activityUpdates = new WeakMap();
export const configureCoverRefresh = provider => { runtime = provider; };
const authorityKey = value => JSON.stringify([value?.authority_id, value?.authority_epoch]);
const storageKey = (binding, target) => `aim-next-${target.type === 'cover' ? 'cover' : 'message'}-refresh:${JSON.stringify([binding.instance_id, binding.actor, target.id])}`;
const commandKind = target => target.type === 'cover' ? 'stack.cover_refresh' : 'message.refresh';
const revisionField = target => target.type === 'cover' ? 'cover_revision' : 'message_revision';

export function mayAskForUpdate(item, viewer) {
  const author = item?.author_id ?? item?.author;
  return Boolean(item && item.author_kind === 'agent' && typeof author === 'string' && author && author !== viewer);
}
const messageTarget = item => ({ type: 'message', id: item.id ?? item.source_ref?.id,
  revision: item.revision ?? item.current_revision ?? 1,
  refresh: item.acts?.message_refresh, refresh_revision: item.acts?.message_refresh_revision ?? 0 });

// Exported so focused contracts exercise the very same door used by both UIs.
export function refreshRequest(doc, target) {
  if (!runtime || !target.id || !Number.isSafeInteger(target.revision)) return null;
  const { bootstrap } = runtime(), key = storageKey(bootstrap, target);
  let local = requests.get(key);
  if (!local) {
    local = { sending: null, request: null, confirmed: null, seen: -1, value: null, targetRevision: 0, error: '' };
    // Browsers can deny the storage getter itself. Warn on activation
    // unless we actually found a saved request that needs recovery.
    let saved;
    try {
      const storage = doc.defaultView?.localStorage;
      if (!storage) local.storageFailed = true;
      else saved = storage.getItem(key);
    } catch { local.storageFailed = true; }
    try {
      const kept = JSON.parse(saved ?? 'null');
      if (kept) {
        if (kept.instance_id !== bootstrap.instance_id || kept.kind !== commandKind(target) ||
            kept.target?.message_id !== target.id || typeof kept.operation_id !== 'string' ||
            !Number.isSafeInteger(kept.expected?.[revisionField(target)]) || !kept.expected?.authority ||
            Object.keys(kept.args ?? {}).length) throw Error('The saved update request could not be read safely.');
        local.request = kept;
        local.error = 'The update request is not confirmed. Ask again to retry the same request.';
      }
    } catch { local.error = 'The saved update request could not be read safely.'; local.storageFailed = true; }
    requests.set(key, local);
  }
  local.targetRevision = Math.max(local.targetRevision, target.revision);
  if ((target.refresh_revision ?? 0) > local.seen) {
    local.seen = target.refresh_revision ?? 0; local.value = target.refresh;
  }
  const repaint = () => {
    for (const node of doc.querySelectorAll('[data-cover-refresh]')) if (node.dataset.coverRefresh === key) painters.get(node)?.();
    runtime()?.paintWindowUpdate?.();
  };
  const retire = request => {
    if (local.request !== request) return;
    local.request = null;
    // The refreshed content can arrive ahead of the command response.
    // Once verified, this operation no longer holds any of its controls.
    local.sending = null;
    try {
      const storage = doc.defaultView.localStorage;
      // A different tab may already have kept the next request.
      if (JSON.parse(storage.getItem(key))?.operation_id === request.operation_id) storage.removeItem(key);
    } catch { /* Core has the fact. */ }
  };
  const state = () => {
    if (local.confirmed && local.seen >= local.confirmed.revision) local.confirmed = null;
    const refresh = local.confirmed?.value ?? local.value;
    if (local.request && refresh?.operation_id === local.request.operation_id) {
      retire(local.request); local.error = '';
    }
    // A late request response cannot revive activity after ordinary edited words arrived.
    const pending = refresh?.state === 'pending' && !(target.type === 'message' && local.targetRevision > refresh.observed_revision);
    const busy = Boolean(local.sending) && !(target.type === 'message' && local.targetRevision > local.sending.revision);
    return { refresh, pending, busy, error: local.error, sendingAt: local.sending?.at };
  };
  const send = async () => {
    if (state().pending || local.sending) return;
    const sending = local.sending = { at: clock.now(),
      revision: local.request?.expected?.[revisionField(target)] ?? target.revision };
    local.error = ''; repaint();
    const current = runtime();
    try {
      if (local.storageFailed) throw Error('Private request storage is unavailable. Reload before asking for an update.');
      if (!local.request) {
        const { authority_id, authority_epoch } = current.bootstrap.authority;
        local.request = { v: 1, instance_id: current.bootstrap.instance_id, operation_id: crypto.randomUUID(),
          kind: commandKind(target), target: { message_id: target.id },
          expected: { [revisionField(target)]: target.revision, authority: { authority_id, authority_epoch } }, args: {} };
        try { doc.defaultView.localStorage.setItem(key, JSON.stringify(local.request)); }
        catch (error) { local.request = null; throw Error('The update request could not be kept on this device. Nothing was sent.', { cause: error }); }
      }
      const request = local.request;
      if (authorityKey(request.expected.authority) !== authorityKey(current.bootstrap.authority)) {
        throw Error('This saved update belongs to an earlier instance binding. It is kept for reconciliation.');
      }
      const accept = receipt => {
        if (local.request !== request) return;
        if (receipt?.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id || receipt.kind !== request.kind) {
          throw Error('The update request could not be confirmed. Ask again to retry the same request.');
        }
        if (receipt.status === 'committed' && receipt.recorded === true) {
          // Coalescing keeps another ask's activity ID. The outer receipt
          // still confirms this exact request, even after the sender returned.
          if (!local.confirmed || receipt.result.refresh_revision > local.confirmed.revision) {
            local.confirmed = { value: receipt.result.refresh, revision: receipt.result.refresh_revision };
          }
          local.error = '';
        } else if (receipt.recorded === true || receipt.error?.code === 'INVALID_ARGUMENT') {
          local.error = receipt.error?.message ?? 'The update request was refused; the writing is kept.';
        } else {
          throw Error(`${receipt.error?.message ?? 'The request is not confirmed'}. Ask again to retry it.`);
        }
        retire(request);
      };
      let receipt;
      try {
        receipt = await current.api.command(structuredClone(request), {
          describe: () => target.type === 'cover' ? 'requesting a cover update' : 'requesting a message update',
          onChecked: answer => {
            if (local.request !== request) return;
            accept(answer);
            repaint();
            current.changed();
          },
        });
      }
      catch (error) {
        if (local.request !== request) return;
        const why = notTaken({ error });
        throw Error(`${why.why ?? NOT_TAKEN[why.kind] ?? 'The connection was interrupted'}. The request is not confirmed; ask again to retry it.`, { cause: error });
      }
      accept(receipt);
    } catch (error) { local.error = error.message; }
    finally {
      if (local.sending === sending) local.sending = null;
      repaint();
      current.changed();
    }
  };
  return { key, state, send };
}

const requestLink = (doc, topicId, messageId, words = '') => linkNode(doc, words,
  { route: { kind: 'topic', id: topicId, message: messageId }, written: true });

const requestLineClass = 'refresh-request-line';

// One latest line per target, from the same monotonic state as its control.
// Old request messages keep their links and get no retrospective line.
export function refreshLine(doc, target, context) {
  const request = refreshRequest(doc, target);
  if (!request) return null;
  // A pinned cover's menu is outside Deep dive. Its feedback must stay
  // visible even before the first request has a receipt or if it fails.
  const pinned = target.type === 'cover' && context.pinnedCover;
  if (!pinned && !request.state().refresh?.request_id) return null;
  let drawn = null;
  const line = doc.createElement('span'); line.className = requestLineClass; line.dataset.coverRefresh = request.key;
  if (pinned) line.setAttribute('role', 'status');
  const draw = () => {
    const { refresh, busy, error } = request.state(), completed = refresh?.state === 'completed';
    if (pinned && (busy || error)) {
      line.hidden = false;
      line.textContent = error || 'Requesting an update…';
      return;
    }
    if (target.type === 'message') {
      const state = JSON.stringify([refresh, context.nameOf(refresh?.by), context.nameOf(refresh?.recipient), context.nameOf(refresh?.completed_by)]);
      if (state === drawn) return;
      drawn = state;
    }
    // A cover's revision owns its completion footer, including direct writes.
    // Keep the request's timed pending line, without a second completion claim.
    line.hidden = !refresh?.request_id || (target.type === 'cover' && completed);
    if (line.hidden) { line.replaceChildren(); return; }
    const cover = target.type === 'cover', name = context.nameOf;
    const words = completed ? `${name(refresh.completed_by)} ${cover ? 'refreshed the cover' : 'updated this message'}`
      : `${name(refresh.by)} asked ${name(refresh.recipient)} to ${cover ? (target.first ? 'write a cover' : 'refresh the cover') : 'update this message'}`;
    line.replaceChildren(words + ' · ', timeNode(completed ? refresh.completed_ms : refresh.at_ms, doc));
  };
  painters.set(line, draw); draw(); return line;
}

const writtenCover = cover => Boolean(cover && (cover.by !== null || cover.stands || cover.payload));
const coverTarget = cover => ({ type: 'cover', first: !writtenCover(cover), id: cover.root_id, revision: cover.revision,
  refresh: cover.refresh, refresh_revision: cover.refresh_revision });
export const coverRequestLine = (doc, cover, context) => refreshLine(doc, coverTarget(cover), context);

// The panel and its menu share one request, including a send started on
// another copy. Use the press time until Core supplies the request time.
export function pinUpdateButton(doc, target, isCover, existing, current) {
  const request = refreshRequest(doc, isCover ? coverTarget(target) : messageTarget(target));
  if (!request) return null;
  const button = existing ?? doc.createElement('button');
  button.type = 'button';
  button.className = 'topic-pin-update';
  button.dataset.coverRefresh = request.key;
  button.onclick = () => !button.disabled && current(button) && request.send();
  const draw = () => {
    const { refresh, pending, busy, sendingAt, error } = request.state();
    button.disabled = pending || busy;
    const at = pending ? refresh.at_ms : sendingAt;
    if (button.disabled && Number.isFinite(at)) {
      if (button.querySelector('time')?.dataset.ms === String(at)) return;
      const stamp = timeNode(at, doc);
      stamp.title = datedTime(at);
      button.replaceChildren('Asked · ', stamp);
    } else {
      const words = button.disabled ? 'Asked' : error ? 'Not sent · Try again' : 'Ask for update';
      if (button.textContent !== words) button.replaceChildren(words);
    }
  };
  painters.set(button, draw);
  draw();
  return button;
}

export function coverUpdateMenuItem(doc, cover) {
  const request = refreshRequest(doc, coverTarget(cover));
  return request && { label: 'Ask for update', glyph: refreshGlyph, act: request.send, state: request.state };
}

// A pin retains its own wording. Both dossier menus use the same request as the cover corner.
export function dossierCoverUpdateMenuItem(doc, stack, nameOf) {
  const cover = stackCover(stack, { alone: true, provenance: true });
  if (!writtenCover(cover)) return null;
  const update = coverUpdateMenuItem(doc, cover);
  if (!update) return null;
  const { pending, busy, refresh } = update.state();
  const recipient = pending && nameOf(refresh.recipient);
  const label = pending ? `Awaiting ${recipient}’s new cover` :
    busy ? 'Requesting an update' : 'Update cover';
  return { ...update, label, awaiting: pending || busy };
}

function windowUpdateState({ refresh, pending, busy }, nameOf, writer, field = 'message') {
  if (pending || busy) {
    const recipient = (pending && refresh?.recipient) || writer;
    const name = recipient ? nameOf(recipient) : 'the writer';
    return { label: `Asked ${name} to update this ${field}`, waiting: true };
  }
  const until = refresh?.completed_ms + 6000;
  return until > Date.now() ? { label: 'Updated', until } : { label: 'Ask for update' };
}

function activity(doc, target, context, existing = null, header = null) {
  let request = refreshRequest(doc, target);
  if (!request) return null;
  const { windowStatus } = context;
  const isCover = target.type === 'cover', inWindow = Boolean(windowStatus);
  if ((inWindow || !isCover) && existing?.dataset.coverRefresh === request.key && activityUpdates.has(existing)) {
    activityUpdates.get(existing)(target, context, request);
    return existing;
  }
  let drawn = null, windowTimer;
  // A new window starts without the prior notice. The request keeps its retry data.
  let priorError = inWindow ? request.state().error : '';
  // The title bar keeps a stable button in its Tab order, even while
  // the corner swaps its button for a status or a legacy request link.
  const host = header ? existing ?? doc.createElement('button') : doc.createElement('span');
  host.className = header ? 'stack-tool' : isCover ? 'cover-refresh' : inWindow ? 'message-window-update-control' : 'message-update';
  if (header) host.dataset.tool = 'update';
  host.dataset.coverRefresh = request.key;
  const draw = () => {
    const state = request.state();
    const { refresh, pending, busy, error: requestError } = state;
    if (!requestError) priorError = '';
    const error = requestError === priorError ? '' : requestError;
    const windowState = inWindow ? windowUpdateState(state, context.nameOf, context.writer, target.type) : null;
    const legacy = !header && pending && Boolean(refresh.request_message_id), open = legacy ? '. Open the request' : '';
    if (inWindow || !isCover) {
      const snapshot = inWindow ? [windowState, error, legacy && refresh.request_message_id, context.topicId]
        : [refresh, pending, busy, error, context.topicId,
          refresh && [context.nameOf(refresh.recipient), context.nameOf(refresh.by), context.nameOf(refresh.completed_by)]];
      const visible = JSON.stringify(snapshot);
      if (visible === drawn) return;
      drawn = visible;
    }
    const label = pending ? (isCover ? (target.first ? `Asked ${context.nameOf(refresh.recipient)} to write a cover${open}` : `Awaiting ${context.nameOf(refresh.recipient)}’s new cover${open}`)
      : `Asked ${context.nameOf(refresh.recipient)} to update this message${open}`)
      : busy ? 'Requesting an update' : target.first ? 'Ask for a cover' : 'Ask the writer to refresh this cover';
    const control = header ? host : legacy ? requestLink(doc, context.topicId, refresh.request_message_id)
      : doc.createElement(pending && !inWindow ? 'span' : 'button');
    if (!header) control.className = isCover ? 'cover-refresh-glyph' : inWindow ? 'message-window-update' : 'message-update-activity';
    const name = windowState ? windowState.label + open : label;
    const sameGlyph = header && control.getAttribute('aria-label') === name;
    if (!sameGlyph) control.setAttribute('aria-label', name);
    control.dataset.pending = String(pending || busy);
    if (windowState) {
      const { waiting, until } = windowState;
      if (waiting) {
        const dots = waitingDots(doc, name);
        dots.setAttribute('role', 'status');
        control.append(dots);
      } else control.textContent = '↻';
      doc.defaultView.clearTimeout(windowTimer);
      if (until) windowTimer = doc.defaultView.setTimeout(() => {
        if (host.isConnected) { draw(); runtime()?.paintWindowUpdate?.(); }
      }, until - Date.now() + 1);
    } else if (!sameGlyph) {
      const icon = pending || busy ? waitingDots(doc, label) : glyph(target.first ? 'coverplus' : 'refresh', doc, 17);
      if (header) control.replaceChildren(icon);
      else control.append(icon);
    }
    if (header || (!legacy && (!pending || inWindow))) {
      control.type = 'button';
      const disabled = pending || busy || Boolean(windowState?.until);
      control.setAttribute('aria-disabled', String(disabled));
      control.onclick = async event => {
        event.stopPropagation();
        if (!disabled) await request.send();
      };
    }
    if (header) {
      // Keep keyboard focus on the waiting dots. The click guard above
      // enforces aria-disabled for pointer and keyboard activations.
      header.showError(error);
      return;
    }
    const status = windowStatus ?? activityStatus(doc);
    const statusText = inWindow && error ? `Couldn't ask for an update: ${error}` : error;
    if (status.textContent !== statusText) status.textContent = statusText;
    const focused = host.contains(doc.activeElement);
    if (inWindow) {
      host.replaceChildren(control);
    } else {
      const line = !isCover ? refreshLine(doc, target, context) : null;
      host.hidden = !isCover && !(pending || busy || error || refresh?.request_id);
      host.replaceChildren(...(isCover || pending || busy ? [control] : []), status, ...(line ? [line] : []));
    }
    if (focused && !host.hidden && control.isConnected) control.focus({ preventScroll: true });
  };
  activityUpdates.set(host, (nextTarget, nextContext, nextRequest) => {
    target = nextTarget; context = nextContext; request = nextRequest; draw();
  });
  painters.set(host, draw); draw(); return host;
}

function activityStatus(doc) {
  const status = doc.createElement('span');
  status.className = 'cover-refresh-status';
  status.setAttribute('role', 'status');
  return status;
}

export function coverRefreshTool(doc, cover, first, context, existing, showError) {
  const target = cover ? coverTarget(cover) : first;
  return target && activity(doc, target, context, existing, { showError });
}

export function coverRequestError(doc) {
  const status = activityStatus(doc);
  status.classList.add(requestLineClass);
  return status;
}

export function refreshControl(doc, cover, context, existing) {
  return activity(doc, coverTarget(cover), { ...context, writer: cover.writer ?? cover.by }, existing);
}

export function messageWindowUpdate(doc, item, context, existing) {
  if (!mayAskForUpdate(item, context.viewer)) return null;
  return activity(doc, messageTarget(item), { ...context, writer: item.author_id ?? item.author }, existing);
}
// The request line and dossier menus share the first-cover request owner.
export function firstCoverTarget(stack) {
  const cover = stackCover(stack, { alone: true });
  if (stack.id !== stack.dossier || writtenCover(cover)) return null;
  const acts = stack.head.acts ?? {};
  return { type: 'cover', first: true, id: stack.id, revision: cover?.revision ?? acts.cover_revision ?? 0,
    refresh: cover?.refresh ?? acts.cover_refresh, refresh_revision: cover?.refresh_revision ?? acts.cover_refresh_revision ?? 0 };
}
export function firstCoverMenuItem(doc, stack) {
  const target = firstCoverTarget(stack), request = target && refreshRequest(doc, target);
  if (!request) return null;
  const { pending, refresh } = request.state();
  if (pending && refresh.request_id) return null;
  return pending ? { label: 'Open the cover request', glyph: 'link',
    act: () => requestLink(doc, stack.head.topic_id, refresh.request_message_id, 'Open the cover request').click() }
    : { label: 'Ask for a cover', glyph: 'coverplus', act: request.send, state: request.state };
}
const refreshGlyph = 'refresh';
export function updateMenuItem(doc, item, context) {
  if (!mayAskForUpdate(item, context.viewer)) return null;
  const request = refreshRequest(doc, messageTarget(item));
  return request ? {
    label: 'Ask for update', glyph: refreshGlyph, act: request.send, state: request.state,
    windowState: state => windowUpdateState(state, context.nameOf, item.author_id ?? item.author),
  } : null;
}
export function messageUpdateActivity(doc, item, context, existing = null) {
  if (!mayAskForUpdate(item, context.viewer) && !item.acts?.message_refresh?.request_id) return null;
  return activity(doc, messageTarget(item), context, existing);
}

// Ordinary asks fold their source. Activity follows the message's visible row.
export function messageUpdateHost(card, entry = card) {
  if (entry !== card && card.hidden) return entry;
  if (card.classList.contains('stack-head-card') && card.closest('.reply-stack')?.dataset.headOpen === 'false') return card.querySelector(':scope > .stack-head > .stack-tab-details');
  if (card.dataset.folded === 'true') return card.querySelector(':scope > .message-folded');
  if (card.dataset.earlier === 'true') return card.querySelector(':scope > .message-earlier');
  return card.querySelector(':scope > .message-author');
}
