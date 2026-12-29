import { linkHref, railLinkGestures } from './rail-links.mjs';
// Moving between topics, Conversations, outcomes and Outcomes home without the
// page loading again (items 272 and 901; docs/rails.md). The outline on the left
// stays the same element, with its folds and its scroll; only the middle and
// the right rail change. The address changes with each move, so back,
// forward, reload and a copied link work as they did.
//
// How: each page is one run of app.mjs, which keeps its state in its module.
// A move in place ends that run as the browser ends a page that unloads (its
// own pagehide listeners run, which stop its live feed, its saves and its
// recovery locks, and every listener it added is removed), puts the page's
// parts back as index.html drew them, and starts a fresh run of app.mjs (a
// module of its own, by a new address), which reads and draws the new place
// exactly as a full load would: its live updates, its read tracking and its
// New line are a new page's. What a person leaves goes through the page's own
// guard first (TopicNavigation.openTarget), so writing not yet saved still
// stops the move, as it stopped a load.
//
// A document runs one build (aim_next/web_build.py, docs/rails.md): its
// modules come from /b/<build>/, and the fresh run of app.mjs is imported
// beside them, so it shares the modules the document already holds. Before a
// move the shell reads the build the server serves now; when a deploy has
// changed it, the place loads afresh, as a link would, rather than run the new
// build's app.mjs beside the old build's modules. An in-place run on a
// confirmed build can reuse the immutable code; its bootstrap checks the
// build again in case a deploy arrived after the first check.
import { parseRoute, routeHref, routeKey } from './topic-navigation.mjs';
import { railDrawer } from './rail-drawer.mjs';
import { Api, Deadline, repeatBusyRead, sessionRefused, waitForRead, depart, stay } from './api.mjs';
import { bindingOf, supportsAdmission } from './freshness.mjs';
import { openingTopic, readTopicOpening, reportFailedOpening } from './topic-opening.mjs';
import { unavailableTopicLink } from './topic-link-route.mjs';
import { TopicPanelSpace, TopicPreview } from './topic-preview.mjs';
import { TopicOpeningTiming } from './action-timing.mjs';
import { isPeopleSessionChange, readPeopleSessionMarker, waitForPeopleSession } from './people-session-change.mjs';
import { prefetchNewBuild } from './new-build-prefetch.mjs';
import { hasPendingQuickCreate, pendingRailNameWrites } from './quick-create.mjs';

const sameFileReader = (left, right) => Boolean(left && right &&
  ['instance_id', 'actor_id', 'authority_id', 'authority_epoch'].every(key => left[key] === right[key]));

// Navigation eligibility is separate from the rails' presentation: Outcomes
// home keeps its full-main list while retaining the outline for the next move.
export const FEEDS = new Set(['topic', 'conversation']);
export const isFeed = route => Boolean(route && FEEDS.has(route.kind));
export const hasRails = route => isFeed(route) || route?.kind === 'workspace' || route?.kind === 'person';
const isPlace = route => hasRails(route) || route?.kind === 'root';
export const movesInPlace = (from, to) => isPlace(from) && isPlace(to);

// The history entries this page makes carry their place in its own history
// (aimPlace), so a back or forward the page refuses goes back to where it was
// by exactly the number of entries it moved.
export class Places {
  constructor(history) {
    this.history = history;
    const kept = history.state?.aimPlace;
    this.index = Number.isSafeInteger(kept) ? kept : 0;
    this.restoring = null;
    if (!Number.isSafeInteger(kept)) history.replaceState({ ...(history.state ?? {}), aimPlace: this.index }, '');
  }
  push(href) { this.index += 1; this.history.pushState({ aimPlace: this.index }, '', href); }
  // A popstate: { ignore } for the page's own way back from a refused move,
  // { load } for an entry the page did not make, else how far it moved.
  popped(state) {
    const to = state?.aimPlace;
    if (!Number.isSafeInteger(to)) return { load: true };
    const from = this.index; this.index = to;
    if (to === this.restoring) { this.restoring = null; return { ignore: true }; }
    return { from, to };
  }
  // Move back to the displayed entry from the latest position the browser
  // reported. The index changes only when the browser delivers its popstate.
  restore(index) {
    const distance = index - this.index;
    if (!distance || this.restoring !== null) return;
    this.restoring = index;
    this.history.go(distance);
  }
}

// Every listener a page's run adds while it is the page, so the move can take
// them away as an unload would: those on the window, the document, a media
// query or anything else that is not an element, and those on an element in
// the page. What the shell keeps (the outline, the right rail, the drawer's
// backdrop) is not the page's, and an element not yet in the page goes with
// whatever holds it. The shell adds its own through listen, past this record.
// A listener a module keeps for the whole page is added as that module loads,
// before any run begins, so no run's record holds it (docs/rails.md).
const nativeAdd = globalThis.EventTarget?.prototype.addEventListener;
const nativeRemove = globalThis.EventTarget?.prototype.removeEventListener;
export const listen = (target, type, listener, options) => nativeAdd.call(target, type, listener, options);
export class Scope {
  constructor() { this.listeners = []; }
  add(target, type, listener, options) { this.listeners.push([target, type, listener, options]); }
  // Its pagehide listeners hear the page go, as on an unload, and then every
  // listener it added goes.
  end(win) {
    globalThis[Symbol.for('theseus.chatTrace1907')]?.('scope.begin', this.listeners.length);
    let pageHides1907 = 0;
    const event = typeof PageTransitionEvent === 'function' ? new PageTransitionEvent('pagehide', { persisted: false }) : new Event('pagehide');
    for (const [target, type, listener] of this.listeners) {
      if (target !== win || type !== 'pagehide') continue;
      pageHides1907++;
      try { typeof listener === 'function' ? listener.call(target, event) : listener.handleEvent(event); } catch { /* the page is going */ }
    }
    globalThis[Symbol.for('theseus.chatTrace1907')]?.('scope.pagehide.end', pageHides1907, this.listeners.length);
    for (const [target, type, listener, options] of this.listeners) nativeRemove.call(target, type, listener, options);
    this.listeners = [];
  }
}

// What the shell keeps across moves, by selector: the outline, the right
// rail and the drawer's backdrop. The two holders (the layout and the rail)
// stay the same elements and are refilled inside. The logo block and the
// rail's foot are put back as they now read (the name and the Health line do
// not blink), the guide's way in included until the next run puts its own in
// that place (interaction-guide.mjs): each keeps its height, so the rail never
// grows shorter in the move and the outline keeps its scroll, even scrolled
// near the rail's end.
const HOLDERS = ['.workspace-layout', '#rail'];
export const KEPT = ['#outline', '#things', '#things-backdrop', '#rail-backdrop'];
const AS_READ = ['.brand', '.rail-foot'];
// A part of the page a kept part holds for it (the page's topic list in the
// outline, outline-rail.mjs) is still the run's: its ids and its listeners.
const PAGE_PART = '[data-page-part]';
// The rails, where the focus a move leaves behind would otherwise stay.
const RAILS = '#rail, #things';
const inRails = el => Boolean(el?.closest?.(RAILS));
// The outline, where a press on a row keeps the keys on it (key-tree.mjs).
const inOutline = el => Boolean(el?.closest?.('#outline'));
const wayIsTopicCreation = (popped, target) => !popped && target?.kind === 'topic' && target.act === 'topic-write';
// The keys that only change another key: pressed alone, they say nothing of how the person moves.
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn']);
const selectorOf = node => node.nodeType === 1 ? [...HOLDERS, ...KEPT, ...AS_READ].find(selector => node.matches(selector)) ?? null : null;
// Puts host's children in the order the pristine copy has them: a kept part
// is the live element itself; anything else is a fresh copy of the pristine
// one. What a run added that index.html does not have (a menu on the body,
// say) goes.
function restore(host, pristine) {
  const doc = host.ownerDocument, children = [];
  for (const child of pristine.childNodes) {
    const selector = selectorOf(child), live = selector ? doc.querySelector(selector) : null;
    if (!live) { children.push(child.cloneNode(true)); continue; }
    if (AS_READ.includes(selector)) { children.push(live.cloneNode(true)); continue; }
    if (HOLDERS.includes(selector)) restore(live, child);
    children.push(live);
  }
  // What stays is never taken out of the page, so it keeps its focus, and the
  // rail that holds it its scroll: the rest goes, and the fresh parts go in around it.
  const wanted = new Set(children);
  for (const child of [...host.childNodes]) if (!wanted.has(child)) child.remove();
  let at = host.firstChild;
  for (const node of children) { if (node === at) at = at.nextSibling; else host.insertBefore(node, at); }
}
// Every element with an id among what goes, by id: the run that goes keeps
// finding its own (app.mjs $), so work it had under way lands there and never
// on the new page.
export function retiredIds(doc) {
  const found = new Map(), kept = KEPT.join(',');
  for (const node of doc.body.querySelectorAll('[id]')) if (!node.matches(HOLDERS.join(',')) && (!node.closest(kept) || node.closest(PAGE_PART))) found.set(node.id, node);
  return found;
}

// Each queue runs one read at a time so the rails leave room for the page.
// busy(true) when a read is waiting or out, busy(false) when none is.
export function oneAtATime(busy = () => {}) {
  let last = Promise.resolve(), pending = 0;
  const done = () => { pending -= 1; if (!pending) busy(false); };
  return job => {
    pending += 1; if (pending === 1) busy(true);
    const run = last.then(job, job); last = run.catch(() => {});
    run.then(done, done);
    return run;
  };
}

// A read a run asked for that reached its turn after a newer run became the
// page: it is never sent, and whoever asked drops it.
export class Superseded extends Error {
  constructor() { super('The page moved on before this was read.'); this.name = 'Superseded'; this.code = 'READ_SUPERSEDED'; }
}

// The build a module's address names (/b/<build>/name), or null for one served outside a build.
export const buildOf = url => { try { return /^\/b\/([^/]+)\//.exec(new URL(url).pathname)?.[1] ?? null; } catch { return null; } };
// A reached server can answer without a build (null); the import then checks
// its build by address. An unavailable server (undefined) keeps the page
// where it is until another read answers.
export async function servedBuild(fetcher = (...args) => globalThis.fetch(...args)) {
  const deadline = new Deadline(5000, 'The build check did not answer.');
  try {
    return await deadline.bound((async () => {
      const response = await fetcher('/api/build', {
        cache: 'no-store', credentials: 'same-origin', signal: deadline.signal
      });
      if (response.status >= 500) return undefined;
      if (!response.ok) return null;
      const body = await response.json().catch(error => {
        if (error.name === 'SyntaxError') return null;
        throw error;
      });
      return typeof body?.build === 'string' && body.build ? body.build : null;
    })());
  } catch { return undefined; }
}

function buildPause(ms, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

export class Shell {
  // reads: { depart, stay }, the page asking Theseus nothing more while it
  // loads another, and again once it stays (api.mjs).
  // build: this document's build, from the address of its entry module, which
  // every module it loads shares (aim_next/web_build.py refuses another);
  // served(): the build the server serves now (servedBuild). With no build (a
  // check's own document), a move reads nothing first.
  constructor({ doc = globalThis.document, win = globalThis.window, load = (place, cached) => import(cached ? `./app.mjs#place=${place}` : `./app.mjs?place=${place}`), reads = { depart, stay },
    build = buildOf(doc?.querySelector?.('script[type=module][src]')?.src), served = servedBuild,
    pause = buildPause } = {}) {
    Object.assign(this, { doc, win, load, reads, build, served, pause });
    this.topicPreview = new TopicPreview(doc, listen);
    this.topicPanels = new TopicPanelSpace(doc);
    this.prefetchBuild = prefetchNewBuild(doc, win);
    // The run's guards on leaving (guard), and whether the page holds its
    // reads for a load it asked for (leave) until it goes or stays.
    this.guards = []; this.backgroundReloadGuards = []; this.leaving = false; this.peopleMoveEpoch = 0;
    this.page = null; this.scope = null; this.moving = false; this.runs = 1; this.installed = false; this.popping = null;
    this.handles = null; this.listeners = new Set(); this.at = null; this.feed = false; this.makers = [];
    this.fileCheckpoint = null;
    this.tagReader = null; this.tagPicks = new Map();
    // What was asked while no run was up to take it (a back, a forward, a
    // place chosen): the run on its way takes it up as soon as it is up.
    this.owed = null; this.checkingBuild = false; this.begun = null; this.placeOfRun = 0; this.up = null;
    this.confirmedBuild = build;
    this.queuedBeforeReady = false;
    // How the person last acted ('pointer' or 'keys'), what a press was last
    // on, and how the move under way lands: 'keys' leaves the focus in the
    // rail it began in, 'page' puts it on the page reached, as a load does (land).
    this.by = null; this.pressed = null; this.landing = null;
    // The phone's drawer opening puts the focus where the outline keeps its place (rails.mjs), answering whether it did.
    this.drawerFocus = null;
    // ⌘Return on another place (write): the place asked, and whether the move
    // under way is to it, so its New message box opens once its run is up.
    this.writeTo = null; this.writing = false;
    // Folder clicks need one independent turn even during a folder sync.
    // Neither queue can declare the rails quiet while the other is busy.
    let busyQueues = 0;
    const reading = busy => {
      busyQueues += busy ? 1 : -1;
      this.doc?.documentElement?.toggleAttribute('data-rails-reading', busyQueues > 0);
    };
    this.inTurn = oneAtATime(reading);
    this.folderTurn = oneAtATime(reading);
  }
  // make(doc, win): builds what the shell keeps (rails.mjs), once, when it installs.
  extend(make) { this.makers.push(make); }
  // Once, before the first run starts: the outline's place in the rail, the
  // right rail's beside the page, the record of listeners, history, and the
  // drawer, which the shell keeps across moves.
  install() {
    if (this.installed || !this.doc?.body || !nativeAdd) return;
    this.installed = true;
    const doc = this.doc, rail = doc.getElementById('rail'), main = doc.getElementById('main');
    if (rail && !doc.getElementById('outline')) {
      const outline = doc.createElement('section');
      outline.id = 'outline'; outline.className = 'outline'; outline.setAttribute('aria-label', 'Outcomes and their topics');
      // Last in the rail but for its foot (item 628), so the page finds its own parts first by id (app.mjs $).
      rail.insertBefore(outline, rail.querySelector(':scope > .rail-foot'));
    }
    if (main && !doc.getElementById('things')) {
      const things = doc.createElement('aside');
      things.id = 'things'; things.className = 'things'; things.setAttribute('aria-labelledby', 'things-heading');
      const backdrop = doc.createElement('div');
      backdrop.id = 'things-backdrop'; backdrop.className = 'things-backdrop'; backdrop.hidden = true; backdrop.setAttribute('aria-hidden', 'true');
      main.after(things, backdrop);
    }
    this.title = doc.title;
    this.pristine = doc.body.cloneNode(true);
    this.peopleMarker = readPeopleSessionMarker(this.win)?.value;
    const shell = this, kept = KEPT.join(',');
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      const page = !(this instanceof Node) || (this.isConnected && (!this.closest?.(kept) || Boolean(this.closest(PAGE_PART))));
      if (shell.scope && listener && page) shell.scope.add(this, type, listener, options);
      return nativeAdd.call(this, type, listener, options);
    };
    railLinkGestures(doc, listen);
    this.places = new Places(this.win.history);
    listen(this.win, 'popstate', event => this.popstate(event));
    listen(this.win, 'storage', event => {
      if (isPeopleSessionChange(event)) this.peopleSessionChanged('marker');
    });
    listen(this.win, 'blur', () => { this.peopleReturned = false; });
    listen(this.win, 'focus', () => this.peopleReturn());
    listen(doc, 'visibilitychange', () => {
      if (doc.visibilityState === 'visible') this.peopleReturn();
      else {
        this.peopleReturned = false;
        this.peopleSessionChanged('hidden');
        this.reloadHiddenBuild();
      }
    });
    listen(this.win, 'online', () => {
      if (doc.visibilityState === 'visible') this.peopleSessionChanged('online');
    });
    listen(doc, 'pointerdown', event => { this.by = 'pointer'; this.pressed = event.target; }, true);
    listen(doc, 'keydown', event => { if (!MODIFIERS.has(event.key)) this.by = 'keys'; }, true);
    listen(this.win, 'click', event => this.followLink(event));
    this.heed();
    this.drawer = railDrawer(doc, this.win, listen, pointer => Boolean(this.drawerFocus?.(pointer)));
    for (const make of this.makers) make(doc, this.win);
  }
  // A rail row without its own in-place handler needs a plain navigation.
  // Native links need interception only while a quick-create write is pending.
  followLink(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const link = event.target?.closest?.('a[href], a[data-href]');
    if (!link || link.hasAttribute('download') || link.target && link.target !== '_self') return;
    if (!link.dataset?.href && !pendingRailNameWrites(this.doc)) return;
    let href;
    try { href = new URL(linkHref(link), this.win.location.href); } catch { return; }
    if (!['http:', 'https:'].includes(href.protocol)) return;
    const here = new URL(this.win.location.href);
    if (href.hash && href.origin === here.origin && href.pathname === here.pathname && href.search === here.search) return;
    event.preventDefault();
    this.leave(href.href);
  }
  // A run of app.mjs starts: from here, what it adds is its own. The place it
  // reads is the address as it starts; the rails forget the place before it.
  // page: { open(target, title, options), retire(ids), updated(reload), refused(why) }.
  begin(page) {
    this.install();
    this.scope = new Scope();
    this.queuedBeforeReady = false;
    this.deferredNavigation = false;
    this.page = page; this.handles = null; this.guards = []; this.backgroundReloadGuards = [];
    const route = this.begun = this.route();
    this.placeOfRun = this.places?.index ?? 0;
    this.at = route ? routeKey(route) : null;
    this.feed = isPlace(route);
    const rails = hasRails(route);
    // The rails' look is the page's from its first paint (rails.css).
    this.doc?.documentElement?.toggleAttribute('data-rails', rails);
    this.doc?.body?.removeAttribute('data-starting-page');
    for (const listener of this.listeners) listener.begin?.(rails, route);
    return page;
  }
  // The run could not start (app.mjs says why, with a reload): what was
  // asked while it started goes as it would with no feed page up.
  failed(page) {
    if (page !== this.page || this.handles) return;
    this.topicPreview?.clear();
    this.dropOpening();
    this.feed = false; this.landing = null; this.writing = false;
    const owed = this.owed; this.owed = null;
    if (owed?.pop) this.leave();
    else if (owed) { this.leave(routeHref(owed.go ?? owed.open)); owed.resolve?.(false); }
  }
  // A busy prepared read can leave the access decision to a later header
  // or dossier read. The source was already retired. Traverse back to its
  // actual entry and start a fresh, authorized run there before reporting why.
  returnFromRefusedTopic(page, error) {
    if (page !== this.page || this.handles || this.owed || this.leaving || this.peopleFenced ||
        !this.inPlaceRun || !this.arrivalWasPushed || !this.topicPreview?.panel ||
        this.restoringHistory || this.places.index !== this.placeOfRun) return false;
    this.returningRefusal = { page, error };
    this.places.restore(this.placeOfRun - 1);
    return true;
  }
  // A newer rail choice reached the shell after admission but before the
  // topic run became ready. No new writing can exist on the skipped run.
  skipSupersededTopic(page, route) {
    const next = this.owed, target = next?.open ?? next?.go;
    if (page !== this.page || this.handles || !this.inPlaceRun || !this.cachedRun ||
        route?.act || !openingTopic(route) || (!target && !next?.pop)) return false;
    this.owed = null;
    if (next.pop) this.leave();
    else this.leave(routeHref(target), { replace: this.arrivalWasPushed });
    next.resolve?.(false);
    return true;
  }
  // The run's page is up. handles: what the shell keeps (the outline, the
  // right rail) reads and opens through, for as long as this run is the page.
  // A read the run asked for that reaches its turn once a newer run is the
  // page is never sent (Superseded).
  ready(handles, { deferNavigation = false } = {}) {
    if (!this.page) return;
    this.topicPreview?.close();
    this.dropOpening();
    // A newer choice queued while this run started owns the next action even
    // after owed is handed to its microtask, including a departure it refuses.
    this.queuedBeforeReady ||= Boolean(this.owed);
    this.deferredNavigation = deferNavigation;
    // A topic can keep its full message link in the address while its Reader
    // loads. The published page is still the topic. A newer choice is owed below.
    const route = handles.initialRoute ?? (this.owed ? this.begun : this.route());
    this.at = route ? routeKey(route) : null;
    const mine = {}, current = () => this.handles === mine;
    const own = job => this.inTurn(() => { if (!current()) throw new Superseded(); return job(); });
    const view = (name, args, readClass, wanted, openingTrigger, signal, openingRetry) => {
      const active = () => current() && !signal?.aborted && (!wanted || wanted());
      const turn = job => own(() => {
        if (!active()) throw new Superseded();
        return job();
      });
      // The right rail can retry for the lifetime of its load. Queue each
      // attempt separately so a menu can open while the rail backs off.
      const read = wanted && signal
        ? () => handles.view(name, args, readClass, active, openingTrigger, signal, turn, openingRetry)
        : () => turn(() => handles.view(name, args, readClass, wanted ? active : undefined, openingTrigger, signal, undefined, openingRetry));
      return repeatBusyRead(read, active, () => new Superseded());
    };
    Object.assign(mine, handles, { route, current, inTurn: own, view, outcomeChoice: this.arrivingOutcomeChoice,
      draftOpening: this.arrivingDraft });
    this.arrivingDraft = null;
    this.arrivingOutcomeChoice = null;
    this.handles = mine; this.read = handles.view;
    for (const listener of this.listeners) listener.ready?.(mine);
    const waiting = this.up; this.up = null; waiting?.resolve();
    if (!deferNavigation) this.finishReady(this.page);
  }
  // The rails can read through a run while its writing is still being kept.
  // A queued move or compose waits for the existing departure guard.
  finishReady(page) {
    if (this.page !== page || !this.handles) return;
    this.deferredNavigation = false;
    this.queuedBeforeReady ||= Boolean(this.owed);
    if (this.landing === 'page') this.land();
    this.landing = null;
    if (this.writing) this.compose();
    this.writing = false;
    // What was asked meanwhile, once the run has finished starting.
    if (!this.reloadHiddenBuild()) this.settleOwed();
  }
  // A read for what the shell keeps for itself (the outline's own topic
  // lists, an outcome's Conversation): asked while no run is up, it waits for
  // one; it goes through the newest run's reads when its turn comes.
  async view(name, args, readClass, current = () => true, openingTrigger, openingRetry) {
    if (!this.handles) {
      if (!this.up) { let resolve; const promise = new Promise(done => { resolve = done; }); this.up = { promise, resolve }; }
      await this.up.promise;
    }
    const handles = this.handles;
    // The outline survives page changes. Keep its busy retries outside
    // the shared turn so a busy folder sync cannot block the other rail.
    const read = () => this.read(name, args, readClass, undefined, openingTrigger, undefined, undefined, openingRetry);
    if (name === 'workspace_topics' && readClass === 'foreground' && args.folder_id) {
      // The outline owns cancellation across page changes. Queued attempts
      // use the page's current reader when they reach their turn.
      const attempt = () => this.folderTurn(async () => {
        if (!current()) throw new Superseded();
        const answer = await read();
        if (!current()) throw new Superseded();
        return answer;
      });
      return repeatBusyRead(attempt, current, () => new Superseded());
    }
    // The visible topic's dossier stars must not queue behind workspace
    // counts. A move during an attempt or retry still cancels publication.
    if (name === 'stars' && readClass === 'foreground' && args.topic_id === handles?.topic?.id) {
      const wanted = () => handles === this.handles && current();
      return repeatBusyRead(async () => {
        if (!wanted()) throw new Superseded();
        const answer = await read();
        if (!wanted()) throw new Superseded();
        return answer;
      }, wanted, () => new Superseded());
    }
    // The unread badge must follow a confirmed read even if the other rail
    // has a background read waiting on the same lane as draft recovery.
    // The API still gives the list read its usual foreground turn.
    if (name === 'workspace_topics' && readClass === 'foreground' && handles?.prioritizeTopicList?.() &&
        args.workspace_id === handles.workspaceId) {
      const wanted = () => this.handles === handles && current();
      return repeatBusyRead(() => {
        if (!wanted()) throw new Superseded();
        return read();
      }, wanted, () => new Superseded());
    }
    const attempt = () => this.inTurn(() => {
      if (!current()) throw new Superseded();
      return read();
    });
    // The outline owns busy backoff for star batches. Retrying inside
    // the shell would hide the miss and keep a manual Retry waiting.
    return name === 'outline_star_pages' ? attempt() : repeatBusyRead(attempt, current, () => new Superseded());
  }
  // The run names its own place anew as it starts (a message's link becomes
  // its topic's, a Conversation's topic its Conversation): the address
  // follows, unless a back or forward has moved it on meanwhile, which the
  // run takes up once it is up.
  rename(route, hash = '') {
    const now = this.route();
    if (this.begun && now && routeKey(now) !== routeKey(this.begun)) return;
    this.win.history.replaceState(this.win.history.state, '', routeHref(route) + hash);
    this.begun = route;
  }
  // A view inside the current topic has finished opening. During a history
  // traversal the browser has already moved the address to that entry.
  rememberTopicView(route, { explicit = false, current = () => true, remembered } = {}) {
    if (!this.page || this.peopleFenced || !this.places || !current()) return;
    if (this.restoringHistory) {
      // Let the browser finish its history.go before writing a new entry.
      if (explicit) this.owe({ topicView: { route, explicit, current, remembered }, index: this.places.restoring });
      return;
    }
    const key = routeKey(route), address = this.route();
    const atAddress = address && routeKey(address) === key;
    if (this.popping && !atAddress && !explicit) return;
    if (!atAddress) this.places.push(routeHref(route));
    this.popping = null;
    this.at = key;
    this.placeOfRun = this.places.index;
    this.begun = route;
    if (this.handles) this.handles.route = route;
    remembered?.();
  }
  // A move the keys did not begin in a rail ends as a load does: the focus
  // on the page reached, on its heading, which wears no ring (aim.css), so a
  // key pressed next (one that scrolls, say) rings nothing. Where the page
  // has put the focus itself as it started, it stays.
  land() {
    const doc = this.doc, at = doc?.activeElement, heading = doc?.querySelector('#main h1');
    // Starting another title during the read owns focus. Blurring it on
    // arrival would submit the partially written name as an outside save.
    if (!heading || (at && at !== doc.body && (!inRails(at) || at.closest?.('.rail-topic-line')))) return;
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  // Whether the person's last act was a press on a row of the outline that
  // selected it (key-tree.mjs). The keys stay on the row without a ring
  // unless the phone drawer closes as the page moves.
  keptByPress(at) { return this.by === 'pointer' && inOutline(this.pressed) && inOutline(at) && !this.drawer?.isOpen(); }
  // A press on a row whose move went nowhere (the place already being read,
  // or a move the guard refused) lands as a move does: on a row of the
  // outline the keys stay there without a ring; elsewhere (the right rail) the
  // focus is on the page's heading, so the row keeps none for the next key
  // to ring. Return on it keeps the keys there.
  stayed() { if (this.handles && !this.moving && this.by === 'pointer' && !this.keptByPress(this.doc.activeElement)) this.land(); }
  // ⌘Return (panes.mjs): a new message in the place named, or in the page's
  // own, in the box New message opens, with the cursor in it. Another place
  // is opened first, through the page's guard, and its box opens once its
  // run is up. Answers whether it was asked.
  write(target = null, title = 'that topic') {
    if (!this.handles || this.moving || this.deferredNavigation) return false;
    if (!target || routeKey(target) === this.at) return this.compose();
    this.writeTo = routeKey(target);
    this.open(target, title).finally(() => { this.writeTo = null; });
    return true;
  }
  // The page's New message, as its button opens it; the drawer over the page
  // put away first. Answers whether its box is open.
  compose() {
    if (this.openingNotice) return false;
    const doc = this.doc, button = doc?.getElementById('new-message');
    if (!button) return false;
    this.drawer?.close();
    button.click();
    return Boolean(doc.getElementById('new-message-sheet')?.open);
  }
  // The page has read its topic again (a message, a state): what the rails show of it may have moved on.
  topicChanged() { if (this.handles) for (const listener of this.listeners) listener.topicChanged?.(); }
  // The Files cache outlives a page run. Resume its actor changes at the
  // earlier checkpoint, including changes made while neither topic was open.
  startFileChanges(checkpoint) {
    if (!checkpoint || this.fileCheckpoint && !sameFileReader(this.fileCheckpoint, checkpoint)) this.fileChangesGap();
    if (!checkpoint) return null;
    this.fileCheckpoint ??= checkpoint;
    return this.fileCheckpoint.after_seq < checkpoint.after_seq ? this.fileCheckpoint : checkpoint;
  }
  fileChangesCovered(checkpoint) {
    return sameFileReader(this.fileCheckpoint, checkpoint) && this.fileCheckpoint.after_seq >= checkpoint.after_seq;
  }
  fileChangesRead(checkpoint) {
    if (!this.fileCheckpoint || sameFileReader(this.fileCheckpoint, checkpoint) &&
        checkpoint.after_seq > this.fileCheckpoint.after_seq) this.fileCheckpoint = checkpoint;
  }
  filesChanged(id, seq) {
    if (this.fileCheckpoint && seq <= this.fileCheckpoint.after_seq) return;
    for (const listener of this.listeners) listener.filesChanged?.(id);
  }
  fileWorkspaceChanged(id, seq) {
    if (this.fileCheckpoint && seq <= this.fileCheckpoint.after_seq) return;
    for (const listener of this.listeners) listener.fileWorkspaceChanged?.(id);
  }
  fileChangesGap() {
    this.fileCheckpoint = null;
    this.filesChanged(null);
  }
  // A message was edited (docs/message-edit.md): an edit moves no topic's version, so what a rail keeps of a
  // topic by its version is read again where it holds the message.
  messageEdited(id, seq) {
    if (this.fileCheckpoint && seq <= this.fileCheckpoint.after_seq) return;
    for (const listener of this.listeners) listener.messageEdited?.(id);
  }
  notebookTagsChanged() {
    if (this.handles) for (const listener of this.listeners) listener.notebookTagsChanged?.();
  }
  railTags(reader) {
    const identity = reader.actor_kind === 'human' ? JSON.stringify([reader.instance_id, reader.actor]) : null;
    if (identity !== this.tagReader) {
      this.tagReader = identity;
      this.tagPicks.clear();
    }
    return identity ? this.tagPicks : null;
  }
  tagChanged() { if (this.handles) for (const listener of this.listeners) listener.tagChanged?.(); }
  // listener: { begin(feed, route), ready(handles), topicChanged(), filesChanged(id), messageEdited(id), leaving(from) }; each hears
  // every run, and leaving(from) every move in place as it begins, from what began it (null for back and forward).
  follow(listener) {
    this.listeners.add(listener);
    if (this.handles) listener.ready?.(this.handles);
    return () => this.listeners.delete(listener);
  }
  // A followed outline owns retained topic lists regardless of how the page
  // mounted it. Standalone pages may have no outline at all.
  get outline() { return [...this.listeners].find(owner => typeof owner.topicsFor === 'function') ?? null; }
  route() { try { return parseRoute(new URL(this.win.location.href)); } catch { return null; } }
  get peopleFenced() {
    const data = this.doc?.body?.dataset;
    return Boolean(data?.peopleSession || data?.peopleChecking);
  }
  watchPeopleSession(changed) {
    this.people = true;
    this.peopleChanged = changed;
    const marker = readPeopleSessionMarker(this.win);
    if (this.peopleReloading || marker?.pending || (marker && marker.value !== this.peopleMarker)) {
      this.peopleSessionChanged('marker');
    }
  }
  peopleReturn() {
    if (this.doc.visibilityState !== 'visible') return;
    const trigger = this.peopleReturned ? 'repeat' : 'visible';
    this.peopleReturned = true;
    this.peopleSessionChanged(trigger);
  }
  peopleSessionChanged(trigger = 'marker') {
    if (!this.people) return;
    if (this.peopleChanged && !this.peopleReloading) { this.peopleChanged(trigger); return; }
    if (trigger === 'hidden' || (trigger === 'online' && !this.peopleReloading)) return;
    const marker = readPeopleSessionMarker(this.win);
    if (trigger === 'repeat' && marker === undefined && !this.peopleReloading) return;
    if (!this.peopleReloading && marker && !marker.pending && marker.value === this.peopleMarker) return;
    // Between runs the retained rails still belong to the previous writer.
    // Keep them covered through the account change, then reopen from the server.
    this.peopleReloading = true;
    this.cancelTopicCreationPaint();
    this.doc.body.dataset.peopleChecking = 'true';
    this.doc.title = 'Theseus';
    this.win.clearTimeout(this.peopleReloadTimer);
    if (marker?.pending) {
      this.peopleReloadTimer = waitForPeopleSession(this.win, marker, () => this.peopleSessionChanged('marker'));
    } else if (this.doc.visibilityState === 'visible') {
      this.win.location.reload();
    }
  }
  pausePeopleMoves(reason) {
    this.page?.openingRead?.abort(reason);
    this.accountDisplay = null;
    this.topicPreview?.clear();
    this.topicPanels?.close();
    this.cancelTopicCreationPaint();
    this.outline?.clearSnapshot?.();
    this.peopleMoveEpoch++;
    this.confirming?.abort();
    this.dropOpening();
    const owed = this.owed;
    this.owed = null;
    owed?.resolve?.(false);
    this.places?.restore(this.placeOfRun);
  }
  get restoringHistory() { return this.places?.restoring != null; }
  // While a move or a history correction is under way, choices wait on the
  // current run, as they do while a new run is starting.
  get between() { return this.installed && this.feed && (this.moving || this.restoringHistory || this.deferredNavigation || (!this.handles && Boolean(this.page))); }
  showOpening(way) {
    const line = this.doc.getElementById('topic-switch-status');
    const host = line?.parentNode, after = line?.nextSibling;
    const root = this.doc.documentElement;
    const rows = [...(this.doc.getElementById('outline')?.querySelectorAll('a[data-topic-id]') ?? [])]
      .filter(row => row.dataset.topicId === way.target.id);
    // The selected row responds right away. The page and its current-topic
    // semantics keep belonging to the authorized source until admission.
    for (const row of rows) row.setAttribute('data-topic-opening', '');
    root.setAttribute('data-topic-switch-pending', '');
    const source = this.page;
    // The timer, send guard and reconnect warning share one revocable title.
    const opening = this.openingNotice = {
      line, shown: false,
      revoke: () => {
        if (this.openingNotice !== opening || !way.title) return;
        way.title = null;
        if (line && opening.shown) line.textContent = 'Opening topic…';
        if (this.waitingToOpen && !this.owed) this.reconnectingTo(way);
      },
      show: near => {
        opening.shown = true;
        if (!line) return;
        const dialog = near?.closest('dialog[open]');
        if (dialog) near.before(line);
        const title = way.title;
        line.textContent = title && title !== way.target.id && title !== way.target.kind
          ? 'Opening ' + title + '…' : 'Opening topic…';
        line.hidden = Boolean(this.waitingToOpen);
      },
    };
    this.topicPreview?.show(this.handles, rows[0], opening.revoke);
    // After a long wait the existing source draft remains reachable.
    // Reveal the source, including its send guard, before the editor opens.
    const writing = this.doc.getElementById('new-message');
    const resume = () => {
      opening.revoke();
      this.topicPreview?.close();
    };
    writing?.addEventListener?.('click', resume, true);
    const slow = setTimeout(opening.show, 500);
    return () => {
      clearTimeout(slow);
      writing?.removeEventListener?.('click', resume, true);
      if (this.page === source || this.leaving || this.peopleFenced) this.topicPreview?.close();
      if (!this.topicPreview?.arriving) for (const row of rows) row.removeAttribute('data-topic-opening');
      if (line) {
        line.hidden = true;
        line.textContent = '';
        if (host && line.parentNode !== host) host.insertBefore(line, after?.parentNode === host ? after : null);
      }
      if (this.openingNotice === opening) {
        root.removeAttribute('data-topic-switch-pending');
        this.openingNotice = null;
      }
    };
  }
  pausesSend(near) {
    if (!this.openingNotice) return false;
    this.openingNotice.show(near);
    return true;
  }
  // The page's guard said the person may go: true when the move is made in
  // place, false when the caller loads the destination as before. Asked
  // before the run is up, the move waits for it. still: the guard's last look
  // (TopicNavigation.openTarget), asked again where the move is made (decide).
  go(target, still = () => true, title, started = globalThis.performance?.now() ?? 0, noteOpening = null) {
    this.railNameDeparture = null;
    const from = this.route(), popped = this.popping;
    this.popping = null;
    if (this.peopleFenced) return true;
    if (!this.installed || !this.page || !movesInPlace(from, target) ||
        (this.moving && !this.checkingBuild) || (noteOpening?.confirm && !this.build)) return false;
    if (this.checkingBuild || this.restoringHistory || this.deferredNavigation || !this.handles) { this.owe({ go: target, still, title, started, noteOpening }); return true; }
    // Return on a row (the keys, in a rail) keeps the keys there, and so does
    // a click or a tap on a row of the outline, which selected it as the keys
    // would. A press on a row of the right rail, a link in the page, a tap in
    // the phone's drawer, back and forward land on the page reached.
    const at = this.doc?.activeElement ?? null;
    // Where the move began, for what the shell keeps (the outline's drawer opens on the row chosen only while that stands).
    const began = popped ? null : this.by === 'keys' ? at : this.pressed;
    for (const listener of this.listeners) listener.leaving?.(began);
    const timing = noteOpening?.timing ?? (this.win?.performance && ['topic', 'conversation'].includes(target.kind) ? new TopicOpeningTiming('switch', { started }) : null);
    const way = { target, popped, still, title, timing, noteOpening, landing: !popped && ((this.by === 'keys' && inRails(at)) || this.keptByPress(at)) ? 'keys' : 'page', writing: !popped && this.writeTo === routeKey(target) };
    const openingTopicId = openingTopic(target);
    way.keepSource = Boolean(openingTopicId && !target.act && !way.writing && !noteOpening?.confirm);
    // The rail lets the focus go now (its tree no longer holds it), so a key
    // meanwhile rings nothing there, and the phone's drawer, closing, hands it to no button.
    if (way.landing === 'page' && inRails(at)) at.blur();
    if (!this.build) { this.decide(way, null); return true; }
    // The move is under way while the server says which build it serves: what
    // is asked meanwhile waits for it, as it waits for a run on its way. The
    // drawer closes as the move begins, so the page shows meanwhile, and its
    // notice shows if the page stays (updated).
    // Meanwhile the page is between places, not up on the place the address
    // may already name (a back): it is not ready (data-ready) until the run
    // of that place is, or until it stays.
    this.moving = true;
    this.drawer?.close();
    const body = this.doc?.body;
    way.ready = body?.dataset.ready;
    if (!way.keepSource) {
      if (body) delete body.dataset.ready;
    }
    this.checkMove(way);
    return true;
  }
  async checkMove(way) {
    globalThis[Symbol.for('theseus.chatTrace1907')]?.('checkMove');
    // A starred dossier's name can be private even in a readable topic.
    // Neither a slow opening nor a paused Send may display it before admission.
    if (way.target?.message) way.title = null;
    const epoch = this.peopleMoveEpoch;
    this.checkingBuild = true;
    const confirm = way.noteOpening?.confirm;
    const current = () => !this.peopleFenced && epoch === this.peopleMoveEpoch && !this.owed;
    const controller = this.confirming = confirm || way.keepSource ? new AbortController() : null;
    const page = this.page;
    let build, allowed, failure, sourceReads, sourceReadTimer, finishOpening;
    let waitingForBuild = true, sessionLost = false;
    const releaseSource = () => {
      clearTimeout(sourceReadTimer);
      if (this.peopleFenced || epoch !== this.peopleMoveEpoch) sourceReads?.cancel();
      else sourceReads?.release();
      sourceReads = null;
    };
    const buildWait = controller && new AbortController();
    const cancelMove = () => {
      if (this.peopleFenced || epoch !== this.peopleMoveEpoch) releaseSource();
      buildWait.abort();
    };
    controller?.signal.addEventListener('abort', cancelMove, { once: true });
    const watchOpeningIdentity = (opening, snapshot) => {
      if (!way.keepSource || !opening) return;
      const notice = this.openingNotice;
      const fence = () => {
        if (sessionLost || this.page !== page || opening !== this.opening || !current() || controller.signal.aborted) return;
        sessionLost = true;
        this.topicPreview?.clear();
        waitingForBuild = false;
        this.dropOpening();
        controller.abort();
        page?.sessionRefused?.();
      };
      const refused = error => { if (sessionRefused(error)) fence(); };
      // Either response can revoke the current session. A stalled build or a
      // refused destination must not keep the old identity on screen.
      void opening.bootstrap.then(fresh => {
        if (!Object.entries(bindingOf(fresh)).every(([key, value]) => value === opening.binding[key])) fence();
      }, refused);
      void snapshot.catch(error => {
        if (this.openingNotice === notice && this.page === page && current() && !controller.signal.aborted) {
          notice?.revoke();
          this.topicPreview?.clear();
        }
        refused(error);
      });
    };
    try {
      allowed = !confirm || this.mayLeave(way);
      if (allowed) {
        // The displayed run can still be refreshing its rails while we
        // check the destination. Keep its reads behind the opening too.
        const hold = way.noteOpening?.holdSourceReads ??
          (openingTopic(way.target) && !way.writing ? this.handles?.holdSourceReads : null);
        sourceReads = hold?.();
        // Keep the source usable when a read hangs after the build answers.
        if (sourceReads) sourceReadTimer = setTimeout(releaseSource, 5000);
        globalThis[Symbol.for('theseus.chatTrace1907')]?.('snapshot.begin');
        let snapshot = this.prepareOpening(way);
        globalThis[Symbol.for('theseus.chatTrace1907')]?.('snapshot.queued', way.keepSource);
        let opening = this.opening;
        globalThis[Symbol.for('theseus.chatTrace1907')]?.('preview.begin');
        if (way.keepSource && opening) finishOpening = this.showOpening(way);
        globalThis[Symbol.for('theseus.chatTrace1907')]?.('preview.end', Boolean(this.topicPreview?.panel));
        watchOpeningIdentity(opening, snapshot);
        let retried = false;
        const buildCheck = this.waitForBuild(() => {
          retried = true;
          if (!confirm) this.dropOpening();
          releaseSource();
          this.reconnectingTo(this.owed ?? way);
        }, way.timing, () => waitingForBuild);
        // An access refusal can settle a click without a build. Keep the read
        // alive through retries, but require the usual fences for success.
        let refusal;
        if (confirm) snapshot?.catch(error => {
          if (waitingForBuild && !buildWait.signal.aborted && unavailableTopicLink(error) &&
              error.details?.instance_id === opening.binding.instance_id) {
            refusal = error;
            buildWait.abort();
          }
        });
        try {
          build = await waitForRead(buildCheck, buildWait?.signal);
          globalThis[Symbol.for('theseus.chatTrace1907')]?.('build.answer');
        } catch (error) {
          if (!buildWait?.signal.aborted) throw error;
          this.reconnecting(false);
        }
        waitingForBuild = false;
        if (retried) {
          this.dropOpening();
          if (way.keepSource && opening && build === this.build && current() && !controller.signal.aborted) {
            snapshot = this.prepareOpening(way);
            opening = this.opening;
            watchOpeningIdentity(opening, snapshot);
          }
        }
        if (way.keepSource && opening && build === this.build && current() && !controller.signal.aborted) {
          // Admit the topic before replacing the displayed run. The same
          // cancellation also stops a wait for a response that never arrives.
          const [fresh, destination] = await waitForRead(
            Promise.allSettled([opening.bootstrap, snapshot]), controller.signal);
          if (destination.status === 'rejected') throw destination.reason;
          globalThis[Symbol.for('theseus.chatTrace1907')]?.('snapshot.answer');
          if (fresh.status === 'rejected') throw fresh.reason;
          if (fresh.value.build !== this.build) {
            this.dropOpening();
            build = fresh.value.build ?? null;
          }
        }
        if (confirm && !controller.signal.aborted && current()) {
          const prepared = snapshot && opening === this.opening;
          let confirmed = false;
          const checked = refusal || prepared ? async () => {
            if (refusal) throw refusal;
            const answer = await snapshot;
            if (!answer) return null;
            const fresh = await opening.bootstrap.catch(() => null);
            confirmed = build === this.build && fresh?.build === this.build &&
              Object.entries(bindingOf(fresh)).every(([key, value]) => value === opening.binding[key]);
            return confirmed ? answer : null;
          } : null;
          allowed = await confirm(checked, current, controller.signal);
          if (allowed && prepared) {
            opening.authored = true;
            opening.confirmed = confirmed;
          }
        }
      }
    } catch (error) {
      failure = error;
    } finally {
      waitingForBuild = false;
      clearTimeout(sourceReadTimer);
      controller?.signal.removeEventListener('abort', cancelMove);
      this.confirming = null;
      this.checkingBuild = false;
    }
    // The newest choice takes its own guard. A newer history entry owns the address.
    const queuedOpeningHold = this.owed?.noteOpening?.holdSourceReads;
    try {
      if (sessionLost) this.moving = false;
      else if (this.owed) this.stay({ ready: way.ready });
      else if (!current() || !allowed || failure) {
        this.stay(way);
        if (failure && current()) {
          const handles = this.handles;
          reportFailedOpening(way.timing, handles?.api, handles?.bootstrap, failure,
            () => this.page === page && current());
          this.page?.refused?.(failure);
        }
      } else this.decide(way, build);
    } finally {
      globalThis[Symbol.for('theseus.chatTrace1907')]?.('finishOpening.begin');
      finishOpening?.();
      globalThis[Symbol.for('theseus.chatTrace1907')]?.('finishOpening.end');
      if (sessionLost || this.page !== page || this.leaving || this.peopleFenced) sourceReads?.cancel();
      // stay() schedules the queued choice. Give it a turn to hold its
      // source reads before this opening lets them go.
      else if (queuedOpeningHold && sourceReads) queueMicrotask(releaseSource);
      else releaseSource();
    }
  }
  prepareOpening(way) {
    const topicId = openingTopic(way.target), previous = this.handles?.bootstrap;
    const token = this.handles?.api?.token;
    if (this.peopleFenced || way.writing || !topicId || !token || previous?.build !== this.build || !supportsAdmission(previous)) return;
    const api = new Api(token), cancel = new AbortController();
    api.openingTiming = way.timing;
    const options = { signal: cancel.signal };
    const bootstrap = api.bootstrap(options);
    // A pending ordinary move needs the actual failure to distinguish a
    // refused session from an unavailable combined view.
    void bootstrap.catch(() => {});
    const snapshot = readTopicOpening(api, previous, topicId, options, this.forYouDismissals, way.target.message);
    this.opening = {
      route: routeKey(way.target), token, cancel, binding: bindingOf(previous), claimed: false,
      noteOpening: way.noteOpening,
      bootstrap, snapshot: snapshot.catch(() => null),
    };
    return snapshot;
  }
  dropOpening() {
    this.opening?.cancel.abort();
    this.opening = null;
  }
  openingTiming(page) {
    if (!this.win?.performance || page !== this.page || !['topic', 'conversation'].includes(this.begun?.kind)) return null;
    const timing = this.enteringTiming;
    this.enteringTiming = null;
    return timing ?? (this.inPlaceRun ? null : new TopicOpeningTiming('cold'));
  }
  claimOpening(page, route, token) {
    const opening = this.opening;
    if (!this.cachedRun || !route || !opening || opening.claimed || page !== this.page || this.owed ||
        opening.route !== routeKey(route) || opening.token !== token) return null;
    opening.claimed = true;
    const current = () => opening === this.opening && page === this.page && !this.owed &&
      this.doc.querySelector('meta[name="aim-next-session"]')?.content === token;
    const matches = (fresh, binding = opening.binding) => current() && fresh.build === this.build &&
      Object.entries(bindingOf(fresh)).every(([key, value]) => value === binding[key]);
    return {
      bootstrap: opening.bootstrap.then(answer => current() ? answer : null, () => null),
      authored: fresh => opening.confirmed && matches(fresh),
      // Pass the authorized content only into the matching in-place run.
      note: fresh => opening.noteOpening?.token === token && matches(fresh, opening.noteOpening.binding)
        ? opening.noteOpening.source : null,
      snapshot: async fresh => {
        if (!matches(fresh)) return undefined;
        const answer = await opening.snapshot;
        return current() ? answer : undefined;
      },
    };
  }
  reconnectingTo(way) {
    const target = way.target ?? way.open ?? way.go;
    const title = typeof way.title === 'string' ? way.title.trim() : '';
    const named = target && !target.message && !way.popped && title && title !== target.id && title !== target.kind;
    this.reconnecting(true, named ? title : 'The selected page');
  }
  reconnecting(waiting, title) {
    const status = this.doc?.getElementById?.('topic-reconnecting');
    if (!status) return;
    this.waitingToOpen = waiting;
    const opening = this.openingNotice;
    if (opening?.line) opening.line.hidden = waiting || !opening.shown;
    const words = title && 'Reconnecting… ' + title + ' opens when the server is back.';
    // A later retry with no destination must never reuse an earlier title.
    if (!waiting) status.textContent = 'Reconnecting… This page finishes opening when the server is back.';
    else if (words && status.textContent !== words) status.textContent = words;
    // Keep the first-load line until the page can present its own warning.
    if (this.page?.connectionNotice?.(waiting ? words || status.textContent : '')) {
      status.hidden = true;
      return;
    }
    status.hidden = !waiting;
  }
  async waitForBuild(interrupted = () => this.reconnecting(true), timing, wanted = () => true) {
    const epoch = this.peopleMoveEpoch;
    const current = () => wanted() && !this.peopleFenced && epoch === this.peopleMoveEpoch;
    let build = null;
    for (let delay = 250; current(); delay = Math.min(delay * 2, 4000)) {
      const back = this.connectionGate?.();
      if (back) await back;
      if (!current()) break;
      const ended = timing?.read('build');
      try { build = await this.served(); }
      finally { ended?.(); }
      if (!current() || build !== undefined) break;
      interrupted();
      // Try now can shorten the backoff. The normal loop still checks the
      // request gate, current move and server build before continuing.
      const pause = new AbortController();
      this.retryBuild = () => pause.abort();
      try { await this.pause(delay, pause.signal); }
      finally { this.retryBuild = null; }
    }
    if (wanted()) this.reconnecting(false);
    return build;
  }
  // The previous module or its bootstrap could not finish. Confirm contact
  // again before handing this address to the browser.
  async recoverLoad() {
    this.topicPreview?.clear();
    this.cancelTopicCreationPaint();
    if (this.build) {
      this.reconnecting(true);
      await this.waitForBuild();
    }
    this.leave();
  }
  // The server has said which build it serves (null: unread, or a document
  // with no build). The person may have written on while it was read, so the
  // guard's last look is asked again here, just before the move: false, a
  // newer choice took this one's place, and the page stays without a word; a
  // throw, what the guard cleared has changed, and the page stays and says why
  // (page.refused), or on another build says Theseus updated (updated).
  decide(way, build) {
    globalThis[Symbol.for('theseus.chatTrace1907')]?.('decide');
    if (this.peopleFenced) { this.stay(way); return; }
    let why = null;
    try {
      if (!this.mayLeave(way)) { this.stay(way); return; }
    } catch (error) { why = error; }
    if (!why) way.noteOpening?.depart?.();
    if (build !== null && build !== this.build) { this.updated(way, why, build); return; }
    if (!why) { this.proceed(way, build !== null); return; }
    this.stay(way);
    this.page?.refused?.(why);
  }
  mayLeave(way) {
    if (!way.still()) return false;
    this.checkWriting(way.still);
    return true;
  }
  checkWriting(still) {
    // Cover Asks and Notebook writing can be held outside the editor registry.
    if (this.guards.some(holds => holds(still))) throw Error('Keep this page open until your writing and selected images are safely saved, then choose the page again.');
  }
  // The move in place, on this document's own build.
  proceed(way, cached) {
    globalThis[Symbol.for('theseus.chatTrace1907')]?.('proceed', cached);
    this.cancelTopicCreationPaint();
    const { target, popped, landing, writing, timing } = way;
    const newTopic = wayIsTopicCreation(popped, target);
    const enter = () => {
      this.enteringTiming = timing;
      // Home menu actions and draft destinations belong only to the accepted move, never to the
      // URL, a history traversal, or a later visit to the same outcome.
      this.arrivingOutcomeChoice = !popped && target.kind === 'workspace' ? way.noteOpening?.outcomeChoice : null;
      this.arrivingDraft = !popped && target.kind === 'topic' ? way.noteOpening?.draftOpening : null;
      this.arrivalWasPushed = !popped;
      if (!popped) this.places.push(routeHref(target));
      this.landing = newTopic ? null : landing;
      this.writing = writing;
      return this.move(cached);
    };
    if (!newTopic || !cached || !this.doc?.startViewTransition) { enter(); return; }
    // Keep the old paint until startup resolves, or until the reader
    // leaves this arrival. The browser owns the snapshot, never a DOM copy.
    const source = this.page;
    const paint = { interruption: new AbortController(), transition: null };
    this.topicCreationPaint = paint;
    this.doc.documentElement.setAttribute('data-topic-creation-paint', '');
    const update = async () => {
      if (this.page !== source || this.leaving) return;
      try {
        if (this.peopleFenced || this.owed || !this.mayLeave(way)) { this.stay(way); return; }
      } catch (error) {
        this.stay(way);
        this.page?.refused?.(error);
        return;
      }
      const run = this.runs + 1;
      await enter();
      if (this.runs === run && this.topicCreationPaint === paint) await this.page?.started;
    };
    try {
      paint.transition = this.doc.startViewTransition(update);
    } catch {
      this.cancelTopicCreationPaint();
      void update();
      return;
    }
    const release = () => { if (this.topicCreationPaint === paint) this.cancelTopicCreationPaint(); };
    void paint.transition.ready.catch(() => {});
    void paint.transition.finished.then(release, release);
  }
  cancelTopicCreationPaint() {
    const paint = this.topicCreationPaint;
    if (!paint) return;
    this.topicCreationPaint = null;
    this.doc.documentElement.removeAttribute('data-topic-creation-paint');
    paint.interruption.abort(new DOMException('The new topic paint was interrupted.', 'AbortError'));
    paint.transition?.skipTransition();
  }
  waitForTopicCreationView(view) {
    const signal = this.topicCreationPaint?.interruption.signal;
    if (signal) return waitForRead(Promise.resolve(view), signal).catch(error => {
      if (error !== signal.reason) throw error;
    });
  }
  // The server serves another build than this document's: the place loads
  // afresh, as a link loads it, through the browser's own guard. While writing
  // here is not yet safe (a guard holds), or has changed since the guard
  // cleared the move (why), the page stays where it is and says so
  // (page.updated, "Theseus updated" with Reload), so no words are left
  // behind; a back or forward puts the address back.
  updated(way, why = null, build = null) {
    const { target, popped } = way;
    this.confirmBuild(build);
    if (!why && !this.guards.some(holds => holds())) { this.moving = false; this.leave(popped ? null : routeHref(target)); return; }
    this.stay(way);
    void this.prefetchBuild(build);
    this.page?.updated?.(() => this.leave());
  }
  confirmBuild(build) {
    if (typeof build === 'string' && build) this.confirmedBuild = build;
  }
  // A renewed session already knows the server's build. Use that answer
  // while the tab is hidden, without a second read or a foreground reload.
  reloadHiddenBuild() {
    if (!this.build || this.confirmedBuild === this.build || this.doc?.visibilityState !== 'hidden' ||
        !this.handles || this.deferredNavigation || this.moving || this.owed || this.popping || this.restoringHistory ||
        this.peopleFenced || this.leaving || this.guards.some(holds => holds()) ||
        this.backgroundReloadGuards.some(holds => holds()) || hasPendingQuickCreate(this.doc)) return false;
    this.leave();
    return true;
  }
  // The move is not made: the page is up where it was, ready again, a back or
  // forward put back, and what was asked meanwhile is taken up.
  stay({ popped, ready, noteOpening, target }) {
    this.cancelTopicCreationPaint();
    this.dropOpening();
    if (!this.owed) this.outline?.finishTopicArrival?.();
    if (wayIsTopicCreation(popped, target)) this.outline?.finishTopicVisit?.(target.id);
    this.moving = false;
    if (popped) this.refuse(popped);
    if (ready !== undefined) this.doc.body.dataset.ready = ready;
    // A monogram has already switched the list while the build was read.
    // A newer choice or a session change owns the rail now, if either occurred.
    const move = noteOpening?.railMove;
    if (move && !this.peopleFenced && !this.owed) {
      const restored = move.restore();
      if (restored && move.drawerOpen) this.drawer?.open(move.pointer);
    }
    this.settleOwed();
  }
  // A place chosen from what the shell keeps (the outline, the right rail):
  // through the page's own guard, as a link on the page goes. Chosen while a
  // run is on its way, it waits for that run; with no feed page, it loads.
  open(target, title, restore) {
    if (this.peopleFenced) return Promise.resolve(false);
    // Capture the drawer at the press, before editor saves or a queued move.
    const options = restore && { railMove: { restore, drawerOpen: this.drawer?.isOpen(), pointer: this.by === 'pointer' } };
    if (this.page && this.handles && !this.moving && !this.restoringHistory && !this.deferredNavigation)
      return Promise.resolve(this.page.open(target, title, options));
    if (!this.between) { this.leave(routeHref(target)); return Promise.resolve(false); }
    if (options) return new Promise(resolve => this.owe({ open: target, title, options, resolve }));
    return new Promise(resolve => this.owe({ open: target, title, resolve }));
  }
  // The run's guard on leaving: while holds() is true (writing not yet
  // safe), the browser asks the person before the page goes (beforeunload).
  guard(holds) {
    this.guards.push(holds);
    this.win.addEventListener('beforeunload', event => { if (holds()) { event.preventDefault(); event.returnValue = ''; } });
  }
  // This writing can stay on a page that would otherwise reload silently.
  // Explicit navigation still uses the page's normal departure rules.
  guardBackgroundReload(holds) { this.backgroundReloadGuards.push(holds); }
  // The page loads another, href, or itself again with none: every load the
  // page decides goes this way. From the moment it asks, it starts no read
  // (api.mjs depart), so nothing is started in the moment before the browser
  // begins the load; the page it loads reads afresh. While a guard holds, the
  // browser will ask the person, who may stay: then the page reads on as
  // before, so it does not hold its reads. A load stopped after it was asked
  // for leaves the page up, and the page reads again as soon as it is seen to
  // stay (heed).
  leave(href = null, { replace = false } = {}) {
    this.topicPreview?.close();
    if (this.peopleFenced) return;
    const pending = pendingRailNameWrites(this.doc);
    if (pending) {
      const departure = this.railNameDeparture = {};
      void pending.then(() => {
        if (this.railNameDeparture === departure) this.leave(href, { replace });
      });
      return;
    }
    this.railNameDeparture = null;
    this.cancelTopicCreationPaint();
    this.outline?.saveSnapshot?.();
    this.dropOpening();
    if (!this.guards.some(holds => holds())) { this.reads.depart(); this.leaving = true; }
    if (href === null) this.win.location.reload();
    else if (replace) this.win.location.replace(href);
    else this.win.location.assign(href);
  }
  // What says the page stays after asking for a load: a key or a press of the
  // person's on it (the person stopped the load, or chose to stay when asked),
  // or a back or forward it hears (popstate). A key held down from before is
  // none. The page asks for a load when a write is answered, not on a press,
  // so a fresh press in the moment before the browser begins the load would be
  // a coincidence; and Safari on iOS never says the load began (beforeunload).
  heed() {
    const pressed = event => { if (!event.repeat) this.cameBack(); };
    listen(this.win, 'pointerdown', pressed, true); listen(this.win, 'keydown', pressed, true);
  }
  // The page asked for a load and is still here: the person stayed, so it reads again.
  cameBack() { if (!this.leaving) return; this.leaving = false; this.reads.stay(); }
  // The newest ask while no run is up stands for every one before it.
  owe(ask) {
    if (ask.open || ask.go || ask.pop) this.page?.openingRead?.abort();
    this.topicPreview?.close();
    this.cancelTopicCreationPaint();
    this.dropOpening();
    this.confirming?.abort();
    this.owed?.resolve?.(false);
    this.owed = ask;
    if (this.checkingBuild && this.waitingToOpen) {
      this.reconnectingTo(ask);
    }
  }
  // Wait for the browser's own history correction before taking the queue.
  settleOwed() {
    const owed = this.owed;
    if (!owed || this.restoringHistory || this.deferredNavigation) return;
    this.places?.restore(owed.index ?? this.placeOfRun);
    if (this.restoringHistory) return;
    this.owed = null;
    Promise.resolve().then(() => this.settle(owed));
  }
  // The run is up: what was asked meanwhile is done now, through its guard.
  async settle(owed) {
    if (this.peopleFenced) { owed.resolve?.(false); return; }
    if (owed.go) { this.go(owed.go, owed.still, owed.title, owed.started, owed.noteOpening); return; }
    if (owed.open) { owed.resolve(await this.page.open(owed.open, owed.title, owed.options)); return; }
    if (owed.topicView) {
      const { route, ...options } = owed.topicView;
      this.rememberTopicView(route, options);
      return;
    }
    // A back or forward: the address may have moved on from the run's place.
    const to = this.route();
    if (!to) return;
    if (routeKey(to) === this.at) { this.placeOfRun = this.places.index; return; }
    if (!isPlace(to)) { this.leave(); return; }
    await this.arrive(to, { from: this.placeOfRun, to: this.places.index });
  }
  // Back and forward: an entry this page made is reached in place, through
  // the page's guard; one the guard refuses puts the address back. Any other
  // entry loads, as it did before. One that comes while a run is on its way
  // waits for that run, so a quick second back is a move like the first.
  async popstate(event) {
    this.cameBack();
    const said = this.places.popped(event.state), to = this.route();
    if (said.ignore) {
      const refusal = this.returningRefusal;
      this.returningRefusal = null;
      if (!refusal || refusal.page !== this.page || this.peopleFenced || this.leaving) {
        this.settleOwed();
        return;
      }
      this.topicPreview.close();
      this.dropOpening();
      this.arrivalWasPushed = this.writing = false;
      this.landing = null;
      const run = this.runs + 1;
      await this.move(this.cachedRun);
      const source = this.page;
      if (this.runs === run && await source?.started && this.page === source &&
          !this.peopleFenced && !this.leaving && !this.owed) source.refused?.(refusal.error);
      return;
    }
    if (this.peopleFenced) { this.places.restore(this.placeOfRun); return; }
    const sheet = this.railSheet;
    if (sheet && said.to === sheet.back && said.from === sheet.back + 1) {
      // The reply editor can refuse dismissal while it saves a draft.
      if (!await sheet.dismiss() && this.railSheet === sheet) this.refuse(said);
      return;
    }
    if (said.load || !isPlace(to) || !this.installed || !this.feed) { this.leave(); return; }
    if (this.between) { this.owe({ pop: true, index: said.to }); return; }
    if (this.at === routeKey(to) && !this.popping) { this.placeOfRun = said.to; return; }
    await this.arrive(to, said);
  }
  // Give a sheet opened from the drawer a single Back step at the same URL.
  // Other dismissals unwind it through Places so navigation can wait for
  // that traversal, just as it waits for a refused move.
  railSheetHistory(dismiss) {
    const places = this.places, back = places.index;
    places.push(this.win.location.href);
    const sheet = this.railSheet = { back, dismiss };
    return () => {
      if (this.railSheet !== sheet) return;
      this.railSheet = null;
      if (places.index === back + 1) places.restore(back);
    };
  }
  // A back or forward the page did not take: the address goes back, once.
  refuse(said) { if (said.refused) return; said.refused = true; this.places.restore(said.from); }
  async arrive(to, said) {
    const page = this.page;
    this.popping = said;
    try { await page.open(to, 'the page you went back to', { popped: true }); } finally {
      if (this.popping === said) {
        this.popping = null;
        // The same traversal stayed here, so its address returns too.
        if (this.page === page && !this.moving && this.at !== routeKey(to)) this.refuse(said);
      }
    }
  }
  // The run that was the page goes as an unload ends it; the page's parts
  // are put back as index.html drew them; a fresh run reads the new place.
  move(cached) {
    const trace1907 = globalThis[Symbol.for('theseus.chatTrace1907')];
    trace1907?.('move');
    this.moving = true;
    this.peopleChanged = null;
    const page = this.page, scope = this.scope;
    this.page = null; this.handles = null;
    // The place the address now names, so a back before the next run is up is measured from it.
    const route = this.route();
    this.at = route ? routeKey(route) : null;
    trace1907?.('ids.begin');
    const ids = retiredIds(this.doc);
    trace1907?.('ids.end', ids.size);
    const feed1907 = ids.get('messages');
    trace1907?.('outgoing.counts', {
      cards: feed1907?.querySelectorAll('.message-card[data-id]').length,
      replies: feed1907?.querySelectorAll('.reply-stack[data-stack] > .stack-replies .message-card[data-id]').length,
      stacks: feed1907?.querySelectorAll('.reply-stack[data-stack]').length,
      listeners: scope.listeners.length,
    });
    this.topicPanels?.close();
    trace1907?.('retire.begin');
    try { page.retire(ids); } catch (err) { trace1907?.('retire.error', err?.name); }
    trace1907?.('retire.end');
    scope.end(this.win);
    trace1907?.('scope.end');
    // Between runs nothing is the page: a listener a stray piece of the old
    // run adds now is its own and goes at once.
    this.scope = { add: (target, type, listener, options) => queueMicrotask(() => nativeRemove.call(target, type, listener, options)) };
    // The outgoing dossier feed stayed connected through pagehide. Detach
    // its main as a unit before restore mutates the rail beside it. Retired
    // IDs still point into the intact old tree. Restore and preview transfer
    // below stay in this same turn, before the next paint.
    const main = ids.get('main'), feed = ids.get('messages');
    trace1907?.('detach.begin', Boolean(feed?.hidden), Boolean(main?.isConnected));
    if (feed?.hidden && main?.contains(feed)) main.remove();
    trace1907?.('detach.end', Boolean(main?.isConnected));
    const body = this.doc.body;
    for (const name of Object.keys(body.dataset)) if (!(name in this.pristine.dataset)) delete body.dataset[name];
    body.className = this.pristine.className;
    this.doc.title = this.title;
    trace1907?.('restore.begin');
    restore(body, this.pristine);
    trace1907?.('restore.end');
    this.topicPreview?.transfer();
    trace1907?.('transfer.end', Boolean(this.topicPreview?.panel));
    this.drawer.close();
    trace1907?.('scroll.begin');
    this.win.scrollTo(0, 0);
    trace1907?.('scroll.end');
    this.cachedRun = cached;
    this.inPlaceRun = true;
    trace1907?.('import');
    return this.load(++this.runs, cached).then(() => { this.moving = false; }, () => this.recoverLoad());
  }
}

export const shell = new Shell();
