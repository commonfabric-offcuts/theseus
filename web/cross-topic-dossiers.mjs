import { ownWithdrawnQuestion } from './question-withdrawal.mjs';
import { AgentDayReplies } from './agent-day-replies.mjs';
import { changesPage, checkedView, readFailure } from './freshness.mjs';
import { coverOf, coverSheet } from './dossier-cover.mjs';
import { holdInteraction } from './interaction-anchor.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const rootOf = item => item.stack_position?.root_id;
const batches = function* (values, size) {
  const rows = [...values];
  for (let from = 0; from < rows.length; from += size) yield rows.slice(from, from + size);
};
const namedChanges = new Set(['reaction', 'edit', 'removal', 'withdrawal', 'mark', 'message_design']);
const unavailable = error => ['forbidden', 'authority', 'resync'].includes(readFailure(error).kind);
const dossierUnavailable = error => ['FORBIDDEN', 'NOT_FOUND', 'INVALID_ARGUMENT'].includes(readFailure(error).code);

// The scope owns its change cursor and forward position. Each window owns
// only its selected dossier and its earlier-message cursor.
export class CrossTopicDossiers {
  constructor({ api, bootstrap, live, current, nameOf, colorOf, inside, navigate, close, scheduleReading, resize }) {
    Object.assign(this, { api, bootstrap, live, current, nameOf, colorOf, inside, navigate, close, scheduleReading, resize });
    this.scopes = new Map();
  }

  scope(topic) {
    let state = this.scopes.get(topic);
    if (!state) {
      const abort = new AbortController();
      state = { topic, abort, windows: new Map(), items: new Map(), events: [], requested: 0, handled: 0,
        owner: () => this.current() && this.scopes.get(topic) === state };
      this.scopes.set(topic, state);
      this.stopLive ??= this.live()?.listen(event => {
        if (event.contentChanged !== false &&
            (event.kind === 'commit' || event.kind === 'state' && event.state === 'live')) {
          const commit = event.seq ?? this.live()?.seq;
          for (const source of this.scopes.values()) {
            if (commit > source.requested) source.failed = false;
            source.requested = Math.max(source.requested, commit ?? 0);
            this.drain(source);
          }
        }
      });
    }
    return state;
  }

  async view(state, name, args, remote = null) {
    const current = remote?.current ?? state.owner;
    const answer = checkedView(await this.api.view(name, args, {
      readClass: 'background', signal: (remote?.abort ?? state.abort).signal, whileBusy: current,
    }), this.bootstrap.instance_id);
    if (!current()) throw new DOMException('The window closed.', 'AbortError');
    return answer;
  }

  baseline(state) {
    state.baseline ??= this.changes(state).catch(error => {
      state.baseline = null;
      throw error;
    });
    return state.baseline;
  }

  async changes(state, cursor = null) {
    const scope = { kind: 'topic', id: state.topic };
    const answer = await this.view(state, 'changes', { scope, limit: 50, ...(cursor && { cursor }) });
    return changesPage(answer, this.bootstrap, state.topic, cursor);
  }

  async messages(state, args, remote = null) {
    const page = await this.view(state, 'topic_messages', {
      topic_id: state.topic, window_snapshot: true, read_marks: true, ...args,
    }, remote);
    if (page.topic_id !== state.topic || typeof page.topic_title !== 'string' || !Number.isSafeInteger(page.newest_seq) ||
        !Number.isSafeInteger(page.relevant_versions?.topic) || !Number.isSafeInteger(page.commit_seq) ||
        !Array.isArray(page.items) || page.items.some(item => item.topic_id !== state.topic || !rootOf(item)) ||
        (page.next_cursor !== null && !Number.isSafeInteger(page.next_cursor))) {
      throw Error('The window’s topic could not be confirmed.');
    }
    return page;
  }

  open(index) {
    const remote = index.remote, { topicId, rootId } = remote;
    const state = this.scope(topicId);
    state.windows.set(rootId, index);
    remote.abort = new AbortController();
    remote.reads = new Set();
    remote.current = () => state.owner() && state.windows.get(rootId) === index && index.panel.isConnected;
    const { ownerDocument: doc } = index.panel;
    const location = doc.createElement('div');
    location.className = 'message-window-origin';
    remote.origin = doc.createTextNode('');
    const go = doc.createElement('a');
    go.textContent = 'Go to topic ›';
    const target = { ...topicTarget(topicId, rootId), land: 'dossier' };
    go.href = routeHref(target);
    go.onclick = event => {
      if (event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !remote.current()) return;
      event.preventDefault();
      this.navigate(target, state.title ?? 'Topic', go);
    };
    location.append(remote.origin, go);
    const cover = remote.cover = doc.createElement('div');
    cover.className = 'cover-window-messages cross-topic-cover-card';
    const host = doc.createElement('div');
    index.body.append(location, cover, host);
    const day = {
      viewer: this.bootstrap.actor, row: true, current: remote.current, nameOf: this.nameOf, colorOf: this.colorOf,
      control: (words, action) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'choice-chip';
        button.textContent = words;
        button.onclick = action;
        return button;
      },
      scheduleOpeningReading: this.scheduleReading,
      holdOpeningPlace: paint => this.hold(index, paint),
      inside: {
        ...this.inside,
        thumb: (item, current, paint) => this.inside.thumb(item, current, paint, () => this.changed([{ resource_kind: 'reaction', resource_id: item.id }])),
        read: async (_opening, cursor) => {
          const page = await this.readWindow(state, index, cursor);
          for (const item of page.items) remote.shown.add(item.id);
          return page;
        },
      },
    };
    remote.replies = new AgentDayReplies(host, { root_id: rootId, topic_id: topicId }, day);
    remote.replies.notice.textContent = 'Opening dossier…';
    remote.shown = new Set(remote.sourceId ? [remote.sourceId] : []);
    void this.load(index, state);
  }

  async readWindow(state, index, cursor = null, baseline = null) {
    const remote = index.remote;
    const pending = [];
    remote.reads.add(pending);
    try {
      let page;
      try {
        page = await this.messages(state, {
          dossier_id: remote.rootId, limit: 12, ...(cursor !== null && { cursor }),
        }, remote);
      } catch (error) {
        if (remote.current()) {
          if (dossierUnavailable(error)) this.close(index.key);
          else if (unavailable(error)) this.drop(state);
        }
        throw error;
      }
      if (page.items.some(item => rootOf(item) !== remote.rootId) ||
          cursor === null && !page.items.some(item => item.id === remote.rootId)) {
        throw Error('The dossier could not be confirmed.');
      }
      const pages = baseline ? await this.openingPages(state, remote, page, baseline) : [page];
      if (pending.length) await this.reconcileWindowPages(state, remote, pages, pending);
      else for (const source of pages) this.admit(state, source);
      if (!remote.current()) throw new DOMException('The window closed.', 'AbortError');
      const items = page.items.map(item => state.items.get(item.id)?.item)
        .filter(item => item && rootOf(item) === remote.rootId);
      return { ...page, items };
    } finally {
      remote.reads.delete(pending);
    }
  }

  async openingPages(state, remote, page, baseline) {
    const pages = [page];
    if (state.sequence === undefined) {
      state.cursor = baseline.checkpoint;
      state.sequence = page.newest_seq;
      state.version = page.relevant_versions.topic;
      state.handled = page.commit_seq;
      return pages;
    }
    // Another window can advance the topic while this opening snapshot is in
    // flight. Read that gap for this dossier without moving the shared cursor.
    const through = state.sequence;
    let cursor = page.newest_seq;
    while (cursor < through) {
      const next = await this.messages(state, { direction: 'after', cursor, limit: 24 }, remote);
      const items = next.items.filter(item => rootOf(item) === remote.rootId && item.seq <= through);
      pages.push({ ...next, items });
      if (next.next_cursor === null) break;
      if (next.next_cursor <= cursor) throw Error('The window’s message cursor did not advance.');
      cursor = next.next_cursor;
    }
    return pages;
  }

  async reconcileWindowPages(state, remote, pages, pending) {
    // The actor scope can receive changes before these pages reveal their IDs.
    // Reconcile with those changes before the window can paint the new rows.
    const previous = new Map(pages.flatMap(page => page.items.map(({ id }) => [id, state.items.get(id)])));
    remote.reconciling = true;
    for (const page of pages) this.admit(state, page);
    const staged = new Map([...previous.keys()].map(id => [id, state.items.get(id)]));
    try {
      while (pending.length && remote.current()) await this.applyEvents(state, pending.splice(0));
    } catch (error) {
      if (remote.current()) for (const [id, row] of staged) {
        if (state.items.get(id) !== row) continue;
        if (previous.get(id)) state.items.set(id, previous.get(id));
        else state.items.delete(id);
      }
      throw error;
    } finally {
      remote.reconciling = false;
      if (remote.current() && remote.loaded) this.paint(state);
    }
  }

  async load(index, state) {
    const remote = index.remote;
    try {
      const baseline = await this.baseline(state);
      if (!remote.current()) return;
      const page = await this.readWindow(state, index, null, baseline);
      if (!remote.current()) return;
      if (!page.items.some(item => item.id === remote.rootId)) {
        this.close(index.key);
        return;
      }
      remote.openedThrough = page.newest_seq;
      const pane = remote.replies;
      pane.cursor = page.next_cursor;
      pane.more.hidden = pane.cursor === null;
      remote.loaded = true;
      pane.more.textContent = 'Earlier replies';
      pane.more.onclick = () => void pane.load(true);
      pane.notice.textContent = '';
      this.paint(state);
      this.drain(state);
    } catch (error) {
      if (!remote.current()) return;
      if (unavailable(error)) this.drop(state);
      else {
        const pane = remote.replies;
        pane.notice.textContent = 'The dossier could not be opened.';
        pane.more.textContent = 'Try again';
        pane.more.hidden = false;
        pane.more.onclick = async () => {
          if (!remote.current() || pane.more.disabled) return;
          pane.more.disabled = true;
          try { await this.load(index, state); } finally { pane.more.disabled = false; }
        };
      }
    }
  }

  admit(state, page) {
    if (page.topic_title && (state.titleCommit ?? 0) <= page.commit_seq) {
      state.title = page.topic_title;
      state.titleCommit = page.commit_seq;
    }
    for (const item of page.items) {
      const old = state.items.get(item.id);
      if (old && old.commit > page.commit_seq) continue;
      const window = state.windows.get(rootOf(item));
      if (window) {
        state.items.set(item.id, { item, commit: page.commit_seq });
      } else state.items.delete(item.id);
    }
  }

  hold(index, paint) {
    const { body } = index, before = body.scrollTop;
    const restore = holdInteraction(body);
    const box = body.getBoundingClientRect();
    const anchor = !restore && before && [...body.querySelectorAll('[data-cover-window-entry]')]
      .find(node => node.getBoundingClientRect().bottom > box.top);
    const top = anchor && anchor.getBoundingClientRect().top;
    paint();
    if (anchor?.isConnected) body.scrollTop += anchor.getBoundingClientRect().top - top;
    this.resize(index);
    restore?.();
  }

  paint(state) {
    for (const [rootId, index] of state.windows) {
      const remote = index.remote;
      if (!remote.current() || !remote.loaded || remote.reconciling) continue;
      const root = state.items.get(rootId)?.item;
      if (!root || rootOf(root) !== rootId || root.withheld || root.withdrawal || root.removal || root.acts?.trashed) {
        this.close(index.key);
        continue;
      }
      const cover = coverOf(root), pane = remote.replies;
      remote.origin.data = `From ${state.title} · `;
      index.byline.textContent = cover ? 'Dossier' : this.nameOf(root.writer_id ?? root.author_id);
      const title = root.stack_position.name?.text || (ownWithdrawnQuestion(root, this.bootstrap.actor)
        ? 'Dossier' : root.body.trim().split('\n')[0].slice(0, 100) || 'Opening message');
      index.preview.textContent = `· ${title}`;
      index.panel.setAttribute('aria-label', `${title} from ${state.title}`);
      index.panel.toggleAttribute('data-cross-topic-cover', Boolean(cover));
      this.hold(index, () => {
        if (cover) {
          const doc = index.panel.ownerDocument;
          const card = remote.cover.firstElementChild ?? doc.createElement('article');
          const sheet = coverSheet(doc, cover, {
            viewer: this.bootstrap.actor, topicId: state.topic, rootId, nameOf: this.nameOf,
            dossierName: title,
            readOnly: true, current: remote.current,
          }, card.firstElementChild);
          if (sheet !== card.firstElementChild) card.replaceChildren(sheet);
          if (!card.parentNode) {
            card.className = 'message-card';
            remote.cover.append(card);
          }
        } else if (remote.cover.firstElementChild) remote.cover.replaceChildren();
        pane.includeOpening = !cover;
        const items = [];
        for (const { item } of state.items.values()) {
          if (rootOf(item) !== rootId) continue;
          if (item.id === rootId ? !cover : !cover || item.seq > remote.openedThrough || item.unread || remote.shown.has(item.id)) {
            remote.shown.add(item.id);
            items.push(item);
          }
        }
        pane.paint(items);
      });
    }
  }

  changed(items) {
    for (const state of this.scopes.values()) {
      for (const item of items) {
        const named = namedChanges.has(item.resource_kind);
        const scoped = item.resource_id === state.topic && ['acts', 'dossier_move', 'whisper'].includes(item.resource_kind);
        if (named || scoped) {
          for (const index of state.windows.values()) for (const pending of index.remote.reads) pending.push(item);
        }
        if (scoped || named && state.items.has(item.resource_id)) state.events.push(item);
      }
      this.drain(state);
    }
  }

  async forward(state) {
    let cursor = state.sequence;
    for (;;) {
      const page = await this.messages(state, { direction: 'after', cursor, limit: 24 });
      this.admit(state, page);
      if (page.next_cursor === null) {
        state.sequence = Math.max(cursor, page.newest_seq);
        return page.relevant_versions.topic;
      }
      if (page.next_cursor <= cursor) throw Error('The window’s message cursor did not advance.');
      cursor = state.sequence = page.next_cursor;
    }
  }

  async exact(state, batch) {
    try {
      const pages = await readNamedMessagePages(batch, ids => this.messages(state, { message_ids: ids }), state.owner);
      if (!pages) return;
      for (const { batch: ids, page } of pages) {
        const present = new Set(page.items.map(item => item.id));
        for (const id of ids) if (!present.has(id) && (state.items.get(id)?.commit ?? 0) <= page.commit_seq) state.items.delete(id);
        this.admit(state, page);
      }
    } catch (error) {
      if (!dossierUnavailable(error)) throw error;
      if (batch.length === 1) state.items.delete(batch[0]);
      else {
        const middle = Math.ceil(batch.length / 2);
        await this.exact(state, batch.slice(0, middle));
        await this.exact(state, batch.slice(middle));
      }
    }
  }

  async applyEvents(state, events) {
    const ids = new Set(events.filter(item => namedChanges.has(item.resource_kind) && state.items.has(item.resource_id))
      .map(item => item.resource_id));
    const versions = new Set(events.filter(item => item.resource_kind === 'acts').map(item => item.version));
    const joined = new Set();
    for (const batch of batches(versions, 50)) {
      const answer = await this.view(state, 'message_acts', { topic_id: state.topic, versions: batch });
      if (answer.topic_id !== state.topic || !Array.isArray(answer.items)) throw Error('The window’s message acts could not be confirmed.');
      for (const row of answer.items) {
        if (row.kind === 'join') joined.add(row.message_id);
        if (row.kind === 'join' || ['cover', 'name', 'trash'].includes(row.kind) && state.items.has(row.message_id)) ids.add(row.message_id);
      }
    }
    // An older joined message can change the root of cards we already hold.
    if (joined.size || events.some(item => item.resource_kind === 'dossier_move')) {
      for (const id of state.items.keys()) ids.add(id);
    }
    for (const batch of batches(ids, 24)) await this.exact(state, batch);
    for (const id of joined) {
      const item = state.items.get(id)?.item;
      const remote = item && state.windows.get(rootOf(item))?.remote;
      if (remote && id !== remote.rootId) await this.joinedBranch(state, remote, id);
    }
  }

  async joinedBranch(state, remote, branch) {
    const { rootId } = remote;
    let cursor = null;
    do {
      let page;
      try {
        page = await this.messages(state, { dossier_id: rootId, dossier_branch: branch, limit: 24, ...(cursor !== null && { cursor }) }, remote);
      } catch (error) {
        if (!remote.current() || dossierUnavailable(error)) return;
        throw error;
      }
      if (!remote.current()) return;
      if (page.items.some(item => rootOf(item) !== rootId) ||
          cursor !== null && page.next_cursor !== null && page.next_cursor >= cursor) {
        throw Error('The joined branch moved during its read.');
      }
      for (const item of page.items) remote.shown.add(item.id);
      this.admit(state, page);
      cursor = page.next_cursor;
    } while (cursor !== null);
  }

  drain(state) {
    if (!state.owner() || state.running || state.retry || state.failed || state.sequence === undefined ||
        state.requested <= state.handled && !state.events.length && !state.forwardPending) return;
    const commit = state.requested, events = state.events.slice();
    state.running = true;
    void this.refresh(state, commit, events).catch(error => {
      if (!state.owner()) return;
      if (unavailable(error)) this.drop(state);
      else if (['retry', 'defer', 'reconnect', 'superseded'].includes(readFailure(error).kind)) {
        state.retry = setTimeout(() => { state.retry = null; this.drain(state); }, 750);
      } else {
        state.failed = true;
        for (const index of state.windows.values()) index.remote.replies.notice.textContent = 'Live updates could not be read.';
      }
    }).finally(() => {
      state.running = false;
      this.drain(state);
    });
  }

  async refresh(state, commit, events) {
    if (commit > state.handled) {
      let cursor = state.cursor;
      for (;;) {
        const page = await this.changes(state, cursor);
        if (!page.has_more) {
          state.cursor = page.checkpoint;
          state.handled = commit;
          state.forwardPending ||= page.covered_versions.topic > state.version;
          break;
        }
        cursor = page.continuation;
      }
    }
    if (state.forwardPending || events.some(item => item.resource_kind === 'whisper')) {
      state.version = Math.max(state.version, await this.forward(state));
      state.forwardPending = false;
    }
    await this.applyEvents(state, events);
    if (!state.owner()) return;
    state.events.splice(0, events.length);
    this.paint(state);
    for (const index of state.windows.values()) {
      if (index.remote.loaded) index.remote.replies.notice.textContent = '';
    }
  }

  readShown() {
    if (!this.inside.canRead()) return;
    for (const state of this.scopes.values()) for (const index of state.windows.values()) {
      if (!index.folded && index.remote.current()) index.remote.replies.readShown();
    }
  }

  drop(state) {
    for (const index of state.windows.values()) this.close(index.key);
  }

  closed(index) {
    const { topicId, rootId, replies, abort } = index.remote;
    const state = this.scopes.get(topicId);
    if (!state) return;
    abort?.abort();
    replies?.dispose();
    state.windows.delete(rootId);
    for (const [id, { item }] of state.items) if (rootOf(item) === rootId) state.items.delete(id);
    if (state.windows.size) return;
    state.abort.abort();
    clearTimeout(state.retry);
    this.scopes.delete(topicId);
    if (!this.scopes.size) {
      this.stopLive?.();
      this.stopLive = null;
    }
  }
}
