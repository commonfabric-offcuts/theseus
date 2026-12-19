// Use the existing live feed and health_light release observation. The
// timer only changes the notice and never makes a request.
import { linkNode } from './links.mjs';
import { routeHref } from './topic-navigation.mjs';
import { activeToastScope, mountToast } from './toast-tray.mjs';

export const RELEASES_TOPIC = 't-9e76576dce8d4e6082f163ddb3697490';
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
    this.updateLink();
    return true;
  }

  start(updating, proven = false) {
    if (this.disposed) return;
    if (!this.gap) {
      let resume;
      const ready = new Promise(resolve => { resume = resolve; });
      this.gap = { began: this.now(), ready, resume, updating: updating || this.release?.phase === 'starting', proven };
      this.dismiss();
      this.liveRegion();
      this.doc.documentElement.dataset.reconnecting = '';
    }
    this.gap.updating ||= updating;
    this.gap.proven ||= proven;
    this.paint();
  }

  paint() {
    const gap = this.gap;
    this.timers.clearTimeout(this.timer);
    const elapsed = this.now() - gap.began;
    if (elapsed >= 3000) {
      const time = elapsed >= 60000 ? 60 : elapsed >= 20000 ? 20 : 3;
      const [words, more] = time === 60 ? ['Can’t reach Theseus.', 'Trying again by itself.']
        : time === 20 ? ['Still updating.', 'This one is taking longer than usual.']
        : gap.updating ? ['Theseus is updating…', 'Your writing is kept.'] : ['Reconnecting to Theseus…', ''];
      if (this.phase !== words) this.show(words, more, time === 60 ? this.button('Try now', this.retry) : null);
    }
    const boundary = [3000, 20000, 60000].find(ms => ms > elapsed);
    if (boundary) this.timer = this.timers.setTimeout(() => this.paint(), boundary - elapsed);
  }

  recovered() {
    if (!this.gap) return;
    this.finish(true);
    if (this.reload) this.offerReload(this.reload, this.reloadBuild);
    else if (this.host) {
      this.host.classList.add('connection-toast-fade');
      this.timer = this.timers.setTimeout(() => this.dismiss(), 180);
    }
  }

  finish(ready) {
    this.timers.clearTimeout(this.timer);
    this.gap?.resume(ready);
    this.gap = null;
    delete this.doc.documentElement.dataset.reconnecting;
  }

  offerReload(reload, build) {
    if (this.disposed) return;
    this.reload = reload;
    this.reloadBuild = build;
    if (this.gap) return;
    if (this.changed) { this.updateLink(); return; }
    this.timers.clearTimeout(this.timer);
    this.target = { written: true, route: this.route() };
    const link = this.changed = linkNode(this.doc, 'What changed', this.target);
    const prefix = this.doc.createElement('span');
    prefix.className = 'connection-link-prefix';
    prefix.textContent = 'Updated. ';
    link.prepend(prefix);
    this.show('Theseus is updated.', '', link, this.button('Reload', () => this.reload()), this.button('×', () => {
      this.reload = null; this.dismiss();
    }, 'Dismiss update notice'));
  }

  // The receipt must name the build the page offers to reload. An older
  // release can still appear in Health when the browser sees the new build.
  route() {
    const release = this.release;
    const dossier = this.reloadBuild && release?.phase === 'live' && release.build === this.reloadBuild && release.dossier;
    return { kind: 'topic', id: RELEASES_TOPIC, ...(dossier ? { message: dossier } : {}) };
  }

  updateLink() {
    if (!this.changed) return;
    this.target.route = this.route();
    this.changed.href = routeHref(this.target.route);
  }
  button(label, action, accessible = label) {
    const button = this.doc.createElement('button');
    button.type = 'button'; button.textContent = label; button.setAttribute('aria-label', accessible); button.onclick = action;
    return button;
  }

  liveRegion() {
    if (!this.announcement) {
      this.announcement = this.doc.createElement('span');
      this.announcement.className = 'sr-only';
      this.announcement.setAttribute('role', 'status');
      this.announcement.setAttribute('aria-atomic', 'true');
      this.place();
    }
    return this.announcement;
  }

  place() {
    const parent = activeToastScope(this.doc);
    if (this.announcement && this.announcement.parentElement !== parent) parent.append(this.announcement);
    if (this.host) {
      if (this.toast) this.toast.move(parent);
      else this.toast = mountToast(this.doc, this.host, {
        host: parent, topLayer: true, persistent: true, removed: () => { this.toast = null; },
      });
    }
  }

  show(words, more, ...actions) {
    if (!this.host) {
      this.host = this.doc.createElement('div'); this.host.className = 'release-toast connection-toast';
      this.words = this.doc.createElement('span'); this.words.className = 'connection-copy';
      this.words.setAttribute('aria-hidden', 'true');
      this.host.append(this.words);
    }
    this.place();
    this.host.classList.remove('connection-toast-fade');
    this.host.toggleAttribute('data-connecting', Boolean(this.gap));
    this.host.toggleAttribute('data-reload', Boolean(this.changed));
    this.host.dataset.tone = this.gap ? (words === 'Can’t reach Theseus.' ? 'trouble' : 'note') : 'done';
    const title = this.doc.createElement('strong'); title.textContent = words;
    this.words.replaceChildren(title);
    if (more) {
      const detail = this.doc.createElement('small'); detail.textContent = ' ' + more;
      this.words.append(detail);
    } else if (this.changed) {
      const short = this.doc.createElement('strong'); short.className = 'connection-phone-copy';
      short.textContent = 'Updated.'; title.className = 'connection-desktop-copy'; this.words.append(short);
    }
    this.phase = words;
    this.liveRegion().textContent = words + (more ? ' ' + more : '');
    for (const control of [...this.host.children].slice(1)) control.remove();
    this.host.append(...actions.filter(Boolean));
  }

  dismiss() {
    this.toast?.dismiss(); this.toast = this.host = this.words = this.changed = this.phase = null;
    if (this.announcement) this.announcement.textContent = '';
  }
  dispose() { this.disposed = true; this.finish(false); this.dismiss(); this.announcement?.remove(); }
}

export function releaseToastsFor(doc, instanceId, actor, retry) {
  let owner = owners.get(doc);
  if (!owner || owner.disposed || owner.instanceId !== instanceId || owner.actor !== actor) {
    owner?.dispose(); owner = new ReleaseToasts({ doc, instanceId, actor, retry }); owners.set(doc, owner);
  }
  return owner;
}
