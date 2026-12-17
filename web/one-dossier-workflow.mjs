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

  choose(topic, rows, current = null) {
    const saved = this.putAwayByTopic.get(topic);
    let question = null, unread = null;
    const passed = [];
    // The rows are the full Dock, in server order. A starred archived row
    // may stay in the Dock without becoming an open dossier again.
    for (const row of rows) {
      if (row.kept || row.root_id === current) continue;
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
  constructor({ view, topic, queue, clearNew, archive, undo, leaving, trashedRoots, arrived = () => {},
    preloaded = () => false, prepareLayout = () => {}, sameInteraction = () => () => true, onChange, failed }) {
    this.view = view;
    this.topic = topic;
    this.queue = queue;
    this.clearNew = clearNew;
    this.archive = archive;
    this.trashedRoots = trashedRoots;
    this.undo = undo;
    this.leaving = leaving;
    this.arrived = arrived;
    this.preloaded = preloaded;
    this.prepareLayout = prepareLayout;
    this.sameInteraction = sameInteraction;
    this.onChange = onChange;
    this.failed = failed;
  }

  start() {
    this.view.registerWorkflow({
      changed: () => this.changed(),
      next: rows => this.queue.choose(this.topic, this.rows(rows)).next?.root_id ?? null,
    });
  }

  // The feed learns a Trash receipt before the Dock can refresh. Do not
  // offer a removed dossier as new or include it in the Caught up count.
  rows(rows = this.view.rows()) {
    const trashed = this.trashedRoots?.();
    return trashed?.size ? rows.filter(row => !trashed.has(row.root_id)) : rows;
  }

  choices() {
    return this.queue.choose(this.topic, this.rows(), this.view.root);
  }

  changed() {
    if (this.disposed) return;
    const { view } = this;
    if (view.enabled && view.root && view.root === this.pendingPreview) {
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

  async advance(root, next, departure, removed) {
    await this.view.open(next, { focus: false });
    if (!this.centered(next)) return;
    this.arrived(departure);
    if (!removed) this.leaving(root, departure);
  }

  async putAway({ archived = false, trash = null, departure = null, observedMessage } = {}) {
    const { view } = this;
    const root = view.root, through = observedMessage ?? view.lastMessage();
    if (!root || !through || !this.centered(root)) return false;
    if (this.pending) {
      // The newly visible dossier can take one deliberate follow-up action.
      if (root === this.pendingPreview)
        this.followUp = { root, archived, trash, departure, observedMessage: through, still: this.sameInteraction() };
      return false;
    }
    const removed = archived || Boolean(trash);
    this.pending = true;
    let preview, previewing, stillPreviewing, pendingUndo, restoreQueue;
    let confirmed = false, undoRequested = false;
    const restoreDossier = () => {
      restoreQueue();
      return view.open(root);
    };
    try {
      if (removed) {
        const saved = trash ? await trash() : await this.archive(root, departure);
        if (!saved) return false;
        confirmed = true;
      } else {
        const saving = this.clearNew(root, through);
        const next = this.choices().next?.root_id;
        if (next && this.preloaded(next)) {
          // Only Core's receipt changes the queue. The resident center can
          // draw while it waits, with its Undo reserved ahead of older acts.
          this.pendingPreview = preview = next;
          previewing = this.advance(root, preview, departure, false);
          stillPreviewing = this.sameInteraction();
          pendingUndo = this.undo(restoreDossier, () => {
            if (restoreQueue) return true;
            this.followUp = null;
            undoRequested = true;
            stillPreviewing = this.sameInteraction();
            return false;
          });
          previewing.catch(() => {});
        }
        const observed = await saving;
        if (!Number.isSafeInteger(observed) || observed < 1)
          throw Error('Putting this dossier away was not confirmed. Try again.');
        confirmed = true;
        restoreQueue = this.queue.putAway(this.topic, root, observed);
        if (!pendingUndo && this.centered(root)) this.undo(restoreDossier);
        if (previewing) {
          await previewing;
          if (this.centered(preview)) {
            if (undoRequested && stillPreviewing() && !this.followUp?.still()) pendingUndo?.();
            return true;
          }
        }
      }
      if (!this.centered(root)) return true;
      const { next } = this.choices();
      if (next) await this.advance(root, next.root_id, departure, removed);
      else {
        view.clear();
        if (!removed) this.leaving(root, departure);
      }
      return true;
    } catch (error) {
      if (!confirmed) pendingUndo?.discard?.();
      // A fresh trackpad swipe can commit on the preview without changing
      // the pointer or keyboard reading-intent counter.
      if (preview && this.centered(preview) && stillPreviewing() && !this.followUp?.still()) {
        try { await view.open(root, { focus: false }); }
        catch { /* The failed clear still needs its own notice. */ }
      }
      if (!this.disposed && view.enabled) this.failed(error);
      return false;
    } finally {
      const followUp = this.followUp;
      this.pending = false;
      this.followUp = this.pendingPreview = null;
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
    this.disposed = true;
    this.preloading = null;
    this.prepareLayout(null);
  }
}

export function caughtUpDossierPage(doc, { title, count, choices, open, openDock }) {
  const section = doc.createElement('section');
  section.className = 'one-dossier-caught-up';
  const heading = doc.createElement('h2');
  heading.tabIndex = -1;
  const description = doc.createElement('p');
  const { passed, next } = choices;
  const waits = passed.reduce((total, row) => total + row.wait_counts.questions, 0);
  heading.textContent = next ? 'Something new' : waits ? 'Nothing else is new' : 'You’re all caught up';
  description.textContent = waits === 1 ? 'One question still waits for you.' : waits
    ? `${waits} questions still wait for you.`
    : `Nothing new in ${title}.${count ? ` Its ${count} ${count === 1 ? 'dossier is' : 'dossiers are'} in the Dock.` : ''}`;
  section.append(heading);
  if (!next || waits) section.append(description);

  function appendButton(label, act, arrival = false) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (arrival) button.dataset.dossierArrival = '';
    button.addEventListener('click', act);
    section.append(button);
  }

  if (next) appendButton(next.title, () => open(next.root_id), true);
  for (const row of passed.slice(0, 3)) {
    if (row === next) continue;
    appendButton(row.title, () => open(row.root_id));
  }
  if (openDock && !waits && !next) appendButton('Open the Dock', openDock);
  return section;
}
