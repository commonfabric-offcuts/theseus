import { waitTotal } from './dossier-waits.mjs';
import { glyph } from './glyphs.mjs';
import { waitsOn } from './topic-state.mjs';
import { attachmentTitle, messagePreview } from './message-preview.mjs';
import { NOTICE_DOCK_ROOT } from './open-dossiers.mjs';

const sizeFor = rank => rank === 0 ? 'large' : rank < 5 ? 'medium' : 'small';

// The workflow supplies the full reader-specific list, including projected
// waits. Keep its order. Only the nine displayed entries need ranking.
export function dossierTiles(rows) {
  let total = 0;
  const shown = [];
  for (const row of rows) {
    if (row.kept || row.root_id === NOTICE_DOCK_ROOT) continue;
    total++;
    if (shown.length < 9) shown.push(row);
  }
  // observed_through is the newest message sequence, not a timestamp or
  // a count. A manual move in Dossiers changes order_key independently.
  const activity = [...shown].sort((a, b) => b.unread - a.unread ||
    (b.placement?.observed_through ?? 0) - (a.placement?.observed_through ?? 0));
  const tiles = shown.map(row => {
    const rank = activity.indexOf(row);
    const waits = (row.wait_counts?.questions ?? 0) + (row.wait_counts?.to_accept ?? 0);
    return {
      id: row.root_id, title: attachmentTitle(row) || row.title,
      size: sizeFor(rank),
      waiting: row.waits ? Math.max(1, waits) : 0, working: row.stage === 'Working',
      stage: row.stage || 'Open', unread: row.unread,
    };
  });
  return { tiles, total };
}

// The Dock projection already accounts for this reader’s waits and stage.
// Show unread news first, keeping Dock order within each group.
export function movingDossiers(rows) {
  const arrivals = [], working = [];
  const summary = !Array.isArray(rows);
  let more = summary ? rows.more : 0;
  for (const row of summary ? rows.items : rows) {
    if (row.kept || row.root_id === NOTICE_DOCK_ROOT) continue;
    const unread = row.unread > 0;
    if (!unread && row.stage !== 'Working') {
      more++;
      continue;
    }
    const group = unread ? arrivals : working;
    group.push({ id: row.root_id, title: attachmentTitle(row) || row.title, unread });
  }
  return { moving: arrivals.concat(working), more };
}

const expansionRequests = new WeakMap();

export function movingList(section, { node, link, current, openDock, more, visit, expand, failed, actions, body }) {
  const compact = Boolean(actions);
  const summaryToggle = compact ? actions.querySelector('.wh-show-all') ?? node('button', 'wh-show-all') : null;
  // A fresh section takes over the mounted button without waiting for an old read.
  if (summaryToggle && expansionRequests.delete(summaryToggle)) summaryToggle.disabled = false;
  let signature, expandedAt, boundedRows;
  const paint = rows => {
    // The Dock timer can finish after Show all, for the very commit whose
    // titles the reader just expanded. Only a newer snapshot replaces them.
    if (expandedAt != null && rows.commit_seq === expandedAt) return;
    expandedAt = undefined;
    const { moving, more: count } = movingDossiers(rows);
    const paged = rows.total > moving.length;
    const next = JSON.stringify([moving, count, rows.total, paged && rows.commit_seq, visit.showAll]);
    if (signature === next) return;
    signature = next;
    const doc = section.ownerDocument;
    const focus = (section.contains(doc.activeElement) || actions?.contains(doc.activeElement)) &&
      doc.activeElement?.dataset.whFocus;
    const children = [];
    const heading = moving.length ? node('h4', 'wh-label', 'Moving') : null;
    if (heading) children.push(heading);
    const entries = (visit.showAll ? moving : moving.slice(0, 6)).map(item => {
      const entry = link(item.id, item.title, 'wh-moving-row');
      entry.prepend(glyph('dossier', doc, 14));
      entry.dataset.whFocus = 'moving:' + item.id;
      if (item.unread) {
        entry.dataset.unread = '';
        entry.setAttribute('aria-label', item.title + ' · unread');
      }
      return entry;
    });
    children.push(...entries);
    const canExpand = paged || !visit.showAll && moving.length > 6;
    body?.toggleAttribute('data-summary-expanded', Boolean(visit.showAll));
    let show;
    if (canExpand || compact) {
      // A live update can replace an explicitly expanded list with a new
      // bounded snapshot. Keep its first page open and name the remainder.
      const label = visit.showAll ? compact ? 'Show less' : '+ ' + (rows.total - moving.length) + ' more' : 'Show all';
      show = summaryToggle ?? node('button', 'wh-show-all', label);
      if (show.textContent !== label) show.textContent = label;
      show.type = 'button';
      show.dataset.whFocus = 'show-all';
      if (compact) show.setAttribute('aria-expanded', String(Boolean(visit.showAll)));
      show.onclick = async () => {
        if (!current() || !show.isConnected || show.disabled) return;
        if (compact && visit.showAll) {
          const top = actions.getBoundingClientRect().top;
          visit.showAll = false;
          expandedAt = undefined;
          paint(boundedRows);
          actions.querySelector('.wh-show-all')?.focus({ preventScroll: true });
          const delta = actions.getBoundingClientRect().top - top;
          if (delta) doc.defaultView?.scrollBy({ top: delta, behavior: 'instant' });
          return;
        }
        const index = compact ? 0 : entries.length;
        let all = rows;
        if (paged) {
          const version = visit.rowVersion;
          const request = {};
          expansionRequests.set(show, request);
          const ownsRequest = () => expansionRequests.get(show) === request;
          const valid = () => ownsRequest() && current() && show.isConnected && version === visit.rowVersion && !visit.pending;
          show.disabled = true;
          try {
            all = await expand(valid, true);
            if (!valid()) return;
          } catch (error) {
            if (valid()) failed(error);
            return;
          } finally {
            if (ownsRequest()) {
              expansionRequests.delete(show);
              show.disabled = false;
            }
          }
        }
        visit.showAll = true;
        paint(all);
        if (paged) expandedAt = rows.commit_seq;
        const firstNew = section.querySelectorAll('.wh-moving-row')[index] ??
          body?.querySelector('.wh-wait:not([hidden]) :is(button:not([hidden]), a[href])') ??
          body?.querySelector('.wh-depth');
        firstNew?.focus({ preventScroll: true });
      };
    }
    let dock;
    if (count) {
      // The Dock holds this element for positioning and focus restoration.
      more ??= node('button', 'wh-more');
      more.type = 'button';
      more.dataset.whFocus = 'more-dossiers';
      const dockLabel = count + ' more in Dossiers ›';
      if (more.textContent !== dockLabel) more.textContent = dockLabel;
      more.setAttribute('aria-haspopup', 'dialog');
      more.setAttribute('aria-controls', 'open-dossiers-popup');
      more.onclick = () => { if (current()) openDock(more); };
      dock = more;
    }
    if (actions) {
      // Keep the compact toggle mounted when a Dock refill lands during a press.
      if (!actions.contains(show)) actions.prepend(show);
      if (dock && !actions.contains(dock)) actions.append(dock);
      if (!dock) actions.querySelector('.wh-more')?.remove();
    } else {
      if (show) children.push(show);
      if (dock) children.push(dock);
    }
    section.replaceChildren(...children);
    if (focus) {
      const match = [...entries, show, dock].find(el => el?.dataset.whFocus === focus);
      const fallback = compact || paged ? show : null;
      (match ?? fallback)?.focus({ preventScroll: true });
    }
  };
  return rows => {
    // Live Dock refills are bounded even while Show all displays a full page.
    boundedRows = rows;
    paint(rows);
  };
}

export function recentWork(work, end) {
  return work?.observed && Number.isSafeInteger(work.seen_ms) && end - work.seen_ms <= 3_600_000;
}

// The flat list includes topics in collapsed folders. Never imply an exact
// total if Core stopped at the page or byte limit.
export function topicTiles(page, workspaceId, viewer, end) {
  const titles = new Map(), workers = new Set();
  const rows = page.items.filter(row => {
    if (row.workspace_id !== workspaceId || row.kind !== 'topic' || row.archived || row.replaced_by ||
        row.state === 'done' || titles.has(row.id)) return false;
    titles.set(row.id, row.title);
    if (recentWork(row.work, end)) workers.add(row.work.by);
    return true;
  });
  rows.sort((a, b) => b.activity_ms - a.activity_ms || b.message_count - a.message_count);
  const tiles = rows.slice(0, 9).map((row, rank) => {
    const last = row.latest_message;
    const waiting = waitTotal(row.wait_counts) || Number(waitsOn(row).includes(viewer));
    const working = recentWork(row.work, end);
    return { id: row.id, title: row.title, messageId: last?.id, size: sizeFor(rank), waiting, working, unread: row.unread,
      stage: waiting ? 'Waiting on you' : working ? 'Working' : 'Open',
      detail: { replies: row.message_count, last_ms: row.activity_ms,
        now: last && !last.removed && !last.withheld ? last.opening : '' } };
  });
  return { tiles, total: rows.length, more: page.next_cursor != null, titles, workers };
}

function activityAge(last, asOf) {
  if (!Number.isFinite(last) || !Number.isFinite(asOf)) return '';
  const minutes = Math.floor((asOf - last) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return minutes + ' min';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h';
  return Math.floor(minutes / 1440) + ' d';
}

// Dossiers may refill or move independently of this summary snapshot.
// Join by root so a new row never inherits another dossier's activity.
export function dossierMap(section, { node, link, current, openDock, openCount, more, details = [], asOf, topics = false }) {
  const byRoot = new Map(details.map(item => [item.root_id, item]));
  let signature;
  return (rows, openingCount) => {
    const data = topics ? rows : rows ? dossierTiles(rows) : { total: openingCount, tiles: null };
    const next = JSON.stringify(data);
    if (next === signature) return;
    signature = next;
    const { total, tiles } = data;
    const count = String(total) + (data.more ? '+' : '');
    const unit = topics ? 'topic' : 'dossier';
    openCount.textContent = ' · ' + count + ' open ' + unit + (count === '1' ? '' : 's');
    if (!total) return section.replaceChildren();
    const focus = section.ownerDocument.activeElement?.dataset?.whFocus;
    const grid = node('div', 'wh-map');
    const heading = node('h4', 'wh-label', (topics ? 'Topics · ' : 'Dossiers · ') + count);
    if (!tiles) {
      // The opening knows how many dossiers there are. Reserve the same
      // grid without making any partial rows focusable or actionable.
      grid.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < Math.min(total, 9); i++) {
        const space = node('span', 'wh-tile');
        space.dataset.size = sizeFor(i);
        grid.append(space);
      }
      if (total > 9) grid.append(node('span', 'wh-tile wh-more'));
      return section.replaceChildren(heading, grid);
    }
    for (const tile of tiles) {
      const { id, title, size, waiting, working, stage, unread } = tile;
      const entry = link(id, '', 'wh-tile');
      entry.dataset.whFocus = 'tile-' + id;
      entry.dataset.size = size;
      if (working) entry.dataset.working = '';
      const detail = tile.detail ?? byRoot.get(id);
      const now = detail?.now && messagePreview({ body: detail.now });
      const age = detail && activityAge(detail.last_ms, asOf);
      const unreadText = unread > 0 ? unread + ' unread' : '';
      const meta = detail ? String(detail.replies) + (age ? ' · ' + age : '') : unreadText;
      const summary = [title, stage, now, waiting && waiting + ' waiting on you', unreadText,
        detail && detail.replies + (topics ? (detail.replies === 1 ? ' message' : ' messages') :
          (detail.replies === 1 ? ' reply' : ' replies')),
        age && 'Last activity ' + (age === 'now' ? 'just now' : age + ' ago')].filter(Boolean).join(' · ');
      entry.setAttribute('aria-label', summary);
      const top = node('span', 'wh-tile-top');
      top.append(node('span', 'wh-tile-name', title));
      if (waiting) {
        entry.dataset.waiting = '';
        top.append(node('span', 'wh-tile-waits', waiting + ' ?'));
      }
      if (unread) top.append(node('span', 'wh-tile-dot'));
      entry.append(top, node('span', 'wh-tile-stage', now || stage), node('span', 'wh-tile-meta', meta));
      grid.append(entry);
    }
    if (total > tiles.length || data.more) {
      // The popup keeps its opener for positioning and restoring focus.
      // Keep the same button across both list refills and card refreshes.
      more ??= node('button', 'wh-tile wh-more');
      more.textContent = topics ? 'All topics' : '+' + (total - tiles.length) + ' in Dossiers';
      if (!topics) more.setAttribute('aria-haspopup', 'dialog');
      more.setAttribute('aria-controls', topics ? 'topic-navigation' : 'open-dossiers-popup');
      more.type = 'button';
      more.dataset.whFocus = topics ? 'more-topics' : 'more-dossiers';
      more.onclick = () => { if (current()) openDock(more); };
      grid.append(more);
    }
    section.replaceChildren(heading, grid);
    if (focus) [...grid.children].find(el => el.dataset.whFocus === focus)?.focus({ preventScroll: true });
  };
}
