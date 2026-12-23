import { afterPaint } from './after-paint.mjs';

const hasQuestion = row => row.waits !== false && (row.wait_counts?.questions ?? 0) > 0;
const pageQueues = new WeakMap();

export function oneDossierQueueFor(page, bootstrap) {
  const identity = JSON.stringify([bootstrap.instance_id, bootstrap.actor, bootstrap.authority.authority_epoch]);
  let state = pageQueues.get(page);
  if (state?.identity !== identity) {
    state = { identity, queue: new OneDossierQueue() };
    pageQueues.set(page, state);
  }
  return state.queue;
}

// The workflow lives for the current page session. Returning to a topic
// retains its passed-over questions. A full reload starts a fresh workflow.
export class OneDossierQueue {
  constructor() {
    this.putAwayByTopic = new Map();
  }

  putAway(topic, root, through) {
    let saved = this.putAwayByTopic.get(topic);
    if (!saved) {
      saved = new Map();
      this.putAwayByTopic.set(topic, saved);
    }
    const previous = saved.get(root);
    saved.set(root, through);
    return () => {
      if (previous === undefined) saved.delete(root);
      else saved.set(root, previous);
      if (!saved.size) this.putAwayByTopic.delete(topic);
    };
  }

  choose(topic, rows, current = null, departing = null) {
    const saved = this.putAwayByTopic.get(topic);
    let question = null, unread = null;
    const passed = [];
    // The rows are in Dock order, including when choosing from a prefix.
    // A starred archived row can remain here without reopening.
    for (const row of rows) {
      if (row.kept || row.root_id === current || row.root_id === departing) continue;
      const through = saved?.get(row.root_id);
      if (hasQuestion(row)) {
        if (through === undefined) question ??= row;
        else passed.push(row);
      }
      if (row.unread > 0 && (through === undefined || row.unread_through > through))
        unread ??= row;
    }
    return { next: question ?? unread, passed };
  }
}

export class OneDossierWorkflow {
  constructor({ view, topic, queue, clearNew, archive, prepareArchive, undo, leaving, trashedRoots, resumeSelection, arrived = () => {},
    preloaded = () => false, prepareLayout = () => {}, sameInteraction = () => () => true,
    sameSelection = () => () => true, cancelLanding = () => {}, cancelled = () => {}, onChange, failed }) {
    this.view = view;
    this.topic = topic;
    this.queue = queue;
    this.clearNew = clearNew;
    this.archive = archive;
    this.prepareArchive = prepareArchive;
    this.trashedRoots = trashedRoots;
    this.resumeSelection = resumeSelection;
    this.undo = undo;
    this.leaving = leaving;
    this.arrived = arrived;
    this.preloaded = preloaded;
    this.prepareLayout = prepareLayout;
    this.sameInteraction = sameInteraction;
    this.sameSelection = sameSelection;
    this.cancelLanding = cancelLanding;
    this.cancelled = cancelled;
    this.dismissed = new Map();
    this.onChange = onChange;
    this.failed = failed;
  }

  start() {
    this.view.registerWorkflow({
      changed: () => this.changed(),
      next: rows => this.queue.choose(this.topic, this.rows(rows)).next?.root_id ?? null,
    });
  }

  // A receipt can precede the next Dock read. Exclude stale rows from both
  // the queue and the Caught up count, but let a newer reply reopen an archive.
  rows(rows = this.view.rows()) {
    const trashed = this.trashedRoots?.();
    if (trashed?.size) rows = rows.filter(row => !trashed.has(row.root_id));
    if (!this.dismissed.size) return rows;
    // A prefix can contain a stale row. Absence from it cannot confirm
    // a dismissal, so keep the receipts until the full list arrives.
    const stale = new Map();
    const visible = rows.filter(({ root_id, placement, kept }) => {
      const result = this.dismissed.get(root_id);
      if (!result) return true;
      if (!result.pending && (result.trashed ? placement?.trash_revision > result.trash_revision :
        kept || placement?.aside_revision >= result.aside_revision ||
        placement?.observed_through > result.through)) return true;
      stale.set(root_id, result);
      return false;
    });
    if (this.view.dock?.hasFullRows !== false) this.dismissed = stale;
    return visible;
  }

  choices(departing = this.swipes ? this.pendingRoot : null) {
    return this.queue.choose(this.topic, this.rows(), this.view.root, departing);
  }

  // Scroll, intersection observers and live reads can all request the
  // same work. Keep the last request per kind, scoped to this page.
  holdFlight(landing) {
    if (!landing) return;
    if (this.flight) landing = Promise.all([this.flight, landing]);
    this.flight = landing;
    landing.then(() => {
      if (this.flight !== landing) return;
      this.flight = null;
      const jobs = this.deferred;
      this.deferred = null;
      if (jobs) for (const job of jobs.values()) if (!this.disposed) job();
    });
  }

  defer(key, work) {
    if (!this.flight) return false;
    this.deferred ??= new Map();
    this.deferred.set(key, work);
    return true;
  }

  restoreSource() {
    if (!this.hiddenSource) return;
    this.hiddenSource.style.visibility = this.previousVisibility;
    this.hiddenSource = null;
  }

  changed() {
    if (this.hiddenSource && !this.centered(this.pendingRoot)) this.restoreSource();
    if (this.disposed || !this.promotingArchive && this.defer('changed', () => this.changed())) return;
    const { view } = this;
    if (view.enabled && view.root && (view.root === this.pendingPreview || this.promotingArchive)) {
      this.preloading = null;
      // Retarget Reply now. Rebuilding the full choice list can follow the
      // first frame and the clear receipt.
      this.onChange(null);
      return;
    }
    const choices = view.enabled ? this.choices() : null;
    const next = view.root ? choices?.next?.root_id : null;
    if (next !== this.preloading) {
      this.preloading = next;
      this.prepareLayout(null);
      if (next) {
        const current = () => !this.disposed && view.enabled && this.preloading === next;
        Promise.resolve(view.preload(next, current)).then(loaded => {
          if (loaded && current()) this.prepareLayout(next);
        }).catch(() => {
          // Preloading is an optimization. Opening the dossier can retry.
          if (current()) this.preloading = null;
        });
      }
    }
    this.onChange(choices);
  }

  centered(root) {
    return !this.disposed && this.view.enabled && this.view.root === root;
  }

  get pending() { return Boolean(this.pendingRoot); }

  get pendingDeparture() {
    return this.pending || Boolean(this.swipes) || Boolean(this.advancing && this.centered(this.advancing.root) && this.advancing.still());
  }

  // Capture the selection at the press, before the write or choice feedback.
  // Only the automatic destination (including Caught up) belongs to this Undo.
  dismissal(root) {
    if (!this.centered(root)) return null;
    const allowKept = this.view.inspectingKept;
    const current = this.sameSelection();
    let result, destination, still, preview, cleared;
    const selectNext = async (departure, removed = true) => {
      if (!current() || !this.centered(root)) return this.view.notify();
      // A second swipe can leave its preview while the preceding Dock
      // clear is pending. Skip that root without committing its queue entry.
      destination = this.choices(this.pendingRoot).next?.root_id ?? null;
      if (!destination) {
        // A held center can leave before its original address finishes.
        if (this.view.arriving?.()) this.cancelLanding();
        this.view.clear();
        if (!removed) this.leaving(root, departure);
        still = this.sameSelection();
        if (this.view.dock?.hasFullRows === false) {
          // Keep Undo able to supersede a cold advance, including while
          // the first list still has no destination to name.
          cleared = true;
          await this.resumeSelection();
          if (still()) destination = this.view.root;
        }
        return;
      }
      // Only the synchronous selection can promote an already painted
      // neighbor. A cold load still owns the ordinary clear and refill.
      let opening;
      try {
        if (result?.pending && this.preloaded(destination, departure)) this.promotingArchive = root;
        opening = this.advance(root, destination, departure, removed);
      } finally { this.promotingArchive = null; }
      // A cold read can outlast the entire Archive flight. Retire the
      // original and its Reply target while the new selection loads.
      cleared = result?.pending && this.centered(root);
      if (cleared) this.view.clear();
      // open starts navigation synchronously, even for a cold dossier.
      still = this.sameSelection();
      const advance = this.advancing = { root, still };
      let opened = false;
      try { opened = await opening; }
      finally {
        if (this.advancing === advance) this.advancing = null;
        if (still() && !this.disposed && this.view.enabled) {
          // A stale destination can be missing even after selection. A
          // successful Notices landing intentionally has no dossier root.
          if (!opened && (this.centered(root) || this.centered(destination))) this.view.clear();
          destination = this.view.root;
          cleared = false;
        }
      }
    };
    const release = () => {
      if (this.dismissed.get(root) === result) this.dismissed.delete(root);
    };
    return {
      release,
      putAway: departure => selectNext(departure, false),
      // Archive starts the same navigation as a committed dismissal. The
      // receipt only fences stale rows, even if a newer selection now owns the page.
      preview: departure => {
        // A second Archive can start before this receipt. The starred row
        // can stay visible in Dossiers but must leave the question queue.
        result = { pending: true };
        this.dismissed.set(root, result);
        preview = selectNext(departure).catch(this.failed);
      },
      commit: async (receipt, departure = null) => {
        if (this.disposed) return;
        const { through, aside_revision, trashed, trash_revision } = receipt;
        result = { through, aside_revision, trashed, trash_revision };
        this.dismissed.set(root, result);
        if (preview) {
          this.view.notify();
          return preview;
        }
        return selectNext(departure);
      },
      restored: () => {
        if (this.disposed) return;
        release();
        if (still?.() && (this.centered(destination) || this.centered(root) || cleared && this.centered(null))) {
          // Opening the original also supersedes an unfinished advance.
          void Promise.resolve(this.view.open(root, { allowKept })).catch(this.failed);
        } else this.view.notify();
      },
    };
  }

  // A swipe that started before Send can still be waiting for clear_new.
  // Its automatic advance belongs to the old choice, unlike a later Dock click.
  capturePostSelection() {
    const post = { current: this.sameSelection() };
    if (this.pending) this.postDuringDeparture = post;
    return post;
  }

  async advance(root, next, departure, removed) {
    const post = this.postDuringDeparture;
    const follow = post?.current();
    const opening = this.view.open(next, { focus: false });
    if (follow) post.current = this.sameSelection();
    // A resident selection paints synchronously. Start its fade before the
    // outgoing copy moves, without waiting for the clear receipt.
    const ready = (departure?.swipe || this.promotingArchive) && this.centered(next);
    if (ready) this.arrived(departure);
    if (await opening === false) return false;
    if (!this.centered(next)) return true;
    if (!ready) this.arrived(departure);
    if (!removed && !departure?.swipe) this.leaving(root, departure);
    return true;
  }

  discardFollowUp() {
    this.followUp?.undo?.discard?.();
    this.followUp = null;
  }

  // Each gesture selects at lift. Only the head of the line can write,
  // and only while the reader is still following these automatic advances.
  queueSwipe({ root, through, departure, archived, archiveChoice, trash, allowKept }) {
    this.discardFollowUp();
    const line = this.swipes ??= { waiting: [] };
    // A new swipe replaces an unsent Close on this same visible dossier.
    if (line.close) this.view.putAwayRoot = line.close = null;
    const center = this.dismissal(root);
    const landing = this.leaving(root, departure, { archived, trash: Boolean(trash) });
    this.holdFlight(landing);
    line.waiting.push({ root, through, center, archived, archiveChoice, trash, allowKept, landing });
    center.preview(departure);
    line.still = this.sameSelection();
    this.reserveSwipeUndo(line);
  }

  // A write reserves its own Undo synchronously. Keep the latest unsent
  // gesture above it, even as earlier writes begin in the background.
  reserveSwipeUndo(line) {
    line.undo?.discard?.();
    if (line.close) {
      line.undo = this.undo(() => {
        this.view.putAwayRoot = line.close = null;
        this.reserveSwipeUndo(line);
      });
      return;
    }
    const last = line.waiting.at(-1);
    line.undo = last && this.undo(() => {
      if (line.waiting.at(-1) !== last) return;
      line.waiting.pop();
      last.center.release();
      if (line.still() && this.view.enabled && !this.disposed) {
        void Promise.resolve(this.view.open(last.root, { allowKept: last.allowKept })).catch(this.failed);
        line.still = this.sameSelection();
      } else this.view.notify();
      this.reserveSwipeUndo(line);
    });
  }

  async saveQueuedClose({ root, through, center, allowKept }) {
    let restore;
    const undo = this.undo(() => {
      restore();
      return this.view.open(root, { allowKept });
    }, () => Boolean(restore));
    try {
      const observed = await this.clearNew(root, through);
      if (!Number.isSafeInteger(observed) || observed < 1)
        throw Error('Putting this dossier away was not confirmed. Try again.');
      restore = this.queue.putAway(this.topic, root, observed);
      center.release();
      return true;
    } catch (error) {
      undo?.discard?.();
      if (!this.disposed && this.view.enabled) this.failed(error);
      return false;
    }
  }

  async finishSwipes(confirmed, previous) {
    const line = this.swipes;
    if (line.draining) return;
    line.draining = true;
    const current = () => !this.disposed && this.view.enabled && line.still();
    while (confirmed && line.waiting.length && current()) {
      previous = line.waiting.shift();
      const saving = previous.archived || previous.trash ?
        this.saveDismissal(previous) : this.saveQueuedClose(previous);
      this.reserveSwipeUndo(line);
      confirmed = await saving;
    }
    // A refusal unwinds the failed act and every unsent advance together.
    // A later manual selection keeps its center even if the write failed.
    if (!confirmed && this.flight) await this.flight;
    line.undo?.discard?.();
    this.swipes = null;
    if (line.close) this.view.putAwayRoot = null;
    for (const item of line.waiting) item.center.release();
    if (!confirmed) {
      previous.center?.release();
      // Never reopen the parent of a dossier joined while Archive waited.
      const stale = previous.archiveChoice?.stale;
      if (!stale && current()) {
        void Promise.resolve(this.view.open(previous.root, { allowKept: previous.allowKept })).catch(this.failed);
      }
      if (!this.disposed && (stale || line.waiting.length || line.close)) this.cancelled(previous.root);
    } else if (line.close?.still() && this.centered(line.close.root)) {
      void this.putAway(line.close);
    }
    if (!this.disposed) this.view.notify();
  }

  async saveDismissal({ root, departure, archiveChoice, trash, center: previous, landing }) {
    const center = previous ?? this.dismissal(root);
    let confirmed;
    try {
      // A queued swipe has already flown and selected its destination.
      // Start only its write, with the same selection owning Undo.
      const copy = previous ? { flown: true } : departure;
      const saving = trash ? trash(center) : archiveChoice ? archiveChoice.save(copy, center.restored) :
        this.archive(root, copy, center.restored);
      if (!saving) return false;
      if (!previous) {
        if (trash) {
          landing = this.leaving(root, departure, { trash: true });
          this.holdFlight(landing);
        }
        center.preview(departure);
      }
      confirmed = await saving;
      if (!confirmed) return false;
      if (!trash) await center.commit(confirmed);
      return true;
    } catch (error) {
      if (!this.disposed && this.view.enabled) this.failed(error);
      return false;
    } finally {
      if (!confirmed) {
        if (landing) await landing;
        if (!previous && archiveChoice?.stale) {
          center.release();
          if (!this.disposed) this.cancelled(root);
        } else if (!previous) center.restored();
      }
    }
  }

  // The Snooze toast owns this Undo. It can wake the Ask even while the
  // queue is loading, or while clear_new is saving the read boundary.
  snoozed(root, departure) {
    if (!root || !this.centered(root)) return;
    const center = this.dismissal(root), current = this.sameSelection();
    let awake = false;
    const still = () => !awake && current() && this.centered(root);
    const snooze = { still, advance: center.putAway };
    this.view.dock.refreshedWait(root, still).then(waits => {
      if (waits !== false || !still()) return;
      return this.putAway({ departure: departure(), snooze });
    }).catch(error => { if (still()) this.failed(error); });
    return () => {
      awake = true;
      // A previous swipe may still own the write slot. Cancel this exact
      // queued Put-away before it can clear the now-awake dossier's New.
      if (this.followUp?.snooze === snooze) {
        this.discardFollowUp();
        if (this.view.putAwayRoot === root) this.view.putAwayRoot = null;
      }
      center.restored();
    };
  }

  async putAway({ archived = false, archiveChoice, trash = null, advance = true, departure = null, observedMessage, snooze } = {}) {
    const { view } = this;
    const allowKept = view.inspectingKept;
    const root = view.root, through = observedMessage ?? view.lastMessage();
    if (!root || !through || !this.centered(root)) return false;
    // A pending Dock clear can defer both animated and reduced-motion
    // Archives. Capture the numeric read boundary before leaving the center.
    if (archived && !archiveChoice && (this.pending || this.swipes) && this.prepareArchive) {
      archiveChoice = this.prepareArchive(root);
      if (!archiveChoice) return false;
    }
    if (!advance && this.swipes?.still()) {
      // Explicit Close stops on this dossier. Keep its read boundary
      // behind every swipe, even if the first clear has already settled.
      this.cancelLanding();
      this.swipes.still = this.sameSelection();
      view.putAwayRoot = root;
      this.swipes.close = { root, advance, departure, observedMessage: through, still: this.sameInteraction() };
      this.reserveSwipeUndo(this.swipes);
      return false;
    }
    if (advance && departure?.swipe &&
        (this.swipes ? this.swipes.still() : this.pending && root === this.pendingPreview)) {
      this.queueSwipe({ root, through, departure, archived, archiveChoice, trash, allowKept });
      return false;
    }
    if (!advance) {
      // A Close can supersede a swipe while its clear is still pending.
      // Reuse that receipt only for the same displayed message boundary.
      if (root === this.pendingRoot && !this.pendingClear) return false;
      this.cancelLanding();
      if (root === this.pendingRoot && this.pendingClear(through, departure)) {
        this.discardFollowUp();
        return false;
      }
    }
    if (this.pending) {
      // A post or Dock selection can replace the center during a save.
      // Queue only a Dock at its captured read boundary for such a selection.
      // Keep the existing modifier actions limited to the automatic preview.
      if (!advance || root === this.pendingPreview || (root !== this.pendingRoot && !archived && !trash)) {
        this.discardFollowUp();
        view.putAwayRoot = root;
        const current = this.sameInteraction();
        const queued = this.followUp = {
          root, archived, archiveChoice, trash, advance, departure, observedMessage: through, snooze,
          still: () => current() && (!snooze || snooze.still()),
        };
        // Until this Close starts saving, Undo cancels just the queued act.
        if (!advance) queued.undo = this.undo(() => {
          if (this.followUp === queued) {
            this.followUp = null;
            view.putAwayRoot = null;
          }
        });
      }
      return false;
    }
    // A previewed dismissal owns its own reversible selection and revision.
    // Leave the next dossier interactive even if this write needs replay.
    if (archived || trash && departure?.swipe) {
      if (this.pendingDeparture) return false;
      return this.saveDismissal({ root, departure, archiveChoice, trash });
    }
    // A topic switch can happen before the receipt. A later open,
    // even of this same root, supersedes the intention to put it away.
    view.putAwayRoot = this.pendingRoot = root;
    let preview, previewing, stillPreviewing, pendingUndo, restoreQueue;
    let confirmed = false, undoRequested = false;
    const restoreDossier = () => {
      restoreQueue();
      restoreQueue = null;
      return view.open(root, { allowKept });
    };
    try {
      if (trash) {
        // With no motion the current dossier stays put until confirmation.
        // The same durable Trash receipt owns both selection and Undo.
        confirmed = await trash(this.dismissal(root));
        return confirmed;
      } else {
        const saving = this.clearNew(root, through);
        // Reserve Undo before another act can claim it. An early Undo keeps
        // the current dossier in place until the clear is confirmed.
        const reserveUndo = () => this.undo(restoreDossier, () => {
          if (restoreQueue) return true;
          this.discardFollowUp();
          view.putAwayRoot = null;
          undoRequested = true;
          stillPreviewing = this.sameInteraction();
          return false;
        });
        let closeCurrent;
        this.pendingClear = (boundary, flight) => {
          view.putAwayRoot = root;
          advance = false;
          // An outgoing swipe has already launched its one copy at lift.
          if (!departure?.swipe) departure = flight;
          // Close can interrupt a cold destination read after the receipt.
          // The latest Close owns Undo ahead of intervening acts, even when
          // sharing a receipt. Replace the old entry without undoing it.
          if (boundary === through) pendingUndo?.discard?.();
          if (confirmed) {
            if (boundary !== through) return false;
            restoreQueue ??= this.queue.putAway(this.topic, root, observed);
            pendingUndo = this.undo(restoreDossier);
            view.clear();
            if (!departure?.swipe) this.leaving(root, flight);
            return true;
          }
          undoRequested = false;
          closeCurrent = boundary === through ? this.sameSelection() : () => false;
          if (boundary === through) pendingUndo = reserveUndo();
          return boundary === through;
        };
        if (!advance) this.pendingClear(through, departure);
        const next = advance && !snooze && this.choices().next?.root_id;
        if (next && this.preloaded(next, departure)) {
          // Only Core's receipt changes the queue. The resident center can
          // draw while it waits, with its Undo reserved ahead of older acts.
          this.pendingPreview = preview = next;
          this.promotingSwipe = Boolean(departure?.swipe);
          previewing = this.advance(root, preview, departure, false);
          this.promotingSwipe = false;
          previewing.catch(() => {});
        }
        const selected = departure?.swipe && this.sameSelection();
        if (preview || departure?.swipe) {
          stillPreviewing = this.sameInteraction();
          pendingUndo = reserveUndo();
        }
        // Even without a warm destination, leave at lift. A quick receipt
        // must not rebuild the page (or roll back a failed preview) mid-air.
        if (departure?.swipe) {
          if (this.centered(root)) {
            // A cold center stays in the layout until the replacement is
            // ready. Never carry its invisibility into Feed or a later visit.
            this.hiddenSource = departure.swipe;
            this.previousVisibility = departure.swipe.style.visibility;
            departure.swipe.style.visibility = 'hidden';
          }
          this.holdFlight(this.leaving(root, departure));
        }
        let observed;
        try { observed = await saving; }
        finally { if (this.flight) await this.flight; }
        if (!Number.isSafeInteger(observed) || observed < 1)
          throw Error('Putting this dossier away was not confirmed. Try again.');
        confirmed = true;
        // A snoozed Ask must be eligible again when it wakes. Skip the
        // session's passed-over list and the ordinary Put-away Undo.
        if (snooze && advance) {
          // Wake now on a different Ask invalidates the rail while the
          // clear is saving. Join its refill before changing the center.
          if (snooze.still() && await view.dock.currentWait(root, snooze.still) === false && snooze.still())
            await snooze.advance(departure);
          return true;
        }
        restoreQueue = this.queue.putAway(this.topic, root, observed);
        // A later Dock choice owns the center, even if it reopened this same root.
        if (closeCurrent && (undoRequested || !closeCurrent() || !this.centered(root))) {
          pendingUndo?.discard?.();
          if (undoRequested) restoreQueue();
          return true;
        }
        if (advance && !pendingUndo && this.centered(root)) pendingUndo = this.undo(restoreDossier);
        // Closing a preview invalidates the swipe's selection. If Undo cancels
        // that Close and then the swipe, the second Undo has its own newer
        // interaction. Recheck it after the preview settles below.
        const undoingPreview = preview && undoRequested && this.centered(preview) && stillPreviewing();
        if (advance && selected && !selected() && !undoingPreview) return true;
        if (!preview && undoRequested && stillPreviewing() && this.centered(root)) {
          this.restoreSource();
          pendingUndo?.();
          return true;
        }
        if (advance && previewing) {
          await previewing;
          if (!advance) return true;
          if (this.centered(preview)) {
            if (undoRequested && stillPreviewing() && !this.followUp?.still()) pendingUndo?.();
            return true;
          }
        }
      }
      if (!this.centered(root)) return true;
      const next = advance && this.choices().next;
      if (next) await this.advance(root, next.root_id, departure, false);
      else {
        if (advance && view.arriving?.()) this.cancelLanding();
        view.clear();
        if (!departure?.swipe) this.leaving(root, departure);
        if (advance && view.dock?.hasFullRows === false) await this.resumeSelection();
      }
      return true;
    } catch (error) {
      if (!confirmed) pendingUndo?.discard?.();
      // A fresh trackpad swipe can commit on the preview without changing
      // the pointer or keyboard reading-intent counter.
      if (!this.swipes && preview && this.centered(preview) && stillPreviewing() && !this.followUp?.still()) {
        try { await view.open(root, { focus: false, allowKept }); }
        catch { /* The failed clear still needs its own notice. */ }
      }
      if (!this.disposed && view.enabled) this.failed(error);
      return false;
    } finally {
      this.restoreSource();
      this.postDuringDeparture = null;
      const followUp = this.followUp;
      // A tab change can supersede Close before pagehide saves the center.
      // Keep its confirmed marker unless a real selection already cleared it.
      if (snooze || !confirmed || view.root !== root || view.putAwayRoot !== root) view.putAwayRoot = null;
      this.pendingRoot = this.pendingClear = null;
      this.discardFollowUp();
      this.pendingPreview = null;
      if (this.swipes) void this.finishSwipes(confirmed, { root, allowKept }).catch(this.failed);
      if (confirmed && followUp && followUp.still() && this.centered(followUp.root)) {
        void this.putAway(followUp);
      } else if (preview && this.centered(preview)) {
        // A Dock update may have come in during the preview. Resume reads
        // even if the clear was refused and the reader stayed here.
        const win = view.section?.()?.ownerDocument?.defaultView;
        afterPaint(win, () => () => { if (this.centered(preview)) this.changed(); });
      }
    }
  }

  dispose() {
    this.restoreSource();
    this.disposed = true;
    this.view.wheelhouse?.clear();
    this.preloading = null;
    this.prepareLayout(null);
  }
}

export function caughtUpDossierPage(doc, { choices, open, openDock }) {
  const section = doc.createElement('section');
  section.className = 'one-dossier-caught-up';
  const heading = doc.createElement('h2');
  heading.tabIndex = -1;
  const { passed, next } = choices;
  // A new reply can bring a passed question back as the arrival.
  const remaining = next ? passed.filter(row => row !== next) : passed;
  const waits = remaining.reduce((total, row) => total + row.wait_counts.questions, 0);
  heading.textContent = next ? 'Something new' : waits ? 'Nothing else is new' : 'You’re all caught up';
  if (!next && !waits) section.dataset.allCaughtUp = '';

  function appendButton(label, act, arrival = false) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (arrival) button.dataset.dossierArrival = '';
    button.addEventListener('click', act);
    section.append(button);
  }

  section.append(heading);
  if (next) appendButton(next.title, () => open(next.root_id), true);
  if (waits) {
    const description = doc.createElement('p');
    description.textContent = waits === 1 ? 'One question still waits for you.' : `${waits} questions still wait for you.`;
    section.append(description);
  }
  for (const row of remaining.slice(0, 3)) {
    appendButton(row.title, () => open(row.root_id));
  }
  if (openDock && !waits && !next) appendButton('Open Dossiers', openDock);
  return section;
}
