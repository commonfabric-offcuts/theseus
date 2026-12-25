import { cardText } from './team-card-fields.js';
import { arrangeCardFocusRows, cardFocusRow } from './team-card-focus.js';
import { paintFileTile } from './file-tile.mjs';
import { cardDisclosure } from './team-agent-disclosure.js';
import { readInTurn } from './image-pick.mjs';
import { bindImageTile } from './image-window-links.mjs';
import { isPictureAttachment } from './api.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const previewSize = 6;
const TEAM_BATCH = 8;
const MINUTE = 60_000;
const labels = { file: 'FILE', payload: 'LINK', page: 'NOTE', release: 'RELEASE' };
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const attributionClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });

function node(doc, tag, className, text = '') {
  const element = doc.createElement(tag);
  element.className = className;
  if (text) element.textContent = text;
  return element;
}

function sourceHref(row) {
  return row.topic_id ? routeHref(topicTarget(row.topic_id, row.source_ref?.id ?? row.message_id)) : null;
}

export function outputHref(row, base) {
  if (row.kind === 'page') {
    const { owner_scope: scope, source_ref: source } = row;
    return routeHref({ kind: scope.kind, id: scope.id, page: source.id,
      ...(source.revision && { revision: String(source.revision) }) });
  }
  if (row.kind === 'payload' && row.link) {
    try {
      const link = new URL(row.link, base);
      if (link.protocol === 'http:' || link.protocol === 'https:') return link.href;
    } catch { /* Keep the readable source when the link is unavailable. */ }
  }
  return sourceHref(row);
}

export function outputLabel(row) {
  if (row.kind === 'payload') return row.payload_kind?.toUpperCase() || labels.payload;
  if (row.kind === 'file') {
    if (row.attachment.content_type === 'application/pdf') return 'PDF';
    if (row.attachment.content_type?.startsWith('image/')) return 'PHOTO';
  }
  return labels[row.kind];
}

function outputDate(doc, ms, timeOnly = false) {
  if (!Number.isFinite(ms)) return null;
  const time = node(doc, 'time', 'file-date', (timeOnly ? clock : date).format(ms));
  time.dateTime = new Date(ms).toISOString();
  return time;
}

function attributionWords(recorded, day) {
  return new Date(recorded).toDateString() === day ? attributionClock.format(recorded) : date.format(recorded);
}

function outputAttribution(doc, author, recorded) {
  const footer = node(doc, 'span', 'agent-output-attribution');
  if (author.color) footer.classList.add('agent-' + author.color);
  const dot = node(doc, 'span', 'agent-output-author-dot');
  dot.setAttribute('aria-hidden', 'true');
  const name = node(doc, 'span', 'agent-output-author', author.name);
  name.title = author.name;
  footer.append(dot, name);
  const time = outputDate(doc, recorded);
  if (time) {
    time.title = date.format(recorded) + ' · ' + clock.format(recorded);
    time.textContent = attributionWords(recorded, new Date(Date.now()).toDateString());
    footer.append('·', time);
  }
  return footer;
}

export function renderAgentOutputTiles(doc, outputs, { openPdf, onError = () => {}, compact = false, thumbnail, attribution } = {}) {
  const grid = node(doc, 'div', 'agent-output-grid');
  const occurrences = new Map();
  for (const [index, row] of outputs.entries()) {
    const author = attribution?.(index);
    const href = outputHref(row, doc.baseURI);
    const tile = doc.createElement(href ? 'a' : 'span');
    if (href) tile.href = href;
    const picture = row.kind === 'file' && isPictureAttachment(row.attachment) && !row.attachment.removal;
    if (href && picture) bindImageTile(tile, row);
    paintFileTile(doc, tile, {
      name: compact && row.kind === 'release' && !author ? String(row.release) : row.title,
      kind: outputLabel(row), time: author ? outputAttribution(doc, author, row.recorded_ms)
        : outputDate(doc, row.recorded_ms, compact && row.kind === 'release'),
    });
    if (author) tile.setAttribute('aria-label', tile.getAttribute('aria-label') + ' · ' + author.name);
    if (picture && thumbnail) {
      const photo = node(doc, 'img', 'agent-output-image');
      photo.alt = '';
      tile.classList.add('agent-output-photo');
      tile.prepend(photo);
      thumbnail(photo, row, tile);
    }
    if (compact && row.kind === 'page' && row.opening?.trim()) {
      tile.querySelector('.file-name').append(node(doc, 'small', 'agent-output-opening', row.opening.trim()));
    }
    if (href && openPdf && row.kind === 'file' && row.attachment.content_type === 'application/pdf') {
      tile.onclick = event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        try { openPdf(row.attachment, row.source_ref); onError(''); }
        catch (error) { onError(error.message); }
      };
    }
    const source = row.source_ref?.id ?? row.message_id;
    const identity = JSON.stringify(row.kind === 'release' ? [row.kind, row.release]
      : [row.kind, source, row.attachment?.id]);
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    const sourceKey = `output:${identity}:${occurrence}`;
    const key = row.cover_root_id ? `output:cover:${row.cover_root_id}` : sourceKey;
    grid.append(cardFocusRow(tile, author ? key + ':' + author.actor : key, author ? [row, author] : row,
      href ? tile : null, row.kind === 'payload' ? identity : ''));
  }
  return grid;
}

function releaseRanges(numbers) {
  const ranges = [];
  for (const number of [...new Set(numbers)].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last?.end === number - 1) last.end = number;
    else ranges.push({start: number, end: number});
  }
  return ranges.map(({start, end}) => start === end ? String(start) : `${start}–${end}`).join(', ');
}

export function agentReleaseLine(doc, releases, label = 'Releases today') {
  if (!releases.length) return null;
  const href = sourceHref(releases.find(row => row.topic_id) ?? {});
  const line = node(doc, 'p', 'agent-output-releases');
  const words = `${label}: ${releaseRanges(releases.map(row => row.release))}`;
  if (href) {
    const link = node(doc, 'a', '', words);
    link.href = href;
    line.append(link);
  } else line.textContent = words;
  return line;
}

export function releasesOutsideTiles(outputs, releases) {
  const tiled = new Set(outputs.filter(row => row.kind === 'release').map(row => row.release));
  return releases.filter(row => !tiled.has(row.release));
}

// A card and an open history own separate URLs. History pages share one
// observer, watching the tiles because an image without a source has no box.
function outputThumbnails(readImage, dialog) {
  if (!readImage) return {};
  const urls = new Map(), waiting = new Map();
  let active = true;
  const Observer = dialog?.ownerDocument.defaultView?.IntersectionObserver;
  const observer = Observer && new Observer(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      waiting.get(target)?.();
      waiting.delete(target);
    }
  }, { root: dialog });
  const thumbnail = (image, row, tile) => {
    const current = () => active && (!dialog || dialog.open) && image.isConnected;
    const load = async () => {
      try {
        const blob = await readInTurn(() => current() && readImage(row.attachment, row.source_ref), { later: true });
        if (!blob || !current()) return;
        const url = URL.createObjectURL(blob);
        urls.set(image, url);
        image.onerror = () => {
          if (urls.delete(image)) URL.revokeObjectURL(url);
          image.remove();
        };
        image.src = url;
      } catch { image.remove(); } // The label, name and date remain readable.
    };
    if (!observer) return void load();
    waiting.set(tile, load);
    observer.observe(tile);
  };
  // A card refresh may keep an unchanged, focused tile and its pending read.
  const prune = tiles => {
    for (const [image, url] of urls) {
      if (tiles?.contains(image)) continue;
      URL.revokeObjectURL(url);
      urls.delete(image);
    }
  };
  const clear = () => {
    active = false;
    observer?.disconnect();
    waiting.clear();
    prune();
  };
  return { thumbnail, prune, clear };
}

export class TeamCardOutputs {
  constructor({host, workspace, read, openPdf, readImage, shareTeam = false}) {
    Object.assign(this, {host, workspace, read, openPdf, readImage, doc: host.ownerDocument});
    this.timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.views = new Map();
    this.cache = new Map();
    this.team = new Set();
    this.previewReads = shareTeam ? new Map() : null;
  }

  setTeam(ids) {
    if (ids.length === this.team.size && ids.every(id => this.team.has(id))) return;
    this.team = new Set(ids);
  }

  async refreshTeam() {
    if (this.readingTeam || this.disposed || this.doc.visibilityState !== 'visible' || !this.previewReads) return;
    const team = this.team;
    const now = Date.now();
    const due = [...team].filter(actor => this.previewDue(actor, now));
    if (!due.length) return;
    this.readingTeam = true;
    try {
      for (let start = 0; start < due.length && !this.disposed && this.doc.visibilityState === 'visible'; start += TEAM_BATCH) {
        const ids = due.slice(start, start + TEAM_BATCH).filter(actor => this.team.has(actor));
        if (!ids.length) continue;
        await this.load(ids);
      }
    } finally {
      this.readingTeam = false;
      if (this.retryTeamPending) {
        this.retryTeamPending = false;
        void this.retryTeam();
      } else if (team !== this.team) void this.refreshTeam();
    }
  }

  previewDue(actor, now) {
    const read = this.previewReads.get(actor);
    return !read?.pending && now - (read?.started ?? -Infinity) >= MINUTE;
  }

  teamReadFailed(actor) {
    return this.previewReads?.get(actor)?.failed === true;
  }

  retryTeam() {
    if (!this.previewReads) return;
    if (this.readingTeam) {
      this.retryTeamPending = true;
      return;
    }
    for (const actor of this.team) {
      const read = this.previewReads.get(actor);
      if (read?.failed && !read.pending) read.started = -Infinity;
    }
    return this.refreshTeam();
  }

  paintTeam(host, entries, status, fallback) {
    this.teamPhotos ??= outputThumbnails(this.readImage);
    const fresh = renderAgentOutputTiles(this.doc, entries.map(entry => entry.output), {
      compact: true, openPdf: this.openPdf, thumbnail: this.teamPhotos.thumbnail,
      attribution: index => entries[index].author,
      onError: words => { status.textContent = words; status.hidden = !words; },
    });
    arrangeCardFocusRows(this.doc, host, [...fresh.children], fallback, { preferNeighbor: true });
    this.teamPhotos.prune?.(host);
  }

  refreshTeamDates(host, now) {
    const day = new Date(now).toDateString();
    if (this.teamOutputDay === day) return;
    this.teamOutputDay = day;
    for (const time of host.querySelectorAll('.agent-output-attribution time')) {
      cardText(time, attributionWords(Date.parse(time.dateTime), day));
    }
  }

  section(page, row, name, { compact = false, limit = compact ? 3 : previewSize, fold = false } = {}) {
    const { doc } = this;
    const section = node(doc, 'section', 'agent-card-outputs');
    const heading = node(doc, 'h3', 'agent-card-label', compact ? 'Outputs' : 'Recent outputs');
    const all = page.button(row, 'card-outputs', 'All ›',
      event => void this.openHistory(row.actor_id, view.name, event.currentTarget), 'agent-card-all');
    const body = node(doc, 'div', 'agent-output-body');
    const tiles = node(doc, 'div', 'agent-output-grid');
    const empty = node(doc, 'p', 'agent-output-empty agent-card-empty', 'Nothing made in the last two weeks');
    empty.hidden = true;
    body.append(tiles, empty);
    const releases = node(doc, 'div', 'agent-output-release-slot');
    const notice = node(doc, 'p', 'agent-card-empty');
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    section.append(heading, all, body, releases, notice);
    this.views.get(row.actor_id)?.photos.clear?.();
    const summary = fold ? cardDisclosure(section, 'outputs', 'Outputs', heading) : null;
    const photos = compact ? outputThumbnails(this.readImage) : {};
    const view = {body, tiles, empty, releases, all, notice, compact, limit, summary, photos, name};
    this.views.set(row.actor_id, view);
    this.paint(view, this.cache.get(row.actor_id));
    return section;
  }

  paint(view, data) {
    const { doc } = this;
    const { body, tiles, empty, notice, releases, all, limit = previewSize } = view;
    const outputs = data?.outputs?.slice(0, limit) ?? null;
    const releaseRows = releasesOutsideTiles(outputs ?? [], data?.releases ?? []);
    if (view.summary) {
      const allOutputs = data?.outputs ?? [];
      const otherReleases = releasesOutsideTiles(allOutputs, data?.releases ?? []);
      const kinds = new Set(allOutputs.map(outputLabel).filter(Boolean).map(label =>
        label.length < 4 ? label : label[0] + label.slice(1).toLowerCase()));
      if (otherReleases.length) kinds.add('Release');
      const count = allOutputs.length + otherReleases.length;
      cardText(view.summary, count ? `${count} · ${[...kinds].join(', ')}`
        : data ? 'Nothing made in the last two weeks' : 'Reading outputs…');
    }
    const releaseKey = JSON.stringify(releaseRows);
    if (view.releaseKey !== releaseKey) {
      const line = agentReleaseLine(doc, releaseRows);
      const rows = line ? [cardFocusRow(line, 'release-line', releaseRows, line.querySelector('a'))] : [];
      arrangeCardFocusRows(doc, releases, rows, all);
      view.releaseKey = releaseKey;
    }

    const outputKey = JSON.stringify([outputs, outputs?.length === 0 && releaseRows.length > 0]);
    if (view.outputKey === outputKey) return;
    const { photos } = view;
    const fresh = renderAgentOutputTiles(doc, outputs ?? [], {
      openPdf: this.openPdf,
      compact: view.compact,
      thumbnail: photos.thumbnail,
      onError: words => { notice.textContent = words; notice.hidden = !words; },
    });
    for (let index = fresh.childElementCount; index < limit; index += 1) {
      const placeholder = node(doc, 'span', outputs ? 'agent-output-space' : 'agent-output-placeholder');
      placeholder.setAttribute('aria-hidden', 'true');
      fresh.append(placeholder);
    }
    body.setAttribute('aria-busy', String(!outputs));
    arrangeCardFocusRows(doc, tiles, [...fresh.children], all);
    photos.prune?.(tiles);
    empty.hidden = !outputs || outputs.length > 0 || releaseRows.length > 0;
    view.outputKey = outputKey;
  }

  async load(ids) {
    if (this.previewReads) {
      const now = Date.now();
      ids = ids.filter(actor => this.previewDue(actor, now));
      if (!ids.length) return;
      for (const actor of ids) {
        this.previewReads.set(actor, { started: now, pending: true, failed: this.teamReadFailed(actor) });
      }
    }
    const unread = new Set(ids);
    try {
      const answer = await this.read('workspace_team_card_outputs', {
        workspace_id: this.workspace, actor_ids: ids, time_zone: this.timeZone, allow_missing: true,
      });
      if (this.disposed) return;
      for (const item of answer.items) {
        if (!Array.isArray(item.outputs) || !unread.delete(item.actor_id)) continue;
        this.cache.set(item.actor_id, item);
        const view = this.views.get(item.actor_id);
        if (view) this.paint(view, item);
      }
    } catch { /* Keep the previous card reading until the next refresh. */ }
    finally {
      if (this.previewReads) {
        for (const actor of ids) {
          const read = this.previewReads.get(actor);
          read.pending = false;
          read.failed = unread.has(actor);
        }
      }
      if (!this.disposed) this.teamUpdated?.();
    }
  }

  observe(grid) {
    for (const [actor, view] of this.views) {
      if (!grid.contains(view.body)) {
        view.photos.clear?.();
        this.views.delete(actor);
      }
    }
  }

  async openHistory(actor, name, opener) {
    if (this.dialog) return;
    const { doc } = this;
    const dialog = node(doc, 'dialog', 'team-sheet agent-card-output-sheet');
    this.dialog = dialog;
    const title = node(doc, 'h2', '', `Outputs · ${name}`);
    title.id = 'agent-card-output-sheet-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const close = node(doc, 'button', 'quiet', 'Close');
    close.type = 'button';
    const header = node(doc, 'header', 'team-sheet-header');
    header.append(title, close);
    const content = node(doc, 'div', 'team-sheet-content');
    const grid = node(doc, 'div', 'agent-output-grid');
    const status = node(doc, 'p', 'agent-card-empty');
    status.setAttribute('role', 'status');
    const more = node(doc, 'button', 'quiet', 'More');
    more.type = 'button';
    more.hidden = true;
    content.append(grid, status, more);
    dialog.append(header, content);
    this.host.append(dialog);
    const photos = outputThumbnails(this.readImage, dialog);
    close.onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      photos.clear?.();
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
      const current = this.views.get(actor)?.all ?? opener;
      if (current.isConnected) current.focus();
    });
    dialog.showModal();
    let cursor, pagingStatus = '';
    const showPagingStatus = words => {
      pagingStatus = words;
      status.textContent = words;
    };
    const load = async () => {
      if (cursor === null || more.getAttribute('aria-disabled') === 'true') return;
      more.setAttribute('aria-disabled', 'true');
      showPagingStatus('Reading outputs…');
      try {
        const answer = await this.read('workspace_team_card_output_history', {
          workspace_id: this.workspace, actor_id: actor, limit: 24, ...(cursor != null && {cursor}),
        });
        if (!dialog.open) return;
        const page = renderAgentOutputTiles(doc, answer.outputs, {
          thumbnail: photos.thumbnail,
          openPdf: this.openPdf, onError: words => { status.textContent = words || pagingStatus; },
        });
        grid.append(...page.children);
        cursor = answer.next_cursor ?? null;
        more.textContent = 'More';
        more.hidden = more.hidden && cursor === null;
        showPagingStatus(!grid.childElementCount ? 'No outputs recorded'
          : cursor === null && !more.hidden ? 'No more outputs' : '');
      } catch {
        if (!dialog.open) return;
        showPagingStatus('Outputs could not be read.');
        more.textContent = 'Retry';
        more.hidden = false;
      } finally { more.setAttribute('aria-disabled', String(cursor === null)); }
    };
    more.onclick = () => void load();
    await load();
  }

  dispose() {
    this.disposed = true;
    for (const view of this.views.values()) view.photos.clear?.();
    this.teamPhotos?.clear?.();
    this.dialog?.close();
  }
}
