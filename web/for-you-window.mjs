import { answerFeedback } from './answer-feedback.mjs';
import { choiceControls } from './ask-choice-controls.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { FloatingWindow } from './floating-window.mjs';
import { forYouRow } from './for-you-row.mjs';
import { readFailure } from './freshness.mjs';
import { refreshesContent, reloader } from './live.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const desktop = '(min-width: 761px) and (pointer: fine)';
const refreshDelay = 180;
const settleTime = 220;
const emptyTime = 1500;
const entranceDistance = 12;
const waitSource = item => item.wait.ask_id ?? item.wait.message_id;
const plainClick = event => !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function node(doc, tag, className, words = '') {
  const element = doc.createElement(tag);
  element.className = className;
  element.textContent = words;
  if (tag === 'button') element.type = 'button';
  return element;
}

export class ForYouWindow {
  constructor({ layer, read, live, reader, nameOf, colorOf, current, boundary, navigate, accept, reply, keepReply,
    popOut = null, isPoppedOut = () => false, isAnswered = () => false, changed, dismissed, notice }) {
    Object.assign(this, { layer, read, reader, nameOf, colorOf, current, boundary, navigate, accept, reply, keepReply,
      popOut, isPoppedOut, isAnswered, changed, dismissed, notice });
    this.doc = layer.ownerDocument;
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(desktop);
    this.motion = this.win.matchMedia('(prefers-reduced-motion: reduce)');
    this.listeners = new AbortController();
    this.rows = new Map();
    this.thumbAnswers = new Map();
    this.actionEpoch = 0;
    this.count = 0;
    this.serial = 0;
    this.reload = reloader(async () => {
      const more = this.wantsMore;
      this.wantsMore = false;
      if (!more || this.cursor != null) await this.load(more ? this.cursor : null, more);
    });
    const options = { signal: this.listeners.signal };
    this.desktop.addEventListener('change', () => this.desktop.matches ? this.refresh() : this.hide(), options);
    this.win.addEventListener('resize', () => this.place(), options);
    this.win.addEventListener('scroll', () => this.schedulePlace(), { ...options, passive: true });
    this.doc.addEventListener('visibilitychange', () => {
      if (this.doc.visibilityState === 'visible') this.refresh();
    }, options);
    this.doc.addEventListener('pointermove', event => this.moveTear(event), options);
    for (const kind of ['pointerup', 'pointercancel']) {
      this.doc.addEventListener(kind, event => this.endTear(event), options);
    }
    this.layer.addEventListener('lostpointercapture', event => {
      if (this.tear?.pointerId === event.pointerId) this.cancelTear();
    }, options);
    this.win.addEventListener('blur', () => this.cancelTear(), options);
    this.doc.addEventListener('click', event => {
      if (!this.suppressTearClick) return;
      this.suppressTearClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { ...options, capture: true });
    this.stop = live?.listen(event => {
      if (event.kind === 'refused') this.fence();
      else if (refreshesContent(event)) this.refresh();
    });
  }

  refresh(delay = refreshDelay) {
    if (!this.available()) return;
    this.wantsMore = false;
    this.win.clearTimeout(this.refreshTimer);
    this.refreshTimer = this.win.setTimeout(() => {
      this.refreshTimer = null;
      this.reload().catch(() => {});
    }, delay);
  }

  available() {
    return !this.listeners.signal.aborted && this.desktop.matches && this.current() && this.doc.visibilityState === 'visible';
  }

  readArgs(cursor) {
    return { window: true, ...(this.root ? { exclude_root: this.root } : {}),
      ...(this.dismissed.size ? { dismissed: Object.fromEntries(this.dismissed) } : {}), ...(cursor != null ? { cursor } : {}) };
  }

  noteThumb(result, messageRevision = null) {
    const id = result?.message_id;
    if (!id || !Number.isSafeInteger(result.thumb_revision)) return;
    const prior = this.thumbAnswers.get(id);
    if (prior && prior.thumbRevision > result.thumb_revision) return;
    const existing = [...this.rows.values()].find(row => waitSource(row.item) === id)?.item;
    const thumbed = result.thumbed === true;
    this.thumbAnswers.set(id, {
      thumbRevision: result.thumb_revision,
      messageRevision: Number.isSafeInteger(messageRevision) ? messageRevision : prior?.messageRevision ?? existing?.wait?.revision ?? null,
      staleGeneration: existing?.wait?.stale_generation ?? prior?.staleGeneration ?? null,
      thumbed,
      answered: thumbed && result.answered === true,
      clearedAnswer: !thumbed && Boolean(prior?.thumbed && prior.answered),
      epoch: ++this.actionEpoch,
    });
    this.syncPoppedOut();
    this.refresh(0);
  }

  thumbState(item) {
    const id = waitSource(item), thumb = this.thumbAnswers.get(id);
    if (!thumb) return null;
    if ((thumb.messageRevision !== null && item.wait.revision > thumb.messageRevision) ||
        (thumb.staleGeneration !== null && (item.wait.stale_generation ?? null) > thumb.staleGeneration)) {
      this.thumbAnswers.delete(id);
      return null;
    }
    if (thumb.messageRevision !== null && item.wait.revision !== thumb.messageRevision) return null;
    return thumb;
  }

  answeredRow(item) {
    const id = waitSource(item);
    if (answerFeedback(this.doc, id, this.reader, item.wait.revision)?.phase === 'saved') return true;
    const thumb = this.thumbState(item);
    if (thumb) {
      if (thumb.thumbed && (item.wait.ask_id ? thumb.answered : true)) return true;
      if (!thumb.thumbed && (!item.wait.ask_id || thumb.clearedAnswer)) return false;
    }
    return Boolean(this.isAnswered(item));
  }

  excludedRow(item) {
    return Boolean(this.isPoppedOut(item) || this.answeredRow(item));
  }

  hiddenRow(item) {
    return item.root_id === this.root || this.excludedRow(item);
  }

  shownCount() {
    const excluded = [...this.rows.values()]
      .filter(row => !row.result && row.item.root_id !== this.root && this.excludedRow(row.item)).length;
    return Math.max(0, this.count - excluded);
  }

  syncPoppedOut() {
    if (!this.fenced && this.available()) this.paint();
  }

  setCurrent(root) {
    if (root === this.root) return;
    this.root = root;
    ++this.serial;
    for (const row of this.rows.values()) row.element.hidden = !row.result && this.hiddenRow(row.item);
    this.refresh();
  }

  replyChanged(id) {
    if (id && [...this.rows.values()].some(row => row.superseded && waitSource(row.item) === id)) this.refresh();
  }

  async load(cursor = null, foreground = false) {
    if (!this.available()) return;
    const serial = ++this.serial, root = this.root, startedEpoch = this.actionEpoch;
    const same = () => serial === this.serial && this.available() && root === this.root;
    let answer;
    try { answer = await this.read(this.readArgs(cursor), this.listeners.signal, foreground, same); }
    catch (error) {
      if (same() && ['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) this.fence();
      return;
    }
    if (!same()) return;
    if (!Number.isSafeInteger(answer.count) || answer.count < 0 || !Array.isArray(answer.items)) return;
    const next = cursor === null ? new Map() : new Map(this.rows);
    for (const item of answer.items) {
      const old = this.rows.get(item.root_id);
      if (old?.result) {
        next.set(item.root_id, old);
        continue;
      }
      const unchanged = old && JSON.stringify(old.item) === JSON.stringify(item);
      if (unchanged || old?.element.querySelector('.card-reply-composer:not([hidden])')) {
        this.keepRow(old, !unchanged);
        next.set(item.root_id, old);
      } else next.set(item.root_id, this.drawRow(item));
    }
    for (const [id, row] of this.rows) {
      if (next.has(id)) continue;
      if (row.result) next.set(id, row);
      else if (row.element.querySelector('.card-reply-composer:not([hidden])')) {
        this.keepRow(row, true);
        next.set(id, row);
      }
    }
    if (cursor === null) {
      for (const [id, thumb] of this.thumbAnswers) {
        if (thumb.epoch > startedEpoch) continue;
        if (thumb.thumbed || ![...next.values()].some(row => waitSource(row.item) === id && this.isAnswered(row.item))) {
          this.thumbAnswers.delete(id);
        }
      }
    }
    this.count = answer.count;
    this.cursor = answer.next_cursor;
    this.rows = next;
    this.fenced = false;
    this.paint();
  }

  keepRow(row, superseded) {
    if (Boolean(row.superseded) === superseded) return;
    row.superseded = superseded;
    row.actions.inert = superseded;
    row.status.textContent = superseded ? 'Close this reply to update the wait.' : '';
  }

  create() {
    const frame = this.frame = new FloatingWindow({
      layer: this.layer, label: 'For you', saved: { width: 344, height: 300, folded: true },
      wholeHeader: true, onClose: () => this.close().catch(this.notice), onMore: anchor => this.more(anchor), changed: () => this.place(),
    });
    frame.panel.classList.add('for-you-window');
    frame.closeButton.setAttribute('aria-label', 'Close For you');
    frame.more.setAttribute('aria-label', 'For you window actions');
    frame.undock = () => { this.docked = false; };
    frame.dockedPosition = (width, height) => this.docked ? this.position(width, height) : null;
    this.docked = true;
    this.list = node(this.doc, 'div', 'for-you-list');
    this.list.addEventListener('pointerdown', event => this.startTear(event), { signal: this.listeners.signal });
    this.empty = node(this.doc, 'p', 'for-you-empty', 'Nothing needs you');
    this.empty.setAttribute('role', 'status');
    this.moreRows = node(this.doc, 'button', 'for-you-more', 'Show more');
    this.moreRows.onclick = async () => {
      if (this.cursor == null || this.moreRows.disabled) return;
      this.moreRows.disabled = true;
      try {
        if (this.refreshTimer != null) {
          this.win.clearTimeout(this.refreshTimer);
          this.refreshTimer = null;
          await this.reload();
        }
        if (!this.available() || this.cursor == null) return;
        this.wantsMore = true;
        await this.reload();
      } finally { this.moreRows.disabled = false; }
    };
    frame.body.append(this.list, this.empty, this.moreRows);
    this.layer.append(frame.panel);
    if (this.win.ResizeObserver) {
      this.sizes = new this.win.ResizeObserver(() => this.schedulePlace());
      for (const element of this.boundary().observe) this.sizes.observe(element);
      this.sizes.observe(this.list);
    }
    return frame;
  }

  dockEdge(width) {
    const { right, bottom, below } = this.boundary();
    // Keep both the Send area and the below-feed jump clickable.
    const overlaps = below && right > below.left && right - width < below.right;
    return { right, foot: overlaps ? Math.min(bottom, below.top - entranceDistance) : bottom };
  }

  position(width, height) {
    const { right, foot } = this.dockEdge(width);
    return { x: right - width - 8, y: foot - height - 8 };
  }

  place() {
    const frame = this.frame;
    if (!frame?.panel.isConnected || frame.panel.hidden) return;
    if (this.docked) {
      const { foot } = this.dockEdge(frame.state.width);
      const height = Math.min(Math.max(44, foot - 40), 460,
        frame.header.offsetHeight + this.list.offsetHeight + this.empty.offsetHeight + this.moreRows.offsetHeight + 2);
      frame.place({ height });
    } else frame.place();
    this.changed();
  }

  schedulePlace() {
    if (this.placement) return;
    this.placement = this.win.requestAnimationFrame(() => {
      this.placement = 0;
      this.place();
    });
  }

  paint() {
    if (this.fenced || !this.available()) return;
    const activeRows = [...this.rows.values()].filter(row => !row.result && row.item.root_id !== this.root);
    const excludedCount = activeRows.filter(row => this.excludedRow(row.item)).length;
    const unansweredRows = activeRows.filter(row => !this.answeredRow(row.item));
    const poppedCount = unansweredRows.filter(row => this.isPoppedOut(row.item)).length;
    const visible = unansweredRows.filter(row => !this.isPoppedOut(row.item));
    const settling = [...this.rows.values()].some(row => row.result);
    const shownCount = Math.max(0, this.count - excludedCount);
    const first = visible[0]?.item;
    if (this.closed && ((!unansweredRows.length && !(shownCount > 0 && this.cursor != null)) ||
        visible.some(row => !this.closed.has(this.key(row.item))))) this.closed = null;
    if (first && this.closed) return;
    if (!first && !settling && excludedCount > 0 && shownCount > 0 && this.cursor != null && !this.autoPaging) {
      this.autoPaging = true;
      this.wantsMore = true;
      this.reload().catch(() => {}).finally(() => { this.autoPaging = false; });
    }
    if (!first && !settling && poppedCount > 0 && !(shownCount > 0 && this.cursor != null)) {
      this.win.clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
      if (this.frame && !this.frame.panel.hidden) this.hide();
      return;
    }
    if ((!this.frame || this.frame.panel.hidden) && !first) return;
    const frame = this.frame ?? this.create();
    const wasHidden = frame.panel.hidden;
    frame.panel.hidden = false;
    if (wasHidden || !this.shown) {
      this.shown = true;
      if (!this.motion.matches) frame.panel.animate([{ translate: `0 ${entranceDistance}px`, opacity: 0 }, { translate: '0 0', opacity: 1 }], 180);
    }
    if (first) {
      this.win.clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
      frame.setName(shownCount ? `For you · ${shownCount}` : 'For you');
      frame.byline.textContent = shownCount ? ` — ${this.nameOf(first.wait.author_id)}: ${first.wait.text}` : '';
    } else if (shownCount > 0 && this.cursor != null) {
      this.win.clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
      frame.setName(`For you · ${shownCount}`);
      frame.byline.textContent = '';
    } else {
      frame.setName('For you');
      frame.byline.textContent = poppedCount ? '' : ' — Nothing needs you';
    }
    this.empty.hidden = Boolean(first || settling || poppedCount > 0 || (shownCount > 0 && this.cursor != null));
    this.moreRows.hidden = this.cursor == null;
    const ordered = [...this.rows.values()];
    for (const [index, row] of ordered.entries()) {
      row.element.hidden = !row.result && this.hiddenRow(row.item);
      if (row.element !== this.list.children[index]) this.list.insertBefore(row.element, this.list.children[index] ?? null);
    }
    for (const element of [...this.list.children]) {
      if (!ordered.some(row => row.element === element)) element.remove();
    }
    this.place();
    if (!this.empty.hidden && this.emptyTimer == null) {
      this.emptyTimer = this.win.setTimeout(() => {
        this.emptyTimer = null;
        if (this.shownCount() > 0 || !this.frame) return;
        frame.state.folded = true;
        frame.place();
        if (this.motion.matches) this.hide();
        else frame.panel.animate([{ opacity: 1 }, { opacity: 0 }], 180).finished
          .then(() => { if (this.shownCount() === 0) this.hide(); }, () => {});
      }, emptyTime);
    }
  }

  key(item) { return JSON.stringify([item.root_id, item.cover_revision, waitSource(item), item.wait.revision]); }

  drawRow(item) {
    const { doc, reader, nameOf } = this, { wait, topic_id: topic, title } = item;
    const place = node(doc, 'span', 'for-you-place');
    const pill = node(doc, 'span', 'for-you-agent', nameOf(wait.author_id));
    const color = this.colorOf(wait.author_id);
    if (AGENT_PALETTE.includes(color)) pill.classList.add('agent-' + color);
    const dot = node(doc, 'span', 'for-you-dot');
    dot.setAttribute('aria-hidden', 'true');
    if (AGENT_PALETTE.includes(item.outcome_color)) dot.classList.add('agent-' + item.outcome_color);
    place.append(pill, dot, node(doc, 'span', 'for-you-topic', item.topic_title));
    const card = forYouRow(doc, { ...wait, dossier_title: title }, null, place);
    const element = node(doc, 'div', 'for-you-list-row');
    element.dataset.dossier = item.root_id;
    element.append(card);
    const entry = { item, element, result: false };
    const currentRow = () => element.isConnected && !entry.result && !entry.superseded && this.rows.get(item.root_id) === entry;
    const context = { viewer: reader, topicId: topic, nameOf, replyAfterEdit: true,
      current: () => this.available() && currentRow(), otherReply: (_row, opener) => openReply(opener),
      committing: () => receipt => this.settle(entry, receipt.result.choice.option),
      answering: () => (receipt, answer) => {
        if (receipt?.status === 'committed') this.settle(entry, answer === 'yes' ? 'Go ahead' : 'Don’t');
      },
    };
    const body = wait.ask_context?.body?.trim();
    if (body && body !== wait.text) card.append(node(doc, 'p', 'for-you-context', body));
    const status = node(doc, 'span', 'cover-answer-status');
    status.setAttribute('role', 'status');
    const host = node(doc, 'div', 'for-you-reply');
    const openReply = opener => {
      if (context.current()) this.reply(item, host, opener).catch(error => { status.textContent = error.message; });
    };
    const actions = node(doc, 'div', 'agent-card-wait-actions');
    Object.assign(entry, { actions, status });
    if (wait.kind === 'preview') {
      const landing = wait.payload_kind === 'release';
      const button = node(doc, 'button', 'cover-answer cover-accept', landing ? 'OK' : '👍 Accept');
      button.onclick = async () => {
        if (!context.current() || button.disabled) return;
        button.disabled = true;
        status.textContent = '';
        try { if (await this.accept(item, button)) this.settle(entry, landing ? 'OK' : 'Accepted'); }
        catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      };
      actions.append(button);
    } else {
      const answers = wait.go_ahead && !wait.go_ahead_changed
        ? coverAnswers(doc, wait, context)
        : choiceControls(doc, { ...wait, can_close_stale: false }, context);
      if (answers) actions.append(answers);
    }
    if (!actions.querySelector('.ask-choice-other')) {
      const reply = node(doc, 'button', 'ask-choice-chip', 'Reply…');
      reply.onclick = () => openReply(reply);
      actions.append(reply);
    }
    const footer = node(doc, 'footer', 'for-you-footer');
    const link = node(doc, 'a', 'for-you-dossier');
    link.title = title;
    const cue = node(doc, 'span', 'for-you-dossier-cue', '›');
    cue.setAttribute('aria-hidden', 'true');
    link.append('in', node(doc, 'span', 'for-you-dossier-name', title), cue);
    const target = { ...topicTarget(topic, wait.ask_id ?? item.root_id), land: wait.ask_id ? 'question' : 'dossier' };
    link.href = routeHref(target);
    link.onclick = event => {
      if (!plainClick(event)) return;
      event.preventDefault();
      if (context.current()) this.navigate(target, title, link);
    };
    const pop = node(doc, 'button', 'for-you-pop', '⧉');
    pop.title = 'Pop out (drag the header too)';
    pop.setAttribute('aria-label', 'Pop out message');
    pop.onclick = () => {
      if (!context.current() || pop.disabled || !this.popOut) return;
      pop.disabled = true;
      status.textContent = '';
      Promise.resolve(this.peel(entry, { opener: pop }))
        .catch(error => { if (element.isConnected) status.textContent = error.message; })
        .finally(() => { pop.disabled = false; });
    };
    const dismiss = node(doc, 'button', 'for-you-dismiss', '✕');
    dismiss.setAttribute('aria-label', 'Hide this dossier until its cover changes');
    dismiss.onclick = () => {
      if (context.current()) this.keepReply(item).then(kept => {
        if (!kept || !context.current()) return;
        this.dismissed.set(item.root_id, item.cover_revision);
        this.settle(entry, '', false);
      }).catch(error => { status.textContent = error.message; });
    };
    footer.append(link, pop, dismiss);
    card.append(actions, status, host, footer);
    return entry;
  }

  async peel(entry, { point = null, opener = null } = {}) {
    const { item, element } = entry;
    if (!this.available() || !element.isConnected || entry.result || entry.superseded || !this.popOut) return false;
    const rect = element.getBoundingClientRect();
    const fromPanel = this.frame && !this.frame.panel.hidden ? this.frame.panel.getBoundingClientRect() : null;
    return this.popOut(item, { point, rect, fromPanel, opener: opener ?? element });
  }

  startTear(event) {
    this.suppressTearClick = false;
    if (this.tear || !this.popOut || event.button !== 0 || event.pointerType === 'touch' || !this.available()) return;
    const meta = event.target.closest('.agent-card-wait-meta');
    if (!meta || !this.list?.contains(meta) || event.target.closest('a, button, input, textarea, [contenteditable]')) return;
    const rowElement = meta.closest('.for-you-list-row');
    const entry = rowElement && this.rows.get(rowElement.dataset.dossier);
    if (!entry || entry.element !== rowElement || entry.result || entry.superseded || rowElement.hidden) return;
    const box = rowElement.getBoundingClientRect();
    this.tear = {
      pointerId: event.pointerId,
      entry,
      row: rowElement,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - box.left,
      grabY: event.clientY - box.top,
      width: box.width,
      active: false,
      out: false,
      ghost: null,
    };
    event.preventDefault();
  }

  moveTear(event) {
    const tear = this.tear;
    if (!tear || tear.pointerId !== event.pointerId) return;
    if (!this.available() || !tear.row.isConnected || tear.entry.result || tear.entry.superseded ||
        !this.frame || this.frame.panel.hidden) {
      this.cancelTear();
      return;
    }
    const dx = event.clientX - tear.startX, dy = event.clientY - tear.startY;
    if (!tear.active) {
      if (Math.hypot(dx, dy) <= 6) return;
      tear.active = true;
      this.menu?.close(false);
      this.win.getSelection()?.removeAllRanges();
      const ghost = tear.row.cloneNode(true);
      ghost.className = 'for-you-drag-ghost';
      ghost.removeAttribute('data-dossier');
      ghost.setAttribute('aria-hidden', 'true');
      for (const descendant of ghost.querySelectorAll('[id]')) descendant.removeAttribute('id');
      ghost.style.width = `${Math.round(tear.width)}px`;
      this.layer.append(ghost);
      tear.ghost = ghost;
      tear.row.classList.add('for-you-tearing');
      if (this.layer.setPointerCapture) {
        try {
          this.layer.setPointerCapture(event.pointerId);
          tear.captured = true;
        } catch {}
      }
    }
    const panelBox = this.frame.panel.getBoundingClientRect();
    tear.out = event.clientX < panelBox.left - 6 || event.clientX > panelBox.right + 6 ||
      event.clientY < panelBox.top - 6 || event.clientY > panelBox.bottom + 6;
    tear.ghost.toggleAttribute('data-out', tear.out);
    const layerBox = this.layer.getBoundingClientRect();
    const x = Math.round(event.clientX - tear.grabX - layerBox.left);
    const y = Math.round(event.clientY - tear.grabY - layerBox.top);
    tear.ghost.style.transform = `translate3d(${x}px,${y}px,0)`;
    event.preventDefault();
  }

  cancelTear() {
    const tear = this.tear;
    if (!tear) return;
    this.tear = null;
    if (tear.captured) {
      try { this.layer.releasePointerCapture?.(tear.pointerId); } catch {}
    }
    tear.ghost?.remove();
    tear.row.classList.remove('for-you-tearing');
  }

  endTear(event) {
    const tear = this.tear;
    if (!tear || tear.pointerId !== event.pointerId) return;
    const { active, out, entry, grabX, grabY } = tear;
    this.cancelTear();
    if (!active) return;
    this.suppressTearClick = true;
    this.win.setTimeout(() => { this.suppressTearClick = false; }, 0);
    if (out && event.type === 'pointerup') {
      Promise.resolve(this.peel(entry, {
        point: { x: event.clientX, y: event.clientY, grabX, grabY },
      })).catch(error => {
        if (entry.status && entry.element.isConnected) entry.status.textContent = error.message;
        else this.notice?.(error);
      });
    }
  }

  async settle(row, words, showReceipt = true) {
    if (!row.element.isConnected || row.result || this.fenced) return;
    try {
      if (!await this.keepReply(row.item)) return;
    } catch (error) {
      this.notice(error);
      return;
    }
    if (!row.element.isConnected || row.result || this.fenced) return;
    row.result = true;
    this.count = Math.max(0, this.count - 1);
    const status = node(this.doc, 'p', 'for-you-result', words ? `✓ ${words}` : '');
    status.setAttribute('role', 'status');
    const focus = row.element.contains(this.doc.activeElement);
    row.element.replaceChildren(status);
    if (focus) this.frame.title.focus({ preventScroll: true });
    this.paint();
    const collapse = () => {
      row.element.classList.add('for-you-settled');
      this.win.setTimeout(() => {
        if (this.rows.get(row.item.root_id) === row) this.rows.delete(row.item.root_id);
        row.element.remove();
        if (!this.listeners.signal.aborted) this.paint();
        this.refresh(0);
      }, this.motion.matches ? 0 : settleTime);
    };
    this.win.setTimeout(collapse, showReceipt ? 650 : 0);
  }

  more(anchor) {
    this.menu = openMessageMenu({ anchor, label: 'For you', selectRow: false,
      items: [{ label: 'Snap back', glyph: 'down', disabled: this.docked,
        act: () => { this.docked = true; this.place(); } }] });
  }

  async close() {
    for (const row of this.rows.values()) {
      if (!await this.keepReply(row.item)) return;
    }
    this.closed = new Set([...this.rows.values()]
      .filter(row => !row.result && !this.hiddenRow(row.item))
      .map(row => this.key(row.item)));
    this.hide();
  }

  hide() {
    this.cancelTear();
    this.menu?.close(false);
    if (this.frame) this.frame.panel.hidden = true;
    this.changed();
  }

  fence() {
    this.fenced = true;
    ++this.serial;
    this.thumbAnswers.clear();
    this.hide();
  }

  dispose() {
    this.cancelTear();
    this.listeners.abort();
    this.stop?.();
    this.win.clearTimeout(this.refreshTimer);
    this.win.clearTimeout(this.emptyTimer);
    if (this.placement) this.win.cancelAnimationFrame(this.placement);
    this.sizes?.disconnect();
    this.menu?.close(false);
    this.frame?.panel.remove();
    this.thumbAnswers.clear();
    this.rows.clear();
  }
}
