import { paintByline } from './message-attribution.mjs';
import { checkedView, readFailure, scopedChangesPage } from './freshness.mjs';
import { cardWordOptions, paintCardWords } from './message-card-content.mjs';
import { ReadThrough, sightingArgs } from './read-through.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { timeNode } from './times.mjs';
import { replyWords } from './reply-basis.mjs';
import { coverOf, coverSheet } from './dossier-cover.mjs';
import { answerInConversation, paintCoverAnswerState } from './cover-answers.mjs';
import { AskChoices, paintChoiceRows } from './ask-choice-controls.mjs';
import { questionOf } from './question-state.mjs';
import { answerOf, answerParts, mayAnswer, mayThumb, paintReactions, paintReaderReactions, Reactions, thumbed } from './reactions.mjs';
import { samePin } from './upload-state.mjs';
import { SheetDossierReply } from './sheet-dossier-reply.mjs';
import { AWAITING_WORDS } from './card-reading.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { isPictureAttachment } from './api.mjs';
import { attachmentActions, bindAttachmentMenu, removedAttachmentText, sentFileTile } from './attachment-open.mjs';
import { paintThumb } from './image-pick.mjs';

export function conversationReadThrough(api, bootstrap) {
  return new ReadThrough({ send: (topicId, from, seq, versions) => {
    const { authority_id, authority_epoch } = bootstrap.authority;
    return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'topic.read_through',
      target: { topic_id: topicId }, expected: { authority: { authority_id, authority_epoch } }, args: sightingArgs(from, seq, versions) });
  } });
}

// The confirmed post owns this snapshot. Opening and closing the sheet
// changes visibility, while New question discards the snapshot.
export class SheetDossier {
  constructor({ host, api, bootstrap, current, seen, actorName, displayRules, live, replyRegistry, modeTab }) {
    Object.assign(this, { host, api, bootstrap, current, seen, actorName, displayRules, live });
    this.document = host.ownerDocument;
    this.window = this.document.defaultView;
    this.status = host.querySelector('[data-dossier-status]');
    this.coordinator = host.querySelector('[data-dossier-coordinator]');
    this.scroll = host.querySelector('[data-dossier-scroll]');
    this.cards = host.querySelector('[data-dossier-cards]');
    this.waitingMark = waitingDots(this.document, AWAITING_WORDS);
    this.more = host.querySelector('[data-dossier-more]');
    this.newBelow = host.querySelector('[data-dossier-new]');
    this.newBelow.addEventListener('click', () => {
      const card = this.entries.get(this.pendingArrival)?.card;
      if (card) this.scrollToCard(card);
      this.showNewBelow(null);
      this.scroll.focus({ preventScroll: true });
    });
    this.reply = new SheetDossierReply({ host, api, bootstrap, current, replyRegistry, modeTab,
      name: actorName, sent: () => this.refresh() });
    const authority = () => replyRegistry?.()?.runtime.current;
    const answerable = () => this.current() && samePin(authority(), bootstrap.authority);
    const refresh = () => this.refresh();
    this.askChoices = new AskChoices({ api, instanceId: bootstrap.instance_id, authority, current: answerable, refresh,
      removed: id => Boolean(this.entries.get(id)?.item.removal),
      other: row => this.openOther(row) });
    this.reactions = new Reactions({ api, instanceId: bootstrap.instance_id, viewer: bootstrap.actor, authority,
      current: answerable, learned: (item, kind) => {
        if (kind === 'message.thumb') this.learnThumb(item);
        this.observeGoAhead(item);
        refresh();
      }, changed: id => this.paintThumbs(this.entries.get(id)), recorded: refresh });
    this.goAheadAttempts = new Map();
    this.observe = () => this.noteRead();
    this.half = new this.window.IntersectionObserver(this.observe, { root: this.scroll, threshold: [0, 0.5] });
    this.resize = new this.window.ResizeObserver(this.observe);
    this.resize.observe(this.scroll);
    this.onScroll = () => {
      const card = this.entries.get(this.pendingArrival)?.card;
      if (card && card.getBoundingClientRect().top < this.scroll.getBoundingClientRect().bottom)
        this.showNewBelow(null);
      this.observe();
    };
    this.scroll.addEventListener('scroll', this.onScroll, { passive: true });
    this.visibility = () => {
      this.noteRead();
      if (this.refreshPending || (this.live?.()?.seq ?? 0) > this.lastSeq) this.refresh();
    };
    this.document.addEventListener('visibilitychange', this.visibility);
    this.window.addEventListener('focus', this.observe);
    this.depart = () => this.dispose();
    this.window.addEventListener('pagehide', this.depart, { once: true });
    this.more.addEventListener('click', () => this.read(this.cursor));
    this.entries = new Map();
    this.lastSeq = 0;
    this.newestSeq = 0;
    this.latestIds = new Set();
    this.scope = { kind: 'actor', id: bootstrap.actor };
  }

  show(posted, active, opening) {
    const newOpening = this.opening !== opening;
    if (newOpening) {
      this.stop();
      this.opening = opening;
    }
    if (this.posted !== posted) {
      this.stop();
      this.posted = posted;
      this.cursor = null;
      this.paged = this.refreshPending = false;
      this.lastSeq = 0;
      this.newestSeq = 0;
      this.latestIds.clear();
      this.earlierCheckpoint = null;
      this.cards.replaceChildren();
      this.entries.clear();
      this.showNewBelow(null);
      this.reply.reset(posted);
      this.goAheadAttempts.clear();
      this.status.textContent = this.coordinator.textContent = '';
      this.more.hidden = true;
      this.half.disconnect();
    }
    const wasHidden = this.host.hidden;
    this.host.hidden = !posted || !active;
    const reopening = !this.host.hidden && (wasHidden || newOpening);
    if (reopening) this.reply.checkOnOpen(this.entries);
    this.paintReply();
    if (this.host.hidden) { this.stop(); return; }
    const feed = this.live?.();
    if (!this.unlisten && feed) {
      this.unlisten = feed.listen(event => {
        if (event.state === 'live' || event.kind === 'commit' && event.seq > this.lastSeq) this.refresh();
      });
      if (feed.seq > this.lastSeq) this.refresh();
    }
    if (reopening && this.reply.needsSourceCheck) this.refresh();
    if (!this.entries.size && !this.flight && !this.status.textContent) this.read();
    this.noteRead();
  }

  refresh() {
    if (this.host.hidden || !this.current()) return;
    this.refreshPending = true;
    if (this.timer != null || this.flight || this.document.visibilityState !== 'visible') return;
    this.timer = this.window.setTimeout(() => {
      this.timer = null;
      if (this.host.hidden || !this.current() || this.document.visibilityState !== 'visible') return;
      this.refreshPending = false;
      this.read(null, this.entries.size > 0);
    }, 100);
  }

  stop() {
    this.otherPress = null;
    this.unlisten?.();
    this.unlisten = null;
    if (this.timer != null) this.window.clearTimeout(this.timer);
    this.timer = null;
    this.flight?.abort();
    this.flight = null;
    this.more.disabled = false;
    if (this.status.textContent === 'Reading dossier…') this.status.textContent = '';
  }

  async read(cursor = null, quiet = false) {
    if (!this.posted || this.flight || this.host.hidden || !this.current()) return;
    if (cursor === null && this.timer != null) {
      this.window.clearTimeout(this.timer);
      this.timer = null;
      this.refreshPending = false;
    }
    const posted = this.posted, flight = this.flight = new this.window.AbortController();
    const { topicId, rootId } = posted;
    this.more.disabled = true;
    if (!quiet) this.status.textContent = 'Reading dossier…';
    try {
      let baseline = null;
      if (!this.earlierCheckpoint) {
        baseline = (await this.readChanges(flight, null))?.checkpoint ?? null;
        if (this.flight !== flight || !this.current()) return;
      }
      const page = checkedView(await this.api.view('topic_messages', {
        topic_id: topicId, dossier_id: rootId, limit: 12, ...(cursor !== null && { cursor }),
      }, { signal: flight.signal, readClass: quiet ? 'background' : 'foreground' }), this.bootstrap.instance_id);
      if (this.flight !== flight || !this.current()) return;
      if (!Array.isArray(page.items) || cursor === null && !page.items.some(item => item.id === rootId) ||
          page.items.some(item => item.topic_id !== topicId || item.stack_position?.root_id !== rootId))
        throw Error('The dossier identity could not be confirmed.');
      let reading = null, earlier = null;
      if (cursor === null) {
        const ids = new Set(page.items.map(item => item.id));
        const arrivals = page.items.filter(item => item.seq > this.newestSeq).length;
        const protect = this.entries.size && !this.nearBottom();
        const retaining = this.paged || protect;
        if (retaining) earlier = await this.readRetained(page, ids, flight, protect ? arrivals : 0);
        if (this.flight !== flight || !this.current()) return;
        if (this.entries.size) reading = this.captureArrivalPosition();
        if (!earlier) {
          const lost = this.forgetEarlier(ids);
          if (lost && retaining) this.earlierCheckpoint = null;
        }
        this.newestSeq = page.items.at(-1).seq;
        this.latestIds = ids;
        this.latestVersion = page.relevant_versions?.topic;
        this.latestMembership = page.membership_revision;
        this.paintCoordinator(page.items.find(item => item.id === rootId));
      }
      this.earlierCheckpoint ??= baseline;
      this.add(earlier?.length ? [...page.items, ...earlier] : page.items, rootId, cursor !== null);
      if (reading) this.settleArrivals(reading);
      await this.reply.checkSource(this.entries, { signal: flight.signal, readClass: quiet ? 'background' : 'foreground' });
      if (this.flight !== flight || !this.current()) return;
      if (cursor !== null || !earlier) {
        this.paged ||= cursor !== null;
        this.cursor = page.next_cursor ?? null;
      }
      if (!quiet || !this.status.textContent) {
        this.more.hidden = this.cursor === null;
        this.more.textContent = 'Earlier replies';
        this.status.textContent = '';
      }
      if (cursor === null) this.reply.latestPageRead(this.entries);
      else this.paintReply();
      // An interrupted read still owes its pinned-source check on reopen.
      if (cursor === null) this.lastSeq = Math.max(this.lastSeq, page.commit_seq ?? 0);
      this.noteRead();
    } catch (error) {
      if (this.flight !== flight) return;
      const forbidden = readFailure(error).kind === 'forbidden';
      if (forbidden) {
        this.entries.clear();
        this.latestIds.clear();
        this.newestSeq = 0;
        this.earlierCheckpoint = null;
        this.half.disconnect();
        this.cards.replaceChildren();
        this.showNewBelow(null);
        this.coordinator.textContent = '';
        this.cursor = null;
        this.paged = false;
        this.paintReply();
      }
      if (quiet && !forbidden) return;
      this.status.textContent = 'The dossier could not be read.';
      this.more.textContent = 'Try again';
      this.more.hidden = false;
    } finally {
      if (this.flight === flight) {
        this.flight = null;
        this.more.disabled = false;
        if (this.refreshPending) this.refresh();
      }
    }
  }

  async readChanges(flight, cursor) {
    try {
      const args = { scope: this.scope, limit: 50, ...(cursor && { cursor }) };
      const answer = await this.api.view('changes', args, { signal: flight.signal, readClass: 'background' });
      return scopedChangesPage(answer, this.bootstrap, this.scope, cursor);
    } catch { return null; }
  }

  // Keep the older range across an unchanged check, or while the reader is
  // above the bottom and the topic version advanced once for each arrival
  // in an overlapping page. Refresh just the earlier cards whose reactions
  // changed. Other changes still invalidate the older range.
  async readRetained(page, ids, flight, arrivals) {
    const versionChanged = this.latestVersion !== page.relevant_versions?.topic;
    if (page.next_cursor === null || !this.earlierCheckpoint ||
        (versionChanged && page.relevant_versions?.topic - this.latestVersion !== arrivals) ||
        this.latestMembership !== page.membership_revision ||
        !page.items.some(item => item.id !== this.posted.rootId && this.latestIds.has(item.id))) return null;
    const retained = new Set(), older = new Set();
    for (const [id, { item }] of this.entries) {
      if (ids.has(id)) continue;
      retained.add(id);
      older.add(id);
      if (item.reply_to) older.add(item.reply_to);
    }
    if (!older.size) return null;
    const changes = await this.readChanges(flight, this.earlierCheckpoint);
    if (this.flight !== flight || !this.current() || !changes || changes.has_more) return null;
    const changed = changes.items.some(({ resource_id: id, resource_kind: kind }) =>
      older.has(id) &&
      (['edit', 'edit_session', 'removal', 'withdrawal', 'question'].includes(kind) ||
        kind === 'reaction' && !retained.has(id)));
    if (changed) return null;
    // A join or split can change canonical roots without moving a message
    // between topics or advancing the topic version.
    if (changes.items.some(change => change.resource_kind === 'acts' && change.resource_id === this.posted.topicId) &&
        !await this.retainedMembers([...retained], flight)) return null;
    const reactions = new Set(changes.items.filter(change => change.resource_kind === 'reaction' &&
      retained.has(change.resource_id)).map(change => change.resource_id));
    const updated = await this.readRetainedReactions([...reactions], flight);
    if (!updated || this.flight !== flight || !this.current()) return null;
    this.earlierCheckpoint = changes.checkpoint;
    return updated;
  }

  async readRetainedReactions(ids, flight) {
    const { topicId, rootId } = this.posted, updated = [];
    const size = 24;
    try {
      for (let start = 0; start < ids.length; start += size) {
        const batch = ids.slice(start, start + size);
        const page = checkedView(await this.api.view('topic_messages', { topic_id: topicId, message_ids: batch },
          { signal: flight.signal, readClass: 'background' }), this.bootstrap.instance_id);
        if (this.flight !== flight || !this.current() || !Array.isArray(page.items)) return null;
        const missing = new Set(batch);
        for (const item of page.items) {
          if (item.topic_id !== topicId || item.stack_position?.root_id !== rootId || !missing.delete(item.id)) return null;
          updated.push(item);
        }
        if (missing.size) return null;
      }
    } catch { return null; }
    return updated;
  }

  async retainedMembers(ids, flight) {
    const { topicId, rootId } = this.posted;
    const size = 24;
    try {
      for (let start = 0; start < ids.length; start += size) {
        const messageIds = ids.slice(start, start + size);
        const answer = checkedView(await this.api.view('stack_positions', { topic_id: topicId, message_ids: messageIds },
          { signal: flight.signal, readClass: 'background' }), this.bootstrap.instance_id);
        if (this.flight !== flight || !this.current() || answer.topic_id !== topicId || !Array.isArray(answer.items)) return false;
        const missing = new Set(messageIds);
        for (const item of answer.items) {
          if (item.stack_position?.root_id !== rootId || !missing.delete(item.message_id)) return false;
        }
        if (missing.size) return false;
      }
    } catch { return false; }
    return true;
  }

  forgetEarlier(ids) {
    let lost = false;
    for (const [id, { card }] of this.entries) {
      if (ids.has(id)) continue;
      this.half.unobserve(card);
      card.remove();
      this.entries.delete(id);
      lost = true;
    }
    this.paged = false;
    return lost;
  }

  paintReply() {
    this.reply.paint(this.entries);
  }

  captureArrivalPosition() {
    const box = this.scroll.getBoundingClientRect();
    let anchor = null;
    for (const { item, card } of this.entries.values()) {
      const position = card.getBoundingClientRect();
      if (position.bottom > box.top && position.top < box.bottom &&
          (!anchor || position.top - box.top < anchor.offset)) anchor = { id: item.id, offset: position.top - box.top };
    }
    const top = this.scroll.scrollTop;
    return { newest: this.newestSeq, anchor, top, bottom: this.nearBottom() };
  }

  nearBottom() {
    const style = this.window.getComputedStyle(this.cards);
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    return this.scroll.scrollHeight - this.scroll.clientHeight - this.scroll.scrollTop <= line;
  }

  settleArrivals(reading) {
    let next = null;
    for (const entry of this.entries.values()) {
      if (entry.item.seq > reading.newest && (!next || entry.item.seq < next.item.seq)) next = entry;
    }
    if (!next) {
      if (!this.entries.has(this.pendingArrival)) this.showNewBelow(null);
      return;
    }
    if (reading.bottom) {
      this.showNewBelow(null);
      this.scrollToCard(next.card);
    } else {
      const anchor = this.entries.get(reading.anchor?.id)?.card;
      this.showNewBelow(this.entries.has(this.pendingArrival) ? this.pendingArrival : next.item.id);
      if (anchor) this.scroll.scrollTop += anchor.getBoundingClientRect().top -
        this.scroll.getBoundingClientRect().top - reading.anchor.offset;
      else this.scroll.scrollTop = reading.top;
    }
  }

  scrollToCard(card) {
    this.scroll.scrollTop += card.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top;
  }

  showNewBelow(id) {
    this.pendingArrival = id;
    this.newBelow.hidden = !id;
  }

  paintCoordinator(root) {
    const answered = root.item?.takes?.some(take => take.kind === 'answer' && take.readable && !take.part) === true;
    const words = answered ? 'The coordinator answered' : root.item?.state === 'new' ? 'The coordinator is reading it' : '';
    if (this.coordinator.textContent !== words) this.coordinator.textContent = words;
  }

  add(items, rootId, earlier) {
    const height = this.scroll.scrollHeight, top = this.scroll.scrollTop;
    let returnFocus = null;
    for (let item of items) {
      const existing = this.entries.get(item.id);
      const learned = existing?.item.reactions;
      if (!item.removal && !item.withheld && (learned?.version ?? 0) > (item.reactions?.version ?? 0)) {
        item = { ...item, reactions: learned };
      }
      const signature = JSON.stringify([item.author_id, item.writer_id, item.sent_ms, item.body, item.revision, item.preview, item.reply_basis, item.struck,
        item.withheld, item.removal, item.attachments, item.acts?.cover, item.acts?.answered_choices,
        item.acts?.answered_choices_at_ms, item.acts?.cover_revision,
        item.intent, item.withdrawal, item.question, item.go_ahead,
        item.reactions?.answers, item.reactions?.answer_revision]);
      const awaitingReply = item.awaiting_reply === true && !item.withheld;
      if (existing?.signature === signature) {
        existing.awaitingReply = awaitingReply;
        existing.item.reactions = item.reactions;
        this.paintThumbs(existing);
        continue;
      }
      const card = this.document.createElement('article');
      const author = this.document.createElement('p');
      author.className = 'sheet-dossier-author';
      paintByline(author, item, id => this.actorName?.(id) ?? id);
      if (Number.isSafeInteger(item.sent_ms)) author.append(' · ', timeNode(item.sent_ms, this.document));
      card.append(author);
      if (item.withheld || item.removal) {
        const notice = this.document.createElement('p');
        notice.textContent = item.withheld ? 'Message being edited.' : item.removal.kind === 'unsent' ? 'Message unsent.' : 'Message retracted.';
        card.append(notice);
      } else {
        paintCardWords(card, item, cardWordOptions(item, { revision: item.revision, displayRules: this.displayRules?.() }));
        this.addAttachments(card, item);
        this.addDetails(card, item, rootId);
      }
      const entry = { item, card, mayRead: this.isReply(item, rootId), signature, awaitingReply };
      if (this.canThumb(item)) {
        card.tabIndex = 0;
        card.addEventListener('click', event => {
          const control = event.target.closest?.('[data-react="thumb"], [data-react="thumb-again"]');
          if (control?.closest('.message-reactions')?.parentElement === card) this.thumb(entry, control.dataset.react);
        });
        this.paintThumbs(entry);
      }
      if (existing) {
        const active = this.document.activeElement;
        if (existing.card.contains(active)) {
          if (active.href) returnFocus = [...card.querySelectorAll('a')].find(link => link.href === active.href && !link.hidden);
          else if (active.closest('.sheet-dossier-ask, .message-reactions')) {
            const react = active.dataset.react;
            returnFocus = react ? [...card.querySelectorAll('[data-react]')].find(button => button.dataset.react === react && !button.disabled) : null;
            if (!returnFocus) {
              if (card.tabIndex < 0) card.tabIndex = -1;
              returnFocus = card;
            }
          } else if (active === existing.card && card.tabIndex === 0) returnFocus = card;
        }
        this.half.unobserve(existing.card);
        existing.card.remove();
      }
      this.entries.set(item.id, entry);
      if (entry.mayRead) this.half.observe(card);
    }
    const sorted = [...this.entries.values()].sort((a, b) => a.item.seq - b.item.seq);
    sorted.forEach(({ card }, index) => {
      const there = this.cards.children[index] ?? null;
      if (card !== there) this.cards.insertBefore(card, there);
    });
    const latest = sorted.at(-1);
    if (latest?.awaitingReply) {
      if (this.waitingMark.parentNode !== latest.card) latest.card.append(this.waitingMark);
    } else this.waitingMark.remove();
    if (earlier && top > 0) this.scroll.scrollTop = top + this.scroll.scrollHeight - height;
    returnFocus?.focus({ preventScroll: true });
  }

  addAttachments(card, item) {
    if (!item.attachments?.length) return;
    const doc = this.document, source = { kind: 'message', id: item.id };
    const strip = doc.createElement('div'), status = doc.createElement('p');
    strip.className = 'attachments sheet-dossier-attachment';
    status.setAttribute('role', 'status');
    status.hidden = true;
    const current = () => card.isConnected && this.current() && this.entries.get(item.id)?.card === card;
    const notice = failure => {
      status.textContent = failure?.message ?? failure;
      status.hidden = !failure;
    };
    for (const attachment of item.attachments) {
      const inline = isPictureAttachment(attachment);
      const options = { attachment, source, topicId: item.topic_id, instanceId: this.bootstrap.instance_id,
        api: this.api, current, notice, inline };
      if (attachment.removal) {
        const removed = doc.createElement('span');
        removed.textContent = removedAttachmentText(attachment);
        strip.append(removed);
      } else if (inline) {
        const host = doc.createElement('span');
        strip.append(host);
        paintThumb(host, JSON.stringify([item.id, attachment.id, attachment.sha256]), async () => {
          if (!current()) return null;
          const media = await this.api.media(this.bootstrap.instance_id, attachment, source, { messagePicture: true });
          return current() && media.inline ? media.blob : null;
        }, undefined, { alt: attachment.name });
        bindAttachmentMenu(host, { ...attachmentActions(options), anchor: () => host.querySelector('img') });
      } else {
        const tile = doc.createElement('button');
        tile.type = 'button';
        strip.append(sentFileTile(tile, options));
      }
    }
    card.append(strip, status);
  }

  canThumb(item) {
    return !item.withheld && !item.removal && mayThumb(item, this.bootstrap.actor);
  }

  paintThumbs(entry) {
    if (!entry || !this.canThumb(entry.item)) return;
    const { item, card } = entry;
    paintReactions(card, item, this.bootstrap.actor, this.bootstrap.actor_kind, this.document,
      this.reactions.pending.get(item.id) ?? null, { thumbsOnly: true });
  }

  learnThumb(answer) {
    const entry = this.entries.get(answer.message_id);
    if (!entry || !this.canThumb(entry.item) || (entry.item.reactions?.version ?? 0) > answer.reactions.version) return;
    entry.item.reactions = answer.reactions;
    this.paintThumbs(entry);
  }

  async thumb(entry, action) {
    const { item } = entry;
    if (this.entries.get(item.id) !== entry || !this.reactions.current() || !this.canThumb(item) ||
        this.reactions.busy.has(item.id)) return;
    this.status.textContent = '';
    try {
      await this.reactions.thumb(item, action === 'thumb-again' || !thumbed(item, this.bootstrap.actor));
    } catch (error) {
      if (this.reactions.current() && this.entries.get(item.id)?.card === entry.card) this.status.textContent = error.message;
    }
  }

  addDetails(card, item, rootId) {
    const doc = this.document, viewer = this.bootstrap.actor;
    const context = { viewer, topicId: item.topic_id, rootId, readOnly: true, nameOf: this.actorName ?? (id => id) };
    const cover = item.id === rootId ? coverOf(item) : null;
    if (cover) card.append(coverSheet(doc, cover, {
      ...context, waitActions: wait => this.coverWaitActions(wait, rootId),
    }));
    if (item.intent !== 'ask' || item.withdrawal) return;

    const question = questionOf(item), choices = question?.choice_rows ?? [];
    const waiting = question?.archived === false && question.state === 'waiting' && question.waiting_on?.includes(viewer);
    const pickable = waiting && choices.some(row => row.actor_id === viewer && row.can_choose === true);
    const replyAfterEdit = waiting && choices.some(row => row.actor_id === viewer && row.can_reply_after_edit === true);
    const staleAction = choices.some(row => row.can_close_stale || row.can_reopen_stale);
    const goAhead = this.goAheadAvailable(item);
    const decision = item.go_ahead ? this.goAheadRow(item) : null;
    if (!choices.length && !decision && !waiting) return;
    const panel = doc.createElement('section');
    panel.className = 'sheet-dossier-ask';
    panel.setAttribute('aria-label', 'Ask');
    if (waiting) {
      const label = doc.createElement('p');
      label.className = 'topic-state mine asks-you';
      label.textContent = 'Waiting on you';
      panel.append(label);
    }
    if (choices.length) {
      const host = doc.createElement('div');
      host.className = 'sheet-dossier-choices';
      const words = item.body.trim();
      const asked = choices[0].text;
      paintChoiceRows(host, choices, { ...context, readOnly: !pickable && !replyAfterEdit && !staleAction, replyAfterEdit, choices: this.askChoices,
        current: () => this.askChoices.current() && this.entries.get(item.id)?.item === item }, {
        showQuestion: choices.length > 1 || item.preview || !(words === asked || words.endsWith('\n\n' + asked)),
      });
      panel.append(host);
    }
    if (decision) panel.append(decision);
    if (waiting) {
      const link = answerInConversation(doc, item.topic_id, item.id);
      link.hidden = Boolean(pickable || replyAfterEdit || goAhead);
      panel.append(link);
    }
    card.append(panel);
  }

  coverWaitActions(wait, rootId) {
    const viewer = this.bootstrap.actor;
    const goAhead = this.bootstrap.actor_kind === 'human' && wait.go_ahead === true &&
      Number.isSafeInteger(wait.answer_revision) && wait.answer_revision >= 0;
    const acceptsReply = row => row.can_choose === true || row.can_reply_after_edit === true || row.can_close_stale === true;
    const reopening = wait.can_reopen_stale === true;
    if (!wait.ask_id || !reopening && (wait.actor_id !== viewer || !goAhead && !acceptsReply(wait))) return null;
    const current = () => this.askChoices.current() && this.posted?.rootId === rootId &&
      (reopening ? coverOf(this.entries.get(rootId)?.item)?.answered_choices?.some(row =>
        row.can_reopen_stale && row.answer?.reply_id === wait.answer?.reply_id)
      : this.entries.get(rootId)?.item.acts?.cover?.waiting?.some(row =>
        row.ask_id === wait.ask_id && row.actor_id === viewer && row.revision === wait.revision &&
        (goAhead ? row.go_ahead && row.answer_revision === wait.answer_revision : acceptsReply(row))));
    return { readOnly: false, choices: this.askChoices, current, replyAfterEdit: true,
      answerState: this.goAheadAttempts.get(wait.ask_id),
      answerWait: goAhead ? (row, answer) => this.answerGoAhead(row.ask_id, answer, { row, current }) : undefined,
    };
  }

  async readAsk(id, posted) {
    const page = checkedView(await this.api.view('topic_messages', { topic_id: posted.topicId, message_ids: [id] }), this.bootstrap.instance_id);
    const item = page.items?.[0];
    if (page.items?.length !== 1 || item?.id !== id || item.topic_id !== posted.topicId ||
        item.stack_position?.root_id !== posted.rootId || item.intent !== 'ask' || item.withheld ||
        item.removal || item.withdrawal || item.whisper)
      throw Error('This Ask is unavailable.');
    return item;
  }

  async openOther(row) {
    const posted = this.posted;
    if (!posted || !this.askChoices.current()) return;
    const press = this.otherPress = Symbol();
    const current = () => this.otherPress === press && this.posted === posted && this.askChoices.current();
    this.status.textContent = '';
    try {
      const item = await this.readAsk(row.ask_id, posted);
      if (!current()) return;
      const question = questionOf(item), viewer = this.bootstrap.actor;
      const active = question?.archived === false && question.state === 'waiting' && question.waiting_on?.includes(viewer) &&
        question.choice_rows?.some(choice => choice.actor_id === viewer && choice.revision === row.revision &&
          (choice.can_choose === true || choice.can_reply_after_edit === true));
      if (!active) throw Error('The question changed. Review it before answering again.');
      await this.reply.begin(item, { replace: current });
    } catch (error) {
      if (current()) this.status.textContent = error.message;
    }
  }

  goAheadAvailable(item) {
    return questionOf(item)?.archived === false && !item.withheld &&
      mayAnswer(item, this.bootstrap.actor, this.bootstrap.actor_kind);
  }

  goAheadRow(item) {
    const row = this.document.createElement('div'), controls = this.document.createElement('div');
    const status = this.document.createElement('p');
    row.className = 'sheet-go-ahead';
    controls.className = 'cover-answers';
    status.setAttribute('role', 'status');
    row.append(controls, status);
    this.paintGoAhead(row, item);
    return controls.childElementCount || status.textContent ? row : null;
  }

  paintGoAhead(row, item) {
    const { actor, actor_kind } = this.bootstrap, controls = row.firstElementChild;
    this.observeGoAhead(item);
    const attempt = this.goAheadAttempts.get(item.id);
    if (this.goAheadAvailable(item)) paintReaderReactions(controls, item, actor, actor_kind, {
      answersOnly: true, busy: Boolean(attempt?.busy), answer: (id, answer) => this.answerGoAhead(id, answer, { item }),
    });
    else controls.replaceChildren(...answerParts(this.document, item, actor, actor_kind));
    const words = attempt?.words ?? '';
    if (row.lastElementChild.textContent !== words) row.lastElementChild.textContent = words;
  }

  observeGoAhead(item) {
    const id = item.message_id ?? item.id;
    const attempt = this.goAheadAttempts.get(id);
    if (attempt?.answer == null || (item.reactions?.answer_revision ?? 0) < attempt.answerRevision ||
        answerOf(item, this.bootstrap.actor) !== attempt.answer) return;
    attempt.recorded = true;
    if (attempt.connectionLost && !attempt.busy) {
      this.goAheadAttempts.delete(id);
      this.paintCoverGoAhead(id);
    }
  }

  paintCoverGoAhead(id) {
    const state = this.goAheadAttempts.get(id);
    for (const group of this.cards.querySelectorAll('[data-cover-answer]')) {
      if (group.dataset.coverAnswer === id) paintCoverAnswerState(group, state);
    }
  }

  async answerGoAhead(id, answer, { item, row, current: coverCurrent }) {
    const posted = this.posted;
    if (!posted || !this.reactions.current() || this.goAheadAttempts.get(id)?.busy) return;
    const eligible = row ? coverCurrent() : item.topic_id === posted.topicId && this.goAheadAvailable(item);
    if (!eligible) return;
    // Capture the question and answer revisions before checking the destination.
    const revision = row ? row.revision : item.revision;
    const answerRevision = row ? row.answer_revision : (item.reactions?.answer_revision ?? 0);
    const attempt = { busy: true, words: '' };
    const paint = () => {
      const current = this.entries.get(id);
      const row = current?.card.querySelector('.sheet-go-ahead');
      if (row) this.paintGoAhead(row, current.item);
      this.paintCoverGoAhead(id);
    };
    this.goAheadAttempts.set(id, attempt);
    paint();
    try {
      const { topic } = checkedView(await this.api.view('reply_destination', { topic_id: posted.topicId }), this.bootstrap.instance_id);
      if (this.posted !== posted || !this.reactions.current()) return;
      if (topic?.id !== posted.topicId || topic.archived !== false) throw Error('This Conversation is unavailable for answering.');
      const current = row ? await this.readAsk(id, posted) : this.entries.get(id)?.item;
      if (this.posted !== posted || !this.reactions.current()) return;
      if (!current || !this.goAheadAvailable(current) || row && !coverCurrent())
        throw Error('This Ask is unavailable for answering.');
      if (current.revision !== revision || (current.reactions?.answer_revision ?? 0) !== answerRevision)
        throw Error('The question changed. Review it before answering again.');
      attempt.answer = answer;
      attempt.answerRevision = answerRevision;
      return await this.reactions.answer(current, answer);
    } catch (error) {
      // An authoritative read can settle a lost receipt. Keep explicit Core refusals visible.
      attempt.connectionLost = Boolean(error.cause);
      if (!attempt.connectionLost || !attempt.recorded) attempt.words = error.message;
    }
    finally {
      if (this.goAheadAttempts.get(id) === attempt) {
        attempt.busy = false;
        if (!attempt.words) this.goAheadAttempts.delete(id);
        paint();
        this.refresh();
      }
    }
  }

  isReply(item, rootId) {
    return item.id !== rootId && item.reply_to && item.author_id !== this.bootstrap.actor && !item.withheld && !item.removal &&
      (!item.attachments?.length || Boolean(replyWords(item.body, item.reply_basis, item.author_kind === 'agent').trim()));
  }

  noteRead() {
    if (this.host.hidden || !this.posted || !this.current() ||
        this.document.visibilityState !== 'visible' || !this.document.hasFocus()) return;
    const root = this.scroll.getBoundingClientRect();
    const top = Math.max(0, root.top), bottom = Math.min(this.window.innerHeight, root.bottom);
    const middle = (top + bottom) / 2;
    for (const { item, card, mayRead } of this.entries.values()) {
      if (!mayRead) continue;
      const box = card.getBoundingClientRect();
      const shown = Math.min(box.bottom, bottom) - Math.max(box.top, top);
      if (shown > 0 && (shown >= box.height / 2 || box.top <= middle && box.bottom >= middle))
        this.seen(this.posted.topicId, { id: item.id, seq: item.seq, revision: revisionOf(item) });
    }
  }

  dispose() {
    this.stop();
    this.posted = null;
    this.reply.dispose();
    this.goAheadAttempts.clear();
    this.half.disconnect();
    this.resize.disconnect();
    this.document.removeEventListener('visibilitychange', this.visibility);
    this.window.removeEventListener('focus', this.observe);
    this.window.removeEventListener('pagehide', this.depart);
    this.scroll.removeEventListener('scroll', this.onScroll);
  }
}
