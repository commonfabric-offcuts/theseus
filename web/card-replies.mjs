import { isDismissOnlyMessage } from './question-state.mjs';
import { timingCall } from './action-timing.mjs';
import { InlineComposer } from './inline-composer.mjs';
import { revealCardReply } from './compose-bar.mjs';
import { holdsWriting } from './editor.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { uploadWork, currentImages, imageBarrier } from './upload-state.mjs';
import { morphReply, paintReplyPill, replyMorphStart, replyPill } from './reply-pill.mjs';

export function cloneInlineReply(template, prefix) {
  const root = template.cloneNode(true);
  const ids = new Map([...root.querySelectorAll('[id]')].map(el => [el.id, el.id.replace(/^inline-/, prefix)]));
  root.id = `${prefix}composer`;
  root.classList.remove('inline-composer');
  root.classList.add('card-reply-composer');
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (ids.has(el.id)) el.id = ids.get(el.id);
    for (const attr of ['for', 'aria-labelledby', 'aria-describedby', 'aria-controls']) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, el.getAttribute(attr).split(' ').map(id => ids.get(id) ?? id).join(' '));
    }
  }
  root.querySelector('.sheet-close')?.remove();
  return root;
}

const settled = item => !item.detached && (item.status === 'confirmed' || item.restoredWriting);
const keepsReply = editor => holdsWriting(editor.draft) || uploadWork(editor) || editor.submissions?.length;

// Keep the writing's bottom where it was when its image strip changes. Ignore
// an offscreen reply: an upload finishing there must not pull the page away.
export function holdReplyImages(field, delta, win = window) {
  if (!delta || !field.getClientRects().length) return;
  const rect = field.closest('.field-box').getBoundingClientRect(), vv = win.visualViewport;
  const body = field.closest('.message-window-body');
  if (!body && field.closest('.message-window-footer')) return;
  const visible = body?.getBoundingClientRect();
  const viewportTop = vv?.offsetTop ?? 0;
  const top = Math.max(viewportTop, visible?.top ?? -Infinity);
  const bottom = Math.min(viewportTop + (vv?.height ?? win.innerHeight), visible?.bottom ?? Infinity);
  if (top >= bottom) return;
  const before = { top: rect.top - delta, bottom: rect.bottom - delta };
  if (before.bottom <= top || before.top >= bottom) return;
  const wanted = Math.max(top + Math.min(rect.height, bottom - top), Math.min(bottom, before.bottom));
  (body ?? win).scrollBy({ top: rect.bottom - wanted, behavior: 'instant' });
}

export function replyNeedsWide(field, draft, win = window) {
  if (draft.quotes?.length || /^> /m.test(draft.body)) return true;
  if (!draft.body) return false;
  const style = win.getComputedStyle(field), line = parseFloat(style.lineHeight);
  const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  if (!(line > 0)) return false;
  const { height, whiteSpace } = field.style, scroll = field.scrollTop;
  try { field.style.height = '0px'; field.style.whiteSpace = 'pre-wrap'; return field.scrollHeight > 4 * line + padding + 1; }
  finally { field.style.height = height; field.style.whiteSpace = whiteSpace; field.scrollTop = scroll; }
}

// Independent DOM adapters, one per message. All durable writing, uploads,
// uncertain sends and recovery still belong to the page's EditorRegistry.
export class CardReplies {
  constructor({ template, registry, topic, callbacks, offer, discover, say, changed = () => {}, mount, holdSend, replyHost = () => null }) {
    Object.assign(this, { template: template.cloneNode(true), registry, topic, callbacks, offer, discover, say, changed });
    if (mount) this.mount = mount;
    if (holdSend) this.holdSend = holdSend;
    this.replyHost = replyHost;
    this.rows = new Map(); this.closed = new Set(); this.loads = new Map(); this.queue = new Map(); this.loading = 0;
    this.readerHandoffs = new WeakMap();
  }
  mount(paint) { return paint(); }
  holdSend(paint) { return paint(); }
  surface(p) { return this.rows.get(p?.source?.source_ref?.id)?.ui; }
  place(id, row = this.rows.get(id)) {
    if (!row) return;
    const { card, ui } = row, host = row.inlineHost ? card : this.replyHost(id) ?? card;
    if (ui.root.parentElement === host) return;
    const focused = ui.root.contains(ui.root.ownerDocument.activeElement) ? ui.root.ownerDocument.activeElement : null;
    const selection = typeof focused?.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    // The saved reply can arrive after the reader has aimed at the note.
    // Grow below the message and its corner, keeping that tap on the note.
    host.append(ui.root);
    if (focused) {
      focused.focus({ preventScroll: true });
      if (selection) focused.setSelectionRange(...selection);
    }
  }
  retire(id) {
    this.loads.delete(id); this.queue.delete(id);
    const row = this.rows.get(id); if (!row) return;
    row.stopRecipients?.();
    if (row.pill) row.card.removeAttribute('data-reply-draft');
    row.observer?.disconnect(); row.ui.dispose(); row.ui.root.remove(); this.rows.delete(id);
  }
  dispose() { this.disposed = true; for (const id of this.rows.keys()) this.retire(id); this.queue.clear(); }
  shown(id) { const row = this.rows.get(id); return Boolean(row && !row.ui.root.hidden && row.card.isConnected); }
  sync(items, cardOf) {
    if (this.disposed) return;
    for (const item of items) {
      if (!this.rows.has(item.id) && (!item.yours?.reply || this.closed.has(item.id))) continue;
      const row = this.rows.get(item.id), card = cardOf(item.id);
      if (row?.inlineHost && row.card.isConnected) continue;
      if (row && card && row.card !== card) { row.card = card; this.place(item.id, row); }
      if (item.yours?.reply && card && !this.rows.has(item.id) && !this.closed.has(item.id)) this.queue.set(item.id, card);
    }
    for (const [id, row] of this.rows) if (!row.card.isConnected) this.retire(id);
    this.drain();
  }
  drain() {
    while (this.loading < 2 && this.queue.size && !this.disposed && !this.registry.disposed) {
      const [id, card] = this.queue.entries().next().value; this.queue.delete(id); ++this.loading;
      this.open(id, card, { focus: false }).catch(error => this.say(error)).finally(() => { --this.loading; this.drain(); });
    }
  }
  async open(id, card, { focus = true, timing = null, coverOnly = false, inlineHost = false, opener = null,
    destination = null, recipientScope = null, keepOpen = false, canOpen = () => true } = {}) {
    if (!card?.isConnected || this.disposed || this.registry.disposed) return null;
    const origin = opener === replyPill(card) && opener && !this.shown(id) ? replyMorphStart(opener) : null;
    let row = this.rows.get(id);
    if (!row) {
      let load = this.loads.get(id);
      if (!load) {
        load = { pending: 0, state: this.registry.initializeCard({ kind: 'message', id }, destination ?? this.topic(), timing) };
        this.loads.set(id, load);
      }
      load.pending++;
      const waited = timingCall(timing, 'span', 'session_queue');
      let p;
      try {
        try { p = await load.state; } finally { waited?.(); }
        // Callers share the source read. The caller still at this card owns
        // mounting its reply, including when it has returned to a pending read.
        if (!p || !card.isConnected || this.disposed || this.registry.disposed || this.loads.get(id) !== load || !canOpen() ||
            (!coverOnly && isDismissOnlyMessage(p.source, this.registry.bootstrap?.actor))) return null;
        if (destination && (p.source.topic_id !== destination.id || p.topic.id !== destination.id))
          throw Error('This message changed topics. Open its reply again.');
        row = this.rows.get(id);
        if (!row) {
          // A restored draft or a window can reach this path without the feed button.
          // The cover's own question field still uses a private composer for handoff.
          this.offer(p, recipientScope?.reach);
          const prefix = `reply-${id}-`;
          const root = cloneInlineReply(this.template, prefix);
          const ui = new InlineComposer({ ...this.callbacks, ...recipientScope,
            captureSend: (p, field) => {
              const current = this.rows.get(id);
              if (current?.p === p && !current.coverOnly && !current.inlineHost && this.shown(id))
                return this.callbacks.captureDossierSend?.(current.card, field);
              return null;
            },
            pending: (p, editor, item, pencilCurrent) => {
              const current = this.rows.get(id);
              // The centered editor stays mounted. Only its open Pencil
              // may hand focus back to a pending card on keyboard send.
              if (current?.keepOpen) {
                const pencil = current.ui.replyPencil;
                return current.p === p && pencilCurrent?.() && pencil?.hostedReplyField === current.ui.field &&
                  this.callbacks.pending?.(p, editor, item) === true;
              }
              if (this.callbacks.pending?.(p, editor, item) !== true) return false;
              if (current?.p === p && !holdsWriting(editor.draft)) this.holdSend(() => this.hide(id, current, { focus: false }));
              return true;
            }, sent: (p, result) => this.sent(id, p, result) }, { root, prefix, cardReply: true });
          const preview = card.querySelector(':scope > .message-preview');
          const sourceHeight = preview?.clientHeight ? Math.max(24, Math.min(preview.clientHeight, card.clientHeight - (card.scrollHeight - preview.clientHeight))) : 240;
          row = { ui, card, p, sourceHeight, composing: false, coverOnly, inlineHost, keepOpen };
          ui.field.addEventListener('compositionstart', () => { row.composing = true; });
          ui.field.addEventListener('compositionend', () => { row.composing = false; });
          this.rows.set(id, row);
          root.addEventListener('click', event => event.stopPropagation());
          root.addEventListener('keydown', event => {
            if (row.keepOpen || root.hidden || event.key !== 'Escape' || event.defaultPrevented ||
                event.isComposing || ui.bar.panel || ui.naming.sheet.open) return;
            event.preventDefault(); event.stopPropagation(); this.close(id).catch(error => ui.notice(error));
          });
          const close = root.ownerDocument.createElement('button'); close.type = 'button'; close.className = 'card-reply-close';
          close.textContent = '×'; close.setAttribute('aria-label', 'Close and clear the reply');
          close.onclick = () => (row.pill ? this.close(id) : this.clear(id)).catch(error => ui.notice(error));
          root.append(close);
          const clear = root.ownerDocument.createElement('button');
          clear.type = 'button'; clear.className = 'tile';
          clear.textContent = 'Clear reply'; clear.hidden = true;
          clear.onclick = () => {
            ui.bar.close();
            this.clear(id).catch(error => ui.notice(error));
          };
          root.querySelector('.plus-panel .tiles')?.append(clear);
          row.close = close; row.clear = clear;
          ui.$('taller-field').classList.add('reply-height');
          ui.bar.setTall(false);
          ui.field.placeholder = 'Write a reply…'; ui.$('writing-to').hidden = true;
          this.mount(() => {
            this.place(id, row);
            if (recipientScope) ui.$('recipient-input').removeAttribute('list');
            ui.show(p); root.hidden = coverOnly;
            if (!coverOnly) ui.bar.expand();
          });
          const fieldBox = ui.field.closest('.field-box');
          let fieldTop = fieldBox.offsetTop;
          row.observer = new ResizeObserver(() => {
            // The strip entering the grid also introduces its row gap. Its
            // own height alone misses that part of the writing's movement.
            if (root.hidden || this.registry.current || p.hidden) { fieldTop = null; return; }
            const next = fieldBox.offsetTop, delta = fieldTop === null ? 0 : next - fieldTop; fieldTop = next;
            holdReplyImages(ui.field, delta);
          });
          row.observer.observe(ui.$('attachments'));
          this.discover(p, p.editors.reply);
        }
      } finally {
        if (--load.pending === 0) {
          const current = this.loads.get(id);
          if (current === load) this.loads.delete(id);
          if ((!current || current === load) && p && !this.rows.has(id) &&
              this.registry.cards.get(id) === p && this.registry.current !== p) this.registry.cards.delete(id);
        }
      }
    }
    // A shared load can finish after this particular caller's host left.
    if (!row || !card.isConnected || this.disposed || this.registry.disposed || !canOpen()) return null;
    if (destination && row.p.topic.id !== destination.id) throw Error('This reply belongs to another topic.');
    if (row.keepOpen && !keepOpen) {
      if (focus && row.ui.field.getClientRects().length && !this.registry.current) {
        row.ui.field.focus({ preventScroll: true });
        if (row.ui.field.ownerDocument.activeElement === row.ui.field) timingCall(timing, 'endpoint', 'reply_focused');
      }
      return row.p;
    }
    if (recipientScope) Object.assign(row.ui.callbacks, recipientScope);
    if (row.card !== card && (inlineHost || (row.inlineHost && focus))) {
      row.card.removeAttribute('data-card-reply');
      if (row.pill) row.card.removeAttribute('data-reply-draft');
      row.card = card;
      row.inlineHost = inlineHost;
      this.place(id, row);
    }
    row.keepOpen = keepOpen;
    const close = row.ui.root.querySelector('.card-reply-close');
    if (close) close.hidden = keepOpen;
    if (focus || coverOnly || keepOpen) {
      row.ui.opening = Symbol();
      row.clickOpened = true;
      this.closed.delete(id);
    }
    if (focus) {
      row.opener = opener;
      for (const [otherId, other] of this.rows) {
        if (!canOpen()) return null;
        const editor = other.p.editors.reply;
        if (other !== row && other.clickOpened && !other.keepOpen && !other.p.hidden && !keepsReply(editor))
          await this.close(otherId, { focus: false });
      }
    }
    // Centering a dossier can reuse an editor prepared by a cover transfer.
    // Expose that editor even when its host mounts without taking focus.
    if (focus || keepOpen) row.coverOnly = false;
    else if (coverOnly && row.p.hidden) row.coverOnly = true;
    if (!canOpen()) return null;
    if (this.closed.has(id)) return row.p;
    this.mount(() => { row.p.hidden = false; this.paint(); });
    if (recipientScope) {
      row.stopRecipients?.();
      row.stopRecipients = recipientScope.followRecipients?.(row.ui);
    }
    // The center's box is always ready to write in, so it never rests on one clipped line.
    if (keepOpen) row.ui.bar.expand();
    this.changed(id);
    if (focus && !this.registry.current) {
      row.ui.bar.expand(); row.ui.field.focus({ preventScroll: true }); revealCardReply(row.ui.field);
      if (timing && row.ui.field.ownerDocument.activeElement === row.ui.field) timingCall(timing, 'endpoint', 'reply_focused');
    }
    if (row.pill && !row.ui.root.hidden) morphReply(origin, row.ui.root, true);
    return row.p;
  }
  async close(id, { focus = true, releaseHost = false, finish = null } = {}) {
    const row = this.rows.get(id);
    if (!row) return false;
    const opening = row.ui.opening;
    const current = () => this.rows.get(id) === row && row.ui.opening === opening && !this.disposed;
    const hide = () => {
      const from = focus && row.pill ? replyMorphStart(row.ui.root) : null;
      if (releaseHost) row.keepOpen = false;
      const hidden = this.hide(id, row, { focus });
      if (hidden) morphReply(from, replyPill(row.card), false);
      return hidden;
    };
    // The registry's activity repaint observes the hidden presentation. Fold
    // the card with the reply still in layout before that repaint can run.
    if (finish) return this.registry.hideCard(row.p, { current, finish: () => finish(hide) });
    if (focus && row.pill) return this.registry.hideCard(row.p, { current, finish: hide });
    if (!await this.registry.hideCard(row.p, { current }) || !current()) return false;
    return hide();
  }
  async clear(id) {
    const row = this.rows.get(id);
    if (!row || row.p.closing) return false;
    const { p, ui } = row, opening = ui.opening;
    const current = () => this.rows.get(id) === row && ui.opening === opening && !this.disposed;
    const undo = await this.registry.clearCardReply(p, { current });
    if (!undo) return current() && this.close(id);
    if (current()) {
      ui.drawEditor();
      ui.paintRecipients();
      this.hide(id, row);
    }
    const report = error => this.say(error);
    showDossierUndo(ui.root.ownerDocument, 'Reply cleared', async () => {
      try {
        if (this.disposed || !await undo.restore()) return;
        if (this.rows.get(id) !== row || !row.card.isConnected) return;
        ui.drawEditor();
        ui.paintRecipients();
        if (!this.registry.current && !this.registry.pendingOpen) await this.open(id, row.card, { opener: row.opener });
      } catch (error) { report(error); }
      finally { await undo.expire().catch(report); }
    }, undefined, 'Undo', { duration: 6000, expired: () => undo.expire().catch(report) });
    return true;
  }
  hide(id, row, { focus = true } = {}) {
    row.stopRecipients?.(); row.stopRecipients = null;
    row.p.hidden = true;
    this.closed.add(id); row.ui.bar.close(); row.ui.root.hidden = true; row.card.removeAttribute('data-card-reply');
    row.ui.bar.setTall(false);
    this.syncPill(row);
    if (focus) {
      const pill = row.opener?.hasAttribute('data-reply-pill') ? replyPill(row.card) : null;
      const opener = pill ?? row.opener;
      pill?.setAttribute('data-reply-focus-return', '');
      opener?.focus({ preventScroll: true });
      pill?.removeAttribute('data-reply-focus-return');
      if (!opener || row.card.ownerDocument.activeElement !== opener) row.card.focus({ preventScroll: true });
    }
    this.changed(id);
    return true;
  }
  // Capture only the visible empty reply on which the action began. A later
  // receipt cannot close writing, a different card, or a new opening.
  captureEmpty(id) {
    const row = this.rows.get(id);
    if (!row) return null;
    const { card, p, ui } = row, editor = p.editors.reply;
    const safe = () => this.rows.get(id) === row && !row.keepOpen && row.card === card && this.shown(id) &&
      this.registry.isCurrent(p, editor) && !row.composing && ui.field.value === '' &&
      !holdsWriting(editor.draft) && !uploadWork(editor) &&
      editor.submissions.every(settled) &&
      this.registry.saveSign(editor).state === 'saved' && !this.registry.doubt(editor, { localOnly: true }).count;
    if (!safe()) return null;
    const { opening } = ui, { localVersion, clientCycleId } = editor;
    return () => {
      if (ui.opening !== opening || editor.localVersion !== localVersion ||
          editor.clientCycleId !== clientCycleId || !safe()) return false;
      const focus = ui.root.contains(ui.root.ownerDocument.activeElement);
      return this.hide(id, row, { focus });
    };
  }
  readerClosed(p) {
    // Registry.close has already kept this Reader's registered writing. Only
    // its empty click-opened card changes visibility; writing stays visible.
    const id = p?.source?.source_ref?.id, row = this.rows.get(id);
    if (p?.fromCardReply && row?.clickOpened && !row.keepOpen &&
        row.p.editors.reply === p.editors.reply && !keepsReply(p.editors.reply)) this.hide(id, row, { focus: false });
  }
  trackReaderHandoff(p, editor, item) {
    const id = p?.source?.source_ref?.id, row = this.rows.get(id);
    if (!p?.fromCardReply || !row?.clickOpened || row.p.hidden || row.p.editors.reply !== editor) return;
    const { opening } = row.ui, { localVersion, clientCycleId } = editor;
    let closed = false, published = false;
    // Either acknowledgement may arrive first. Only this opening and the
    // publication already kept by its editor can retire the empty card reply.
    const finish = () => {
      if (!closed || !published) return;
      this.readerHandoffs.delete(item);
      if (this.rows.get(id) !== row || row.ui.opening !== opening ||
          editor.localVersion !== localVersion || editor.clientCycleId !== clientCycleId) return;
      const close = this.captureEmpty(id);
      if (close) this.holdSend(close);
    };
    this.readerHandoffs.set(item, () => { published = true; finish(); });
    return handed => {
      if (!handed) { this.readerHandoffs.delete(item); return; }
      closed = true; finish();
    };
  }
  published(editor, item) {
    for (const row of this.rows.values()) if (row.p.editors.reply === editor) row.ui.published(item);
    if (item.status === 'confirmed' && !item.detached) this.readerHandoffs.get(item)?.();
  }
  async readerSent(p, result, current) {
    const id = p?.source?.source_ref?.id, row = this.rows.get(id);
    if (!p?.fromCardReply || !row || row.p.editors.reply !== p.editors.reply || !current()) return;
    const opening = row.ui.opening, editor = p.editors.reply, version = editor.localVersion, cycle = editor.clientCycleId;
    if (!await this.registry.close(p, { current })) return;
    // Close keeps the shared writing before releasing the Reader. A newer
    // opening, edit or navigation during that await keeps its ownership.
    if (this.rows.get(id) !== row || row.ui.opening !== opening || editor.localVersion !== version ||
        editor.clientCycleId !== cycle || holdsWriting(editor.draft) || currentImages(editor).length || imageBarrier(editor) ||
        this.registry.current || this.registry.pendingOpen || this.registry.disposed) return;
    return this.sent(id, row.p, result, p.opener);
  }
  sent(id, p, result, returnedFocus = null) {
    const row = this.rows.get(id);
    if (!row || row.p !== p || row.keepOpen || holdsWriting(p.editors.reply.draft)) return;
    // The session has already persisted publication and its empty successor.
    // Hide synchronously: no close/save await may swallow a later opening.
    const doc = row.ui.root.ownerDocument, focused = row.ui.root.contains(doc.activeElement) || Boolean(returnedFocus && doc.activeElement === returnedFocus), opening = row.ui.opening;
    this.holdSend(() => this.hide(id, row, { focus: false }));
    if (focused) return this.callbacks.sent?.(result, () => row.ui.opening === opening && p.hidden &&
      !this.registry.current && !this.registry.pendingOpen && !holdsWriting(p.editors.reply.draft) &&
      (!doc.activeElement || doc.activeElement === doc.body || doc.activeElement === returnedFocus || row.ui.root.contains(doc.activeElement)), row.card);
  }
  sharedSent(p, saved = false) {
    const id = p?.source?.source_ref?.id, row = this.rows.get(id), editor = p?.editors.reply;
    if (!row || row.p !== p || p.hidden || editor.dirty || this.registry.current || this.registry.pendingOpen) return;
    // The exact sent generation has been replaced and kept by its session.
    // Draw even a focused old field before hiding; later input was fenced out.
    row.ui.drawEditor();
    if (saved) return;
    const imageWork = editor.visibleReply ? imageBarrier(editor) : uploadWork(editor);
    if (!row.keepOpen && !holdsWriting(editor.draft) && !imageWork && !this.registry.doubt(editor, { localOnly: true }).count)
      this.hide(id, row, { focus: false });
  }
  from(id) {
    const row = this.rows.get(id);
    return row && this.shown(id) ? { wide: replyNeedsWide(row.ui.field, row.p.editors.reply.draft) } : false;
  }
  syncPill(row) {
    const { card, ui } = row;
    const wasPill = row.pill;
    row.pill = Boolean(replyPill(card) && ui.root.parentElement === card && !row.keepOpen);
    if (!wasPill && !row.pill) return;
    const editor = row.p.editors.reply;
    const draft = holdsWriting(editor.draft) || uploadWork(editor);
    card.toggleAttribute('data-reply-draft', row.pill && draft);
    ui.root.toggleAttribute('data-reply-pill-composer', row.pill);
    if (row.close) row.close.setAttribute('aria-label', row.pill ? 'Close reply, keeping the writing' : 'Close and clear the reply');
    if (row.clear) row.clear.hidden = !row.pill || !draft;
    paintReplyPill(card);
  }
  paint(editor = null) {
    for (const [id, row] of this.rows) {
      if (editor && row.p.editors.reply !== editor) continue;
      const reply = row.p.editors.reply;
      // A direct Reader can restore this passive field while its draft is
      // saved. Its confirmed history is not unfinished writing. Once the
      // Reader closes, retire only that empty passive successor; explicit
      // openings, uncertain sends and later writing keep their own surface.
      if (!row.p.hidden && !row.clickOpened && !this.registry.current && !this.registry.pendingOpen && !this.registry.disposed &&
          reply.submissions?.length && reply.submissions.every(settled) &&
          !reply.dirty && !reply.journalError && !reply.authorityRecovery && !reply.conflict && !reply.unavailable &&
          !holdsWriting(reply.draft) && !uploadWork(reply) && !this.registry.doubt?.(reply, { localOnly: true })?.count) {
        this.hide(id, row, { focus: false }); continue;
      }
      const hidden = row.p.hidden || row.coverOnly || Boolean(this.registry.current);
      if (!hidden && !row.card.hasAttribute('data-card-reply')) {
        row.card.style.setProperty('--reply-message-height', `${row.sourceHeight}px`);
      }
      const shownAgain = !hidden && row.ui.root.hidden;
      row.ui.root.hidden = hidden; row.card.toggleAttribute('data-card-reply', !hidden);
      this.syncPill(row);
      if (!hidden && row.ui.field.value !== reply.draft.body && row.ui.root.ownerDocument.activeElement !== row.ui.field) row.ui.drawEditor();
      else if (shownAgain && row.ui.bar.state === 'writing') row.ui.bar.fit();
      row.ui.paintStatus(); if (!hidden) row.ui.bar.expand();
    }
  }
}
