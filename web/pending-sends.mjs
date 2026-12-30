// Local submission presentation. No item here enters the canonical message map.
import { bigEmoji, bubbleRows, paintBubbleTime } from './direct-messages.mjs';
import { cardClass } from './author-colors.mjs';
import { pendingReplyForLink, pendingReplyStart, rememberPendingReply, refreshPendingChat, releasePendingReply } from './dossier-chat.mjs';
import { paintAuthor } from './marks.mjs';
import { paintReplyLine } from './replies.mjs';
import { paintCardWords, cardWordOptions } from './message-card-content.mjs';
import { paintCardImages, layoutCardPictures, dropCardImages } from './card-images.mjs';
import { samePin } from './upload-state.mjs';
import { cardIn } from './fold.mjs';
import { sendAttemptTime, sendFailureKey, notSentLabel } from './send-failure.mjs';

const retained = new WeakMap(), adopted = new WeakSet();
const cardsOf = host => { if (!retained.has(host)) retained.set(host, new Map()); return retained.get(host); };

export const hasPendingSendCards = host => Boolean(retained.get(host)?.size);
export const pendingSendOf = (host, id) => retained.get(host)?.get(id) ?? null;

// After adoption the feed and the receipt owner can both settle the same
// send. Skip scanning the feed for anchors only when no card can change.
// Retained cards still need removal, even after navigation or detachment.
export function needsPendingPaint(host, editors, topicId) {
  return hasPendingSendCards(host) || editors.some(editor => editor.submissions?.some(item =>
    item.topicId === topicId && item.presentPending && !item.detached && !adopted.has(item)));
}

// Existing list holds protect reading/writing elsewhere. When focus is on
// this local card, hold that one card through its canonical stack placement.
export function keepPendingSendPlace(host, paint, { current = () => true,
  top = node => node.getBoundingClientRect().top,
  keepPageAnchor = false,
  restore = null,
  scroll = delta => host.ownerDocument.defaultView.scrollBy({ top: delta, behavior: 'instant' }) } = {}) {
  const doc = host.ownerDocument, active = doc.activeElement;
  const candidate = active?.closest?.('[data-pending-send]') ?? pendingReplyForLink(active);
  const card = candidate && host.contains(candidate) ? candidate : null;
  const cards = host.querySelectorAll('[data-pending-send]');
  if (!card && !cards.length) return paint();
  // During a feed repaint automatic focus belongs to the submission, but
  // the reading position stays with the page. A pending control can own it
  // while its card still represents the local submission.
  const holdsPlace = node => !keepPageAnchor || node.dataset.pendingSend && node !== active && node.contains(active);
  const selectionOutside = node => {
    const selected = doc.getSelection?.();
    return selected?.isCollapsed === false &&
      !(node?.contains(selected.anchorNode) && node?.contains(selected.focusNode));
  };
  // A browser reparent can blur a connected descendant to BODY. The captured
  // owner, rather than post-move focus, decides whether the hold still applies.
  let held = card && current() && !selectionOutside(card) ? card : null;
  let before = held ? top(held) : null;
  const edge = doc.defaultView.innerHeight ?? Infinity;
  if (held && (before >= edge || before < 0 && held.getBoundingClientRect().bottom <= 0)) before = null;
  // An outside button may keep focus while a visible submitted card moves.
  // Active writing/selection elsewhere keeps the existing list hold instead.
  const writing = /^(INPUT|TEXTAREA|SELECT)$/.test(active?.tagName) || active?.isContentEditable;
  if (!held && current() && !writing && doc.getSelection?.()?.isCollapsed !== false) {
    for (const candidate of cards) {
      const value = top(candidate);
      if (candidate.getClientRects().length && value >= 0 && value < edge) { held = candidate; before = value; break; }
    }
  }
  if (held && !holdsPlace(held)) before = null;
  const result = paint();
  const focused = doc.activeElement;
  const lost = !focused || focused === doc.body;
  if (held?.isConnected && current() && !selectionOutside(held) && (lost || focused === active || held === focused || held.contains(focused))) {
    if (lost && card === held) {
      const same = active?.isConnected && held.contains(active) ? active : held;
      same.focus({ preventScroll: true });
    }
    // The restore owner also settles temporary room. An inner list hold can
    // make the measured delta zero while leaving that room installed.
    const delta = before === null || !holdsPlace(held) ? NaN : top(held) - before;
    if (Number.isFinite(delta)) {
      if (restore) restore(held, before);
      else if (delta !== 0) scroll(delta);
    }
  }
  return result;
}

// Core derives only eligible same-topic replies from source_ref. The source
// facts were read and frozen with A; later editor/Reader state supplies none.
export function pendingSendReplyTo(item) {
  if (item.snapshot?.reply_to != null) return item.snapshot.reply_to;
  const ref = item.sourceRef, source = item.replySource;
  return ref?.kind === 'message' && source?.sourceRef?.kind === 'message' && source.sourceRef.id === ref.id &&
    typeof source.topicId === 'string' && source.topicId && source.topicId === item.topicId &&
    source.destinationId === item.topicId && samePin(source.authority, item.authority) &&
    typeof source.whisper === 'boolean' && (!source.whisper || item.snapshot?.whisper === true) ? ref.id : null;
}

export function pendingSendVisual(editor, item, { authorKind = 'human', parent = null, pictureSize = () => undefined } = {}) {
  const snapshot = item.snapshot;
  const replyTo = pendingSendReplyTo(item);
  // Unknown, unrelated or private-incompatible parent words are not context
  // for this public card, even when a caller still holds that readable source.
  const context = replyTo && parent?.id === replyTo && parent.topic_id === item.topicId &&
    (parent.whisper === false || parent.whisper === true && snapshot.whisper === true) ? parent : null;
  const refs = editor.uploadState?.submission_links?.[item.id]?.refs ?? [];
  const attachments = (snapshot.attachments ?? []).map(ref => {
    const link = refs.find(link => link.media_id === ref.id);
    const entry = link && editor.uploadState.entries.find(entry => entry.selection_id === link.selection_id);
    const ready = entry?.ready_descriptor;
    if (!ready || ready.media_id !== ref.id || ready.state !== 'ready' || ready.media_revision !== 2) return { ...ref };
    const size = ready.width && ready.height ? { width: ready.width, height: ready.height } : pictureSize(ref);
    return { ...ref, ...Object.fromEntries(['name', 'content_type', 'size_bytes', 'sha256', 'inline']
      .filter(key => ready[key] !== undefined).map(key => [key, ready[key]])), ...size };
  });
  return { id: `local:${editor.context.instanceId}:${item.id}`, topic_id: item.topicId,
    author_id: editor.context.actor, author_kind: authorKind, body: snapshot.body, attachments,
    whisper: snapshot.whisper === true, private_to: snapshot.whisper ? snapshot.addressees?.[0] : null,
    reply_to: replyTo, reply_to_author: context?.author_id,
    reply_to_excerpt: context?.body, reply_to_removal: context?.removal, sent_ms: null };
}

// A DM keeps the sent bubble's dimensions. The adjoining status line
// belongs to this local card and leaves with it, including on adoption.
const directLines = new WeakMap();
function directLine(card, item) {
  const line = card.ownerDocument.createElement('div');
  line.className = 'dm-status dm-mine dm-pending';
  const entry = { line, attempted: item.attemptedMs ?? Date.now(), timer: setTimeout(() => {
    entry.timer = null;
    if (entry.sending) line.hidden = false;
  }, 1000) };
  directLines.set(card, entry);
  return entry;
}
function dropDirectLine(card) {
  const entry = directLines.get(card);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.stamp?.remove();
  entry.line.remove();
  directLines.delete(card);
}

export function clearPendingSends(host) {
  if (!host) return;
  for (const card of cardsOf(host).values()) { dropDirectLine(card); releasePendingReply(card); dropCardImages(card); card.remove(); }
  cardsOf(host).clear();
}

export function paintPendingSends(host, editors, { topicId, placed = () => false, target = () => null,
  windowTarget = () => null, lastBubble = null,
  check = () => {}, underway = () => false, checking = () => false, restored = () => {}, current = () => true,
  errorOf = (_editor, item) => item.status === 'refused' ? item.receipt?.error ?? null : null,
  failureReason = () => '',
  visual = (editor, item) => pendingSendVisual(editor, item), nameOf = id => id,
  author = (node, item) => paintAuthor(node, nameOf(item.author_id), null, false),
  readImage = async () => null, pictureLayout = null, displayRules = [], editableCode = () => false, end = null } = {}) {
  if (!host) return;
  if (!current()) { clearPendingSends(host); return; }
  const doc = host.ownerDocument, kept = new Set(), cards = cardsOf(host), groups = new Map();
  let restoreFocus;
  for (const editor of editors) {
    const rows = [];
    for (const item of editor.submissions ?? []) {
      if (item.topicId !== topicId) continue;
      // Keep a specific refusal visible only until the person edits or
      // sends again. Recovery from a lost reply already has its own notice.
      if (item.restoredWriting && (item.receipt?.error?.code === 'SEND_NOT_RECEIVED' ||
          item.restoredVersion !== editor.localVersion || item !== editor.submissions.at(-1))) {
        const card = cards.get(item.id);
        if (card) restored(editor, item, card);
        continue;
      }
      if (!item.presentPending || item.detached || adopted.has(item) ||
          item.status === 'confirmed' && placed(item.receipt?.result?.message_id)) {
        if (rows.length) rows.at(-1).key = null;
        continue;
      }
      const error = errorOf(editor, item), refused = item.status === 'refused' || Boolean(error);
      const key = refused ? sendFailureKey(item, error) : null;
      const offeredWindow = windowTarget(item), floating = offeredWindow?.isConnected ? offeredWindow : null;
      const prior = rows.at(-1);
      if (key && prior?.key === key && prior.floating === floating) {
        prior.folded.push(prior.item.id);
        Object.assign(prior, { item, error, refused });
      } else rows.push({ item, key, error, refused, floating, folded: [] });
    }
    for (const row of rows) {
      const { item, error, refused, floating, folded } = row;
      const id = item.id; kept.add(id);
      let card = cards.get(id);
      if (!card) {
        card = doc.createElement('div'); card.tabIndex = -1; card.setAttribute('role', 'article');
        card.dataset.pendingSend = id;
        if (host.hasAttribute?.('data-direct') && !floating) directLine(card, item);
        else {
          const heading = doc.createElement('span'); heading.className = 'message-author'; card.append(heading);
        }
        const retry = doc.createElement('button'); retry.type = 'button'; retry.className = 'pending-send-check';
        retry.textContent = directLines.has(card) ? 'Show sent message' : 'Show sent reply';
        (directLines.get(card)?.line ?? card).append(retry); cards.set(id, card);
      }
      const message = visual(editor, item);
      card.className = cardClass(message, editor.context.actor) + ' pending-send';
      const direct = directLines.get(card);
      const details = direct?.line ?? card;
      const heading = direct?.line ?? card.querySelector(':scope > .message-author');
      if (direct) {
        direct.message = { ...message, sent_ms: direct.attempted, seq: Infinity };
        card.classList.add('dm-bubble');
        card.toggleAttribute('data-dm-emoji', bigEmoji(message));
      } else author(heading, message);
      let status = details.querySelector('.pending-send-state');
      if (!status) { status = doc.createElement('span'); status.className = 'pending-send-state'; status.setAttribute('role', 'status'); heading.append(status); }
      // Match the confirmed card's presentation so adoption keeps its word nodes and their focus.
      paintCardWords(card, message, cardWordOptions(message, { displayRules, copyFences: 'feed', editableCode: editableCode(message) }));
      let reply = card.querySelector(':scope > .message-reply-to');
      if (message.reply_to) {
        if (!reply) { reply = doc.createElement('span'); reply.className = 'message-reply-to'; card.insertBefore(reply, card.querySelector('.message-preview')); }
        paintReplyLine(reply, message, { nameOf });
      } else reply?.remove();
      paintCardImages(card, message, async attachment => {
        if (!current() || item.detached) return null;
        const blob = await readImage(editor, item, attachment);
        return current() && !item.detached ? blob : null;
      }, false);
      layoutCardPictures(card, message, pictureLayout);
      const automatic = checking(editor, item);
      const active = automatic || underway(editor, item) && !item.blocked;
      const time = refused ? sendAttemptTime(item) : '';
      const state = item.status === 'confirmed' ? 'Sent — placing…' : refused
        ? notSentLabel(item, folded.length + 1) + (time ? ` · ${time}` : '')
        : item.blocked || !active ? 'Confirmation unknown — writing kept here' : 'Sending…';
      // The DM status row also hosts the recovery action. Silence the
      // receipt itself so failed placement can reveal only that action.
      const words = !refused && (automatic || direct && item.status === 'confirmed') ? '' : state;
      if (status.textContent !== words) status.textContent = words;
      card.dataset.sendState = refused ? 'refused' : item.status;
      let reason = details.querySelector('.pending-send-reason');
      if (refused) {
        if (!reason) {
          reason = doc.createElement('p'); reason.className = 'pending-send-reason';
          if (direct) details.append(reason);
          else card.insertBefore(reason, heading.nextElementSibling);
        }
        reason.textContent = failureReason(item, error);
      } else reason?.remove();
      if (folded.some(id => cards.get(id)?.contains(doc.activeElement))) {
        restoreFocus = () => card.focus({ preventScroll: true });
      }
      if (item.restoredWriting) restored(editor, item, card);
      const action = details.querySelector('.pending-send-check');
      action.hidden = active || item.status !== 'confirmed';
      if (direct) {
        direct.sending = Boolean(words && active && !refused);
        details.hidden = action.hidden && (!words || (direct.sending && direct.timer !== null));
      }
      action.onclick = action.hidden ? null : event => { event?.stopPropagation(); return check(editor, item); };
      // The frozen reply destination resolves a dossier container, never the
      // immediate parent card. Canonical records and local submissions stay apart.
      const offered = target(message.reply_to ? { kind: 'message', id: message.reply_to } : null, item);
      const container = floating?.isConnected ? floating : offered && host.contains(offered) ? offered : host;
      if (!direct && message.reply_to) rememberPendingReply(card, message, item.attemptedMs);
      if (!groups.has(container)) groups.set(container, []);
      groups.get(container).push(card);
    }
  }
  for (const [id, card] of cards) if (!kept.has(id)) { dropDirectLine(card); releasePendingReply(card); dropCardImages(card); card.remove(); cards.delete(id); }
  // One reverse cursor per dossier/root group avoids detaching A then B on
  // every unchanged repaint. The root cursor remains before the composer.
  const order = new Map([...cards.values()].map((card, index) => [card, index]));
  for (const [container, group] of groups) {
    // Editors register independently of when their person presses Send.
    group.sort((a, b) => order.get(a) - order.get(b));
    let before = container === host && end?.parentElement === host ? end : null;
    for (let index = group.length - 1; index >= 0; index--) {
      const card = group[index], direct = directLines.get(card), line = direct?.line;
      if (line) {
        if (line.parentElement !== container || line.nextElementSibling !== before) container.insertBefore(line, before);
        before = line;
      }
      if (card.parentElement !== container || card.nextElementSibling !== before) container.insertBefore(card, before);
      before = pendingReplyStart(card);
      if (direct) {
        // Use the same time break and consecutive-sender spacing as the
        // transcript. The preceding bubble can itself still be pending.
        const previous = directLines.get(group[index - 1])?.message ?? lastBubble;
        const message = direct.message;
        const row = bubbleRows(previous ? [previous, message] : [message], message.author_id, null).at(-1);
        card.dataset.group = row.group;
        if (row.day) {
          const stamp = direct.stamp ??= doc.createElement('time');
          stamp.className = 'dm-time';
          paintBubbleTime(stamp, row.day, row.date);
          if (stamp.nextElementSibling !== card) container.insertBefore(stamp, card);
          before = stamp;
        } else direct.stamp?.remove();
      }
    }
    refreshPendingChat(container, group);
  }
  restoreFocus?.();
}

// The canonical painter calls this only after its authorized page is admitted.
export function adoptPendingSend(host, editors, message, { topicId, authority = null, current = () => true } = {}) {
  if (!host || !current() || message?.topic_id !== topicId) return null;
  const cards = cardsOf(host);
  for (const editor of editors) for (const item of editor.submissions ?? []) {
    const receipt = item.receipt, result = receipt?.result;
    if (!item.presentPending || item.detached || item.topicId !== topicId || item.status !== 'confirmed' ||
        receipt?.status !== 'committed' || receipt.recorded !== true || receipt.kind !== 'message.send' ||
        receipt.instance_id !== editor.context.instanceId || receipt.operation_id !== item.sendOperationId ||
        authority && !samePin(item.authority, authority) ||
        result?.message_id !== message.id || message.author_id !== editor.context.actor ||
        Number.isSafeInteger(result.seq) && result.seq !== message.seq) continue;
    const card = cards.get(item.id);
    if (!card?.isConnected) return null;
    const active = host.ownerDocument.activeElement;
    const refocus = card === active || card.contains(active) || Boolean(directLines.get(card)?.line.contains(active));
    dropDirectLine(card);
    const focusedEcho = releasePendingReply(card);
    for (const node of card.querySelectorAll('.pending-send-state, .pending-send-check, .pending-send-reason')) node.remove();
    delete card.dataset.pendingSend; delete card.dataset.sendState; card.classList.remove('pending-send');
    cards.delete(item.id); adopted.add(item);
    // A Chat parent link is a sibling. Its saved replacement may not exist
    // yet, so carry its keyboard focus on the surviving card.
    if (focusedEcho && current() && card.isConnected &&
        (host.ownerDocument.activeElement === host.ownerDocument.body || host.ownerDocument.activeElement === active)) {
      card.focus({ preventScroll: true });
    }
    return { card, refocus: refocus || focusedEcho, active, item, editor };
  }
  return null;
}

// A Live page can beat the send receipt. The canonical card already has a
// position in the stack. Retire the duplicate without moving that card.
export function reconcilePlacedSend(host, editors, message, canonical, options) {
  if (!canonical?.isConnected || canonical.dataset.id !== message?.id) return null;
  const adopted = adoptPendingSend(host, editors, message, options);
  if (!adopted || canonical === adopted.card) return null;
  const { card, refocus, active } = adopted;
  dropCardImages(card); card.remove();
  if (refocus) {
    const target = cardIn(canonical);
    const sameLink = active?.tagName === 'A' ? [...target.querySelectorAll('a')].find(link => link.href === active.href) : null;
    (sameLink ?? target).focus({ preventScroll: true });
  }
}
