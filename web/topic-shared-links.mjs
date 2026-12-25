import { linkNode, writtenLink } from './links.mjs';
import { routeHref } from './topic-navigation.mjs';
import { readFailure } from './freshness.mjs';

// One ordered, reader-scoped snapshot supplies the rail and every mounted
// cover. A refresh replaces the whole snapshot, never an individual page.
export class TopicSharedLinks {
  constructor({ read, current, changed, topicId, limit }) {
    Object.assign(this, { read, current, changed, topicId, limit });
    this.rows = [];
    this.dossiers = new Map();
    this.generation = 0;
    this.loaded = false;
    this.seenSnapshot = false;
    this.pendingTargets = null;
    this.pending = null;
    this.armed = false;
    this.error = null;
    this.attempts = 0;
    this.retryTimer = null;
  }

  start() {
    this.armed = true;
    return this.load();
  }

  // Keep one baseline through overlapping gaps and transient retries. Capture
  // empty views too, so we can distinguish them from views opened mid-read.
  captureTargets() {
    if (!this.seenSnapshot || this.pendingTargets) return;
    this.pendingTargets = new WeakMap();
    return { captureTargets: this.pendingTargets };
  }

  resetSnapshot() {
    this.seenSnapshot = false;
    this.pendingTargets = null;
  }

  refresh({ clear = false } = {}) {
    this.generation++;
    this.loaded = false;
    if (clear) {
      if (!this.current()) this.resetSnapshot();
      const options = this.captureTargets();
      if (!this.replace([], options) && options) this.changed(options);
    }
    return this.retry();
  }

  sourceRemoved(id) {
    const changed = this.replace(this.rows.filter(row =>
      row.message_id !== id && row.title_source_id !== id && row.topic_title_source_id !== id));
    return changed || this.pending ? this.refresh() : Promise.resolve(this.rows);
  }

  retry() {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempts = 0;
    return this.load();
  }

  load() {
    if (!this.armed || !this.current() || this.loaded) return Promise.resolve(this.rows);
    if (this.pending) return this.pending;
    const generation = this.generation;
    const current = () => this.current() && generation === this.generation;
    const read = this.readPages(current).then(rows => {
      if (rows && current()) {
        this.loaded = true;
        const recovered = this.error;
        const animateFirst = this.seenSnapshot && (!recovered || recovered.kind === 'retry');
        this.seenSnapshot = true;
        this.error = null;
        const pendingTargets = this.pendingTargets;
        this.pendingTargets = null;
        const changed = this.replace(rows.filter(sharedLinkTarget), { animateFirst, pendingTargets });
        if (recovered && !changed) this.changed();
      }
    }).catch(error => {
      if (!current()) return;
      const failure = readFailure(error);
      this.error = failure;
      if (['authority', 'forbidden'].includes(failure.kind)) {
        this.resetSnapshot();
        if (!this.replace([])) this.changed();
      } else {
        this.changed(failure.kind === 'retry' ? this.captureTargets() : undefined);
      }
      if (failure.kind === 'retry' && this.attempts < 3) {
        this.retryTimer = setTimeout(() => {
          if (current()) this.load();
        }, 300 * 2 ** this.attempts++);
      }
    }).finally(() => { this.pending = null; });
    this.pending = read.then(() =>
      this.current() && generation !== this.generation ? this.load() : this.rows);
    return this.pending;
  }

  async readPages(current) {
    const rows = [];
    let cursor = null;
    while (current()) {
      const answer = await this.read({
        topic_id: this.topicId, limit: this.limit, ...(cursor ? { cursor } : {}),
      }, current);
      if (!current()) return null;
      if (answer.topic_id !== this.topicId || !Array.isArray(answer.items) || answer.items.length > this.limit)
        throw Error('Could not confirm the topic Links.');
      for (const row of answer.items) {
        if (!row || typeof row.root_id !== 'string' || typeof row.message_id !== 'string' ||
            typeof row.url !== 'string' || typeof row.title !== 'string' || !Number.isSafeInteger(row.seq) ||
            !Number.isSafeInteger(row.position) || !Number.isSafeInteger(row.sent_ms) ||
            typeof row.author_id !== 'string' || typeof row.topic_first !== 'boolean' ||
            !['ARTIFACT', 'PR', 'PREVIEW', 'PAGE', 'WEB'].includes(row.kind))
          throw Error('Could not confirm a shared link.');
        const previous = rows.at(-1);
        if (previous && (row.seq > previous.seq || row.seq === previous.seq && row.position <= previous.position))
          throw Error('Could not confirm the shared Links order.');
        rows.push(row);
      }
      const next = answer.next_cursor;
      if (next === null) return rows;
      const last = answer.items.at(-1);
      if (!last || !Array.isArray(next) || next.length !== 2 || next[0] !== last.seq || next[1] !== last.position)
        throw Error('Could not confirm the next shared Links page.');
      cursor = next;
    }
    return null;
  }

  replace(rows, options) {
    if (JSON.stringify(rows) === JSON.stringify(this.rows)) return false;
    const dossiers = new Map();
    for (const row of rows) {
      if (!dossiers.has(row.root_id)) dossiers.set(row.root_id, []);
      dossiers.get(row.root_id).push(row);
    }
    this.rows = rows;
    this.dossiers = dossiers;
    this.changed(options);
    return true;
  }
}

export function sharedLinkTarget(row) {
  return writtenLink(row.page_target ?? row.url);
}

export function sharedLinkKey(row) {
  const route = sharedLinkTarget(row)?.route;
  return route?.page ? routeHref(route) : row.url;
}

export function sharedLinkAnchor(doc, row, words = null) {
  const target = sharedLinkTarget(row);
  if (!target) return null;
  const anchor = linkNode(doc, '', target);
  if (!words) {
    words = doc.createElement('span');
    words.className = 'cover-delivery-title';
    words.textContent = row.title;
  }
  anchor.append(words);
  if (anchor.target === '_blank') {
    const arrow = doc.createElement('span');
    arrow.className = 'cover-delivery-arrow';
    arrow.textContent = '↗';
    arrow.setAttribute('aria-hidden', 'true');
    anchor.append(arrow);
  }
  return anchor;
}
