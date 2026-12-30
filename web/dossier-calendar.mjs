import { dayStart, nextDayStart } from './times.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('en-US', {
  month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' });
const monthName = new Intl.DateTimeFormat('en-US', { month: 'long' });
const monthAndYear = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

export const DOSSIER_CALENDAR_THRESHOLD = 20;

export function dossierCalendarKey(instance, actor, topic) {
  return 'theseus-dossier-calendar:' + JSON.stringify([instance, actor, topic]);
}

// Build the local boundaries once per paint. For you already has a ranked,
// scoped list and needs only the heading, not a second sort or time labels.
export function calendarHeadings(now) {
  const today = new Date(dayStart(now));
  const atDay = offset => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  const tomorrow = nextDayStart(+today);
  const yesterday = atDay(-1);
  const sinceMonday = (today.getDay() + 6) % 7;
  const week = atDay(-sinceMonday);
  const lastWeek = atDay(-sinceMonday - 7);
  const month = new Date(today.getFullYear(), today.getMonth(), 1).getTime();

  return ms => {
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8.64e15)
      return { group: 'Date unavailable' };
    const when = new Date(ms);
    let group, showTime = true;
    if (ms >= tomorrow) group = day.format(ms);
    else if (ms >= +today) group = 'Today';
    else if (ms >= yesterday) group = 'Yesterday';
    else if (ms >= week) group = weekday.format(ms);
    else {
      showTime = false;
      if (ms >= lastWeek) group = 'Last week';
      else if (ms >= month) group = 'Earlier in ' + monthName.format(ms);
      else group = (when.getFullYear() === today.getFullYear() ? monthName : monthAndYear).format(ms);
    }
    return { group, ms, showTime };
  };
}

export function makeCalendarHeading(doc, tag, group) {
  const element = doc.createElement(tag), title = doc.createElement('h3'), badge = doc.createElement('span');
  element.className = 'dossier-calendar-heading';
  badge.className = 'dossier-calendar-count';
  title.append(group, badge);
  element.append(title);
  return { element, badge, group };
}

export function dossierCalendarRows(rows, now) {
  const heading = calendarHeadings(now);
  return Array.from(rows, row => {
    const { group, ms, showTime } = heading(row.activity_ms);
    if (ms === undefined) return { row, group };
    return { row, group, ms, label: (showTime ? time : day).format(ms), spoken: fullDate.format(ms) };
  }).sort((left, right) => (right.ms ?? -1) - (left.ms ?? -1) ||
    (right.row.placement?.observed_through ?? 0) - (left.row.placement?.observed_through ?? 0));
}
