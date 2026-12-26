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

export function dossierCalendarRows(rows, now) {
  const today = new Date(dayStart(now));
  const atDay = offset => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  const tomorrow = nextDayStart(+today);
  const yesterday = atDay(-1);
  const sinceMonday = (today.getDay() + 6) % 7;
  const week = atDay(-sinceMonday);
  const lastWeek = atDay(-sinceMonday - 7);
  const month = new Date(today.getFullYear(), today.getMonth(), 1).getTime();

  return Array.from(rows, row => {
    const ms = row.activity_ms;
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8.64e15)
      return { row, group: 'Date unavailable' };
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
    return { row, group, ms, label: (showTime ? time : day).format(ms), spoken: fullDate.format(ms) };
  }).sort((left, right) => (right.ms ?? -1) - (left.ms ?? -1) ||
    (right.row.placement?.observed_through ?? 0) - (left.row.placement?.observed_through ?? 0));
}
