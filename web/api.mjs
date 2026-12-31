import { readCauseLabel } from './read-cause.mjs';
import { SharedReadTiming, timingCall } from './action-timing.mjs';
import { POSITION_FORMAT, offeredPositionFormat, expandPositions } from './dossier-positions.mjs';

const pictureTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const isPictureAttachment = attachment => pictureTypes.has(attachment?.content_type);

const browserAbortWords = /^(?:signal is aborted without reason|the operation was aborted|this operation was aborted)\.?$/i;
const abortWords = error => typeof error === 'string' ? error : error?.message;
export const isReadCancellation = error => error?.name === 'AbortError' ||
  error?.code === 20 || browserAbortWords.test(abortWords(error) ?? '');
const cancelledRead = () => new DOMException('The read was cancelled.', 'AbortError');
function readReason(signal) {
  const reason = signal?.reason;
  if (reason == null || browserAbortWords.test(abortWords(reason) ?? '') ||
      reason?.code === 20 && reason.name !== 'AbortError') return cancelledRead();
  return reason;
}
// An attempt that did not end in an answer the page can use. details is
// Theseus's own answer, when it gave one: it answers every request it reads
// with JSON (server.py _error and send_error), so an attempt without it got no
// answer at all, or one from something in front of Theseus, such as the 502
// with an empty body Tailscale Serve gives while the server restarts
// (docs/tailnet-access.md).
export class AttemptError extends Error {
  constructor(message, status = 0, details = null, options = undefined) {
    super(message, options);
    this.name = 'AttemptError';
    this.recorded = false;
    this.status = status;
    this.details = details;
    // When it failed, and when its attempt began (its maker stamps the start
    // when it knows it), on the clock of what the page knows (contact).
    this.at = this.began = tick();
  }
}

// What the page knows now of Theseus answering it. Every fact is stamped from
// one clock that only goes forward, so which came first is exact.
// - answered: when Theseus last answered: a request it answered (a refusal of
//   its own too, but not of the page's session), the live feed coming up or
//   naming a commit, or the server handing out its session (session-renewal.mjs).
// - live: whether the live feed is up now.
// Whatever depends on these listens (heard) and works its answer out from
// them afresh each time: a connection line (lines.mjs), and what waits on
// Theseus (app.mjs owe).
let clock = 0;
const tick = () => ++clock;
export const contact = { answered: 0, live: false };
const listeners = new Set();
export const heard = listener => { listeners.add(listener); return () => listeners.delete(listener); };
const learned = () => { for (const listener of [...listeners]) listener(); };
// A JSON read error proves contact but cannot clear a failed refresh.
// A successful read or the feed reconnecting can, even before its handler runs.
let refreshed = 0;
export const refreshedAfter = at => refreshed > at;
export function answered(recovered = true) {
  contact.answered = tick();
  if (recovered) refreshed = contact.answered;
  learned();
}
function liveIs(up) {
  contact.live = up;
  if (up) answered(); else learned();
}
// The page's live feed (live.mjs): the one it follows says whether it is up.
let followed = null;
export function follow(live) {
  if (followed === live) return;
  followed = live; doubted = false;
  liveIs(live?.state === 'live');
  live?.listen(event => {
    if (followed !== live) return;
    // A new commit, or the socket's end before or after its first number,
    // settles a doubt (unansweredAttempt), as an answered request does; the
    // down that opening it again says first does not.
    if (event.kind === 'commit' || event.kind === 'refused' || event.state === 'down') doubted = false;
    if (event.kind === 'state') liveIs(event.state === 'live');
    else if (event.kind === 'commit') answered(false);
  });
}
// An attempt that got no answer, when nothing has answered since it began, is
// a reason to doubt a feed that reads live: a socket left half-open (a laptop
// that slept through a restart, a network that dropped before the browser
// noticed) reads live until the browser gives up on it. The page opens its
// feed again, and the new socket says whether it is connected; until it
// answers, it is not. One still out when something answered leaves it alone.
// Each attempt is judged once, from when it began: when it fails with no
// answer (attempted), or when the page gives up waiting on it (Deadline).
// One doubt opens the feed once: until Theseus answers a request, or the
// feed opened again names a new commit, or its socket ends, a later attempt
// with no answer opens nothing more. The new socket's first number says only
// that it is connected, and reads that fail again on it are no reason to
// replace it at once, so a feed is never opened again in a loop. A request
// Theseus answers settles the doubt, so a later drop that leaves the socket
// half-open is doubted afresh, on a quiet instance too.
let doubted = false;
function unansweredAttempt(began) {
  if (away || doubted || !contact.live || contact.answered > began) return;
  followed.reopen();
  doubted = true;
}
// The page has asked the browser to load another page (in-place-navigation.mjs
// leave), and asks Theseus nothing more until it is gone or is seen to stay.
// Safari's engine runs a load a moment after the page asks for it and cancels
// the reads the page started in that moment as the load begins, which can
// lose the load itself: the page that asked stays up at its old address for
// good. The commit of the page's own write is announced in just that moment,
// and the page's lists start their reads for it. So from depart an attempt
// waits, unsent, and one still out that ends meanwhile (the browser cancels
// it as the load begins) waits too, untold. When the page goes, they go with
// it. A load can still be stopped after it is asked for (the person stops it,
// or goes back), and then the page stays (stay): what waited is sent then, and
// one cancelled meanwhile fails as it did, judged as one the page stopped
// itself, since Theseus was not left to answer it. The live feed goes on, and
// a commit it names meanwhile is read once the page stays.
let away = null;
export function depart() {
  if (away) return;
  let release;
  away = { back: new Promise(resolve => { release = resolve; }), release };
}
export function stay() {
  const was = away; away = null;
  was?.release();
}
const stayed = async () => { while (away) await away.back; };
// The attempts out now under each signal, each with when it began: what a
// Deadline gives up on when it passes.
const out = new WeakMap();
const deadlineSignals = new WeakSet();

// Diagnostic history belongs to this page load. It never changes contact,
// retries a request, or stores server text, URLs or the person's writing.
let lastProblem;
const problemListeners = new Set();
export function observeProblems(listener) {
  problemListeners.add(listener);
  if (lastProblem) listener(lastProblem);
  return () => problemListeners.delete(listener);
}
function problem(reason) {
  if (away) return;
  lastProblem = { time: Date.now(), reason };
  for (const listener of problemListeners) listener(lastProblem);
}
function reportAttempt(error) {
  if (error.timedOut) return; // Deadline already reported it, including a nested background deadline.
  if (error.details?.error?.code === 'REQUEST_UNCONFIRMED') problem('Not confirmed');
  else if (error.status === 503 || isBusy(error)) problem('Theseus was busy');
  else if (error.status === 0) problem('No answer from Theseus');
  else if (error.details === null || error.status >= 500) problem('Unexpected reply');
}

// The server refused this page's session, as a restarted server does, before
// Core read the request.
export const sessionRefused = error => error instanceof AttemptError && error.status === 401 &&
  ['SESSION_REQUIRED', 'PERSON_SESSION_REQUIRED'].includes(error.details?.error?.code);
const signInNeeded = (peopleCheck = null) => Object.assign(new AttemptError('Sign in with a passkey.', 401,
  { recorded: false, error: { code: 'PERSON_SESSION_REQUIRED' } }), { beforeDispatch: true, peopleCheck });
// A command owner can reject a stale target before sending the saved operation.
export const commandConflict = (code, message) => Object.assign(new AttemptError(message, 409,
  { recorded: false, error: { code, message } }), { beforeDispatch: true });
// Theseus was not reached: the attempt got no answer of Theseus's own (nothing
// answered, only something in front of it did, or the page stopped waiting:
// Deadline), or the server refused this page's session. A failure a caller put into words of its own carries the
// attempt's error as its cause and is judged by it. The one place a failure is
// known to be about reaching Theseus (lines.mjs).
export const attemptOf = error => {
  for (let at = error, seen = new Set(); typeof at === 'object' && at !== null && !seen.has(at); seen.add(at), at = at.cause) {
    if (at instanceof AttemptError) return at;
  }
  return null;
};
// Session renewal also counts as unreached for existing read owners, but
// only an absent response can close the transport gate.
export const noAnswer = error => attemptOf(error)?.details === null;
export function unreached(error) {
  const at = attemptOf(error);
  return Boolean(at) && (at.details === null || sessionRefused(at));
}
// Theseus answered that it was too busy to take the attempt: a full read or
// request lane, every connection taken, a busy database or authority. The one
// place these codes are known (freshness.mjs readFailure reads them here too).
// A page says a busy Theseus in plain words of its own, never the server's.
const BUSY_CODES = new Set(['SERVER_BUSY', 'DATABASE_BUSY', 'AUTHORITY_BUSY']);
export const busyCode = code => BUSY_CODES.has(code);
// A failure or a receipt that is such an answer: an attempt error's answer, a
// view answer or receipt naming one of the codes, or a failure a caller put into
// words of its own with such an answer as its cause.
export function isBusy(value) {
  for (let at = value, seen = new Set(); typeof at === 'object' && at !== null && !seen.has(at); seen.add(at), at = at.cause) {
    const answer = at.details ?? at;
    if (busyCode(answer.error?.code ?? answer.code)) return true;
  }
  return false;
}
// A change's attempt that ended with no word from Theseus on whether it was
// recorded: no answer of Theseus's own (the connection dropped, an answer that
// could not be read, a wait given up on, or a failure that is no attempt's), or
// its answer that it could not confirm the attempt (REQUEST_UNCONFIRMED). Any
// other answer of Theseus's (a busy lane, a refused session, a refusal before
// Core read it) is that this attempt was not taken. Such a change may have been
// made, so it is never said to be unsaved, and what sends it again sends it as
// it was made, under the same operation: Core answers with what it recorded.
export function unconfirmed(error) {
  const answer = attemptOf(error)?.details;
  return !answer || answer.error?.code === 'REQUEST_UNCONFIRMED';
}
// The wire explanation is for clients. Keep the code for recovery, but
// give both error.message and callers that copy details.error safe words.
// Only describe the visible resource. Never print a path, arguments or an
// operation id, including when an inline reader copies the error itself.
const readSubjects = {
  topic: 'this topic', topic_opening: 'this topic', topic_messages: 'the feed', topic_dossiers: 'the feed',
  topic_unread: 'the feed', message_acts: 'the feed', stack_positions: 'the feed', dossier_moves: 'the feed',
  workspace_topics: 'the sidebar', workspaces: 'the sidebar', workspace_counts: 'the sidebar',
  unfollowed_outcomes: 'the sidebar', outcome_light: 'the sidebar', workspace: 'this outcome', workspace_opening: 'this outcome',
  topic_images: 'the images', topic_files: 'the files', topic_files_by_tag: 'the files',
  topic_links: 'the links', workspace_links: 'the links', topic_links_by_tag: 'the links',
  topic_pages_by_tag: 'the Notebook', dossier_tag_names: 'the tags',
  topic_tools: 'the tools', memory_items: 'the Notebook', memory_current: 'this page', pipeline: 'the pipeline',
  for_you: 'For you', attention: 'For you', workspace_team: 'the team', workspace_members: 'the team',
  actors: 'the team', source: 'this item', changes: 'this page', stars: 'your stars',
};
export function readSubject(name) {
  if (/^(outcome_)?knowledge(?:_|$)/.test(name)) return 'Knowledge';
  return Object.hasOwn(readSubjects, name) ? readSubjects[name] : null;
}
// These labels do not opt a view into displayRead's automatic retries.
const refreshLabels = {
  people: 'People', person: 'this person’s page', person_shared: 'shared items',
  topic_pins: 'pinned messages', wakes: 'agent wakes', topic_pulse: 'this topic’s activity',
  outcome_pulse: 'this outcome’s activity', pipeline_item: 'this item', pipeline_row: 'the pipeline',
  outline_star_pages: 'your stars', conversation: 'the conversation', topic_dossier_counts: 'the feed',
  topic_membership: 'this topic', topic_author_history: 'the message history', source_topics: 'the topics',
  workspace_team_cards: 'the team', health_light: 'Health', health: 'Health', releases: 'the releases',
  editor_state: 'your writing', search: 'the search results', reactions: 'reactions',
};
export const readMessage = name => 'Couldn’t refresh ' + (readSubject(name) ??
  (Object.hasOwn(refreshLabels, name) ? refreshLabels[name] : 'this page')) + '.';
function publicAnswer(body, view) {
  if (body?.error?.code !== 'REQUEST_UNCONFIRMED') return body;
  return { ...body, error: { ...body.error, message: view ? readMessage(view) : 'Theseus couldn’t confirm the request.' } };
}
// What became of a change Core did not commit, from its attempt's failure
// (error) or Core's receipt, as every act on a card says it (stack-feed.mjs):
// 'unreached', no Theseus answered (a lost connection, which lines.mjs says
// while it lasts); 'unconfirmed', Theseus could not confirm it; 'busy' and
// 'restarted', Theseus answered that it took nothing; 'conflict', it changed
// on another tab or device; 'refused', any other refusal, with its own words
// (why). Only an unreached failure is a connection's.
export function notTaken({ error = null, receipt = null }) {
  const plain = words => String(words ?? '').trim().replace(/[.;:]+$/, '');
  if (receipt) {
    if (receipt.status === 'retryable') return { kind: 'busy' };
    return receipt.error?.code === 'REVISION_CONFLICT' ? { kind: 'conflict' } : { kind: 'refused', why: plain(receipt.error?.message) };
  }
  if (isBusy(error)) return { kind: 'busy' };
  if (sessionRefused(attemptOf(error))) return { kind: 'restarted' };
  if (unconfirmed(error)) return { kind: unreached(error) ? 'unreached' : 'unconfirmed' };
  return attemptOf(error)?.details?.error?.code === 'REVISION_CONFLICT' ? { kind: 'conflict' } : { kind: 'refused', why: plain(error?.message) };
}
// Why, in the page's words, for each kind notTaken gives but 'unreached' and 'refused'.
export const NOT_TAKEN = { busy: 'Theseus was busy', restarted: 'Theseus restarted', unconfirmed: 'Theseus could not confirm it', conflict: 'it changed on another tab or device' };
// Something has answered since the failure at at. The clock only goes
// forward, so this stays true: what that failure said is over for good.
export const answeredAfter = (at, { answered } = contact) => answered > at;
// A connection line shows while it says something true now: the page is not
// connected (its live feed is down) and nothing has answered since the failure
// it describes (at).
export const unanswered = (at, facts = contact) => !facts.live && !answeredAfter(at, facts);
// Theseus has answered since the attempt that failed began: what it held up can be done again.
export const answeredSince = error => contact.answered > attemptOf(error).began;
// The connection itself failed: no answer came.
const interrupted = (message, error) => new AttemptError(message, 0, null, { cause: error });
// Reconnect found no server to give this page a session.
export const notAnswering = () => new AttemptError('Theseus is not answering yet. Your writing is kept; this page reconnects when it is back.');

// How long the page waits for Theseus to answer. A wait it gives up on got no
// answer, so the deadline is kept here, beside the rule that says so: when it
// passes it aborts the requests made with its signal and ends the wait with a
// failure of no answer, whether or not what was awaited heard the abort.
// What it gave up on are the attempts out under its signal at that moment:
// each got no answer, and the failure began when the latest of them did, so
// what it held up is done again once Theseus answers after that
// (answeredSince). With none out, Theseus was asked nothing: the failure
// begins as it is made and doubts nothing.
export class Deadline {
  constructor(ms, words, code = undefined) {
    this.at = Date.now() + ms; this.words = words; this.code = code; this.controller = new AbortController();
    deadlineSignals.add(this.signal);
  }
  get signal() { return this.controller.signal; }
  get passed() { return Date.now() >= this.at; }
  failure() {
    for (const attempt of out.get(this.signal) ?? []) this.began = Math.max(this.began ?? attempt.began, attempt.began);
    if (this.began !== undefined) unansweredAttempt(this.began);
    // The resulting fetch abort must not replace this with "No answer".
    if (!this.signal.aborted) problem('Took too long');
    this.controller.abort(new DOMException('The request deadline passed.', 'AbortError'));
    return Object.assign(new AttemptError(this.words, 0, null), { timedOut: true }, this.began === undefined ? {} : { began: this.began }, this.code ? { code: this.code } : {});
  }
  // What the wait settles with, or this deadline's failure once it passes.
  async bound(wait) {
    let timer;
    const passed = new Promise((_, reject) => { timer = setTimeout(() => reject(this.failure()), Math.max(0, this.at - Date.now())); });
    try { return await Promise.race([wait, passed]); } finally { clearTimeout(timer); }
  }
}
// Theseus's JSON answer to a response, or null when what answered was not Theseus.
const answerOf = response => response.json().then(publicAnswer).catch(() => null);
// A rail read can already be queued when the user switches topics.
// Return its wait to the caller so it holds neither a lane nor a rail turn.
class DeferredOpeningRead {
  constructor(holds) { this.waiting = Promise.all(holds); }
  async resume({ signal, whileBusy } = {}) {
    const results = await waitForRead(this.waiting, signal);
    if (results.includes(false) || signal?.aborted || (whileBusy && !whileBusy())) throw readReason(signal);
  }
}

const PEOPLE_CHECKING = Symbol('people identity check in progress');
// Every attempt an Api makes: when it began, and, when Theseus answered it
// (what it asked for, or a refusal of Theseus's own), that it did (contact).
// One that got no answer may say the feed is gone; one the server refused for
// the Api's session is told to whoever holds that session (refused). While it
// is out it is listed under its signal (out). One that ends because its signal
// was aborted was judged already, or is not to be: a Deadline that gave up on
// it judged it from when it began, and one the page stopped itself (a
// foreground read stopping a background one, an image removed) was not left
// to Theseus to answer. While the page is leaving (depart), one waits before
// it begins, and one that fails waits for the page to stay and is not judged.
async function attempted(api, attempt, signal, read = null, quietBusy = false) {
  if (away) await stayed();
  if (read && api.peopleChecking) return PEOPLE_CHECKING;
  if (api.signedOut || api.peopleChecking) throw signInNeeded(api.signedOut ? null : api.peopleCheck);
  const began = clock, entry = { began }, connection = api.connectionFence;
  if (signal) { if (!out.has(signal)) out.set(signal, new Set()); out.get(signal).add(entry); }
  try {
    const result = await attempt();
    if (result !== PEOPLE_CHECKING && !(result instanceof DeferredOpeningRead)) {
      if (!quietBusy && !signal?.aborted && busyCode(result?.error?.code)) problem('Theseus was busy');
      doubted = false; answered(Boolean(read && !result?.error)); api.connectionAnswered?.(result, connection);
    }
    return result;
  }
  catch (error) {
    if (error?.beforeDispatch) throw error;
    if (error instanceof AttemptError) {
      if (away || signal?.aborted) error.cancelled = true;
      else if (!quietBusy || !isBusy(error)) reportAttempt(error);
    }
    if (away) { out.get(signal)?.delete(entry); await stayed(); if (error instanceof AttemptError) error.began = began; throw error; }
    if (read && sessionRefused(error) && api.canRetryPeopleRead(read)) throw error;
    if (error instanceof AttemptError) {
      error.began = began;
      if (!unreached(error)) { doubted = false; answered(false); }
      else {
        // Retire a half-open socket under the refused session, but close
        // the hold first. Its foreground read can join renewal independently.
        if (sessionRefused(error)) error.renewal = api.refused(error);
        if (!signal?.aborted && contact.answered <= began) {
          unansweredAttempt(began);
          if (noAnswer(error)) api.connectionMissed?.();
        }
      }
    }
    throw error;
  } finally { out.get(signal)?.delete(entry); }
}

// Count actual transports, including their wait on the server. Reserve room
// for overlapping work without sending past the server's bounded queue.
function readLane(limit, defer) {
  const waiting = [];
  let active = 0, activeBatch = null;
  const drain = () => {
    while (active < limit && waiting.length) {
      // A queued restore batch waits for the previous work to settle. Its
      // reads can then occupy the lane together without competing for slots.
      const first = waiting[0];
      if (active && first.batch && first.batch !== activeBatch) return;
      waiting.shift().start();
    }
  };
  return (job, signal, batch = null) => new Promise((resolve, reject) => {
    let started = false;
    const aborted = () => {
      if (started) return;
      const at = waiting.indexOf(ticket);
      if (at >= 0) waiting.splice(at, 1);
      reject(readReason(signal));
      drain();
    };
    const start = () => {
      signal?.removeEventListener('abort', aborted);
      if (signal?.aborted) { aborted(); return; }
      if (!active) activeBatch = batch;
      started = true;
      active++;
      // Foreground jobs may have waited inside attempted(). Background jobs
      // enter attempted() on grant, where departure is already checked.
      const response = defer ? Promise.resolve().then(stayed).then(job) : job();
      response.then(resolve, reject).finally(() => {
        if (!--active) activeBatch = null;
        drain();
      });
    };
    const ticket = { start, batch };
    if (signal?.aborted) { aborted(); return; }
    signal?.addEventListener('abort', aborted, { once: true });
    waiting.push(ticket);
    drain();
  });
}

// Leave spare places in the foreground server queue. Background reads can
// occupy one active place and two waiters.
const foregroundRead = readLane(4, true);
const backgroundRead = readLane(3, false);
const BACKGROUND_TRANSPORT_MS = 20_000;

function boundBackgroundTransport(send, callerSignal) {
  if (callerSignal?.aborted) return Promise.reject(readReason(callerSignal));
  const deadline = new Deadline(BACKGROUND_TRANSPORT_MS, 'Updates are taking longer than usual.');
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  return deadline.bound(send(signal));
}

const BUSY_BACKOFF_MS = [250, 750, 1500];
function orderedViewArgs(_key, value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(name => [name, value[name]])) : value;
}
function busyPause(ms, signal) {
  return new Promise((resolve, reject) => {
    const cancelled = () => {
      clearTimeout(timer); signal?.removeEventListener('abort', cancelled);
      reject(readReason(signal));
    };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', cancelled); resolve(); }, ms);
    signal?.addEventListener('abort', cancelled, { once: true });
    if (signal?.aborted) cancelled();
  });
}

// Start a fresh bounded read after admission refused the previous one. Sleep
// outside the read slot so another visible read can go in the meantime.
export async function repeatBusyRead(read, current, cancelled = () => new DOMException('The read was cancelled.', 'AbortError')) {
  for (let delay = 350; current(); delay = Math.min(delay * 2, 5000)) {
    try { return await read(); }
    catch (error) { if (!isBusy(error)) throw error; }
    await busyPause(delay + Math.random() * 100);
  }
  throw cancelled();
}

export function waitForRead(wait, signal) {
  if (!signal) return wait;
  const cancelled = () => readReason(signal);
  if (signal.aborted) return Promise.reject(cancelled());
  let abort;
  const cancellation = new Promise((_, reject) => {
    abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([wait, cancellation]).finally(() => signal.removeEventListener('abort', abort));
}

// Waiting for the shared session must not keep a retired action alive.
export async function waitForConnection(ready, options, error) {
  if (!await waitForRead(ready, options?.signal)) {
    // A closed gate before dispatch has no operation for Core to confirm.
    throw error ?? Object.assign(notAnswering(), { beforeDispatch: true });
  }
  if (options?.whileBusy?.() === false) throw new DOMException('The request was cancelled.', 'AbortError');
}

const openingBackgroundViews = new Set([
  'health_light', 'attention', 'conversation', 'memory_items', 'changes', 'actors', 'pipeline_row', 'marks',
  'outcome_light', 'workspace_members', 'pipeline', 'topic_open_dossiers', 'topic_open_dossiers_by_tag',
  'workspace_counts', 'workspace_topics', 'outline_star_pages', 'topic_dossier_counts', 'dossier_topic_tags',
  'people', 'capabilities', 'coming_up', 'for_you', 'colors', 'topic_pulse', 'topic_links',
  'topic_pins', 'topic_unread', 'wakes', 'stars', 'dossier_moves', 'message_acts',
]);

export class Api {
  constructor(token, fetcher = globalThis.fetch.bind(globalThis), pause = busyPause) {
    this.token = token;
    this.fetcher = fetcher;
    this.pause = pause;
    this.positionFormat = null;
    this.formatRead = 0;
    this.peopleCheck = null;
    this.peopleCheckVersion = 0;
    this.viewsInFlight = new Map();
    this.viewVersion = 0;
    // Told when the server refused this Api's session, as a restarted server
    // does: the page renews its session then (app.mjs).
    this.refused = () => {};
  }

  get peopleChecking() { return this.peopleCheck !== null; }
  set peopleChecking(checking) {
    if (checking === this.peopleChecking) return;
    if (checking) {
      let resume;
      const ready = new Promise(resolve => { resume = resolve; });
      this.peopleCheckVersion++;
      this.invalidateViews();
      this.peopleCheck = { ready, resume, version: this.peopleCheckVersion };
    } else {
      const check = this.peopleCheck;
      this.peopleCheck = null;
      check.resume();
    }
  }

  async waitForPeople(signal) {
    const cancelled = () => readReason(signal);
    while (this.peopleCheck && !this.signedOut) {
      await waitForRead(this.peopleCheck.ready, signal);
    }
    if (signal?.aborted) throw cancelled();
    if (this.signedOut) throw signInNeeded();
  }

  rememberPeopleRead(read) {
    if (read) Object.assign(read, { token: this.token, check: this.peopleCheckVersion });
  }

  canRetryPeopleRead(read) {
    // Refusals can arrive after the fence is down. The dispatched bearer and
    // check version say whether that refusal belongs to the confirmed session.
    return !this.signedOut && read.check !== undefined && (this.peopleChecking ||
      (read.check < this.peopleCheckVersion && read.token !== this.token));
  }

  async confirmedPeopleRead(send, signal) {
    const read = {};
    let answer;
    try { answer = await send(read); }
    catch (error) {
      if (!sessionRefused(error) || !this.canRetryPeopleRead(read)) throw error;
      await this.waitForPeople(signal);
      answer = await send(read);
    }
    return this.acceptPeopleRead(answer, signal);
  }

  request(path, data, options, sharedRead) {
    const read = path === '/api/view' || path === '/api/bootstrap';
    const foreground = read && options?.readClass !== 'background';
    // Existing background reads can confirm HTTP recovery if the socket alone fails.
    const connectionManaged = path === '/api/command' || path === '/api/view' && foreground;
    // A held receipt has a bounded read per connection. Its owner waits
    // between connections, outside that read's deadline.
    const heldReceipt = foreground && data?.name === 'operation' && options?.heldReceipt;
    const signal = options?.signal;
    let observation;
    const send = async (reading = null, replay = true) => {
      const opening = connectionManaged && this.connectionGate?.();
      if (opening && heldReceipt) throw Object.assign(notAnswering(), { reconnect: opening });
      if (opening) await waitForConnection(opening, options);
      if (reading && this.peopleChecking) await this.waitForPeople(options?.signal);
      timingCall(options?.timing, 'mark', 'api_queue');
      const admitted = timingCall(options?.timing, 'span', 'api_queue');
      const attempt = () => attempted(this, () => {
        const job = () => {
          admitted?.();
          if (reading && this.peopleChecking) return PEOPLE_CHECKING;
          if (path === '/api/view') {
            const deferred = this.deferredOpeningRead(data.name, data.args, options);
            if (deferred) return deferred;
          }
          if (path === '/api/command') options?.beforeCommand?.();
          // Recheck the reader on reconnect and each busy retry without
          // opting the command into whileBusy's continuing retry policy.
          if (!read && data.kind === 'topic.read_through' && options?.automaticRead && !options.automaticRead())
            throw new DOMException('The sighting was cancelled.', 'AbortError');
          if (read && !foreground && options?.whileBusy && !options.whileBusy())
            throw new DOMException('The read was cancelled.', 'AbortError');
          this.rememberPeopleRead(reading);
          return read && !foreground
            ? boundBackgroundTransport(signal => this.attempt(path, data, { ...options, signal }, observation), signal)
            : this.attempt(path, data, options, observation);
        };
        return foreground ? foregroundRead(job, options?.signal) : job();
      }, options?.signal, reading, options?.quietBusy);
      // A rail turn covers one dispatch, including admission. Neither the
      // reconnect wait nor a busy retry delay owns the shared rail queue.
      const dispatch = read && !foreground ? () => backgroundRead(attempt, signal, options?.batch) : attempt;
      let answer;
      try { answer = await (read && options?.readTurn ? options.readTurn(dispatch) : dispatch()); }
      catch (error) {
        // Only a local gate can say the command never left this page. Keep
        // the hold inside this busy attempt so it cannot reset the backoff.
        if (path === '/api/command' && replay && options?.waitForReader && error?.beforeDispatch &&
            error.peopleCheck && error.details?.error?.code === 'PERSON_SESSION_REQUIRED') {
          await options.waitForReader(error.peopleCheck);
          return send(null, false);
        }
        if (heldReceipt) {
          if (noAnswer(error)) error.reconnect = this.connectionGate?.();
          throw error;
        }
        // A first topic read hands a refused session straight back to the page.
        if (options?.retryBusy === 'opening' && sessionRefused(error)) throw error;
        if (replay && foreground && sessionRefused(error) && error.renewal) {
          await waitForConnection(error.renewal, options, error);
          if (reading.token === this.token) throw error;
          return send(reading, false);
        }
        // The reply journal reconciles its own operations. Reconnecting
        // must not redeliver an interrupted publication behind its back.
        const back = replay && !options?.journaledSend && connectionManaged && !signal?.aborted && noAnswer(error) && this.connectionGate?.();
        if (!back) throw error;
        // Receipt checks own interrupted commands. Pass the exact gap back
        // to run() so recovery cannot race the saved transport replay.
        if (!read && this.commandChecks?.checksReceipt?.(data, options)) {
          error.reconnect = back;
          throw error;
        }
        await waitForConnection(back, options, error);
        return send(reading, false);
      }
      if (answer instanceof DeferredOpeningRead) {
        await answer.resume(options);
        return send(reading, replay);
      }
      // A private read queued before the check must yield its foreground slot to confirmation.
      return answer === PEOPLE_CHECKING ? send(reading, replay) : answer;
    };
    // A background projection with its own retry timer owns busy replies too.
    const retryBusyRead = !foreground && options?.retryBusy === false ? send
      : reading => this.retryBusy(() => send(reading), options?.signal, options?.timing, {
        read: true, current: options?.whileBusy, bounded: options?.retryBusy === 'opening', observation,
      });
    // A background request may serve a foreground retry that joins after
    // dispatch. Keep its actual counts available without recording a row yet.
    const openingTiming = this.openingTiming;
    if (read && openingTiming && !openingTiming.finished &&
        (foreground || options?.openingRetry || sharedRead && readSubject(data.name))) {
      observation = openingTiming.transportRead?.(path === '/api/bootstrap' ? 'bootstrap' : data.name,
        options?.openingTrigger, foreground, options?.openingRetry);
      if (sharedRead) sharedRead.opening = observation;
    }
    const starEnded = path === '/api/view' && this.openingTiming?.starRequest?.(data.name);
    const answer = read ? this.confirmedPeopleRead(retryBusyRead, options?.signal) : send();
    const timed = observation ? answer.finally(observation.end) : answer;
    return starEnded ? timed.finally(starEnded) : timed;
  }
  acceptPeopleRead(answer, signal) {
    if (this.signedOut) throw signInNeeded();
    if (this.peopleChecking) return this.waitForPeople(signal).then(() => this.acceptPeopleRead(answer, signal));
    return answer;
  }
  async attempt(path, data, { signal, readClass, readCause, timing, passiveSession, reader, placeSent, journaledSend, draftEcho } = {}, observation) {
    const view = path === '/api/view' && data.name !== 'operation' ? data.name : null;
    if (this.signedOut || this.peopleChecking) throw signInNeeded(this.signedOut ? null : this.peopleCheck);
    const read = path === '/api/view' || path === '/api/bootstrap';
    const background = readClass === 'background' && read;
    const receive = operation => {
      if (!background || !signal) return operation();
      signal.throwIfAborted();
      // Dispatch under the session checked by the lane before yielding.
      const pending = operation();
      if (signal.aborted) {
        Promise.resolve(pending).catch(() => {});
        signal.throwIfAborted();
      }
      return waitForRead(pending, signal);
    };
    const request = timingCall(timing, 'requestId'), operation = data?.operation_id ?? null;
    timingCall(timing, 'link', operation);
    timingCall(timing, 'count', 'requests');
    const call = path === '/api/view' ? data.name : path === '/api/command' ? data.kind : undefined;
    const fields = { request: request ?? null, operation };
    // Only this opaque identity may match a ResourceTiming entry. No URL is recorded.
    const tagged = request && timingCall(timing, 'wantsResourceTag') !== false;
    const url = tagged ? path + '?__aim_timing=' + encodeURIComponent(request) : path;
    if (path === '/api/view') timingCall(timing, 'mark', 'followup_read', fields);
    timingCall(timing, 'mark', 'fetch_dispatch', { ...fields, call });
    if (path === '/api/view') this.openingTiming?.starAttempt?.(data.name);
    let response;
    try {
      response = await receive(() => {
        observation?.dispatch();
        return this.fetcher(url, {
          method: data === undefined ? 'GET' : 'POST',
          credentials: 'same-origin', cache: 'no-store',
          headers: { Authorization: `Bearer ${this.token}`, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(path === '/api/command' && placeSent && journaledSend && data.kind === 'message.send' && !('for_actor' in data)
              ? { 'X-AIM-Send-Placement': '1' } : {}),
            ...(draftEcho && path === '/api/command' && data.kind === 'draft.save' ? { 'X-AIM-Draft-Echo': '1' } : {}),
            ...(path === '/api/bootstrap' && passiveSession ? { 'X-AIM-Session-Check': 'passive' } : {}),
            ...(read ? { 'X-AIM-Read-Cause': readCauseLabel(data, readCause) } : {}),
            ...(read && readClass ? { 'X-AIM-Read-Class': readClass } : {}) },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
          ...(signal ? { signal } : {}),
        });
      });
    } catch (error) {
      if (!signal?.aborted && !isReadCancellation(error)) observation?.failure('failed');
      const failure = interrupted(view ? readMessage(view) : 'Connection interrupted. Confirmation is unknown; your writing is kept.', error);
      if (view) failure.view = view;
      throw failure;
    }
    timingCall(timing, 'mark', 'response_headers', fields);
    try {
      const header = response.headers?.get?.('Server-Timing') ?? '';
      for (const [metric, name] of [['aim_admission', 'server_admission'], ['aim_store', 'server_store']]) {
        const match = header.match(new RegExp('(?:^|,\\s*)' + metric + ';dur=([0-9]+(?:\\.[0-9]+)?)(?=\\s*(?:[,;]|$))'));
        if (!match) continue;
        const duration = Number(match[1]);
        if (!Number.isFinite(duration)) continue;
        timingCall(timing, 'mark', name, { ...fields, clock: 'server', at_ms: 0, duration_ms: duration });
        if (duration <= 3600000) observation?.server(metric, duration);
      }
    } catch { /* Optional observations cannot refuse an action. */ }
    let body;
    try { body = await receive(() => response.json()); } catch (error) {
      if (!signal?.aborted && !isReadCancellation(error)) observation?.failure('failed');
      const failure = new AttemptError(view ? readMessage(view) : 'Theseus returned an unreadable response. Confirmation is unknown.', response.status, null, { cause: error });
      if (view) failure.view = view;
      throw failure;
    }
    timingCall(timing, 'mark', 'response_decoded', fields);
    try {
      const exact = tagged && globalThis.performance?.getEntriesByName?.(new URL(url, globalThis.location?.href).href, 'resource');
      if (exact?.length === 1 && exact[0].requestStart > 0 && exact[0].fetchStart > 0)
        timingCall(timing, 'mark', 'resource_stall', { ...fields, duration_ms: Math.max(0, exact[0].requestStart - exact[0].fetchStart) });
    } catch { /* Missing/evicted entries are unavailable, never estimated. */ }
    body = publicAnswer(body, view);
    if (body?.error?.code === 'RESYNC_REQUIRED') this.live?.cancelDraft();
    const code = body?.error?.code;
    if (observation && !signal?.aborted) {
      if (busyCode(code)) observation.busy(code);
      else if (code === 'REQUEST_UNCONFIRMED' || response.status >= 500) observation.failure('failed');
      else if (!response.ok || body?.error) observation.failure('refused');
      else if (view === 'topic_opening') {
        try { observation.openingCache?.(response.headers?.get?.('X-AIM-Opening-Cache')); }
        catch { /* Optional observations cannot refuse a read. */ }
      }
    }
    // A busy view can also be a JSON answer with HTTP 200. Reader page
    // validation must not mistake it for a malformed page or a lost draft.
    if (!response.ok || reader && view && busyCode(body?.error?.code) ||
        (path === '/api/command' || view) && body?.error?.code === 'REQUEST_UNCONFIRMED') {
      const error = new AttemptError(body?.error?.message ?? `This connection attempt was refused (${response.status}).`, response.status, body);
      if (view) error.view = view;
      throw error;
    }
    return body;
  }

  adoptReadFormats(answer) {
    ++this.formatRead;
    this.positionFormat = answer?.instance_id && answer.actor && !answer.error ? offeredPositionFormat(answer) : null;
  }
  bootstrap(options) {
    const token = this.token, read = ++this.formatRead;
    return this.request('/api/bootstrap', undefined, options).then(answer => {
      if (this.token === token && read === this.formatRead) this.adoptReadFormats(answer);
      return answer;
    });
  }
  command(envelope, options) {
    const saved = JSON.parse(JSON.stringify(envelope));
    const changesContent = saved.kind !== 'performance.record';
    if (changesContent) this.invalidateViews();
    const repeatDraft = saved.kind === 'draft.save' && saved.args?.source_ref?.kind === 'message' &&
      saved.expected?.draft_revision > 0 && typeof saved.args.body === 'string' && saved.args.body.trim() &&
      !saved.args.attachments?.length && !('for_actor' in saved);
    const dispatch = () => repeatDraft && this.live
      ? this.saveDraft(saved, options) : this.request('/api/command', saved, options);
    // The Notebook journal has already spent its one automatic retry.
    // Let CommandChecks look up a lost reply, but suppress both the busy
    // loop and the transport's own replay after a reconnect.
    const send = saved.kind === 'memory.revise' && options?.notebookSave === 'reload'
      ? () => this.request('/api/command', saved, { ...options, journaledSend: true })
      : () => this.retryBusy(dispatch, options?.signal, options?.timing,
        { current: options?.whileBusy, bounded: options?.boundedBusy });
    const result = changesContent && !options?.journaledSend && this.commandChecks ? this.commandChecks.run(saved, send, options) : send();
    return result.finally(() => { if (changesContent) this.invalidateViews(); });
  }
  async saveDraft(saved, options) {
    const finish = this.live.beginDraft();
    let seq;
    try {
      const answer = await this.request('/api/command', saved, { ...options, draftEcho: Boolean(finish) });
      if (!answer || !Object.hasOwn(answer, 'reply_commit_seq')) return answer;
      // Neither the recovery journal nor command checks may retain this
      // one-response hint. Replayed operations return only the receipt.
      const { reply_commit_seq, ...receipt } = answer;
      if (receipt.kind === saved.kind && receipt.instance_id === saved.instance_id && receipt.operation_id === saved.operation_id &&
          receipt.status === 'committed' && receipt.recorded === true && !receipt.error &&
          receipt.result && receipt.result.draft_id === saved.target?.draft_id && receipt.result.generation === saved.args.generation &&
          receipt.result.draft_revision === saved.expected.draft_revision + 1) seq = reply_commit_seq;
      return receipt;
    } finally {
      if (finish) queueMicrotask(() => finish(seq));
    }
  }
  // Readers already waiting may finish. A new reader must not join a view
  // sent before a write or before the page heard about a relevant commit.
  invalidateViews() { this.viewVersion++; this.viewsInFlight.clear(); }

  holdOpeningReads() {
    const holds = this.openingReadHolds ??= new Set();
    let resolve;
    const waiting = new Promise(done => { resolve = done; });
    holds.add(waiting);
    return { waiting, finish: allowed => { holds.delete(waiting); resolve(allowed); } };
  }

  deferredOpeningRead(name, args, options) {
    const holds = this.openingReadHolds;
    if (!holds?.size) return null;
    // A direct conversation still needs its initial transcript to paint.
    // A supplemental dossier page can wait for the admitted previews.
    // Link labels and reply hints are optional. The same foreground views
    // can authorize a landing or a Send and must still run immediately.
    const secondary = options?.readClass === 'background' &&
      ['workspace', 'source', 'stack_positions', 'topic', 'id_links', 'reply_destination'].includes(name);
    return secondary || openingBackgroundViews.has(name) || (name === 'topic_messages' && args?.dossier_id)
      ? new DeferredOpeningRead(holds) : null;
  }

  view(name, args = {}, options) {
    const deferred = this.deferredOpeningRead(name, args, options);
    if (deferred) return deferred.resume(options).then(() => this.view(name, args, options));
    const positions = name === 'topic_messages' || name === 'stack_positions';
    const query = positions && this.positionFormat === POSITION_FORMAT && !Object.prototype.hasOwnProperty.call(args, 'position_format')
      ? { ...args, position_format: POSITION_FORMAT } : args;
    const { signal, timing, whileBusy, readClass, openingTrigger, openingRetry, batch } = options ?? {};
    const data = { name, args: query };
    const observingTeam = name === 'workspace_team';
    const opening = options?.retryBusy === 'opening';
    if (opening && whileBusy && !whileBusy()) return Promise.reject(readReason(signal));
    // Only opening reads can share a bounded retry across distinct owners.
    const read = (timing && !observingTeam) || (whileBusy && !opening) || options?.retryBusy === false || options?.readTurn || batch || deadlineSignals.has(signal) || signal?.aborted || this.signedOut
      ? this.request('/api/view', data, options)
      : this.shareView(data, readClass, signal, openingTrigger, timing, opening ? { current: whileBusy } : null, options?.readCause, openingRetry);
    if (name === 'operation' && this.commandChecks) return read.then(answer => {
      this.commandChecks.observe(args.operation_id, answer, args);
      return answer;
    });
    return positions ? read.then(expandPositions) : read;
  }

  shareView(data, readClass, signal, openingTrigger, timing, owner, readCause, openingRetry) {
    // The first reader labels the shared request. A different cause must still join it.
    const key = JSON.stringify([this.peopleCheckVersion, this.token, readClass || 'foreground', data, Boolean(owner)], orderedViewArgs);
    let flight = this.viewsInFlight.get(key);
    if (!flight) {
      const controller = new AbortController();
      const forget = () => { if (this.viewsInFlight.get(key) === next) this.viewsInFlight.delete(key); };
      const observation = data.name === 'workspace_team' ? new SharedReadTiming() : null;
      // Register the first reader before request checks ownership synchronously.
      const owners = owner ? new Set([owner]) : null;
      const next = { controller, forget, readers: 0, settled: false, observation, owners };
      next.answer = this.request('/api/view', data, {
        ...(owners && { retryBusy: 'opening', whileBusy: () => [...owners].some(o => !o.current || o.current()) }),
        readClass, readCause, openingTrigger, openingRetry, signal: controller.signal, timing: observation,
      }, next).finally(() => {
        next.settled = true;
        forget();
      });
      this.viewsInFlight.set(key, next);
      flight = next;
    } else flight.opening?.observeRetry(openingRetry);
    flight.owners?.add(owner);
    flight.readers++;
    return new Promise((resolve, reject) => {
      let waiting = true;
      const finish = () => {
        if (!waiting) return false;
        waiting = false;
        signal?.removeEventListener('abort', abort);
        flight.owners?.delete(owner);
        if (--flight.readers === 0 && !flight.settled) {
          flight.forget();
          flight.controller.abort(cancelledRead());
        }
        return true;
      };
      const abort = () => {
        if (waiting && flight.readers === 1 && !flight.settled) {
          // The last reader gets the transport's normal cancellation result,
          // including an AttemptError for an interrupted response body.
          flight.forget();
          flight.controller.abort(readReason(signal));
        } else if (finish()) reject(readReason(signal));
      };
      signal?.addEventListener('abort', abort, { once: true });
      flight.answer.then(answer => {
        if (!finish()) return;
        if (timing) timingCall(flight.observation, 'apply', timing);
        if (owner?.current && !owner.current()) return reject(readReason(signal));
        resolve(flight.readers ? structuredClone(answer) : answer);
      }, error => {
        if (!finish()) return;
        if (timing) timingCall(flight.observation, 'apply', timing);
        reject(error);
      });
    });
  }

  upload(envelope, blob, options) {
    const saved = JSON.parse(JSON.stringify(envelope));
    this.invalidateViews();
    const send = async () => {
      const opening = this.connectionGate?.();
      if (opening) await waitForConnection(opening, options);
      return attempted(this, () => this.sendUpload(saved, blob, options), options?.signal);
    };
    const publish = () => this.retryBusy(send, options?.signal, options?.timing, { current: options?.whileBusy });
    const result = this.commandChecks ? this.commandChecks.run(saved, publish, options) : publish();
    return result.finally(() => this.invalidateViews());
  }

  async retryBusy(send, signal, timing, { current, read = false, bounded = false, observation } = {}) {
    const pause = async ms => {
      timingCall(timing, 'count', 'retries');
      const done = timingCall(timing, 'span', 'api_busy_wait');
      const observed = observation?.wait();
      try { await this.pause(ms, signal); }
      finally { done?.(); observed?.(); }
    };
    // A busy read can go again for its owner. A write requires a definite
    // unrecorded refusal for this delivery of the saved operation.
    const retryable = answer => isBusy(answer) && (answer?.recorded === false || Boolean(read && current));
    for (let retry = 0; ; retry++) {
      if (signal?.aborted || current && !current()) {
        if (read) throw readReason(signal);
        throw signal?.reason ?? new DOMException('The request was cancelled.', 'AbortError');
      }
      const delay = BUSY_BACKOFF_MS[retry] ?? (current && !bounded ? 3000 + Math.random() * 1000 : null);
      let receipt;
      try { receipt = await send(); }
      catch (error) {
        if (!retryable(error?.details) || delay === null) throw error;
        await pause(delay);
        continue;
      }
      if (!retryable(receipt) || delay === null) return receipt;
      await pause(delay);
    }
  }
  async sendUpload(envelope, blob, { signal } = {}) {
    const command = JSON.stringify(envelope).replace(/[\u007f-\uffff]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
    let response;
    try {
      response = await this.fetcher('/api/media/upload', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/octet-stream', 'X-AIM-Command': command },
        body: blob, ...(signal ? { signal } : {}),
      });
    } catch (error) { throw interrupted('Connection interrupted. Image confirmation is unknown.', error); }
    let body;
    try { body = await response.json(); }
    catch (error) { throw new AttemptError('Image confirmation is unreadable.', response.status, null, { cause: error }); }
    body = publicAnswer(body);
    if (!response.ok || body?.error?.code === 'REQUEST_UNCONFIRMED')
      throw new AttemptError(body?.error?.message ?? 'Image upload was refused.', response.status, body);
    return body;
  }

  media(instanceId, attachment, sourceRef, options) {
    // Capture this visit before an identity wait can outlive its cancellation.
    // A new hold may also begin during that wait, so recheck at dispatch.
    if (options?.readClass === 'background' && this.openingReadHolds?.size)
      return new DeferredOpeningRead(this.openingReadHolds).resume(options)
        .then(() => this.media(instanceId, attachment, sourceRef, options));
    const send = async reading => {
      if (this.peopleChecking) await this.waitForPeople(options?.signal);
      const answer = await attempted(this, () => {
        // An observed thumbnail may become visible on the first layout.
        // Check at dispatch, after any session or departure wait.
        if (options?.readClass === 'background' && this.openingReadHolds?.size)
          return new DeferredOpeningRead(this.openingReadHolds);
        this.rememberPeopleRead(reading);
        return this.readMedia(instanceId, attachment, sourceRef, options);
      }, options?.signal, reading);
      if (answer instanceof DeferredOpeningRead) {
        await answer.resume(options);
        return send(reading);
      }
      return answer === PEOPLE_CHECKING ? send(reading) : answer;
    };
    return this.confirmedPeopleRead(send, options?.signal);
  }
  // A caller that had to read the file's type first passes the tab it opened on the press. A phone blocks a later one.
  openPdfPreview(instanceId, attachment, sourceRef, doc, opened = null) {
    if (this.signedOut || this.peopleChecking) throw signInNeeded();
    const tab = opened ?? doc.defaultView.open('about:blank', '_blank');
    if (!tab) throw Error('Allow pop-ups to open the PDF.');
    try {
      tab.opener = null;
      const preview = tab.document;
      // Keep the origin on this same-origin form navigation. The main page
      // and the PDF response keep their existing no-referrer policy.
      const referrer = preview.createElement('meta');
      referrer.name = 'referrer';
      referrer.content = 'same-origin';
      preview.head.append(referrer);
      const form = preview.createElement('form');
      form.method = 'POST';
      form.action = new URL('/api/media/pdf-preview', doc.location.href).href;
      form.autocomplete = 'off';
      const source = sourceRef.kind === 'memory'
        ? { page_id: sourceRef.id, page_revision: sourceRef.revision }
        : { message_id: sourceRef.id };
      const fields = { token: this.token, instance_id: instanceId, media_id: attachment.id,
        sha256: attachment.sha256, ...source };
      for (const [name, value] of Object.entries(fields)) {
        const input = preview.createElement('input');
        Object.assign(input, { type: 'hidden', name, value });
        form.append(input);
      }
      preview.body.append(form);
      form.submit();
    } catch (error) {
      tab.close();
      throw error;
    }
  }
  async readMedia(instanceId, attachment, sourceRef, { messagePicture = false } = {}) {
    let response;
    try {
      response = await this.fetcher('/api/media/read', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ media_id: attachment.id, ...(sourceRef ? { source_ref: sourceRef } : {}) }),
      });
    } catch (error) { throw interrupted('Connection interrupted. This attachment could not be read.', error); }
    if (!response.ok) throw new AttemptError('This attachment is unavailable.', response.status, await answerOf(response));
    let descriptor;
    const header = response.headers.get('X-AIM-Media');
    try { if (!header || header.length > 8192) throw Error(); descriptor = JSON.parse(header); }
    catch (error) { await response.body?.cancel(); throw Error('The attachment descriptor is unavailable.', { cause: error }); }
    if (descriptor.instance_id !== instanceId || descriptor.media_id !== attachment.id ||
        !['name', 'content_type', 'size_bytes', 'sha256', 'inline'].every(key => descriptor[key] === attachment[key]) ||
        !Number.isInteger(descriptor.size_bytes) || descriptor.size_bytes < 1 || descriptor.size_bytes > 64 * 1024 * 1024) {
      await response.body?.cancel(); throw Error('The attachment identity does not match this source.');
    }
    const reader = response.body.getReader(), chunks = [];
    let length = 0;
    try {
      while (true) {
        let chunk;
        try { chunk = await reader.read(); }
        catch (error) { throw interrupted('Connection interrupted while this attachment was read.', error); }
        const { done, value } = chunk; if (done) break;
        length += value.byteLength;
        if (length > descriptor.size_bytes) throw Error('Attachment bytes exceed the verified size.');
        chunks.push(value);
      }
    } catch (error) {
      // A stream that already failed refuses its cancel with that same failure; the one caught here says what happened.
      await reader.cancel().catch(() => {}); throw error;
    }
    // Cards and Reader can also show older message attachments that already
    // have a picture content type but predate the publication's inline flag.
    const inline = isPictureAttachment(descriptor) &&
      (descriptor.inline === true || (messagePicture && sourceRef?.kind === 'message'));
    const blob = new Blob(chunks, { type: inline ? descriptor.content_type : 'application/octet-stream' });
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (length !== descriptor.size_bytes || digest !== descriptor.sha256) throw Error('Attachment bytes do not match the verified digest.');
    return { descriptor, blob, inline };
  }
}
