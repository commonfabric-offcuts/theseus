// One WebSocket from the server that names each new commit number as soon as
// it is saved. It carries no records: whoever listens reads the views it shows.
// While it is down, listeners fall back to their own schedule. A WebSocket
// rather than a streamed fetch, because the browser keeps WebSockets apart from
// its few HTTP connections per host: open pages never queue reads behind it.
const timers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t) };
const PROTOCOL = 'theseus-live.v1';
const LONGEST_WAIT = 30000;

export function liveOffered(bootstrap) {
  const live = bootstrap?.transport?.live;
  return live?.version === 2 && live.path === '/api/live' && live.protocol === PROTOCOL;
}

export function refreshesContent(event) {
  return event.kind === 'commit' ? event.contentChanged !== false : event.state === 'live' && !event.initial;
}

export function refreshesReading(event) {
  return event.kind === 'commit' && event.readingChanged === true;
}

export class Live {
  constructor({ token, initialSeq = null, socket = (url, protocols) => new WebSocket(url, protocols), origin = globalThis.location?.origin,
    timers: clock = timers, random = Math.random, now = () => Date.now(), renewing }) {
    Object.assign(this, { token, initialSeq, socket, origin, timers: clock, random, now, renewing });
    this.listeners = new Set();
    this.connected = false; this.seq = null; this.state = 'idle';
    this.browserVersions = this.forYouVersion = null;
    this.failures = 0; this.timer = null; this.current = null; this.stopped = false; this.opened = 0;
  }
  // listener({ kind: 'commit', seq, health }) on each new number, and
  // listener({ kind: 'state', state }) with 'live' or 'down'; 'live' also names
  // the number the feed came back with, and health. health is what is red at
  // that commit, {red, seq}, when the server sends it (docs/health.md), else
  // undefined.
  // listener({ kind: 'refused' }) when a socket ends before its first number.
  listen(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(event) { for (const listener of [...this.listeners]) listener(event); }
  // A save and its socket announcement can arrive in either order. Only
  // this tab has the opt-in response. A second write, gap or reconnect
  // discards the match and delivers any waiting announcement normally.
  beginDraft() {
    this.cancelDraft();
    if (!this.connected || !this.forYouVersion || !Number.isSafeInteger(this.seq)) return;
    const pending = this.draftEcho = { seq: this.seq + 1 };
    return seq => {
      if (this.draftEcho !== pending) return;
      if (seq !== pending.seq) this.cancelDraft();
      else {
        pending.confirmed = true;
        if (pending.event) this.finishDraft();
      }
    };
  }
  cancelDraft() { this.finishDraft(false); }
  finishDraft(confirmed = true) {
    const pending = this.draftEcho;
    this.draftEcho = null;
    if (!pending?.event) return;
    if (pending.timer !== undefined) this.timers.clearTimeout(pending.timer);
    this.emit(confirmed && pending.confirmed ? { ...pending.event, contentChanged: false } : pending.event);
  }
  announce(event) {
    const pending = this.draftEcho;
    if (!pending || pending.seq !== event.seq || this.browserVersions?.content !== event.seq ||
        !event.contentChanged || event.readingChanged !== false || event.forYouChanged !== false) {
      this.cancelDraft();
      this.emit(event);
      return;
    }
    pending.event = event;
    if (pending.confirmed) this.finishDraft();
    else pending.timer = this.timers.setTimeout(() => this.cancelDraft(), 150);
  }
  contentCurrentAt(seq) {
    return this.connected && Number.isSafeInteger(seq) && seq <= this.seq &&
      (this.browserVersions?.content ?? this.seq) <= seq;
  }
  setState(state, detail = {}) {
    if (state !== 'live') this.cancelDraft();
    this.connected = state === 'live';
    if (!this.connected) this.forYouVersion = null;
    if (state !== this.state) { this.state = state; this.emit({ kind: 'state', state, ...detail }); }
  }
  start() {
    if (this.stopped || this.current) return;
    if (this.timer !== null) { this.timers.clearTimeout(this.timer); this.timer = null; }
    const url = new URL('/api/live', this.origin); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket;
    try { socket = this.socket(url.href, [PROTOCOL, `bearer.${this.token}`]); }
    catch { this.retry(false); return; }
    this.opened++;
    // clean: the socket said the server stopped, as a restart does, or closed
    // after announcing a commit or after staying up as long as the longest
    // wait (a quiet instance announces nothing after the first number).
    // Anything else (refused, unreadable, the feed ended for another reason,
    // or closed soon after only its first number) backs off, so a broken feed
    // is not asked in a loop.
    const attempt = this.current = { socket, lines: 0, clean: false, done: false, started: this.now() };
    const finish = () => {
      if (attempt.done) return;
      attempt.done = true;
      if (this.current === attempt) this.current = null;
      socket.onmessage = socket.onclose = socket.onerror = null;
      // Leave nothing open behind a socket this page has stopped listening to.
      try { socket.close(); } catch { /* already closing */ }
      if (this.stopped) return;
      if (attempt.lines && this.now() - attempt.started >= LONGEST_WAIT) this.downAt = null;
      this.retry(attempt.clean, attempt.serverStopped);
      // Ended before its first number: refused, or the server is not there.
      // A restarted server refuses the page's old session, so whoever holds
      // the session hears it and may renew it (then wake() tries at once).
      if (!attempt.lines) this.emit({ kind: 'refused' });
    };
    socket.onmessage = event => {
      let message = null;
      try { message = typeof event.data === 'string' ? JSON.parse(event.data) : null; } catch { /* unreadable: below */ }
      if (Number.isSafeInteger(message?.seq) && message.seq >= 0) {
        if (this.draftEcho?.event) this.cancelDraft();
        // A socket that went on to announce a commit has worked, so a later
        // ending backs off from one second again. One that ends after only its
        // first number keeps counting, so a broken feed is not asked in a loop.
        if (++attempt.lines === 2) { this.failures = 0; this.downAt = null; }
        const said = message.health === undefined ? { seq: message.seq } : { seq: message.seq, health: message.health };
        if (message.attention !== undefined) said.attention = message.attention;
        if (typeof message.outcomes === 'string' && message.outcomes.length <= 64) {
          this.outcomes = message.outcomes; said.outcomes = message.outcomes;
        }
        const next = message.browser_versions;
        const first = this.seq === null;
        const through = first ? this.initialSeq : this.seq;
        const known = Number.isSafeInteger(through) && through <= message.seq;
        if (next && [next.content, next.reading].every(value => Number.isSafeInteger(value) && value >= 0 && value <= message.seq)) {
          const previous = this.browserVersions;
          said.initial = first;
          // The bootstrap sample predates the page views. A legacy frame
          // already asked them to refresh. Neither covers a later change.
          said.contentChanged = previous ? next.content !== previous.content : !known || next.content > through;
          said.readingChanged = previous ? next.reading !== previous.reading : known && next.reading > through;
          // Only reuse reads within one uninterrupted, stamped stream.
          // A later unrelated commit carries the last possible arrival,
          // including when the socket skipped intermediate frames.
          const stamp = next.for_you;
          if (Number.isSafeInteger(stamp) && stamp >= 0 && stamp <= next.content) {
            said.forYouChanged = !this.forYouVersion || previous?.for_you !== stamp;
            if (said.forYouChanged || said.readingChanged) this.forYouVersion = {};
          } else this.forYouVersion = null;
          this.browserVersions = next;
        } else {
          this.browserVersions = this.forYouVersion = null;
          if (first && through === message.seq) Object.assign(said, { initial: true, contentChanged: false });
        }
        this.setState('live', said);
        if (message.seq !== this.seq) { this.seq = message.seq; this.announce({ kind: 'commit', ...said }); }
      } else {
        attempt.clean = attempt.serverStopped = attempt.lines > 0 && message?.end === 'stopped';
        finish();
      }
    };
    // A close after a commit, or after a long quiet spell, is a restart or a
    // network change. A close before any number is a refusal, and one soon
    // after the first is a feed that cannot stay up.
    socket.onclose = () => {
      attempt.clean = attempt.lines > 1 || (attempt.lines > 0 && this.now() - attempt.started >= LONGEST_WAIT);
      finish();
    };
    socket.onerror = () => finish();
  }
  retry(clean, stopped) {
    this.setState('down', stopped ? { stopped: true } : {});
    if (clean) { this.failures = 0; this.downAt = null; }
    // A one-frame socket can still be broken. Give a warm page one quick
    // retry window until a stable feed or a graceful stop resets it.
    if (this.seq !== null) this.downAt ??= this.now();
    const quick = this.renewing && this.seq !== null && this.now() - this.downAt < 20000;
    const delay = quick ? 500 : (clean ? 1000 : Math.min(LONGEST_WAIT, 1000 * 2 ** Math.min(this.failures++, 5)))
      + Math.floor(this.random() * 250);
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      if (this.renewing?.()) this.retry(false);
      else this.start();
    }, delay);
  }
  // Stop listening to the socket under way and close it.
  drop() {
    const socket = this.current?.socket; this.current = null;
    if (socket) { socket.onmessage = socket.onclose = socket.onerror = null; try { socket.close(); } catch { /* closing */ } }
  }
  stop() {
    this.stopped = true;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.drop();
    this.setState('down');
  }
  // A page that becomes visible or comes back online tries at once.
  wake() { if (!this.stopped && this.state !== 'live' && !this.current && !this.renewing?.()) this.start(); }
  // The page doubts the socket it holds, whatever it reads: an attempt got no
  // answer, or the session it was opened under was renewed. It lets that
  // socket go and opens another at once, under the session it holds now; until
  // the new one answers, the feed is down.
  reopen() {
    if (this.stopped) return;
    this.drop();
    this.setState('down');
    this.start();
  }
}

// A load asked for while one runs is run once more after it, so a commit that
// lands during a load is still read; any number of such asks make one more.
// A load that fails does not cancel the one asked for after it; the run
// settles as its last load did.
export function reloader(load) {
  let running = null, again = false;
  return () => {
    if (running) { again = true; return running; }
    running = (async () => {
      let failed = false, failure = null;
      do {
        again = false; failed = false;
        try { await load(); } catch (error) { failed = true; failure = error; }
      } while (again);
      if (failed) throw failure;
    })().finally(() => { running = null; });
    return running;
  };
}

// Some browsers deliver focus first, with visibilityState already changed.
// A second foreground read would queue behind the first one. Only consume
// the transition once, without suppressing any subsequent commit.
export function watchVisibility(doc, win, changed) {
  let visible = doc.visibilityState === 'visible';
  const update = () => {
    const next = doc.visibilityState === 'visible';
    if (next === visible) return;
    visible = next;
    changed(visible);
  };
  doc.addEventListener('visibilitychange', update);
  win.addEventListener('focus', update);
}
