import { wikiFactControl, wikiFactParts } from './wiki-fact-words.mjs';
import { PressHold } from './press-hold.mjs';

const dates = {
  clock: new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: 'UTC' }),
  day: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }),
  month: new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  year: new Intl.DateTimeFormat(undefined, { year: 'numeric', timeZone: 'UTC' }),
};
const presses = new WeakMap();

export function beforeViewPaint(doc) {
  if (!presses.has(doc)) presses.set(doc, new PressHold(doc));
  return presses.get(doc).over();
}

function timeOf(doc, item) {
  const time = doc.createElement('time');
  const timestamp = new Date(item.date_ms);
  if (!Number.isFinite(timestamp.getTime())) {
    time.textContent = 'Date unavailable';
    return time;
  }
  const instant = timestamp.toISOString();
  if (item.date_precision === 'minute') {
    time.dateTime = instant.slice(0, -8);
    const separator = doc.createElement('span');
    separator.className = 'wiki-timeline-separator';
    separator.textContent = ' · ';
    const clock = doc.createElement('span');
    clock.className = 'wiki-timeline-clock';
    clock.textContent = dates.clock.format(timestamp);
    time.append(dates.day.format(timestamp), separator, clock);
    return time;
  }
  const iso = instant.split('T')[0];
  const precision = item.date_precision === 'month' || item.date_precision === 'year' ? item.date_precision : 'day';
  time.dateTime = precision === 'day' ? iso : iso.slice(0, precision === 'month' ? -3 : -6);
  time.textContent = dates[precision].format(timestamp);
  return time;
}

export function renderView({ host, view, items, hasMore, today, openFact, addSources, questionControls, preview = false }) {
  const doc = host.ownerDocument;
  const canFindNext = view.order === 'date' || !hasMore ||
    items.some(item => item.date_ms != null && item.date_ms < today);
  const next = canFindNext && items.reduce((nearest, item) => {
    if (item.kind === 'task' || item.kind === 'question' || item.date_ms < today) return nearest;
    if (!nearest || item.date_ms < nearest.date_ms ||
        (item.date_ms === nearest.date_ms && item.fact_id < nearest.fact_id)) return item;
    return nearest;
  }, null);
  const list = doc.createElement('ol');
  list.className = 'wiki-timeline';
  for (const item of items) {
    const row = doc.createElement('li');
    const question = item.kind === 'question' && item.answer_options;
    const task = item.kind === 'task';
    const status = question ? 'question' : (task ? item.done_ms != null : item.date_ms < today) ? 'done' :
      task ? 'task' : item === next ? 'next' : 'later';
    row.dataset.timelineStatus = status;
    row.dataset.wikiPictureRow = item.subject;
    const disputed = item.validation_status === 'disputed';
    row.toggleAttribute('data-timeline-disputed', disputed);

    const when = doc.createElement('div');
    when.className = 'wiki-timeline-when';
    if (question) when.textContent = 'Not known yet';
    else when.append(timeOf(doc, item));
    const marker = doc.createElement('span');
    marker.className = 'wiki-timeline-marker';
    marker.setAttribute('aria-hidden', 'true');

    const event = doc.createElement('div');
    event.className = 'wiki-timeline-event';
    const fact = doc.createElement('button');
    fact.type = 'button';
    fact.className = 'wiki-timeline-fact';
    fact.dataset.factId = item.fact_id;
    fact.textContent = item.value ?? item.words;
    fact.onclick = () => openFact(item.fact_id, fact);
    if (preview) row.onclick = event => {
      if (!event.target.closest('button, a, .wiki-fact-words') && doc.getSelection()?.isCollapsed) fact.click();
    };
    event.append(wikiFactControl(doc, fact, wikiFactParts(doc, fact.textContent), fact.className));
    if (question) {
      const controls = questionControls?.(item);
      if (controls) event.append(controls);
    }
    if (disputed || item.sources?.length) {
      const sources = doc.createElement('div');
      sources.className = 'wiki-timeline-sources';
      if (disputed) {
        const label = doc.createElement('span');
        label.className = 'wiki-timeline-disputed';
        label.textContent = 'Disputed';
        sources.append(label);
      }
      if (item.sources?.length) addSources(sources, item.sources);
      event.append(sources);
    }
    row.append(when, marker, event);
    list.append(row);
  }
  host.replaceChildren(list);
  if (!items.length) {
    const empty = doc.createElement('p');
    empty.className = 'knowledge-status';
    empty.textContent = 'No steps match this view.';
    host.append(empty);
  }
}
