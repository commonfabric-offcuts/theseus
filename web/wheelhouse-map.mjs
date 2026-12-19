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
export function dossierMap(section, { node, link, current, openDock, openCount, more, details = [], asOf }) {
  const byRoot = new Map(details.map(item => [item.root_id, item]));
  let signature;
  return (rows, openingCount) => {
    const data = rows ? dossierTiles(rows) : { total: openingCount, tiles: null };
    const next = JSON.stringify(data);
    if (next === signature) return;
    signature = next;
    const { total, tiles } = data;
    openCount.textContent = ' · ' + total + (total === 1 ? ' open dossier' : ' open dossiers');
    if (!total) return section.replaceChildren();
    const focus = section.ownerDocument.activeElement?.dataset?.whFocus;
    const grid = node('div', 'wh-map');
    const heading = node('h4', 'wh-label', 'Dossiers · ' + total);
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
      const detail = byRoot.get(id);
      const now = detail?.now && messagePreview({ body: detail.now });
      const age = detail && activityAge(detail.last_ms, asOf);
      const unreadText = unread > 0 ? unread + ' unread' : '';
      const meta = detail ? String(detail.replies) + (age ? ' · ' + age : '') : unreadText;
      entry.title = [title, stage, now, waiting && waiting + ' waiting on you', unreadText,
        detail && detail.replies + (detail.replies === 1 ? ' reply' : ' replies'),
        age && 'Last activity ' + (age === 'now' ? 'just now' : age + ' ago')].filter(Boolean).join(' · ');
      entry.setAttribute('aria-label', entry.title);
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
    if (total > tiles.length) {
      // The popup keeps its opener for positioning and restoring focus.
      // Keep the same button across both list refills and card refreshes.
      more ??= node('button', 'wh-tile wh-more');
      more.textContent = '+' + (total - tiles.length) + ' in Dossiers';
      more.setAttribute('aria-haspopup', 'dialog');
      more.setAttribute('aria-controls', 'open-dossiers-popup');
      more.type = 'button';
      more.dataset.whFocus = 'more-dossiers';
      more.onclick = () => { if (current()) openDock(more); };
      grid.append(more);
    }
    section.replaceChildren(heading, grid);
    if (focus) [...grid.children].find(el => el.dataset.whFocus === focus)?.focus({ preventScroll: true });
  };
}
