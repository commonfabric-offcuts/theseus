import { EditorRegistry } from './app-session.mjs';
import { InlineComposer } from './inline-composer.mjs';
import { cloneInlineReply } from './card-replies.mjs';
import { holdsWriting } from './editor.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { discussionMark, paintDiscussionMark } from './discussion-mark.mjs';

const pageSize = 16;
const fallbackCountBatchSize = 50;

export class WikiDiscussions {
  constructor(frame, controls) {
    this.frame = frame;
    this.controls = controls;
    this.subjects = new WeakMap();
    this.countVersions = new WeakMap();
    this.countReadVersion = 0;
    this.chosenRecipients = new Set();
  }

  get countBatchSize() {
    return this.frame.writing?.bootstrap?.limits?.knowledge_subject_refs ?? fallbackCountBatchSize;
  }

  nextCountRead() {
    this.countReadVersion += 1;
    return this.countReadVersion;
  }

  attach(row, subject) {
    const { frame } = this;
    const button = frame.button('', () => this.toggle(row, button, subject), 'wiki-discussion-button');
    button.dataset.subject = subject.kind + ':' + subject.ref;
    button.setAttribute('aria-expanded', 'false');
    this.paintCount(button, subject.count ?? 0, subject.label, undefined, subject.unread);
    this.subjects.set(button, subject);
    row.append(button);
    if (subject.kind === 'file') {
      button.hidden = true;
      void this.refreshFileCounts();
    }
    return button;
  }

  subjectOf(button) {
    return this.subjects.get(button);
  }

  async readCount(button) {
    const subject = this.subjectOf(button);
    const countedAt = this.nextCountRead();
    const current = () => this.frame.active() && button.isConnected;
    try {
      const answer = await this.frame.view('knowledge_subject_messages', {
        topic_id: subject.topicId, kind: 'fact', ref: subject.ref, limit: 1,
      });
      const count = answer.message_count ?? answer.thread_count;
      if (current() && answer.topic_id === subject.topicId &&
          answer.kind === 'fact' && answer.ref === subject.ref && Number.isSafeInteger(count)) {
        this.frame.paintDiscussionMarksAfterPress(button.parentElement, current, () => {
          this.paintCount(button, count, subject.label, countedAt, answer.unread_count);
        });
      }
    } catch {
      // The card still opens the thread, which reads the count again.
    }
  }

  refreshFileCounts() {
    return this.fileCountsQueued ??= Promise.resolve().then(() => {
      this.fileCountsQueued = null;
      const reading = this.fileCountsReading = this.readFileCounts();
      return reading.finally(() => {
        if (this.fileCountsReading === reading) this.fileCountsReading = null;
      });
    });
  }

  async fileCountsReady() {
    while (this.fileCountsQueued || this.fileCountsReading) {
      await (this.fileCountsQueued ?? this.fileCountsReading);
    }
  }

  async readFileCounts() {
    const { frame } = this;
    this.fileCountRead?.abort();
    if (!frame.active()) return;
    const controller = this.fileCountRead = new AbortController();
    const current = () => frame.active() && !controller.signal.aborted;
    const groups = new Map();
    for (const button of frame.host.querySelectorAll('.wiki-discussion-button')) {
      const subject = this.subjectOf(button);
      if (subject?.kind !== 'file' || !subject.topicId) continue;
      if (!groups.has(subject.topicId)) groups.set(subject.topicId, new Map());
      const files = groups.get(subject.topicId);
      if (!files.has(subject.ref)) files.set(subject.ref, []);
      files.get(subject.ref).push([button, subject.label]);
    }
    const batchSize = this.countBatchSize;
    for (const [topicId, files] of groups) {
      const refs = [...files.keys()];
      for (let start = 0; start < refs.length; start += batchSize) {
        if (!current()) return;
        const batch = refs.slice(start, start + batchSize);
        const countedAt = this.nextCountRead();
        let counts, unread;
        try {
          const result = await frame.view('knowledge_subject_counts', {
            topic_id: topicId, kind: 'file', refs: batch,
          }, controller.signal, current);
          if (result.topic_id !== topicId || result.kind !== 'file') continue;
          counts = result.message_counts ?? result.counts;
          unread = result.unread_counts;
        } catch (error) {
          if (error.details?.error?.code !== 'FORBIDDEN') continue;
        }
        if (!current()) return;
        for (const ref of batch) {
          const count = counts && Object.hasOwn(counts, ref) ? counts[ref] : null;
          const readable = Number.isSafeInteger(count) && count >= 0;
          for (const [button, label] of files.get(ref)) {
            if (!button.isConnected) continue;
            frame.paintDiscussionMarksAfterPress(button.parentElement, () => current() && button.isConnected, () => {
              if (readable) this.paintCount(button, count, label, countedAt, unread?.[ref]);
              button.hidden = !readable;
              if (!readable && this.active?.button === button) this.close();
            });
          }
        }
      }
    }
  }

  refreshFilesFrom(topicId) {
    const buttons = this.frame.host.querySelectorAll('.wiki-discussion-button');
    if ([...buttons].some(button => {
      const subject = this.subjectOf(button);
      return subject?.kind === 'file' && subject.topicId === topicId;
    })) {
      void this.refreshFileCounts();
    }
  }

  paintCount(button, count, label, countedAt = this.nextCountRead(), unread = 0) {
    if (countedAt < (this.countVersions.get(button) ?? 0)) return;
    this.countVersions.set(button, countedAt);
    const words = count ? '💬 ' + count : '💬';
    const total = `${(count ?? 0).toLocaleString()} ${count === 1 ? 'message' : 'messages'}`;
    let name = 'Discuss ' + label;
    const title = count ? total : 'Start a discussion';
    // Replacing unchanged text can drop a held press in WebKit.
    if (unread > 0) {
      let mark = button.querySelector('.discussion-unread');
      if (!mark) {
        mark = discussionMark(button.ownerDocument);
        button.textContent = '💬 ';
        button.append(mark);
      }
      name = `Discuss ${label}, ${total}, ${paintDiscussionMark(mark, unread)}`;
    } else if (button.textContent !== words) button.textContent = words;
    button.toggleAttribute('data-quiet', !count && !unread);
    if (button.getAttribute('aria-label') !== name) button.setAttribute('aria-label', name);
    if (button.title !== title) button.title = title;
  }

  get unprotected() { return Boolean(this.active?.writer?.registry.hasUnprotectedWriting); }
  resume() { return this.active?.writer?.registry.resumeHeld(); }

  updateRecipient() { this.active?.writer?.updateRecipient(); }

  toggle(row, button, subject) {
    if (this.active?.button === button) return this.fold();
    return this.open(row, button, subject);
  }

  canLeave() {
    if (!this.unprotected) return true;
    this.active.status.textContent = 'Keep the discussion open until your writing and selected images are saved.';
    return false;
  }

  async fold(restore = true) {
    const active = this.active;
    if (!active) return true;
    if (active.writer?.registry.hasInFlightSend) return this.canLeave();
    try {
      if (active.writer) await active.writer.keep();
      if (this.active === active) {
        if (!this.canLeave()) return false;
        this.close();
        if (restore && active.button.isConnected) active.button.focus({ preventScroll: true });
      }
      return this.active !== active;
    } catch (error) {
      if (this.active === active) active.status.textContent = error.message;
      return false;
    }
  }

  closeIn(host, force = false) {
    if (!this.active || !host.contains(this.active.host)) return true;
    if (!force && !this.canLeave()) return false;
    this.close();
    return true;
  }

  close() {
    const active = this.active;
    if (!active) return;
    this.active = null;
    active.abort.abort();
    active.sightObserver?.disconnect();
    for (const watcher of active.destinations?.values() ?? []) watcher.abort();
    active.writer?.dispose();
    active.button.setAttribute('aria-expanded', 'false');
    active.host.remove();
  }

  dispose() {
    this.fileCountRead?.abort();
    this.close();
  }

  async open(row, button, subject) {
    const opening = this.opening = Symbol();
    if (!await this.fold(false) || this.opening !== opening || !this.frame.active() || !button.isConnected || button.hidden) return;
    const { frame } = this;
    const host = frame.node('section', 'wiki-discussion');
    host.setAttribute('aria-label', 'Discussion about ' + subject.label);
    const status = frame.node('p', 'knowledge-status', 'Opening discussion…');
    status.setAttribute('role', 'status');
    const list = frame.node('div', 'wiki-discussion-messages');
    const write = frame.node('div', 'wiki-discussion-writing');
    host.append(status, list, write);
    row.append(host);
    const active = { abort: new AbortController(), button, subject, host, status, list, write };
    active.current = () => this.active === active && frame.active() && host.isConnected;
    this.active = active;
    button.setAttribute('aria-expanded', 'true');
    host.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      void this.fold();
    });
    this.controls.watchTopic?.(subject.topicId, active.abort.signal, active.current, () => this.refresh());
    await this.load(active);
    if (active.current()) await this.openComposer(active);
  }

  async focusMessage(id) {
    const active = this.active;
    if (!active) return false;
    while (active.current() && !active.cards?.has(id) && active.next) {
      const before = active.next;
      await this.more(active);
      if (JSON.stringify(active.next) === JSON.stringify(before)) break;
    }
    const card = active.current() && active.cards?.get(id)?.node;
    const item = active.messages?.get(id);
    if (!card?.isConnected || !item) return false;
    card.tabIndex = -1;
    card.scrollIntoView({ block: 'center' });
    card.focus({ preventScroll: true });
    const doc = this.frame.doc;
    if (doc.visibilityState === 'visible' && doc.hasFocus() && doc.activeElement === card) {
      await this.controls.seen?.(active.subject.topicId, item);
    }
    return true;
  }

  async openComposer(active) {
    const { frame } = this;
    const { subject, current, abort, write } = active;
    try {
      const topic = await frame.view('topic', { topic_id: subject.topicId }, abort.signal, current);
      if (!current() || topic.topic.id !== subject.topicId || topic.topic.archived || topic.topic.replaced_by) return;
      const controls = await this.controls.writing(topic, current);
      if (!current() || !controls) return;
      active.writer = this.composer(active, topic.topic, controls);
      await active.writer.ready;
    } catch (error) {
      if (!current()) return;
      active.writer?.dispose();
      active.writer = null;
      const status = frame.node('p', 'knowledge-status', error.message || 'Couldn’t open the reply box.');
      status.setAttribute('role', 'status');
      const retry = frame.button('Retry', () => {
        write.replaceChildren();
        void this.openComposer(active);
      }, 'wiki-control');
      write.replaceChildren(status, retry);
    }
  }

  load(active, cursor = null) {
    const reading = this.readMessages(active, cursor).finally(() => {
      if (active.reading === reading) active.reading = null;
    });
    active.reading = reading;
    return reading;
  }

  async refresh() {
    const active = this.active;
    if (!active) return;
    while (active.reading) await active.reading;
    if (active.current()) await this.load(active);
  }

  affects(item) {
    const active = this.active;
    if (!active) return false;
    if (['acts', 'dossier_move', 'whisper'].includes(item.resource_kind)) {
      return item.resource_id === active.subject.topicId || active.destinations?.has(item.resource_id) === true;
    }
    return ['edit', 'removal', 'withdrawal'].includes(item.resource_kind) && active.messages?.has(item.resource_id);
  }

  async more(active) {
    while (active.reading) await active.reading;
    if (active.current() && active.next) await this.load(active, active.next);
  }

  async readCards(active, rows, matches) {
    const groups = new Map();
    for (const row of rows) {
      const topicId = row.topic_id ?? active.subject.topicId;
      if (!groups.has(topicId)) groups.set(topicId, []);
      groups.get(topicId).push(row.message_id);
    }
    const byTopic = await Promise.all([...groups].map(async ([topicId, ids]) => {
      try {
        return await readNamedMessagePages(ids, batch => this.frame.view('topic_messages', {
          topic_id: topicId, message_ids: batch,
        }, active.abort.signal, matches), matches);
      } catch (error) {
        // The index and the message cards are separate reads. Admission can change between them.
        const code = error?.details?.error?.code ?? error?.code;
        if (topicId !== active.subject.topicId && code === 'FORBIDDEN') return [];
        throw error;
      }
    }));
    return byTopic.flatMap(pages => pages ?? []);
  }

  watchDestinations(active, messages) {
    if (!this.controls.watchTopic) return;
    const watched = active.destinations ??= new Map();
    const current = new Set([...messages.values()].map(item => item.topic_id));
    current.delete(undefined);
    current.delete(active.subject.topicId);
    for (const [topicId, watcher] of watched) {
      if (current.has(topicId)) continue;
      watcher.abort();
      watched.delete(topicId);
    }
    for (const topicId of current) {
      if (watched.has(topicId)) continue;
      const watcher = new AbortController();
      watched.set(topicId, watcher);
      this.controls.watchTopic(topicId, watcher.signal, () => active.current() && !watcher.signal.aborted,
        () => this.refresh());
    }
  }

  async readPage(active, cursor, boundary, matches) {
    const { subject, abort } = active;
    const read = async () => {
      const answer = await this.frame.view('knowledge_subject_messages', {
        topic_id: subject.topicId, kind: subject.kind, ref: subject.ref,
        limit: pageSize, ...(cursor ? { cursor } : {}),
      }, abort.signal, matches);
      if (!matches()) return null;
      if (answer.topic_id !== subject.topicId || answer.kind !== subject.kind || answer.ref !== subject.ref)
        throw Error('This discussion belongs to a different subject.');
      const rows = boundary ? answer.items.filter(item => item.seq >= boundary[0]) : answer.items;
      return { answer, rows, pages: await this.readCards(active, rows, matches) };
    };
    try {
      return await read();
    } catch (error) {
      const code = error?.details?.error?.code ?? error?.code;
      // A named message read can refuse its old topic after another move.
      if (!matches() || subject.kind !== 'fact' || code !== 'INVALID_ARGUMENT') throw error;
      return read();
    }
  }

  async readMessages(active, cursor) {
    const { frame } = this;
    const { subject, current, list, status } = active;
    const request = active.request = Symbol();
    const countedAt = this.nextCountRead();
    const matches = () => current() && active.request === request;
    try {
      const messages = cursor ? new Map(active.messages) : new Map();
      const sightings = new Set();
      const boundary = cursor ? null : active.boundary;
      let count, unread, last, next = cursor;
      do {
        const result = await this.readPage(active, next, boundary, matches);
        if (!matches() || !result) return;
        const { answer, pages, rows } = result;
        if (!next) {
          count = answer.message_count ?? answer.thread_count;
          unread = answer.unread_count;
        }
        for (const row of rows) if (row.unread) sightings.add(row.message_id);
        for (const { batch, page } of pages) {
          const admitted = new Set(batch);
          for (const item of page.items) {
            if (admitted.has(item.id) && !item.withheld && !item.removal && !item.withdrawal) messages.set(item.id, item);
          }
        }
        last = answer.items.at(-1) ?? last;
        next = answer.next_cursor;
      } while (next && boundary && last.seq > boundary[0]);
      if (boundary) {
        // The crossing page may include older rows the reader has not opened.
        // Continue from the original boundary, even if its message was removed.
        next = next || last?.seq < boundary[0] ? boundary : null;
      } else if (last) {
        active.boundary = [last.seq, last.message_id];
      }
      active.next = next;
      active.messages = messages;
      this.watchDestinations(active, messages);
      if (!cursor) {
        const press = frame.proposals?.pressHold;
        const paintBadge = () => {
          if (!matches()) return;
          const deadline = frame.commentDeadline?.root;
          if (press && (press.within(active.host) || press.within(active.button.parentElement ?? active.button) ||
              (deadline && frame.pageBody.contains(active.host) && press.within(deadline)))) {
            void press.over().then(paintBadge);
          }
          else this.paintCount(active.button, count, subject.label, countedAt, unread);
        };
        paintBadge();
      }
      const ordered = [...messages.values()].sort((a, b) => a.seq - b.seq);
      const display = JSON.stringify([ordered, next]);
      if (active.display !== display) {
        // A message that hasn't changed keeps its own element, so a link held under the pointer
        // and words being selected survive a reply arriving.
        const kept = active.cards ?? new Map(), drawn = new Map();
        for (const item of ordered) {
          // Its place in the thread changes with every reply, and isn't drawn here.
          const { stack_position, awaiting_reply, removal_action, unread, ...shown } = item;
          const words = JSON.stringify(shown), was = kept.get(item.id);
          drawn.set(item.id, was?.words === words ? was : { words, node: this.controls.message(item) });
        }
        active.cards = drawn;
        const cards = [...drawn.values()].map(card => card.node);
        if (next) {
          active.more ??= frame.button('More messages', () => {
            active.more.disabled = true;
            void this.more(active).finally(() => { active.more.disabled = false; });
          }, 'wiki-control wiki-discussion-more');
          cards.unshift(active.more);
        }
        const wanted = new Set(cards);
        for (const node of [...list.children]) if (!wanted.has(node)) node.remove();
        cards.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null); });
        active.display = display;
      }
      status.textContent = '';
      active.writer?.updateRecipient();
      this.observeSightings(active, sightings, cursor);
    } catch (error) {
      if (!matches()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        if (subject.kind === 'file') active.button.hidden = true;
        this.close();
        return;
      }
      status.textContent = error.message || 'Couldn’t read the discussion.';
    }
  }

  startingRecipient(active, topic, bootstrap, callbacks) {
    const { wiki } = this.frame;
    if (!wiki || bootstrap.actor_kind !== 'human' || active.subject.kind === 'file' ||
        (active.subject.workspaceId != null && active.subject.workspaceId !== wiki.workspace_id) ||
        topic.workspace_id !== wiki.workspace_id) return null;
    const reachable = id => id && id !== bootstrap.actor && callbacks.reach?.(id, topic.id)?.reachable !== false &&
      !callbacks.seatEnded?.(id);
    let latest = null;
    for (const item of active.messages?.values() ?? []) {
      if (item.author_kind === 'agent' && item.reply_to && !item.whisper &&
          (!latest || item.seq > latest.seq) && reachable(item.author_id)) latest = item;
    }
    const keeper = wiki.keeper?.id;
    return latest?.author_id ?? (reachable(keeper) ? keeper : null);
  }

  observeSightings(active, unread, cursor) {
    const doc = this.frame.doc;
    const Observer = doc?.defaultView?.IntersectionObserver;
    if (!this.controls.seen || !Observer || (!unread.size && !active.sightObserver)) return;
    if (!active.sightObserver) {
      active.sightings = new Map();
      const sending = new Set();
      active.sightObserver = new Observer(entries => {
        if (!active.current() || doc.visibilityState !== 'visible' || !doc.hasFocus()) return;
        const modal = doc.activeElement?.closest('dialog:modal') ?? doc.querySelector('dialog:modal');
        for (const entry of entries) {
          const node = entry.target;
          const item = active.sightings.get(node);
          if (!item || sending.has(node) || !entry.isIntersecting || entry.intersectionRatio <= 0 ||
              !node.isConnected || (modal && !modal.contains(node))) continue;
          sending.add(node);
          Promise.resolve(this.controls.seen(item.topic_id ?? active.subject.topicId, item)).then(receipt => {
            if (receipt != null && (receipt.recorded !== true || receipt.status === 'rejected')) return;
            if (active.sightings.get(node) !== item) return;
            active.sightObserver.unobserve(node);
            active.sightings.delete(node);
          }, () => {}).finally(() => sending.delete(node));
        }
      }, { threshold: [0, 0.01] });
      const refreshVisibility = () => {
        if (doc.visibilityState !== 'visible' || !doc.hasFocus()) return;
        for (const node of active.sightings.keys()) {
          active.sightObserver.unobserve(node);
          active.sightObserver.observe(node);
        }
      };
      const options = { signal: active.abort.signal };
      doc.addEventListener('visibilitychange', refreshVisibility, options);
      doc.addEventListener('close', refreshVisibility, { ...options, capture: true });
      doc.defaultView.addEventListener('focus', refreshVisibility, options);
    }
    for (const [node, item] of active.sightings) {
      if (active.list.contains(node) && (cursor || unread.has(item.id))) continue;
      active.sightObserver.unobserve(node);
      active.sightings.delete(node);
    }
    for (const id of unread) {
      const item = active.messages.get(id);
      const card = active.cards.get(id)?.node;
      if (!item || !card || active.sightings.has(card)) continue;
      active.sightings.set(card, item);
      active.sightObserver.observe(card);
    }
  }

  composer(active, topic, { api, bootstrap, journal, template, callbacks, review }) {
    const prefix = 'data-' + crypto.randomUUID() + '-';
    const root = cloneInlineReply(template, prefix);
    root.classList.add('wiki-data-reply');
    active.write.append(root);
    const replyLabel = 'Reply about ' + active.subject.label + '…';
    let offered = null;
    const updateRecipient = editor => {
      if (!editor || editor.unavailable || holdsWriting(editor.draft) ||
          editor.draft.intent != null || editor.draft.whisper != null ||
          this.chosenRecipients.has(editor.key)) return false;
      const recipient = this.startingRecipient(active, topic, bootstrap, callbacks);
      if (recipient === offered) return false;
      if (ui.firstOfferEditor === editor) ui.clearFirstOffer();
      offered = recipient;
      if (recipient) {
        editor.offerAddressing([recipient], 'ask');
        ui.firstOfferEditor = editor;
      }
      return true;
    };
    const writer = new EditorRegistry({
      api, bootstrap, journal,
      present: presentation => {
        if (!active.current()) return;
        updateRecipient(presentation.editors.reply);
        ui.show(presentation);
        ui.field.placeholder = replyLabel;
        ui.bar.expand();
      },
      changed: editor => {
        if (!active.current() || !ui.presentation) return;
        this.controls.writingChanged(editor);
        ui.paintStatus();
      },
      published: (_editor, item) => {
        if (!active.current()) return;
        ui.published(item);
        if (item.status === 'confirmed' && !item.detached) {
          this.controls.changed();
          void this.refresh();
        }
      },
    });
    const ui = new InlineComposer({
      ...callbacks,
      instanceId: bootstrap.instance_id, replyLabel,
      admits: (presentation, editor) => active.current() && writer.isCurrent(presentation, editor),
      edit: (editor, _presentation, { addressEveryone } = {}) => {
        if (addressEveryone || (offered && !editor.addressingOffer && !holdsWriting(editor.draft) &&
            editor.draft.intent == null && editor.draft.whisper == null)) {
          this.chosenRecipients.add(editor.key);
        }
        return writer.edited(editor);
      },
      uploads: editor => writer.sessionFor(editor).uploads,
      status: editor => writer.status(editor),
      sign: editor => writer.saveSign(editor).state,
      savedAt: editor => writer.savedTime(editor),
      review: (editor, presentation, opener) => review?.(editor, opener, presentation, {
        registry: writer, journal, changed: () => ui.paintStatus(), surface: ui,
      }),
      retry: async presentation => {
        const editor = presentation.editors.reply;
        const state = await this.frame.view('editor_state', {
          source_ref: editor.sourceRef, topic_id: editor.context.topicId,
        }, active.abort.signal, active.current);
        if (!active.current()) return;
        writer.validateState(state, editor.sourceRef, editor.context.topicId);
        editor.unavailable = !state.source_available || !state.destination_available;
        if (!editor.unavailable) await writer.resumeHeld();
        ui.paintStatus();
      },
      renderPending: (host, editor) => this.controls.pending(host, editor, owner),
      send: (editor, presentation, _archive, _design, _agent, whisperAddressee) => {
        const cycle = editor.clientCycleId;
        const sending = writer.send(editor, { presentation, stay: true, whisperAddressee });
        if (editor.clientCycleId !== cycle) {
          // The submitted message owns the old choice. Offer the default to the
          // successor before it accepts writing, even if the send is still pending.
          this.chosenRecipients.delete(editor.key);
          ui.clearFirstOffer();
          offered = null;
          updateRecipient(editor);
        }
        return sending;
      },
    }, { root, prefix, cardReply: true });
    const stopRecipients = callbacks.followRecipients?.(ui);
    const owner = { registry: writer, journal, surface: ui };
    const sourceRef = { kind: active.subject.kind, id: active.subject.ref };
    return {
      registry: writer,
      ready: writer.initializeInline(topic, null, null, { sourceRef }),
      updateRecipient: () => {
        if (active.current() && updateRecipient(writer.inline?.editors.reply)) {
          ui.paintRecipients();
          ui.paintChoice();
        }
      },
      keep: () => writer.keepLocal(writer.inline),
      dispose: () => {
        stopRecipients?.();
        if (ui.imagePicker) ui.cancelPicker();
        ui.dispose();
        this.controls.retire(writer);
      },
    };
  }
}
