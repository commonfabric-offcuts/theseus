import { arrangeCardFocusRows, cardFocusRow } from './team-card-focus.js';
import { paintFileTile } from './things-rail.mjs';
import { datedTime } from './times.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const previewSize = 6;
const labels = { file: 'FILE', payload: 'LINK', page: 'NOTE', release: 'RELEASE' };
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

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

function outputLabel(row) {
  if (row.kind === 'payload') return row.payload_kind?.toUpperCase() || labels.payload;
  if (row.kind === 'file') {
    if (row.attachment.content_type === 'application/pdf') return 'PDF';
    if (row.attachment.content_type?.startsWith('image/')) return 'PHOTO';
  }
  return labels[row.kind];
}

function outputDate(doc, ms) {
  if (!Number.isFinite(ms)) return null;
  const time = node(doc, 'time', 'file-date', date.format(ms));
  time.dateTime = new Date(ms).toISOString();
  time.title = datedTime(ms);
  return time;
}

export function renderAgentOutputTiles(doc, outputs, { openPdf, onError = () => {} } = {}) {
  const grid = node(doc, 'div', 'agent-output-grid');
  const occurrences = new Map();
  for (const row of outputs) {
    const href = outputHref(row, doc.baseURI);
    const tile = doc.createElement(href ? 'a' : 'span');
    if (href) tile.href = href;
    paintFileTile(doc, tile, { name: row.title, kind: outputLabel(row), time: outputDate(doc, row.recorded_ms) });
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
    grid.append(cardFocusRow(tile, key, row, href ? tile : null, row.kind === 'payload' ? identity : ''));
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

export class TeamCardOutputs {
  constructor({host, workspace, read, openPdf}) {
    Object.assign(this, {host, workspace, read, openPdf, doc: host.ownerDocument});
    this.timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.views = new Map();
    this.cache = new Map();
  }

  section(page, row, name) {
    const { doc } = this;
    const section = node(doc, 'section', 'agent-card-outputs');
    const heading = node(doc, 'h3', 'agent-card-label', 'Recent outputs');
    const all = page.button(row, 'card-outputs', 'All ›',
      event => void this.openHistory(row.actor_id, name, event.currentTarget), 'agent-card-all');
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
    const view = {body, tiles, empty, releases, all, notice};
    this.views.set(row.actor_id, view);
    this.paint(view, this.cache.get(row.actor_id));
    return section;
  }

  paint(view, data) {
    const { doc } = this;
    const { body, tiles, empty, notice, releases, all } = view;
    const outputs = data?.outputs ?? null;
    const releaseRows = releasesOutsideTiles(outputs ?? [], data?.releases ?? []);
    const releaseKey = JSON.stringify(releaseRows);
    if (view.releaseKey !== releaseKey) {
      const line = agentReleaseLine(doc, releaseRows);
      const rows = line ? [cardFocusRow(line, 'release-line', releaseRows, line.querySelector('a'))] : [];
      arrangeCardFocusRows(doc, releases, rows, all);
      view.releaseKey = releaseKey;
    }

    const outputKey = JSON.stringify([outputs, outputs?.length === 0 && releaseRows.length > 0]);
    if (view.outputKey === outputKey) return;
    const fresh = renderAgentOutputTiles(doc, outputs ?? [], {
      openPdf: this.openPdf,
      onError: words => { notice.textContent = words; notice.hidden = !words; },
    });
    for (let index = fresh.childElementCount; index < previewSize; index += 1) {
      const placeholder = node(doc, 'span', outputs ? 'agent-output-space' : 'agent-output-placeholder');
      placeholder.setAttribute('aria-hidden', 'true');
      fresh.append(placeholder);
    }
    body.setAttribute('aria-busy', String(!outputs));
    arrangeCardFocusRows(doc, tiles, [...fresh.children], all);
    empty.hidden = !outputs || outputs.length > 0 || releaseRows.length > 0;
    view.outputKey = outputKey;
  }

  async load(ids) {
    try {
      const answer = await this.read('workspace_team_card_outputs', {
        workspace_id: this.workspace, actor_ids: ids, time_zone: this.timeZone, allow_missing: true,
      });
      if (this.disposed) return;
      for (const item of answer.items) {
        if (!ids.includes(item.actor_id) || !Array.isArray(item.outputs)) continue;
        this.cache.set(item.actor_id, item);
        const view = this.views.get(item.actor_id);
        if (view) this.paint(view, item);
      }
    } catch { /* Keep the previous reading until the next visible refresh. */ }
  }

  observe(grid) {
    for (const [actor, view] of this.views) {
      if (!grid.contains(view.body)) this.views.delete(actor);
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
    close.onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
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
    this.dialog?.close();
  }
}
