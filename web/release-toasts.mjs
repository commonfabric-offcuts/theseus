// Use the existing live feed and health_light release observation. The
// timer only changes the notice and never makes a request.
import { mountToast } from './toast-tray.mjs';
import { contact } from './api.mjs';
import { connectionRow } from './lines.mjs';
import { ConnectionPanel } from './connection-panel.mjs';

const phases = new Set(['starting', 'live', 'failed']);
const positive = n => Number.isSafeInteger(n) && n > 0;
const owners = new WeakMap();
const clock = { setTimeout: (run, wait) => setTimeout(run, wait), clearTimeout: timer => clearTimeout(timer) };

export function releaseObservation(value) {
  if (!value || !phases.has(value.phase) || !positive(value.number) ||
      typeof value.commit !== 'string' || !/^[0-9a-f]{40}$/.test(value.commit) || !positive(value.started_ms)) return null;
  if (value.phase === 'live' && (!positive(value.live_ms) || value.live_ms < value.started_ms) ||
      value.phase === 'failed' && (!positive(value.failed_ms) || value.failed_ms < value.started_ms)) return null;
  if (value.dossier != null && (typeof value.dossier !== 'string' || !/^m-[0-9a-f]{32}$/.test(value.dossier))) return null;
  const { phase, number, commit, started_ms, dossier } = value;
  const build = typeof value.build === 'string' && /^[0-9a-f]{20}$/.test(value.build) ? value.build : null;
  return { phase, number, commit, started_ms, dossier, build };
}

export class ReleaseToasts {
  constructor({ doc, instanceId, actor, retry, now = Date.now, timers = clock }) {
    Object.assign(this, { doc, instanceId, actor, retry, now, timers });
    this.seq = -1;
    this.panel = new ConnectionPanel(doc, () => this.retry());
    this.warnings = new Map();
    connectionRow(doc, (text, kind) => this.transport('composer', text, undefined, kind));
    this.paint();
  }

  observe(answer) {
    if (this.disposed || answer?.instance_id !== this.instanceId || !Number.isSafeInteger(answer.commit_seq) ||
        answer.commit_seq < 0 || answer.commit_seq < this.seq) return false;
    this.seq = answer.commit_seq;
    const next = releaseObservation(answer.release);
    if (!next) return false;
    const prior = this.release;
    const same = next.started_ms === prior?.started_ms && next.number === prior.number && next.commit === prior.commit;
    if (prior && (next.number < prior.number || next.started_ms < prior.started_ms ||
        next.started_ms === prior.started_ms && (!same || prior.phase === 'failed' && next.phase !== 'failed' ||
          prior.phase === 'live' && next.phase === 'starting'))) return false;
    if (same) {
      if (prior.build && next.build && prior.build !== next.build) return false;
      next.build ||= prior.build;
      next.dossier ||= prior.dossier;
    }
    this.release = next;
    if (this.gap?.stopped && next.phase === 'starting') {
      this.gap.updating = true;
      this.paint();
    }
    return true;
  }

  start(stopped, proven = false) {
    if (this.disposed || this.sessionAction) return;
    if (!this.gap) {
      let resume;
      const ready = new Promise(resolve => { resume = resolve; });
      this.gap = { began: this.now(), ready, resume, proven: false };
      this.doc.documentElement.dataset.reconnecting = '';
    }
    const gap = this.gap;
    gap.stopped ||= stopped;
    gap.updating ||= gap.stopped && this.release?.phase === 'starting';
    // A live feed can be missing for minutes while HTTP still works.
    // Keep the original start for display, but count only continuous holds.
    if (proven && !gap.proven) {
      gap.proven = true;
      gap.heldSince = this.now();
    }
    this.paint();
  }

  sendHeld() {
    if (!this.gap) return false;
    this.gap.sendHeld = true;
    this.paint();
    return true;
  }

  // Keep the line in the existing tray, clear of the focused composer. The
  // connection panel continues to own diagnostics and manual refreshes.
  showGap(gap, delayed) {
    const words = gap.sendHeld ? 'Sends when Theseus is back'
      : gap.updating ? 'Theseus is restarting · your writing is kept' : 'Reconnecting · your writing is kept';
    const text = words + (delayed ? ' · Taking longer than usual.' : '');
    if (!gap.line) {
      gap.line = this.panel.node('div', 'page-toast reconnect-status');
      gap.line.setAttribute('role', 'status');
      gap.line.setAttribute('aria-atomic', 'true');
      gap.notice = mountToast(this.doc, gap.line, { tone: 'note', persistent: true, topLayer: true });
    }
    if (gap.line.textContent !== text) gap.line.textContent = text;
  }

  sessionRefused(error, reload) {
    if (this.disposed || this.sessionAction) return;
    this.finish(false);
    const line = this.panel.node('div', 'page-toast session-action');
    line.setAttribute('role', 'status');
    const action = error.details.error.code === 'PERSON_SESSION_REQUIRED' ? 'Sign in' : 'Reload';
    line.append('Your session ended. ', this.panel.button('connection-action', action, reload));
    this.sessionAction = mountToast(this.doc, line, { persistent: true, topLayer: true });
    this.paint();
  }

  updates(text, retry) {
    this.retryUpdates = retry;
    this.updateAction ??= this.panel.button('connection-action', 'Retry updates', () => this.retryUpdates?.());
    this.warning('updates', text, this.updateAction);
  }

  transport(key, text, retry = () => this.retry(), kind = 'transport', since) {
    const action = text && (this.warnings.get(key)?.action ?? this.panel.button('connection-action', 'Try now', retry));
    this.warning(key, text, action, kind, since);
  }

  warning(key, text, action, kind = 'updates', since) {
    if (this.disposed) return;
    const prior = this.warnings.get(key);
    if (text) {
      if (prior?.text === text && prior.action === action && prior.kind === kind) return;
      const began = prior?.began ?? since ?? this.now();
      if (prior && prior.action === action) {
        prior.text = text; prior.kind = kind;
        prior.row.children[0].textContent = text;
      } else this.warnings.set(key, { text, began, action, kind, row: this.panel.row(text, began, [action]) });
    } else if (!this.warnings.delete(key)) return;
    this.paint();
  }

  paint() {
    const now = this.now(), gap = this.gap;
    this.timers.clearTimeout(this.timer);
    const age = gap ? now - gap.began : 0;
    const visible = age >= 3000;
    const red = gap?.proven && now - gap.heldSince >= 60000;
    if (gap && (gap.proven || gap.sendHeld || visible)) this.showGap(gap, red);
    const due = [];
    const warnings = [...this.warnings.values()]
      .filter(entry => {
        if (visible) return true;
        if (gap && entry.began >= gap.began) return false;
        if (entry.kind !== 'transport' || now - entry.began >= 3000) return true;
        due.push(entry.began + 3000);
        return false;
      })
      .reverse().sort((a, b) => b.began - a.began);
    const began = visible ? gap.began : warnings.at(-1)?.began;
    const active = began !== undefined;
    if (active) this.interrupted ??= began;
    else if (this.interrupted !== undefined) {
      this.last = { start: this.interrupted, end: now };
      this.interrupted = undefined;
    }
    const tone = red ? 'red' : active ? 'warn' : 'good';
    const refreshOnly = active && !gap && warnings.every(entry => entry.kind === 'refresh' || entry.kind === 'slow');
    const slow = refreshOnly && warnings.every(entry => entry.kind === 'slow');
    const title = red ? 'Can’t reach Theseus' : !active ? 'All good'
      : slow ? 'A request is taking longer' : refreshOnly ? 'A refresh didn’t finish'
      : age >= 20000 ? gap.updating ? 'Still updating' : 'Still reconnecting'
      : visible && gap.updating ? 'Theseus is updating' : 'Reconnecting to Theseus';
    const rows = warnings.map(entry => entry.row);
    if (this.info) rows.push(this.info);
    this.panel.paint({ tone, title, began, now, held: gap?.proven, last: this.last, rows, reload: this.reload,
      refreshOnly, slow, live: refreshOnly && contact.live });
    // Refresh the elapsed tooltip, without imposing a polling loop on the network.
    if (gap && !visible) due.push(gap.began + 3000);
    if (visible && age < 20000) due.push(gap.began + 20000);
    if (gap?.proven && !red) due.push(gap.heldSince + 60000);
    if (tone === 'warn') due.push(now + 1000 - (now - began) % 1000);
    if (due.length) this.timer = this.timers.setTimeout(() => this.paint(), Math.min(...due) - now);
  }

  recovered() {
    this.sessionAction?.dismiss();
    this.sessionAction = null;
    if (!this.gap) return;
    this.finish(true);
    this.paint();
  }

  finish(ready) {
    this.timers.clearTimeout(this.timer);
    this.gap?.notice?.dismiss();
    this.gap?.resume(ready);
    this.gap = null;
    delete this.doc.documentElement.dataset.reconnecting;
  }

  offerReload(reload) {
    if (this.disposed) return;
    this.reload = reload;
    this.info ??= this.panel.row('Theseus updated', this.now(), [
      this.panel.button('connection-action', 'Reload', () => this.reload())
    ], true);
    this.paint();
  }

  place() { if (!this.disposed) this.panel.place(); }

  dispose() {
    this.disposed = true;
    this.sessionAction?.dismiss();
    this.finish(false);
    connectionRow(this.doc, null);
    this.warnings.clear();
    this.info = null;
    this.panel.dispose();
  }
}

export function releaseToastsFor(doc, instanceId, actor, retry) {
  let owner = owners.get(doc);
  if (!owner || owner.disposed || owner.instanceId !== instanceId || owner.actor !== actor) {
    owner?.dispose(); owner = new ReleaseToasts({ doc, instanceId, actor, retry }); owners.set(doc, owner);
  }
  if (retry) owner.retry = retry;
  owner.place();
  return owner;
}
