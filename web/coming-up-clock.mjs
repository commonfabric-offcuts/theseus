import { glyph } from './glyphs.mjs';
import { clock, dayStart } from './times.mjs';

let time, day;

export function comingWhen(item, now = clock.now()) {
  if (item.waiting) return 'waiting on you';
  time ??= new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
  day ??= new Intl.DateTimeFormat('en-US', { weekday: 'short' });
  const ms = item.next_ms;
  return (dayStart(ms) === dayStart(now) ? '' : day.format(ms) + ' ') + time.format(ms);
}

// The rail has no type chip. A confirmation also carries an ask_id,
// so only the explicit kind can identify a snoozed item.
function railLabel({ kind, what, snooze_kind }) {
  if (kind === 'snooze') return snooze_kind === 'preview' ? 'Snoozed preview' : 'Snoozed ask';
  if (kind === 'wiki' && !/\bwiki$/i.test(what)) return what + ' wiki';
  if (kind === 'research' && !/\bresearch$/i.test(what)) return what + ' research';
  return what;
}

// Core has already applied the reader's visibility and rolling 24-hour window.
// Include the rendered calendar day in the rail's unchanged-row comparison.
export function clockLines(items, now = clock.now()) {
  if (!Array.isArray(items) || !items.length) return null;
  const lines = items.filter(item => typeof item?.what === 'string' && Number.isSafeInteger(item.next_ms) && Math.abs(item.next_ms) <= 8.64e15)
    .sort((a, b) => a.next_ms - b.next_ms).slice(0, 3)
    .map(item => ({ what: railLabel(item), when: comingWhen(item, now) }));
  return lines.length ? lines : null;
}

export function appendRailClock(link, lines) {
  const doc = link.ownerDocument;
  const mark = doc.createElement('span');
  mark.className = 'topic-rail-clock';
  const labels = lines.map(({ what, when }) => what + ' · ' + when);
  mark.title = labels.join('\n');
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', 'Coming up: ' + labels.join('; '));
  // Keep the time legible even when a long title exceeds the rail width.
  const tip = doc.createElement('span');
  tip.className = 'topic-clock-tip';
  tip.setAttribute('aria-hidden', 'true');
  for (const { what, when } of lines) {
    const line = doc.createElement('span');
    line.dataset.what = what;
    line.dataset.when = ' · ' + when;
    tip.append(line);
  }
  // Keep the title on the labelled clock. The actual pointer target
  // opts out of inheriting it so only the styled tooltip opens on hover.
  const face = doc.createElement('span');
  face.className = 'topic-clock-face';
  face.setAttribute('title', '');
  face.append(glyph('clock', doc, 12));
  mark.append(face, tip);
  link.append(mark);
}
