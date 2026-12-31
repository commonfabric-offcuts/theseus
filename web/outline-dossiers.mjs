import { railLink } from './rail-links.mjs';
import { swipeLanding } from './after-paint.mjs';
// The reader's starred dossiers under loaded topic rows (715). Each topic is
// read in bounded star pages; the existing guard owns every navigation.
import { glyph } from './glyphs.mjs';
import { observePictureStar } from './image-stars.mjs';
import { attachmentTitle, dossierPreview } from './message-preview.mjs';
import { arrange, routeHref, paintUnread } from './topic-navigation.mjs';
import { bindingOf, checkedView, readFailure, supportsAdmission } from './freshness.mjs';
import { paintRemoval } from './message-removal.mjs';
import { answeredSince, attemptOf, heard, sessionRefused, unreached } from './api.mjs';

const PAGE = 50, TOPICS_PER_PAGE = 20;
const pictureKey = star => JSON.stringify([star.source_ref.id, star.attachment_id]);
function updatePicture(stars, update) {
  const key = pictureKey(update);
  const next = stars.filter(item => pictureKey(item) !== key);
  if (update.starred) next.unshift(update);
  return next;
}
export const dossierTitle = item => item.name || dossierPreview({ ...item, preview: true }) || 'Untitled dossier';
export function dossierRows(stars) {
  const seen = new Set();
  return stars.filter(star => {
    const id = star.dossier.id;
    if (seen.has(id)) return false;
    seen.add(id); return true;
  });
}

// paintUnread appends a visible count and its spoken sibling. Keep both in
// place on a refresh, even when the destination of the count has changed.
function dossierCount(link, item) {
  const previous = link.dossierCount;
  if (previous && previous.unread === item.unread && previous.addressed === item.addressed) return previous.badge;
  previous?.badge?.remove();
  previous?.spoken?.remove();
  const badge = paintUnread(link, item);
  link.dossierCount = badge && { unread: item.unread, addressed: item.addressed, badge, spoken: link.lastChild };
  // The removal label, when present, still belongs after the count.
  const removal = badge && link.querySelector('.message-retracted');
  if (removal) link.append(removal);
  return badge;
}

const plain = e => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
const option = e => !e.defaultPrevented && e.button === 0 && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
const starredRow = 'a.ol-dossier[data-dossier-id], a.ol-page[data-page-id], a.ol-image[data-image-key]';
const starTopicId = ({ dataset }) => dataset.topicId ?? dataset.starTopicId;
const containsPoint = ({ left, right, top, bottom }, { clientX, clientY }) =>
  left <= clientX && clientX < right && top <= clientY && clientY < bottom;

// The star projections of a newly visible topic share one request. Batch
// before reaching the document's foreground queue, and send one slice at a
// time even when a large group has just opened.
export class OutlineStarPages {
  constructor(outline) {
    this.outline = outline;
    this.waiting = new Map();
    this.running = null;
    this.timer = null;
  }
  first(handles, name, topic, current, { foreground = false } = {}) {
    return new Promise((resolve, reject) => {
      const batch = this.running;
      // The server sends all three projections per topic. A later reveal can
      // still join the dispatched jobs until a write or live change intervenes.
      if (!foreground && batch?.topics.has(topic) && batch.handles === handles &&
          batch.version === handles.api?.viewVersion && current() && batch.current()) {
        batch.jobs.push({ topic, handles, name, current, foreground, resolve, reject });
        return;
      }
      const row = this.waiting.get(topic) ?? [];
      row.push({ handles, name, current, foreground, resolve, reject });
      this.waiting.set(topic, row);
      this.schedule();
    });
  }
  schedule() {
    if (this.running || this.timer !== null || !this.waiting.size) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 0);
  }
  async flush() {
    const handles = this.outline.handles;
    const topics = new Set(), jobs = [];
    for (const [topic, pending] of this.waiting) {
      if (topics.size === TOPICS_PER_PAGE) break;
      this.waiting.delete(topic);
      for (const job of pending) {
        if (handles !== job.handles || !job.current()) job.resolve(null);
        else {
          topics.add(topic);
          jobs.push({ topic, ...job });
        }
      }
    }
    if (!jobs.length) { this.schedule(); return; }
    const current = () => handles === this.outline.handles && jobs.some(job => job.current());
    this.running = { handles, topics, jobs, current, version: handles.api?.viewVersion };
    try {
      const instance = handles.bootstrap.instance_id;
      const readClass = supportsAdmission(handles.bootstrap) && !jobs.some(job => job.foreground) ? 'background' : 'foreground';
      const answer = checkedView(await this.outline.read('outline_star_pages',
        { topic_ids: [...topics] }, readClass, current), instance);
      const ids = [...topics], rows = answer.items;
      if (!Array.isArray(rows) || !rows.length || rows.length > ids.length ||
          rows.some((row, index) => row?.topic_id !== ids[index]) ||
          answer.next_cursor !== (rows.length < ids.length ? rows.at(-1).topic_id : null))
        throw Error('The outline stars have a different set of topics.');
      const byTopic = new Map(rows.map(row => [row.topic_id, row]));
      for (const job of jobs) {
        const row = byTopic.get(job.topic);
        if (row) job.resolve(row.error ? { instance_id: instance, error: row.error } : row[job.name]);
        else {
          // A large preview used the remaining bytes of this page. Keep the
          // waiting jobs for the next page, still fenced to their own run.
          const pending = this.waiting.get(job.topic) ?? [];
          this.waiting.set(job.topic, [job, ...pending]);
        }
      }
    } catch (error) {
      const active = current();
      for (const job of jobs) {
        if (active) job.reject(error);
        else job.resolve(null);
      }
    } finally {
      this.running = null;
      this.schedule();
    }
  }
}

export class OutlineDossiers {
  constructor(outline, {pages = false, pictures = false} = {}) {
    this.pictureStars = pictures;
    this.pageStars = pages;
    this.outline = outline; this.states = new Map(); this.epoch = 0;
    this.observer = new outline.doc.defaultView.MutationObserver(records => {
      // Painting these children cannot change which topic parents are drawn.
      // Their own mutation echo used to synchronously read every parent again.
      if (records.some(record => !record.target.closest?.('.ol-dossiers'))) this.sync();
    });
    this.observer.observe(outline.list, {childList:true, subtree:true, attributes:true, attributeFilter:['hidden','inert','open','data-star-topic-id']});
    const Observer = outline.doc.defaultView.IntersectionObserver;
    this.viewport = Observer ? new Observer(entries => {
      for (const { target, isIntersecting } of entries) {
        const state = this.states.get(starTopicId(target) ?? target.dataset.parentTopicId);
        if (!state?.visible) continue;
        if (target === state.parent) state.parentVisible = isIntersecting;
        else if (target === state.box) state.boxVisible = isIntersecting;
        else continue;
        const visible = state.parentVisible || state.boxVisible;
        // Notebook changes are tracked only while this part of the rail is
        // shown. Catch up from Core when it enters the view again.
        if (this.pageStars && state.inViewport && !visible) state.stale = true;
        state.inViewport = visible;
        if (visible) this.reveal(state);
        else this.deferRecovery(state);
      }
    }) : null;
    const rail = outline.host.closest('.rail');
    if (rail) this.observer.observe(rail, {attributes:true, attributeFilter:['class']});
  }
  begin(retained = false) {
    // The next owner must never join a view the retired run already sent.
    this.outline.handles?.api?.invalidateViews?.();
    this.clearRecoveries();
    this.epoch++;
    // Retire reads, retaining drawn stars and their links through a move.
    // The next run refreshes them; a late old reply cannot publish or clear it.
    for (const state of this.states.values()) {
      // A retained change window covers settled rows. Interrupted reads
      // are still owed even if the next window contains no changes.
      if (!retained || state.busy || state.error) state.stale = true;
      if (state.previews?.size) { state.previews.clear(); this.paint(state); }
      state.pendingMore = null;
      state.busy = null; state.again = false; state.box.setAttribute('aria-busy','false');
    }
  }
  reset() {
    this.clearRecoveries();
    this.epoch++;
    this.viewport?.disconnect();
    for (const state of this.states.values()) state.box.remove();
    this.states.clear();
    this.saved = null;
  }
  snapshot(known) {
    return [...this.states.values()].filter(state => known.has(state.id) && state.loaded && !state.error).map(state => ({
      id: state.id, next: state.next,
      stars: state.stars.map(star => this.pageStars
        ? { topic_id: star.topic_id, star: star.star, item_id: star.item_id, title: star.title, owner_scope: star.owner_scope }
        : { topic_id: star.topic_id, star: star.star, dossier: {
          id: star.dossier.id, name: star.dossier.title_from ? star.dossier.name : dossierTitle(star.dossier),
          ...(star.dossier.title_from && { title_from: star.dossier.title_from }),
          unread: star.dossier.unread, addressed: star.dossier.addressed,
          oldest_unread: star.dossier.oldest_unread?.id ? { id: star.dossier.oldest_unread.id } : undefined,
          removal: star.dossier.removal?.kind === 'retracted' ? { kind: 'retracted' } : undefined,
        } }),
    }));
  }
  restore(snapshot, topics) {
    this.saved = new Map();
    if (!Array.isArray(snapshot)) return;
    for (const state of snapshot) {
      if (!topics.has(state?.id) || !Array.isArray(state.stars) ||
          !(state.next === null || Number.isSafeInteger(state.next)) ||
          state.stars.some(star => star?.topic_id !== state.id || !Number.isSafeInteger(star.star) ||
            (this.pageStars ? typeof star.item_id !== 'string' || !star.item_id || (star.title != null && typeof star.title !== 'string') ||
              (star.owner_scope != null && (!['topic', 'workspace'].includes(star.owner_scope.kind) || typeof star.owner_scope.id !== 'string' || !star.owner_scope.id))
              : typeof star.dossier?.id !== 'string' || !star.dossier.id || typeof star.dossier.name !== 'string'))) continue;
      this.saved.set(state.id, state);
    }
  }
  clearNotice(state) {
    state.notices?.clear(state);
    state.notices = null;
  }
  clearRecoveries() {
    for (const state of this.states.values()) this.clearNotice(state);
    if (this.recoveries?.size) this.outline.scheduleStarRecovery?.();
    this.recoveries?.clear(); this.unhear?.(); this.unhear = null;
  }
  cancelRecovery(state) {
    if (this.recoveries?.get(state)?.attempt !== undefined) this.outline.scheduleStarRecovery?.();
    this.recoveries?.delete(state);
    if (!this.recoveries?.size) { this.unhear?.(); this.unhear = null; }
  }
  deferRecovery(state) {
    if (this.recoveries?.get(state)?.attempt === undefined) return;
    state.stale = true;
    this.cancelRecovery(state);
  }
  waitForContact(state, error, more, current, token, cursor) {
    if (!unreached(error) || !['retry', 'reconnect'].includes(readFailure(error).kind)) return;
    this.recoveries ??= new Map();
    this.recoveries.set(state, { error, more, current, token, cursor });
    this.unhear ??= heard(() => this.recoverAfterContact());
    this.recoverAfterContact();
  }
  recoverAfterContact() {
    if (this.recoveryScheduled) return;
    this.recoveryScheduled = true;
    // Coalesce contact bursts and let a read's finally release its busy owner.
    Promise.resolve().then(() => {
      this.recoveryScheduled = false;
      for (const [state, pending] of this.recoveries ?? []) {
        if (pending.attempt !== undefined) continue;
        if (!pending.current() || pending.more && state.next !== pending.cursor) {
          this.cancelRecovery(state);
          continue;
        }
        if (!answeredSince(pending.error)) continue;
        // Renewal validates the instance/person before replacing the active
        // token. An answer elsewhere cannot validate a refused old session.
        if (sessionRefused(attemptOf(pending.error)) && this.outline.handles.api?.token === pending.token) continue;
        this.cancelRecovery(state);
        this.load(state, pending.more, pending.current);
      }
    });
  }
  parents() {
    const parents = [...this.outline.list.querySelectorAll('a[data-topic-id], [data-star-topic-id]')].filter(el =>
      (el.getClientRects().length && !el.closest('[inert]')) ||
      (this.saved?.has(starTopicId(el)) && !el.closest('[hidden], details:not([open])')));
    return [...new Map(parents.map(parent => [starTopicId(parent), parent])).values()];
  }
  // A phone can start a write with the drawer closed, before its topic
  // has ever been drawn. Use the same detached box when the row returns.
  stateFor(id) {
    let state = this.states.get(id);
    const saved = this.saved?.get(id);
    if (!state) {
      const box = this.outline.doc.createElement('div');
      box.className = 'ol-dossiers' + (this.pictureStars ? ' ol-pictures' : this.pageStars ? ' ol-pages' : ''); box.dataset.parentTopicId = id;
      state = {id, box, stars:[], next:null, extent:null, links:new Map(), loaded:false, busy:null, error:null};
      this.states.set(id, state);
      if (saved) {
        this.saved.delete(id);
        Object.assign(state, { stars: saved.stars, next: saved.next, extent: saved.stars.at(-1)?.star ?? null,
          loaded: true, stale: true });
        this.paint(state);
      }
    }
    return state;
  }
  sync() {
    if (!this.outline.handles || this.outline.starsPaused && !this.saved?.size) return;
    if (this.pictureStars && !this.outline.handles.bootstrap.read_formats?.image_stars?.includes('image-stars-v1')) return;
    const landing = swipeLanding(this.outline.doc?.defaultView);
    if (landing) {
      // Several mutations can request the same layout read.
      this.pendingSync ??= landing.then(() => { this.pendingSync = null; this.sync(); });
      return;
    }
    const parents = this.parents(), ids = new Set(parents.map(starTopicId));
    for (const [id, state] of this.states) {
      if (!ids.has(id) && state.visible) {
        this.viewport?.unobserve(state.parent);
        this.viewport?.unobserve(state.box);
        state.pendingMore = null;
        this.clearNotice(state);
        state.box.remove(); state.visible = false;
        this.deferRecovery(state);
      }
    }
    for (const parent of parents) {
      const id = starTopicId(parent);
      const state = this.stateFor(id);
      if (!state.visible || state.parent !== parent) {
        const returned = state.visible === false;
        if (state.visible) this.viewport?.unobserve(state.parent);
        state.visible = true; state.parent = parent;
        state.stale ||= returned;
        if (state.previews?.size || returned && state.error?.lostContact) this.paint(state);
        state.parentVisible = state.boxVisible = false;
        state.inViewport = !this.viewport;
        this.viewport?.observe(parent);
      }
      if (state.inViewport || state.pendingMore) this.reveal(state);
      else if (state.loaded || state.error || state.previews?.size) this.place(state);
      if (state.loaded && this.outline.starsPaused) this.place(state);
    }
    return parents;
  }
  place({ parent, box }) {
    // TopicRail can redraw the rows. Keep each known child immediately after
    // its parent, with Notebook pages after the dossier rows.
    let after = parent;
    if ((this.pageStars || this.pictureStars) && after.nextElementSibling?.matches('.ol-dossiers:not(.ol-pages):not(.ol-pictures)'))
      after = after.nextElementSibling;
    if (this.pictureStars && after.nextElementSibling?.matches('.ol-pages')) after = after.nextElementSibling;
    if (after.nextElementSibling !== box) {
      after.after(box);
      this.viewport?.observe(box);
    }
  }
  reveal(state) {
    if (!this.outline.handles || this.outline.starsPaused) return;
    this.place(state);
    const recovery = this.recoveries?.get(state);
    if (state.busy || recovery?.more || recovery?.attempt !== undefined) return;
    if (state.error?.kind === 'retry' && (this.outline.doc?.visibilityState === 'hidden' ||
        this.outline.handles.topicReadAllowed?.() === false)) return;
    const pending = state.pendingMore;
    state.pendingMore = null;
    if (pending && state.next === pending.cursor && pending.current()) {
      const refresh = state.stale;
      this.load(state, true, pending.current);
      // Refresh the newly extended extent if the run also owes a fresh read.
      if (refresh) this.load(state);
      return;
    }
    if (state.inViewport !== false && (state.stale || !state.loaded && !state.error)) this.load(state);
  }
  queueMore(state, handles) {
    // A retained More can be pressed before the new run has installed its
    // readers. Bind it to this run and the identity of the rendered rail.
    const bootstrap = handles?.bootstrap ?? this.outline.sender?.bootstrap;
    if (!bootstrap || state.pendingMore || !Number.isSafeInteger(state.next)) return;
    const { id, next: cursor } = state, epoch = this.epoch;
    const binding = JSON.stringify(bindingOf(bootstrap)), move = this.outline.starMove;
    const current = () => {
      const active = this.outline.handles;
      return active && this.epoch === epoch && move === this.outline.starMove && (!handles || active === handles) &&
        binding === JSON.stringify(bindingOf(active.bootstrap)) && this.states.get(id) === state &&
        state.visible !== false && state.box.isConnected !== false && state.parent?.isConnected !== false &&
        state.parent && starTopicId(state.parent) === id && state.parent.getClientRects?.().length !== 0 &&
        !state.parent?.closest?.('[inert]') && this.outline.doc?.visibilityState !== 'hidden' &&
        active.topicReadAllowed?.() !== false && active.starContinuationCurrent?.() !== false;
    };
    if (!handles || current()) state.pendingMore = { cursor, current };
  }
  refresh(alreadyReading = null, topicIds = null) {
    // Changes can be accepted while the new topic waits for writing recovery.
    if (this.outline.starsPaused) {
      for (const state of this.states.values()) if (!topicIds || topicIds.has(state.id)) state.stale = true;
    }
    const parents = this.sync() ?? [];
    return Promise.all(parents.filter(parent => !topicIds || topicIds.has(starTopicId(parent))).map(parent => {
      const state = this.states.get(starTopicId(parent));
      if (state?.inViewport === false) { state.stale = true; return true; }
      // A failed change window must keep its checkpoint. Its next refresh
      // cannot bypass the rail's backoff with another scoped request.
      if (this.recoveries?.get(state)?.attempt !== undefined && !state.busy) return false;
      if (this.recoveries?.get(state)?.more) {
        // Keep this change window pending while the exact continuation waits
        // for contact. Refresh its extent after that continuation settles.
        state.again = topicIds || state.again === 'scoped' ? 'scoped' : 'page';
        return false;
      }
      // A viewport read may already have finished by the time the initial
      // projection gets to this list. Only that pass can use the result.
      const opening = alreadyReading && !topicIds && this.outline.openingStarReads?.get(state);
      if (opening && !state.stale && !state.error && opening.current() &&
          opening.version === this.outline.handles.api?.viewVersion &&
          (state.busy === opening.reading || !state.busy && state.loaded)) return opening.reading;
      // A sync read begun during this refresh window is already fresh enough.
      // One that predates the window may have missed its change and must queue.
      return state?.busy && !opening && alreadyReading && !alreadyReading.has(state.busy)
        ? state.busy : this.load(state, false, null, { scoped: Boolean(topicIds) });
    }));
  }
  clearPreviews() {
    for (const state of this.states.values()) if (state.previews?.size) {
      state.previews.clear();
      this.paint(state);
    }
  }
  // Never add an unconfirmed row to stars, the snapshot, or the link map.
  // Several replies can refer to one root while their writes are serialized.
  previewStar(topic, root, title) {
    const { outline, epoch } = this, handles = outline.handles;
    if (!handles || handles.topic?.id !== topic) return;
    const state = this.stateFor(topic);
    const binding = JSON.stringify(bindingOf(handles?.bootstrap)), token = handles?.api?.token;
    const current = () => handles?.topic?.id === topic && handles === outline.handles &&
      epoch === this.epoch && this.states.get(topic) === state &&
      binding === JSON.stringify(bindingOf(handles.bootstrap)) && token === handles.api?.token &&
      handles.current?.() !== false && handles.readable?.() !== false && handles.topicReadAllowed?.() !== false;
    if (!current()) return;
    const preview = { root, title, current };
    if (outline.starFailure) {
      outline.starFailure = null;
      if (!outline.failed) outline.message.hidden = true;
    }
    if (title) {
      (state.previews ??= new Set()).add(preview);
      if (state.visible) this.place(state);
      this.paint(state);
    }
    return reason => {
      if (!current()) {
        if (state.previews?.delete(preview)) this.paint(state);
        return;
      }
      if (reason === undefined) {
        preview.saved = true;
        this.refreshCurrent(topic);
        return;
      }
      if (state.previews?.delete(preview)) this.paint(state);
      if (reason && !outline.failed && !outline.host?.closest?.('[inert]')) {
        outline.message.textContent = outline.starFailure = reason;
        outline.message.hidden = false;
        // A closed drawer cannot report a refusal. Leave it to the page.
        if (outline.message.getClientRects?.().length !== 0) return true;
        outline.starFailure = null;
        outline.message.hidden = true;
      }
    };
  }
  refreshCurrent(id) {
    const state = this.states.get(id), handles = this.outline.handles;
    if (handles?.topic?.id !== id || !state || handles.current?.() === false ||
        handles.readable?.() === false || handles.topicReadAllowed?.() === false) return;
    // A batch, continuation or older commit can still be in flight. Its
    // finally block must only release its own read and cannot publish here.
    state.changeVersion = (state.changeVersion ?? 0) + 1;
    state.busy = null;
    state.again = false;
    state.stale = true;
    return this.load(state, false, null, { scoped: true, foreground: true });
  }
  async load(state, more = false, recovering = null, { scoped = false, foreground = false, retry = null } = {}) {
    const handles = this.outline.handles;
    if (!state) return true;
    if (!handles || this.outline.starsPaused) {
      if (more && !recovering) this.queueMore(state, handles);
      return true;
    }
    if (state.busy) {
      if (!more) state.again = scoped || state.again === 'scoped' ? 'scoped' : 'page';
      return state.busy;
    }
    if (more && state.next === null) return true;
    // A retry, continuation or scoped refresh supersedes any earlier result.
    this.outline.openingStarReads?.delete(state);
    if (!retry) this.cancelRecovery(state);
    state.stale = false;
    const epoch = this.epoch, firstCursor = more ? state.next : null;
    const binding = JSON.stringify(bindingOf(handles.bootstrap)), token = handles.api?.token;
    const version = state.changeVersion;
    const owned = () => epoch === this.epoch && handles === this.outline.handles &&
      version === state.changeVersion &&
      binding === JSON.stringify(bindingOf(handles.bootstrap));
    const mine = () => owned() && (!recovering || recovering()) &&
      (!(foreground && scoped) || handles.topicReadAllowed?.() !== false &&
        handles.readable?.() !== false && handles.current?.() !== false);
    const renewed = () => mine() && token !== handles.api?.token;
    const current = () => mine() && token === handles.api?.token && (!more || state.next === firstCursor) &&
      (!retry || this.recoveries.get(state) === retry && retry.current());
    const recoveryCurrent = () => mine() && this.states?.get(state.id) === state && state.visible !== false &&
      state.box.isConnected !== false && state.parent?.isConnected !== false &&
      state.parent?.getClientRects?.().length !== 0 &&
      this.outline.doc?.visibilityState !== 'hidden' && handles.topicReadAllowed?.() !== false;
    state.box.setAttribute('aria-busy','true');
    // Defer the read to a microtask so busy is set before sync can run again.
    const reading = state.busy = Promise.resolve().then(async () => {
      // Discarding a retired answer must still settle any refresh queued
      // for the same reader. Only a current answer can publish or fail.
      let accepted = null;
      read: try {
        const name = this.pictureStars ? 'image_stars' : this.pageStars ? 'memory_stars' : 'stars';
        const readPage = async cursor => {
          if (!current()) return null;
          const batch = !more && cursor === null && !scoped &&
            handles.bootstrap.read_formats?.outline_star_pages?.includes('outline-star-pages-v1');
          if (batch && !retry && !recovering) this.outline.openingStarReads?.set(state,
            { reading, current, version: handles.api?.viewVersion });
          const raw = batch
            ? await this.outline.starPages.first(handles, name, state.id, () => current() && state.visible && state.inViewport, { foreground })
            : await this.outline.read(name, {topic_id:state.id, limit:PAGE, ...(cursor === null ? {} : {cursor})}, 'foreground', current);
          if (!current()) return null;
          if (batch && raw === null) {
            state.stale = true;
            state.again = false;
            return null;
          }
          const answer = checkedView(raw, handles.bootstrap.instance_id);
          if (!Array.isArray(answer.items) || answer.items.some(s => s.topic_id !== state.id || !Number.isSafeInteger(s.star) ||
              (this.pictureStars ? !s.attachment_id || s.source_ref?.kind !== 'message' || !s.source_ref.id ||
                (!s.removal && s.attachment?.id !== s.attachment_id) : this.pageStars ? !s.item_id : !s.dossier?.id)) ||
              !(answer.next_cursor === null || Number.isSafeInteger(answer.next_cursor) && (cursor === null || answer.next_cursor < cursor)))
            throw Error('The outline stars could not be confirmed.');
          return answer;
        };
        const restorePrefix = more && state.prefixCleared;
        let stars = more && !restorePrefix ? [...state.stars] : [];
        if (restorePrefix) {
          // A refused session cleared the earlier rows. Reread through the
          // saved boundary under current access and keep the result private
          // until the exact continuation also succeeds.
          let before = null;
          do {
            const prefix = await readPage(before);
            if (!prefix) break read;
            stars.push(...prefix.items.filter(item => item.star >= firstCursor));
            before = prefix.next_cursor;
          } while (before !== null && before > firstCursor);
        }
        let cursor = firstCursor;
        do {
          const answer = await readPage(cursor);
          if (!answer) break read;
          if (restorePrefix && this.pageStars) {
            // A Conversation can stay readable after its outcome Notebook
            // loses access. Confirm that scope against this later snapshot.
            stars = stars.filter(({ owner_scope }) => owner_scope?.kind !== 'workspace' ||
              owner_scope.id === answer.outcome_notebook_id);
          }
          stars.push(...answer.items);
          cursor = answer.next_cursor;
        } while (!more && cursor !== null && state.extent !== null && cursor > state.extent);
        if (!current()) break read;
        if (retry) this.cancelRecovery(state);
        if (!more) for (const preview of state.previews ?? []) if (preview.saved) state.previews.delete(preview);
        state.stars = stars; state.next = cursor;
        state.prefixCleared = false;
        state.extent = stars.at(-1)?.star ?? null;
        state.loaded = true; state.error = null;
        this.paint(state); accepted = true;
        if (this.pageStars) this.outline.warmOutlineScopes?.();
      } catch(error) {
        if (!current()) break read;
        if (retry) this.cancelRecovery(state);
        accepted = false;
        state.error = readFailure(error);
        state.error.more = more;
        // An answered failure belongs to the shared starred-list clock.
        // Only a first page waiting for contact goes into Connection.
        state.error.lostContact = !more && state.error.kind === 'retry' && unreached(error);
        const previousStars = state.stars;
        if (state.error.kind === 'forbidden' || state.error.kind === 'reconnect') state.stars = [];
        if (state.error.kind === 'authority') state.stars = [];
        if (state.stars !== previousStars) {
          state.prefixCleared = true;
          state.previews?.clear();
          this.outline.handles.invalidatePreview?.();
        }
        this.paint(state);
        if (!more && state.error.kind === 'retry' && !unreached(error)) {
          // An error response is itself contact. Only the shared clock can
          // retry it, and only while this same row is still in view.
          const visible = () => state.inViewport !== false && !this.outline.starsPaused &&
            !state.parent?.closest?.('[inert]') && recoveryCurrent();
          this.recoveries ??= new Map();
          // Only a background miss owes a press. A failed foreground
          // request has already served it and resumes normal backoff.
          const requested = !foreground && retry?.requested;
          this.recoveries.set(state, { attempt: retry ? retry.attempt + 1 : 0, current: visible, requested });
          this.outline.scheduleStarRecovery?.();
        } else this.waitForContact(state, error, more, recoveryCurrent, token, firstCursor);
      } finally {
        // Publication can become ineligible while this request is out (for
        // example, its group is folded). Settlement still releases its own
        // slot; an old request must never release a newer run's read.
        if (state.busy === reading) {
          if (!accepted) this.outline.openingStarReads?.delete(state);
          state.busy = null; state.box.setAttribute('aria-busy','false');
          if (retry && this.recoveries.get(state) === retry) this.deferRecovery(state);
          if (more && !accepted && !current() && owned() && !(state.again && renewed())) {
            state.stale = true;
            state.again = false;
          }
          if (mine() && state.stale && state.visible && state.inViewport && (!retry || recoveryCurrent()))
            queueMicrotask(() => this.reveal(state));
        }
      }
      // A shared opening read may have no queued successor. After renewal,
      // keep its checkpoint unless a fresh read below confirms the change.
      if (accepted === null && !renewed()) return true;
      // The waiting refresh must include this newer read's result. Otherwise
      // its change cursor could advance while a stale answer is still shown.
      if (mine() && state.again && !this.recoveries?.get(state)?.more) {
        const scoped = state.again === 'scoped';
        state.again = false;
        if (this.recoveries?.get(state)?.attempt !== undefined) return false;
        if (state.visible !== false && state.inViewport !== false && !this.outline.starsPaused)
          return this.load(state, false, null, { scoped });
        state.stale = true;
      }
      return accepted === true;
    });
    // A load can wait in the batcher or rail queue before Api sees it.
    handles.api?.openingTiming?.trackStarWork(reading);
    return state.busy;
  }
  openWindow(link) {
    link.focus({ preventScroll: true });
    // The composer forwards the pressed rail link, regardless of which star list owns it.
    const { handles, menus } = this.outline;
    if (link.starredPicture) {
      if (!link.starredPicture.removal) handles?.floatStarredImage?.(link.starredPicture, link);
      return;
    }
    const { page } = link.pageTarget;
    if (page) {
      if (!handles?.floatStarredPage?.(page, link)) menus?.notice('The note window could not be opened here.', link);
    } else if (!handles?.floatStarredDossier?.(link.pageTarget, link)) {
      menus?.notice('The dossier window could not be opened here.', link);
    }
  }

  starBehindBackdrop(event) {
    if (!option(event)) return null;
    const { doc, host } = this.outline;
    const rail = doc.getElementById('rail');
    if (!rail || !containsPoint(rail.getBoundingClientRect(), event)) return null;
    // The modal makes the rail inert. Remember the drawn row before a
    // scroll or refresh can move a different star under this press.
    return [...host.querySelectorAll(starredRow)].find(link => containsPoint(link.getBoundingClientRect(), event)) ?? null;
  }

  openWindowFromBackdrop(event, pressed) {
    if (!option(event) || !pressed) return false;
    const link = this.outline.doc.elementFromPoint(event.clientX, event.clientY)?.closest(starredRow);
    if (link !== pressed) return false;
    this.openWindow(link);
    return true;
  }

  captureChange(topicId) {
    const state = this.states.get(topicId), epoch = this.epoch, before = state?.stars;
    if (!state?.visible || !state.loaded || state.error) return;
    return star => {
      if (epoch !== this.epoch || state !== this.states.get(topicId) || !state.visible || state.error) return;
      // A concurrent read may have learned of a removal, lost access or
      // another tab's later choice. Never overlay its result with old media.
      if (state.busy || state.stars !== before) {
        void this.load(state, false, null, { scoped: true });
        return;
      }
      state.stars = updatePicture(state.stars, star);
      this.paint(state);
    };
  }

  pictureRow(state, star) {
    observePictureStar(this.outline.handles?.bootstrap, star);
    const doc = this.outline.doc, id = pictureKey(star);
    let link = state.links.get(id);
    if (!link) {
      link = doc.createElement('a');
      link.className = 'ol-dossier ol-image';
      link.dataset.imageKey = id;
      link.tabIndex = -1;
      link.onclick = event => {
        if (option(event)) {
          event.preventDefault();
          event.stopPropagation?.(); // Keep the drawer open for a narrow-screen notice.
          this.openWindow(link);
        } else if (plain(event)) {
          event.preventDefault();
          if (!link.starredPicture.removal) this.outline.open(link.pageTarget, link.starTitle);
        }
      };
      state.links.set(id, link);
    }
    link.starredPicture = star;
    const target = { kind: 'image', id: star.attachment_id, message: star.source_ref.id };
    if (!link.pageTarget || link.starRevision !== star.star_revision || link.removalKind !== star.removal?.kind) {
      link.pageTarget = target;
      link.starRevision = star.star_revision;
      link.removalKind = star.removal?.kind;
    }
    const title = star.removal ? star.removal.kind === 'unsent' ? 'Unsent message' : 'Retracted message'
      : attachmentTitle(star) || star.attachment.name || 'Picture';
    link.starTitle = title;
    link.title = 'Starred picture: ' + title;
    link.setAttribute('aria-label', link.title);
    const words = doc.createElement('span');
    words.className = 'ol-dossier-words';
    words.textContent = title;
    words.classList.toggle('retracted-words', Boolean(star.removal));
    link.replaceChildren('★ ', glyph('image', doc, '0.9em'), ' ', words);
    paintRemoval(link, star, doc);
    if (star.removal) delete link.dataset.href;
    else railLink(link, routeHref(target), true);
    return link;
  }

  paint(state) {
    const doc = this.outline.doc, nodes = [], alive = new Set();
    const focusedRetry = state.box.querySelector?.('[data-retry]') === doc.activeElement;
    if (this.pictureStars) {
      for (const star of state.stars) {
        alive.add(pictureKey(star));
        nodes.push(this.pictureRow(state, star));
      }
    } else for (const star of this.pageStars?state.stars:dossierRows(state.stars)) {
      const item = star.dossier, id = this.pageStars?star.item_id:item.id, title = this.pageStars?(star.title||'Notebook page'):dossierTitle(item);
      const target=this.pageStars?{kind:star.owner_scope?.kind??'topic',id:star.owner_scope?.id??state.id,page:id}:{kind:'topic',id:state.id,message:id,land:'dossier'};
      let link = state.links.get(id);
      if (!link) {
        link = doc.createElement('a'); link.className = 'ol-dossier'; if(this.pageStars){link.classList.add('ol-page');link.dataset.pageId=id;}else link.dataset.dossierId = id; link.tabIndex = -1;
        link.onclick = event => {
          if (option(event)) {
            event.preventDefault();
            return this.openWindow(link);
          } else if (!plain(event)) return;
          event.preventDefault();
          if (this.pageStars) return this.outline.open(link.pageTarget, link.starTitle);
          const target = link.unreadTarget ?? link.pageTarget;
          const parent = this.outline.loadedTopic?.(state.parent);
          const checkWait = parent?.wait_counts?.questions !== 0;
          const stale = Boolean(state.stale || state.busy || state.error ||
            this.outline.retainedSidebar || this.outline.sidebarChanges?.pendingChange);
          const handles = this.outline.handles, epoch = this.epoch;
          // The shell may hold a navigation while it changes runs. Only
          // this run’s still-current outline row can authorize a local landing.
          const useDrawn = () => handles === this.outline.handles && epoch === this.epoch &&
            link.isConnected && target === link.pageTarget && !state.stale && !state.busy && !state.error;
          // Resolve only a plain press. The local lookup and reuse guard
          // stay out of history, copied links and the cloned cross-topic route.
          const current = () => epoch === this.epoch && state.links.get(id) === link &&
            link.unreadTarget?.message === (target.land === true ? target.message : undefined);
          const landing = Object.defineProperty({ ...target }, 'starredDossier', { value: { root: id, checkWait, stale, current } });
          if (useDrawn()) Object.defineProperty(landing, 'drawnStarredDossier', { value: useDrawn });
          return this.outline.open(landing, link.starTitle);
        };
        state.links.set(id, link);
      }
      link.pageTarget=target;
      link.starTitle = title;
      if(this.pageStars)link.notebookScope=star.owner_scope??{kind:'topic',id:state.id};
      const prior = link.querySelector('.ol-dossier-words');
      const words = prior ?? doc.createElement('span');
      if (!prior) words.className = 'ol-dossier-words';
      if (words.textContent !== title) words.replaceChildren(title);
      // Detaching a pressed title can cancel the browser's click.
      if (!prior) link.replaceChildren('★ ', words);
      link.unreadTarget = null;
      let counted = '';
      if (!this.pageStars) {
        const badge = dossierCount(link, item);
        if (badge) {
          counted = `, ${item.unread} unread`;
          if (item.oldest_unread?.id) {
            badge.dataset.lands = 'unread';
            link.unreadTarget = {...target, message:item.oldest_unread.id, land:true, starRoot:id};
            counted += '. Return shows the waiting Ask or oldest unread message';
          } else delete badge.dataset.lands;
        }
      }
      words.classList.toggle('retracted-words', item?.removal?.kind === 'retracted');
      paintRemoval(link, item, doc);
      link.setAttribute('aria-label', (this.pageStars?'Starred page: ':'Starred dossier: ') + title + counted);
      railLink(link, routeHref(target), true);
      alive.add(id); nodes.push(link);
    }
    const shown = new Set(alive);
    for (const { root, title, current } of state.previews ?? []) {
      if (!current() || shown.has(root)) continue;
      shown.add(root);
      const pending = doc.createElement('span');
      pending.className = 'ol-dossier muted';
      pending.dataset.starPending = root;
      pending.setAttribute('role', 'status');
      pending.textContent = '★ ' + title;
      nodes.unshift(pending);
    }
    for (const [id, link] of state.links) if (!alive.has(id)) {
      if (link === doc.activeElement) state.parent.focus();
      state.links.delete(id);
    }
    const noun = this.pictureStars ? 'pictures' : this.pageStars ? 'pages' : 'dossiers';
    const notices = state.error?.lostContact && this.outline.handles?.api?.readNotices;
    if (state.notices && (state.notices !== notices || !state.visible)) this.clearNotice(state);
    if (notices && state.visible && !state.notices) {
      state.notices = notices;
      notices.offer(state, 'starred ' + noun, () => this.load(state, false, null, { foreground: true }),
        () => { state.notices = null; },
        { message: 'Starred ' + noun + ' could not be read.', label: 'Retry starred ' + noun, immediate: true, quiet: true });
    }
    if (state.error?.kind === 'retry' && state.error.more) {
      const line = state.box.querySelector('.ol-star-retry') ?? doc.createElement('span');
      if (!line.childElementCount) {
        line.className = 'ol-star-retry muted';
        line.setAttribute('role', 'status');
        const retry = doc.createElement('button');
        retry.type = 'button'; retry.textContent = 'Retry'; retry.tabIndex = -1; retry.dataset.retry = '';
        line.append("Couldn't load more · ", retry);
      }
      const cursor = state.next;
      line.querySelector('button').onclick = () => {
        const pending = this.recoveries?.get(state);
        if (state.next === cursor && (!pending || pending.more && pending.current()))
          return this.load(state, true, pending?.current);
      };
      nodes.push(line);
    } else if (state.error && state.error.kind !== 'retry') {
      const notice = doc.createElement('span'); notice.className='muted'; notice.setAttribute('role','status');
      notice.textContent = state.error.kind === 'forbidden' ? `Starred ${noun} are unavailable.` : `Starred ${noun} could not be read.`;
      const retry = state.box.querySelector?.('[data-retry]') ?? doc.createElement('button'); retry.type='button'; retry.textContent='Retry starred '+noun; retry.dataset.retry=''; retry.tabIndex=-1;
      retry.onclick = () => {
        const pending = this.recoveries?.get(state);
        if (pending?.more && state.next === pending.cursor && pending.current())
          return this.load(state, true, pending.current);
        return this.load(state, false, null, { foreground: true });
      };
      nodes.push(notice,retry);
    } else if (!state.error && state.next !== null) {
      const more = doc.createElement('button'); more.type='button'; more.textContent='More starred '+noun; more.tabIndex=-1;
      more.onclick=()=>this.load(state,true); nodes.push(more);
    }
    // Moving the focused row to replace a pending star would blur it.
    const active = doc.activeElement;
    const focusedRow = nodes.find(node => node.contains(active));
    if (focusedRetry && !focusedRow) state.parent?.focus();
    arrange(state.box, nodes, focusedRow);
    state.box.dataset.loaded = String(state.loaded);
    this.outline.scheduleSnapshot?.();
  }

  repaintPictureTitles() {
    for (const state of this.states.values()) {
      if (state.stars.some(star => star.dossier?.title_from)) this.paint(state);
    }
  }
}
