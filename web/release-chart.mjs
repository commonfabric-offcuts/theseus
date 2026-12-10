import { literalTextAt } from './message-format.mjs';
import { linkNode } from './links.mjs';
import { routeHref } from './topic-navigation.mjs';

const NS = 'http://www.w3.org/2000/svg';
const MAX_RELEASES = 40;
const DAY_RELEASES = 12;
const MAX_PROJECTED = 10;
const UP_NEXT_COUNT = 4;
const MAX_SOURCE = 32000;
const PASSAGES = /\r?\nRelease passages\r?\n/;
const LEAD_PASSAGES = /\r?\nLead time passages\r?\n/;
const PROJECTED_PASSAGES = /\r?\nProjected passages\r?\n/;
const waitWords = new Map([
  [null, 'ready to land'],
  ['landing_path', 'landing path not checked yet, so estimated as judged'],
  ['build', 'still being built'],
  ['auditor', "waiting for the auditor's approval"],
  ['local_comparison', 'waiting for the Node comparison with live'],
  ['hosted_evidence', 'waiting for its judged evidence'],
  ['holding_ask', 'held by an Ask'],
  ['hands_on', 'hands-on work, so estimated without a landing'],
  ['landing_offer', 'waiting for its landing offer to go out'],
  ['landing_slot', 'waiting for the landing slot'],
]);
const DAY_FORECAST_PASSAGES = /\r?\nDay forecast passages\r?\n/;
const quoteSpans = new WeakMap();
export const chartQuoteMark = '.release-chart-stop,[data-day-forecast-quote]';
export const releaseChartQuoteSpan = target =>
  quoteSpans.get(target?.closest?.(chartQuoteMark + ',.chart-readout,.release-chart-quote'));
const HEIGHT = 166, TOP = 18, BOTTOM = 130, SLOT = 44, SCALE_WIDTH = 28;
const BAR_WIDTH = 22, LEAD_SCALE_WIDTH = 39, PREDICTION_WIDTH = BAR_WIDTH + 8;
let hatchNumber = 0;
const minutes = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const liveTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
// The chart's 44-pixel columns leave room for local hours and minutes.
// The projection stamp and each stop's readout use the full local time.
const axisTime = time => clock.formatToParts(time).filter(part => part.type !== 'dayPeriod')
  .map(part => part.value).join('').trim();

const objectWith = (value, keys) => value !== null && typeof value === 'object' &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const id = value => Number.isSafeInteger(value) && value >= 1;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const duration = value => value === null || Number.isFinite(value) && value >= 0;
const positive = value => Number.isFinite(value) && value > 0;
const minuteY = (value, cap) => BOTTOM - Math.min(value / cap, 1) * (BOTTOM - TOP);
const minuteTicks = cap => [0, cap / 2, cap];
const titleText = value => typeof value === 'string' && value.trim() && [...value].length <= 500;
const itemSize = value => value === null || ['small', 'medium', 'large'].includes(value);
const numberOrRun = value => id(value) || Array.isArray(value) && value.length === 2 &&
  value.every(id) && value[0] < value[1];
const waitingNames = names => Array.isArray(names) && names.length > 0 &&
  names.every(name => typeof name === 'string' && name.trim() && [...name].length <= 100);
const waitingLabel = names => `on ${names.length > 1 ? names.length : names[0].trim().split(/\s/u, 1)[0]}`;
const askRoute = ref => ({ kind: 'topic', id: ref.topic_id, message: ref.message_id });

function validProjectedRow(row, version) {
  if (!Number.isFinite(row?.gap_minutes) || row.gap_minutes < 0) return false;
  const fields = version === 5 ? ['gap_minutes', 'waiting_on'] : ['gap_minutes'];
  if (version === 5 && !waitWords.has(row.waiting_on)) return false;
  if (version === 5 && Object.hasOwn(row, 'waiting_for')) {
    if (row.waiting_on !== 'holding_ask' || row.gap_minutes !== 0 || !waitingNames(row.waiting_for)) return false;
    fields.push('waiting_for');
  }
  if (objectWith(row, ['items', ...fields])) {
    return Array.isArray(row.items) && row.items.length && row.items.every(item =>
      objectWith(item, ['number', 'title', 'size']) && id(item.number) && titleText(item.title) && itemSize(item.size));
  }
  return objectWith(row, ['item_numbers', ...fields]) && Array.isArray(row.item_numbers) &&
    row.item_numbers.length && row.item_numbers.every(numberOrRun);
}

function projectTimes(rows, lastTime, snapshotTime, version) {
  let time = version === 5 ? Math.max(lastTime, snapshotTime) : lastTime;
  return rows.map((row, index) => {
    time += Math.round(row.gap_minutes * 60000);
    if (index === 0) time = Math.max(time, snapshotTime);
    return time;
  });
}

function validPredictions(data, field) {
  if (!Array.isArray(data[field])) return false;
  const spans = [];
  let lastTime = -1;
  for (const group of data[field]) {
    if (!Array.isArray(group) || group.length !== 2) return false;
    const [time, numbers] = group;
    if (!timestamp(time) || time <= lastTime || !Array.isArray(numbers) ||
        !numbers.length || !numbers.every(numberOrRun)) return false;
    lastTime = time;
    for (const number of numbers) spans.push(Array.isArray(number) ? number : [number, number]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  if (!spans.every(([start], index) => index === 0 || spans[index - 1][1] < start)) return false;
  if (data.version === 6) return true;
  if (!data.release_predictions || Array.isArray(data.release_predictions) ||
      typeof data.release_predictions !== 'object') return false;
  const releases = Object.entries(data.release_predictions);
  return releases.length <= MAX_RELEASES && releases.every(([number, time]) =>
    id(Number(number)) && String(Number(number)) === number && timestamp(time));
}

function validDayZone(value) {
  if (typeof value !== 'string' || value.length > 128 || !/^[A-Za-z0-9_.+\/-]+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function validRange(range) {
  if (!(objectWith(range, ['date', 'time_zone', 'start_ms', 'end_ms']) &&
    typeof range.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(range.date) &&
    validDayZone(range.time_zone) && timestamp(range.start_ms) && timestamp(range.end_ms) &&
    range.start_ms < range.end_ms)) return false;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: range.time_zone, calendar: 'iso8601', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const localDate = stamp => {
    const parts = Object.fromEntries(formatter.formatToParts(stamp).map(part => [part.type, part.value]));
    return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
  };
  return localDate(range.start_ms) === range.date && localDate(range.end_ms - 1) === range.date &&
    localDate(range.start_ms - 1) !== range.date && localDate(range.end_ms) !== range.date;
}

function validDay(day) {
  const optionalTime = value => value === null || timestamp(value);
  const optionalWords = value => value === null || typeof value === 'string' && value.trim();
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const item = row => objectWith(row, ['number', 'title', 'wait', 'hold',
    'first_ms', 'late_minutes', ...(row?.waiting_for === undefined ? [] : ['waiting_for'])]) &&
    (row.waiting_for === undefined || waitingNames(row.waiting_for)) && id(row.number) && titleText(row.title) &&
    optionalWords(row.wait) && optionalWords(row.hold) &&
    optionalTime(row.first_ms) && (row.late_minutes === null || count(row.late_minutes));
  const fields = ['at_ms', 'items_left', 'shipped_items', 'pace_per_hour',
    'recent_releases', 'up_next', 'expected_ms', 'slow_ms'];
  const hasHeld = day && Object.hasOwn(day, 'held_now');
  if (hasHeld) fields.push('held_now');
  const hasBlocked = day && Object.hasOwn(day, 'blocked_next');
  if (hasBlocked) fields.push('blocked_next');
  if (day && Object.hasOwn(day, 'time_zone')) {
    if (!validDayZone(day.time_zone)) return false;
    fields.push('time_zone');
  }
  return objectWith(day, fields) &&
    timestamp(day.at_ms) && count(day.items_left) && count(day.shipped_items) &&
    Number.isFinite(day.pace_per_hour) && day.pace_per_hour >= 0 &&
    optionalTime(day.expected_ms) && optionalTime(day.slow_ms) &&
    (day.expected_ms === null || day.expected_ms >= day.at_ms) &&
    (day.slow_ms === null || day.expected_ms !== null && day.slow_ms > day.expected_ms) &&
    Array.isArray(day.recent_releases) && day.recent_releases.every(row =>
      Array.isArray(row) && row.length === 3 && id(row[0]) && timestamp(row[1]) &&
      Array.isArray(row[2]) && row[2].every(id)) &&
    Array.isArray(day.up_next) && day.up_next.length === Math.min(day.items_left, UP_NEXT_COUNT) && day.up_next.every(item) &&
    (!hasBlocked || (Array.isArray(day.blocked_next) && day.blocked_next.length > 0 &&
      day.blocked_next.every(row => objectWith(row, ['numbers', 'needs', 'title']) &&
        Array.isArray(row.numbers) && row.numbers.length > 0 && row.numbers.every(numberOrRun) &&
        Array.isArray(row.needs) && row.needs.length > 0 && row.needs.every(id) &&
        typeof row.title === 'string' && row.title.length <= 150))) &&
    (!hasHeld || (Array.isArray(day.held_now) && day.held_now.length <= UP_NEXT_COUNT &&
      day.held_now.every(row => item(row) && row.waiting_for && row.wait &&
        (row.first_ms !== null || row.late_minutes === null))));
}

function validLeadItem(item, deployed) {
  const start = item.first_build_ms;
  return (item.building_ms === null || start !== null &&
    timestamp(item.building_ms) && item.building_ms <= deployed - start) &&
    (item.filed_to_build_ms === null || start !== null &&
      timestamp(item.filed_to_build_ms) && item.filed_to_build_ms <= start);
}

export function parseReleaseChart(source) {
  if (source.length > MAX_SOURCE && [...source].length > MAX_SOURCE) return null;
  let data;
  const end = PASSAGES.exec(source)?.index ?? DAY_FORECAST_PASSAGES.exec(source)?.index;
  try { data = JSON.parse(source.slice(0, end)); } catch { return null; }
  const fields = ['version', 'kind', 'gap_cap_minutes', 'lead_cap_minutes', 'releases'];
  const predictionField = data?.version === 6 && Object.hasOwn(data, 'day_predictions') ?
    'day_predictions' : 'first_predictions';
  if (data?.version >= 3 && data.version <= 5) fields.push('projected_at_ms', 'projected');
  if (data?.version === 4 || data?.version === 5) fields.push('first_predictions', 'release_predictions');
  if (data?.version === 6) fields.push('day', predictionField);
  if (data?.version === 6 && Object.hasOwn(data, 'day_promises')) {
    if (typeof data.prediction_workspace !== 'string' || !data.prediction_workspace ||
        !validPredictions(data, 'day_promises')) return null;
    fields.push('day_promises', 'prediction_workspace');
    if (Object.hasOwn(data, 'prediction_versions')) {
      const versions = ['pipeline', 'pipeline_facts', 'workspace'];
      if (!objectWith(data.prediction_versions, versions) || versions.some(key =>
        !Number.isSafeInteger(data.prediction_versions[key]) || data.prediction_versions[key] < 0)) return null;
      fields.push('prediction_versions');
    }
  }
  if (data?.version === 6 && data.build_allowance === true) fields.push('build_allowance');
  const splitLead = data?.version === 6 && data.lead_split === true;
  if (splitLead) fields.push('lead_split');
  const scoped = data?.version === 6 && Object.hasOwn(data, 'range');
  if (scoped) {
    if (!validRange(data.range)) return null;
    fields.push('range');
  }
  if (data?.version === 5 && Object.hasOwn(data, 'more_waiting')) {
    if (data.more_waiting !== true) return null;
    fields.push('more_waiting');
  }
  if (!objectWith(data, fields) ||
      ![1, 2, 3, 4, 5, 6].includes(data.version) || data.kind !== 'dev_releases' || !positive(data.gap_cap_minutes) ||
      !positive(data.lead_cap_minutes) || !Array.isArray(data.releases) ||
      (data.version !== 6 && !data.releases.length) ||
      !scoped && data.releases.length > (data.version === 6 ? DAY_RELEASES : MAX_RELEASES)) return null;
  const releases = new Set();
  const itemFields = ['number', 'title', 'first_build_ms'];
  if (data.version >= 2) itemFields.push('review_rounds');
  if (splitLead) itemFields.push('building_ms', 'filed_to_build_ms');
  const releaseFields = ['release', 'deployed_ms', 'gap_minutes', 'median_10_minutes', 'lead_minutes', 'items'];
  let lastTime = 0;
  for (const row of data.releases) {
    const fields = row && Object.hasOwn(row, 'schema_step') ? [...releaseFields, 'schema_step'] : releaseFields;
    if (!objectWith(row, fields) ||
        (fields !== releaseFields && typeof row.schema_step !== 'boolean') ||
        !id(row.release) || releases.has(row.release) || !timestamp(row.deployed_ms) || row.deployed_ms < lastTime ||
        (scoped && (row.deployed_ms < data.range.start_ms || row.deployed_ms >= data.range.end_ms)) ||
        !duration(row.gap_minutes) || !duration(row.median_10_minutes) || !duration(row.lead_minutes) ||
        !Array.isArray(row.items) || !row.items.every(item =>
          objectWith(item, item?.prediction_miss === undefined ? itemFields : [...itemFields, 'prediction_miss']) &&
          (item.prediction_miss === undefined || data.version === 6 &&
            objectWith(item.prediction_miss, ['number', 'promised_ms', 'miss_minutes']) &&
            item.prediction_miss.number === item.number && timestamp(item.prediction_miss.promised_ms) &&
            Number.isSafeInteger(item.prediction_miss.miss_minutes)) && id(item.number) &&
          titleText(item.title) &&
          (item.first_build_ms === null || timestamp(item.first_build_ms) && item.first_build_ms <= row.deployed_ms) &&
          (!splitLead || validLeadItem(item, row.deployed_ms)) &&
          (data.version === 1 || item.review_rounds === null || id(item.review_rounds)))) return null;
    releases.add(row.release);
    lastTime = row.deployed_ms;
  }
  if (data.version >= 3 && data.version <= 5) {
    if (!timestamp(data.projected_at_ms) || !Array.isArray(data.projected) || data.projected.length > MAX_PROJECTED ||
        !data.projected.every(row => validProjectedRow(row, data.version))) return null;
    if (!projectTimes(data.projected, lastTime, data.projected_at_ms, data.version).every(timestamp)) return null;
  }
  if (data.version >= 4 && !validPredictions(data, predictionField)) return null;
  if (data.version === 6 && !validDay(data.day)) return null;
  if (scoped && data.day.recent_releases.some(([, at]) => at < data.range.start_ms || at >= data.range.end_ms)) return null;
  return data;
}

function savedPassages(source, offset, marker, keys, prefix, end = source.length) {
  if (!marker) return new Map();
  const start = marker.index + marker[0].length;
  const lines = [...source.slice(start, end).matchAll(/[^\r\n]+/g)];
  if (lines.length !== keys.length ||
      lines.some(([text], i) => !text.startsWith(prefix(keys[i])) || [...text].length > 400)) return new Map();
  return new Map(lines.map((line, i) => {
    const text = line[0], at = (offset ?? 0) + start + line.index;
    return [keys[i], { start: at, end: at + text.length, text }];
  }));
}

function svg(doc, name, attrs, text) {
  const node = doc.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

const inMinutes = value => value === null ? 'unavailable' : `${minutes.format(value)} min`;
function releaseRounds(row) {
  if (!row.items.length || row.items.some(item => item.review_rounds == null)) return null;
  return Math.max(...row.items.map(item => item.review_rounds));
}

function auditWords(rounds) {
  if (rounds === null) return 'Audit: history unavailable';
  if (rounds === 1) return 'Audit: passed first time';
  return `Audit: ${rounds} rounds`;
}

function releaseLabel(row, rounds) {
  const items = row.items.map(item => `#${item.number} ${item.title}`).join(' · ');
  const grades = row.items.filter(item => item.prediction_miss).map(item => {
    const minutes = item.prediction_miss.miss_minutes;
    const result = minutes ? `${Math.abs(minutes)} min ${minutes > 0 ? 'late' : 'early'}` : 'on time';
    return ` · #${item.number} promise: ${result}`;
  }).join('');
  let prediction = '';
  if (row.prediction_ms !== undefined) {
    const difference = (row.deployed_ms - row.prediction_ms) / 60000;
    const result = difference === 0 ? 'on time' :
      `${inMinutes(Math.abs(difference))} ${difference > 0 ? 'late' : 'early'}`;
    prediction = ` · Predicted ~${clock.format(row.prediction_ms)} · ${result}`;
  }
  const audit = rounds === undefined ? '' : ` · ${auditWords(rounds)}`;
  const schema = row.schema_step === undefined ? '' : row.schema_step ? ' · Schema step' : ' · No schema step';
  return `Release ${row.release} · Live ${liveTime.format(row.deployed_ms)}${prediction}${grades} · Since previous release ${inMinutes(row.gap_minutes)} · Lead time ${inMinutes(row.lead_minutes)}${audit} · ${items || 'No pipeline items'}${schema}`;
}

function wholeTime(value) {
  const minutes = Math.round(value);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
}

function leadLabel(row) {
  const fields = [`Release ${row.release}`];
  if (row.lead_minutes !== null) fields.push(`Lead time ${wholeTime(row.lead_minutes)}`);
  for (const item of row.items) {
    const split = item.building_ms === null ? 'Split unknown' :
      `Building ${wholeTime(item.building_ms / 60000)} · Waiting ${wholeTime((row.deployed_ms - item.first_build_ms - item.building_ms) / 60000)}`;
    const filed = item.filed_to_build_ms ?
      ` · Filed ${wholeTime(item.filed_to_build_ms / 60000)} before Build` : '';
    fields.push(`#${item.number} ${item.title} · ${split}${filed}`);
  }
  if (!row.items.length) fields.push('No pipeline items');
  fields.push(auditWords(releaseRounds(row)));
  return fields.join(' · ').replace(/\s+/gu, ' ').trim();
}

function leadPlot(rows) {
  const values = rows.filter(row => row.lead_minutes !== null)
    .sort((left, right) => right.lead_minutes - left.lead_minutes);
  const [tallest, next] = values;
  const outlier = next && tallest.lead_minutes > 2 * next.lead_minutes ? tallest.release : null;
  const max = (outlier === null ? tallest : next)?.lead_minutes ?? 0;
  return { cap: (Math.floor(max / 60) + 1) * 60, outlier, columns: rows.length };
}

function longestItem(row) {
  let longest = null;
  for (const item of row.items) {
    if (item.first_build_ms !== null && (!longest || item.first_build_ms < longest.first_build_ms)) longest = item;
  }
  return longest;
}

function paintLeadBar(doc, point, row, x, cap, outlier, hatch, rounds) {
  const value = row.lead_minutes;
  const top = outlier ? TOP : Math.min(BOTTOM - 1, minuteY(value, cap));
  const height = BOTTOM - top;
  const item = longestItem(row);
  const split = item?.building_ms ?? null;
  const built = split === null || !value ? 0 : height * split / (value * 60000);
  const bar = { x, y: top, width: BAR_WIDTH, height };
  point.append(svg(doc, 'rect', { ...bar, class: 'release-lead-bar release-lead-waiting', 'data-value': value }));
  if (built) point.append(svg(doc, 'rect', { ...bar, y: BOTTOM - built, height: built,
    class: 'release-lead-bar release-lead-building' }));
  if (hatch) point.append(svg(doc, 'rect', { ...bar, class: 'release-lead-bar release-chart-hatching',
    fill: hatch, 'aria-hidden': 'true' }));
  if (rounds === null) point.append(svg(doc, 'rect', { ...bar, class: 'release-lead-bar release-lead-audit-unknown',
    'aria-hidden': 'true' }));
  if (outlier) point.append(svg(doc, 'text', { class: 'release-lead-break', x, y: TOP + 13, 'text-anchor': 'middle',
    'aria-hidden': 'true' }, '⫽'));
  if (split === null) point.append(svg(doc, 'text', { class: 'release-lead-unknown', x, y: BOTTOM - 4,
    'text-anchor': 'middle', 'aria-hidden': 'true' }, '?'));
  point.append(svg(doc, 'text', { class: 'chart-value', x, y: top - 4, 'text-anchor': 'middle' }, wholeTime(value)));
}

function projectedLabel(row, time) {
  const items = row.item_numbers ? row.item_numbers.map(value => Array.isArray(value) ?
    `#${value[0]}–#${value[1]}` : `#${value}`).join(', ') :
    row.items.map(item => `#${item.number} ${item.title} · ${item.size ?? 'unsized'}`).join(' · ');
  if (row.waiting_for) return `Projected · ${items} · waiting on ${row.waiting_for.join(', ')}`;
  const wait = waitWords.has(row.waiting_on) ? ` · ${waitWords.get(row.waiting_on)}` : '';
  return `Projected · ${items} · about ${clock.format(time)}${wait} · projected gap ${inMinutes(row.gap_minutes)}`;
}

const auditHatch = {
  tile: { width: 4, height: 4, patternTransform: 'rotate(45)' },
  stripe: { class: 'release-chart-stripe', d: 'M0 2H4' },
};
const schemaStripes = {
  tile: { width: 3, height: 3 },
  stripe: { class: 'release-chart-schema-stripe', d: 'M0 1.5H3' },
};

function barHatch(doc, chart, { tile, stripe } = auditHatch) {
  const name = `release-chart-hatch-${++hatchNumber}`;
  const defs = svg(doc, 'defs', {});
  const pattern = svg(doc, 'pattern', { id: name, patternUnits: 'userSpaceOnUse', ...tile });
  pattern.append(svg(doc, 'path', stripe));
  defs.append(pattern);
  chart.append(defs);
  return `url(#${name})`;
}

function paintLabel(doc, line, label, projected) {
  if (!projected) {
    line.textContent = label;
    return;
  }
  const prefix = doc.createElement('strong');
  prefix.className = 'release-chart-forecast-prefix';
  prefix.textContent = 'Projected';
  line.replaceChildren(prefix, label.slice(prefix.textContent.length));
}

function paintSavedPassage(doc, readout, span, expected) {
  const gap = span.text.lastIndexOf(' · projected gap ');
  const at = gap > 0 ? span.text.lastIndexOf(' · ', gap - 1) : -1;
  const first = 'Projected';
  if (!span.text.startsWith(first + ' · ')) {
    readout.replaceChildren(literalTextAt(doc, span.text, span.start));
    return;
  }
  const prefix = doc.createElement('strong');
  prefix.className = 'release-chart-forecast-prefix';
  prefix.append(literalTextAt(doc, first, span.start));
  if (expected === undefined || at < 0) {
    readout.replaceChildren(prefix, literalTextAt(doc, span.text.slice(first.length), span.start + first.length));
    return;
  }
  // The reader's clock is presentation text between two slices of the stored passage.
  readout.replaceChildren(prefix, literalTextAt(doc, span.text.slice(first.length, at), span.start + first.length),
    ` · about ${clock.format(expected)}`, literalTextAt(doc, span.text.slice(at), span.start + at));
}

function trackMark(doc, chart, readout, { passages, button, times, quoteTimes, time, forecast, lead }) {
  const mark = node => node?.closest?.('[data-release], [data-projected]');
  let hovered = null, focused = null, chosen = null, shown = null;
  for (const point of chart.querySelectorAll('[data-release], [data-projected]')) {
    const release = point.getAttribute('data-release');
    if (times.has(release)) point.setAttribute('aria-description', times.get(release));
    const projected = point.getAttribute('data-projected');
    const span = passages.get(release ?? `projected:${projected}`);
    if (!button || !span) continue;
    const timing = release === null ? forecast?.quoteTimes[projected] : quoteTimes.get(release);
    const quoteWords = timing ? `${span.text} · ${timing}` : span.text;
    quoteSpans.set(point, { span, readout, quoteWords });
  }
  const show = () => {
    const active = hovered ?? focused ?? chosen;
    if (active === shown) return;
    shown = active;
    if (time) time.textContent = times.get(active?.getAttribute('data-release')) ?? '';
    const saved = quoteSpans.get(active);
    quoteSpans.delete(readout);
    if (button) {
      button.hidden = !saved;
      quoteSpans.delete(button);
    }
    if (saved) {
      quoteSpans.set(readout, saved);
      quoteSpans.set(button, saved);
      const label = active.getAttribute('aria-label');
      if (lead && label !== saved.span.text) {
        // The saved quote stays bounded, while the readout can show every item.
        const prefix = saved.span.text.endsWith('…') ? saved.span.text.slice(0, -1) : '';
        if (prefix && label.startsWith(prefix)) {
          readout.replaceChildren(literalTextAt(doc, prefix, saved.span.start), label.slice(prefix.length));
        } else {
          readout.textContent = label;
        }
        return;
      }
      const projected = active.getAttribute('data-projected');
      const expected = projected !== null && !forecast?.rows[projected]?.waiting_for ? forecast?.times[projected] : undefined;
      paintSavedPassage(doc, readout, saved.span, expected);
      return;
    }
    const label = active?.getAttribute('aria-label') ?? '';
    paintLabel(doc, readout, label, active && active.getAttribute('data-projected') !== null);
  };
  chart.addEventListener('pointerover', event => { hovered = mark(event.target); show(); });
  chart.addEventListener('pointerleave', () => { hovered = null; show(); });
  chart.addEventListener('focusin', event => { hovered = null; focused = mark(event.target); show(); });
  chart.addEventListener('focusout', event => { focused = mark(event.relatedTarget); show(); });
  chart.addEventListener('click', event => {
    const target = mark(event.target);
    if (!target) return;
    chosen = target;
    target.focus({ preventScroll: true });
    show();
  });
  chart.addEventListener('keydown', event => {
    const target = mark(event.target);
    if (!target || event.key !== 'Enter' && event.key !== ' ') return;
    event.stopPropagation();
    if (target.localName === 'a') return;
    event.preventDefault();
    hovered = null;
    chosen = target;
    show();
  });
}

const isRollbackLabel = words => /^Release \d+ · Rollback of Release \d+ to Release \d+ · /.test(words);

function plot(doc, rows, labels, title, field, cap, rolling, auditRounds, forecast, lead) {
  const boundary = rows.length * SLOT;
  const right = boundary + (forecast?.rows.length ?? 0) * SLOT;
  const height = auditRounds ? HEIGHT + 12 : HEIGHT;
  const y = value => minuteY(value, cap);
  const chart = svg(doc, 'svg', { class: 'chart', height, role: 'group', 'aria-label': title,
    ...(lead ? { width: '100%' } : { width: right, viewBox: `0 0 ${right} ${height}` }) });
  if (lead) chart.classList.add('release-lead-plot');
  const hatch = auditRounds?.some(rounds => rounds > 1) ? barHatch(doc, chart) : null;
  const schemaBars = rolling && rows.some(row => row.schema_step !== undefined);
  const schemaHatch = schemaBars && rows.some(row => row.schema_step) ? barHatch(doc, chart, schemaStripes) : null;
  if (forecast) chart.append(svg(doc, 'rect', { class: 'release-chart-forecast-wash', x: boundary, y: 0,
    width: right - boundary, height, 'aria-hidden': 'true' }));
  for (const tick of minuteTicks(cap)) {
    const level = y(tick);
    chart.append(svg(doc, 'line', { class: tick ? 'chart-grid' : 'chart-axis', x1: 0,
      x2: lead ? '100%' : right, y1: level, y2: level }));
  }
  const percent = part => `${100 * part / rows.length}%`;
  const cx = index => lead ? percent(index + 0.5) : (index + 0.5) * SLOT;
  rows.forEach((row, index) => {
    const x = cx(index), value = row[field];
    const rounds = auditRounds?.[index], held = rounds > 1;
    const point = svg(doc, 'g', { class: 'release-chart-stop', 'data-release': row.release,
      role: 'button', tabindex: 0, 'aria-label': labels[index] });
    point.append(svg(doc, 'rect', { class: 'release-chart-hit', x: lead ? percent(index) : x - SLOT / 2,
      y: lead ? 0 : TOP, width: lead ? percent(1) : SLOT, height: lead ? height : height - TOP }));
    if (value === null) {
      point.append(svg(doc, 'text', { class: 'chart-label', x, y: BOTTOM - 5, 'text-anchor': 'middle' }, '—'));
    } else if (lead) {
      paintLeadBar(doc, point, row, x, cap, row.release === lead.outlier, held ? hatch : null, rounds);
    } else {
      const bar = { x: x - BAR_WIDTH / 2, y: Math.min(BOTTOM - 1, y(value)), width: BAR_WIDTH,
        height: Math.max(1, BOTTOM - y(value)) };
      let style = rolling ? 's1' : rounds === null ? 'hollow release-chart-unknown' : 's2';
      if (schemaBars) style = row.schema_step === undefined ? 'release-chart-schema-neutral' :
        row.schema_step ? 'release-chart-schema-step' : 'release-chart-schema-steady';
      point.append(svg(doc, 'rect', { ...bar, class: `chart-mark ${style}${held ? ' release-chart-held' : ''}`,
        'data-value': value }));
      if (held) point.append(svg(doc, 'rect', { ...bar, class: 'release-chart-hatching', fill: hatch, 'aria-hidden': 'true' }));
      if (schemaBars && row.schema_step) point.append(svg(doc, 'rect', { ...bar,
        class: 'release-chart-schema-hatching', fill: schemaHatch, 'aria-hidden': 'true' }));
      if (value > cap) point.append(svg(doc, 'text', { class: 'chart-value', x, y: TOP - 5, 'text-anchor': 'middle' },
        minutes.format(value)));
    }
    if (rolling && row.prediction_ms !== undefined) {
      // Compare both live times against the previous actual deployment on the gap scale.
      const gap = (row.gap_minutes ?? 0) + (row.prediction_ms - row.deployed_ms) / 60000;
      point.append(svg(doc, 'rect', { class: 'release-chart-prediction-tick', x: x - PREDICTION_WIDTH / 2,
        y: y(Math.max(0, gap)) - 2, width: PREDICTION_WIDTH, height: 4, 'aria-hidden': 'true' }));
    }
    const rollback = isRollbackLabel(labels[index]);
    const tick = rollback ? `↶ ${row.release}` : String(row.release);
    point.append(svg(doc, 'text', { class: rollback ? 'chart-label release-chart-rollback' : 'chart-label',
      x, y: BOTTOM + 13, 'text-anchor': 'middle' }, tick),
      svg(doc, 'text', { class: 'chart-label muted', x, y: BOTTOM + 26, 'text-anchor': 'middle' }, axisTime(row.deployed_ms)));
    if (held) {
      const center = BOTTOM + 38;
      point.append(svg(doc, 'circle', { class: 'release-chart-round-ring', cx: x, cy: center, r: 7, 'aria-hidden': 'true' }),
        svg(doc, 'text', { class: 'release-chart-round-count', x, y: center + 3, 'text-anchor': 'middle', 'aria-hidden': 'true' }, String(rounds)));
    }
    chart.append(point);
  });
  if (forecast) {
    forecast.rows.forEach((row, index) => {
      const x = cx(rows.length + index);
      const first = row.item_numbers?.[0] ?? row.items[0].number;
      const number = Array.isArray(first) ? first[0] : first;
      const ref = row.waiting_for && forecast.asks.get(number);
      const point = svg(doc, ref ? 'a' : 'g', { class: 'release-chart-stop', 'data-projected': index,
        role: ref ? 'link' : 'button', tabindex: 0, 'aria-label': forecast.labels[index],
        ...(ref ? { href: routeHref(askRoute(ref)) } : {}) });
      point.append(svg(doc, 'rect', { class: 'release-chart-hit', x: x - SLOT / 2, y: TOP, width: SLOT, height: height - TOP }));
      if (rolling && !row.waiting_for) {
        const level = Math.min(BOTTOM - 1, y(row.gap_minutes));
        point.append(svg(doc, 'rect', { class: 'release-chart-forecast-mark', x: x - 10, y: level,
          width: 20, height: BOTTOM - level, 'data-value': row.gap_minutes }));
        if (row.gap_minutes > cap) point.append(svg(doc, 'text', {
          class: 'release-chart-forecast-label', x, y: TOP - 5, 'text-anchor': 'middle'
        }, minutes.format(row.gap_minutes)));
      }
      const label = row.waiting_for ? waitingLabel(row.waiting_for) : `~${axisTime(forecast.times[index])}`;
      const fit = row.waiting_for && [...label].length > 8 ? { textLength: SLOT - 4, lengthAdjust: 'spacingAndGlyphs' } : {};
      point.append(svg(doc, 'text', { class: 'release-chart-forecast-label', x, y: BOTTOM + 13, 'text-anchor': 'middle' },
        `#${number}`),
      svg(doc, 'text', { class: 'release-chart-forecast-label', x, y: BOTTOM + 26, 'text-anchor': 'middle', ...fit }, label));
      chart.append(point);
    });
    chart.append(svg(doc, 'line', { class: 'release-chart-forecast-boundary', x1: boundary, x2: boundary, y1: 0, y2: height,
      'aria-hidden': 'true' }),
    svg(doc, 'text', { class: 'release-chart-forecast-stamp', x: boundary + 3, y: 10 },
      `Projected at ${clock.format(forecast.snapshotTime)}`));
  }
  if (rolling) {
    let path = '', drawing = false;
    rows.forEach(({ median_10_minutes: value }, index) => {
      if (value === null) { drawing = false; return; }
      path += `${drawing ? 'L' : 'M'}${cx(index)} ${y(value)}`;
      drawing = true;
    });
    chart.append(svg(doc, 'path', { class: 'release-chart-median', d: path, 'aria-hidden': 'true' }));
    if (forecast) {
      const last = rows.findLastIndex(row => row.median_10_minutes !== null);
      if (last >= 0) {
        const level = y(rows[last].median_10_minutes);
        chart.append(svg(doc, 'line', { class: 'release-chart-forecast-median', x1: cx(last),
          x2: cx(rows.length + forecast.rows.length - 1), y1: level, y2: level, 'aria-hidden': 'true' }));
      }
    }
  }
  return chart;
}

function minuteScale(doc, cap, height, right, lead) {
  const ticks = minuteTicks(cap), labels = ticks.map(tick => lead ? wholeTime(tick) : minutes.format(tick));
  const name = right ? { 'aria-hidden': 'true' } : { role: 'img', 'aria-label': `Minute scale, ${labels.join(', ')}` };
  const width = lead ? LEAD_SCALE_WIDTH : SCALE_WIDTH;
  const axis = svg(doc, 'svg', { class: 'release-chart-scale', width, height,
    viewBox: `0 0 ${width} ${height}`, ...name });
  for (const [index, tick] of ticks.entries()) {
    axis.append(svg(doc, 'text', { class: 'chart-tick', x: right ? 4 : width - 4, y: minuteY(tick, cap) + 3,
      'text-anchor': right ? 'start' : 'end', 'aria-hidden': 'true' }, labels[index]));
  }
  return axis;
}

function plotFrame(doc, chart, cap, lead) {
  const frame = doc.createElement('div');
  frame.className = 'release-chart-frame';
  if (lead) frame.classList.add('release-lead-frame');
  const scroller = doc.createElement('div');
  scroller.className = 'release-chart-scroll';
  const track = doc.createElement('div');
  track.className = 'release-chart-track';
  if (lead) track.setAttribute('style', `--lead-columns:${lead.columns}`);
  track.append(chart);
  scroller.append(track);
  const height = chart.getAttribute('height');
  frame.append(minuteScale(doc, cap, height, false, lead), scroller, minuteScale(doc, cap, height, true, lead));
  return { frame, scroller, track };
}

function openAtForecast(doc, frames, historyWidth, forecastWidth) {
  const Resize = doc.defaultView?.ResizeObserver;
  if (!Resize) return;
  const [gap, lead] = frames;
  const observer = new Resize(() => {
    const width = gap.scroller.clientWidth;
    if (!width) return;
    const position = Math.max(0, (width + 2 * SCALE_WIDTH) / 3 - SCALE_WIDTH);
    // The track must reach both viewport edges with the boundary at the target.
    const before = Math.max(0, Math.ceil(position - historyWidth));
    const after = Math.max(0, Math.ceil(width - position - forecastWidth));
    for (const { track } of frames) {
      track.style.paddingLeft = `${before}px`;
      track.style.paddingRight = `${after}px`;
    }
    const travel = gap.scroller.scrollWidth - width;
    gap.scroller.scrollLeft = before + historyWidth - position - travel;
    lead.scroller.scrollLeft = gap.scroller.scrollLeft;
    observer.disconnect();
  });
  observer.observe(gap.scroller);
}

function auditCaption(doc, rounds, range) {
  const caption = doc.createElement('span');
  caption.className = 'release-chart-audit-caption';
  const known = rounds.filter(round => round !== null);
  const sample = range ? known : rounds.slice(-10).filter(round => round !== null);
  const firstPass = values => values.filter(round => round === 1).length;
  const recent = doc.createElement('strong');
  const releaseWord = sample.length === 1 ? 'release' : 'releases';
  const dayEnded = range && Date.now() >= range.end_ms;
  const dayLabel = (dayEnded ? 'that day' : 'today') + (known.length < rounds.length ? ' with audit history' : '');
  const sampleLabel = range ? `${sample.length} ${releaseWord} ${dayLabel}` :
    sample.length === 10 ? 'the last 10 releases' : `${sample.length} recent ${releaseWord}`;
  const noAudit = dayEnded ? 'No audit history for these releases' : "No audit history for today's releases yet";
  recent.textContent = range && known.length === 0 ? noAudit : `First pass: ${firstPass(sample)} of ${sampleLabel}`;
  caption.append(recent);
  if (sample.length < known.length) caption.append(` · ${firstPass(known)} of ${known.length} shown`);
  return caption;
}

function auditLegend(doc, hasUnknownBars, splitLead) {
  const legend = doc.createElement('div');
  legend.className = 'chart-legend release-chart-audit-legend';
  const solid = splitLead ? 'release-lead-audit-solid' : 's2';
  const keys = [['s2 held', 'Held at audit; the ring counts its rounds'], [solid, 'Solid: passed first time']];
  if (hasUnknownBars) keys.push(['hollow', 'Outline: audit history unavailable']);
  for (const [kind, words] of keys) {
    const key = doc.createElement('span');
    key.className = `chart-key ${kind}`;
    key.textContent = words;
    legend.append(key);
  }
  return legend;
}

function leadLegend(doc, rows) {
  const legend = doc.createElement('div');
  legend.className = 'chart-legend release-lead-legend';
  const labels = [
    ['building', 'Building (to freeze)'],
    ['waiting', 'Waiting to land (review, checks, gate)'],
  ];
  if (rows.some(row => row.lead_minutes !== null && longestItem(row)?.building_ms == null)) {
    labels.push(['split-unknown', 'Split unknown']);
  }
  for (const [kind, words] of labels) {
    const key = doc.createElement('span');
    key.className = `chart-key ${kind}`;
    key.textContent = words;
    legend.append(key);
  }
  return legend;
}

function gapLegend(doc, forecast, hasPredictions) {
  const legend = doc.createElement(forecast || hasPredictions ? 'div' : 'span');
  if (!forecast && !hasPredictions) {
    legend.className = 'release-chart-key';
    legend.textContent = 'Rolling median, 10 releases';
  } else {
    legend.className = 'chart-legend release-chart-forecast-legend';
    const keys = [['release-chart-key', 'Rolling median, 10 releases']];
    if (hasPredictions) keys.push(['release-chart-prediction-key', 'First prediction for a shipped release']);
    if (forecast) keys.push(['release-chart-projected-key', 'Projected, from the Next order'],
      ['release-chart-boundary-key', 'Where the record ends']);
    for (const [style, words] of keys) {
      const key = doc.createElement('span');
      key.className = style;
      key.textContent = words;
      legend.append(key);
    }
  }
  return legend;
}

function schemaLegend(doc) {
  const legend = doc.createElement('div');
  legend.className = 'chart-legend release-chart-schema-legend';
  const bar = { x: 1, y: 1, width: 11, height: 11 };
  for (const [step, words] of [[true, 'Schema step'], [false, 'No schema step']]) {
    const key = doc.createElement('span');
    const swatch = svg(doc, 'svg', { width: 13, height: 13, viewBox: '0 0 13 13', 'aria-hidden': 'true' });
    const hatch = step && barHatch(doc, swatch, schemaStripes);
    swatch.append(svg(doc, 'rect', { ...bar,
      class: `chart-mark release-chart-schema-${step ? 'step' : 'steady'}` }));
    if (step) swatch.append(svg(doc, 'rect', { ...bar, class: 'release-chart-schema-hatching', fill: hatch }));
    key.append(swatch, words);
    legend.append(key);
  }
  return legend;
}

const MINUTE_MS = 60000, HOUR_MS = 60 * MINUTE_MS;

function dayLabels(timeZone) {
  const formatter = options => new Intl.DateTimeFormat('en-US', { ...options, timeZone });
  const clock = formatter({ hour: 'numeric', minute: '2-digit' });
  const weekday = formatter({ weekday: 'short' });
  const date = formatter({ year: 'numeric', month: 'numeric', day: 'numeric' });
  const grid = formatter({ hour: 'numeric' });
  const hours = formatter({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const viewerZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = clock.resolvedOptions().timeZone === viewerZone ? null : formatter({ timeZoneName: 'short' });
  return {
    clock, weekday, grid, hours,
    zoneSuffix: stamp => zone ? ' ' + zone.formatToParts(stamp).find(part => part.type === 'timeZoneName').value : '',
    time: (stamp, reference) => date.format(stamp) === date.format(reference) ?
      clock.format(stamp) : `${clock.format(stamp)} ${weekday.format(stamp)}`,
  };
}

function dayForecastQuote(span, day, labels, item) {
  if (!span || !labels.zoneSuffix(day.at_ms)) return span?.text;
  const snapshot = span.text.lastIndexOf(' (forecast at ');
  if (snapshot < 0 || !span.text.endsWith(')')) return span.text;
  let words = span.text.slice(0, snapshot);
  if (!item) {
    if (day.expected_ms !== null) {
      words = words.replace(/(, done about .*?)(?= at |, likely by | · |$)/, `$1${labels.zoneSuffix(day.expected_ms)}`);
    }
    if (day.slow_ms !== null) {
      words = words.replace(/(, likely by [^·]*?)(?= · |$)/, `$1${labels.zoneSuffix(day.slow_ms)}`);
    }
  } else if (item.first_ms !== null) {
    if (item.late_minutes !== null) {
      const start = words.lastIndexOf(` · ${item.late_minutes} min past its `);
      const end = start < 0 ? -1 : words.indexOf(' time', start);
      if (end >= 0) words = words.slice(0, end) + labels.zoneSuffix(item.first_ms) + words.slice(end);
    } else if (!item.wait && words.includes(' · ~')) {
      words += labels.zoneSuffix(item.first_ms);
    }
  }
  return words + span.text.slice(snapshot, -1) + labels.zoneSuffix(day.at_ms) + ')';
}

function markDayForecast(target, span, quoteWords) {
  if (!span) return;
  target.dataset.dayForecastQuote = '';
  target.setAttribute('tabindex', '0');
  quoteSpans.set(target, { span, readout: target, quoteWords });
}

function dayTimeline(doc, day, labels, start, historyWindow, finishSpan, finishQuote) {
  const frame = doc.createElement('div');
  frame.className = 'release-day-timeline';
  const chart = svg(doc, 'svg', { height: 130, role: 'group', 'aria-label': 'Day pace timeline' });
  const readout = doc.createElement('span');
  readout.className = 'release-day-readout';
  readout.setAttribute('aria-live', 'polite');
  frame.append(chart, readout);

  const bound = day.slow_ms ?? day.expected_ms ?? day.at_ms;
  const end = Math.min(8.64e15, bound + Math.max(HOUR_MS / 2, (bound - start) * 0.025));
  function draw(width) {
    const left = 16, right = width - 16, axis = 104;
    const x = time => left + (right - left) * ((time - start) / (end - start));
    const now = x(day.at_ms);
    const focused = doc.activeElement?.classList?.contains('release-day-release') ? doc.activeElement : null;
    const focusRelease = focused?.closest('svg') === chart ? focused.getAttribute('data-release') : null;
    chart.setAttribute('viewBox', `0 0 ${width} 130`);
    chart.replaceChildren();
    const add = (name, attrs, words) => chart.append(svg(doc, name, attrs, words));
    const line = (x1, y1, x2, y2, className) => add('line', { x1, y1, x2, y2, class: className });
    const label = (position, y, words, className, align = 'middle') => {
      const estimate = Math.min((right - left) / 2, [...words].length * 3);
      const limits = align === 'end' ? [left + 2 * estimate, right] :
        align === 'start' ? [left, right - 2 * estimate] : [left + estimate, right - estimate];
      const bounded = Math.min(limits[1], Math.max(limits[0], position));
      add('text', { x: bounded, y, 'text-anchor': align, class: className }, words);
    };

    const hourStride = Math.max(1, Math.ceil((end - start) / (72 * HOUR_MS)));
    const firstSample = Math.floor(start / HOUR_MS) * HOUR_MS;
    let lastLabel = left - 24;
    const ticks = [];
    const lastSample = Math.min(8.64e15, end + HOUR_MS);
    for (let sample = firstSample; sample < lastSample; sample += hourStride * HOUR_MS) {
      const parts = labels.hours.formatToParts(sample);
      const hour = Number(parts.find(part => part.type === 'hour').value);
      const minute = Number(parts.find(part => part.type === 'minute').value);
      const stamp = sample - minute * MINUTE_MS;
      if (hourStride === 1 && hour < 6) {
        const bandStart = Math.max(start, stamp), bandEnd = Math.min(end, stamp + HOUR_MS);
        if (bandEnd > bandStart) add('rect', {
          x: x(bandStart), y: 34, width: x(bandEnd) - x(bandStart), height: axis - 34, class: 'release-day-night',
        });
      }
      if (stamp >= start && stamp < end && (hourStride > 1 || hour % 3 === 0)) ticks.push({ stamp, hour });
    }
    for (const { stamp, hour } of ticks) {
      const tick = x(stamp);
      line(tick, 34, tick, axis, 'release-day-grid');
      if (hour === 0) {
        label(tick, 116, labels.weekday.format(stamp), 'release-day-midnight');
        lastLabel = tick;
      } else if (width >= 480 && tick - lastLabel >= 39 && right - tick >= 19) {
        label(tick, 116, labels.grid.format(stamp), 'release-day-grid-label');
        lastLabel = tick;
      }
    }
    line(left, axis, right, axis, 'release-day-grid');
    line(left, 79, now, 79, 'release-day-past');
    const pastSummary = `${day.shipped_items} ${day.shipped_items === 1 ? 'item' : 'items'} · ${historyWindow}`;
    // The timeline's 10 px monospace labels need about 6 px per character.
    if (now - left >= [...pastSummary].length * 6 + 12) {
      label((left + now) / 2, 72, pastSummary, 'release-day-grid-label release-day-past-summary');
    }
    line(now, 23, now, axis, 'release-day-now');
    label(now, 14, `now ${labels.clock.format(day.at_ms)}`, 'release-day-now-label');

    if (day.expected_ms !== null) {
      const finish = x(day.expected_ms);
      const run = svg(doc, 'rect', { x: now, y: 50, width: Math.max(0, finish - now), height: 12,
        class: 'release-day-run', role: 'img', 'aria-label': 'Forecast to finish Next' });
      markDayForecast(run, finishSpan, finishQuote);
      chart.append(run);
      const itemWidth = (finish - now) / day.items_left;
      if (itemWidth >= 3) {
        for (let count = 1; count < day.items_left; count++) {
          const tick = now + count * itemWidth;
          line(tick, 50, tick, 62, 'release-day-item-tick');
        }
      }
      const unit = day.items_left === 1 ? 'item' : 'items';
      const pace = day.expected_ms - day.at_ms <= Math.round(day.items_left * HOUR_MS / day.pace_per_hour) + 1
        ? ` at ${day.pace_per_hour.toFixed(1)} an hour` : '';
      label((now + finish) / 2, 43, `${day.items_left} ${unit}${pace}`,
        'release-day-accent-label');
      line(finish, 62, finish, axis, 'release-day-finish-mark');
      label(finish, 128, labels.time(day.expected_ms, day.at_ms), 'release-day-accent-label', 'end');
      if (day.slow_ms !== null) {
        const slow = x(day.slow_ms);
        add('rect', { x: finish, y: 50, width: slow - finish, height: 12, class: 'release-day-slow-range' });
        line(slow, 47, slow, 65, 'release-day-slow-mark');
        label(slow, 30, `likely by ${labels.time(day.slow_ms, day.at_ms)}`, 'release-day-grid-label', 'end');
      }
    }

    for (const [release, stamp, items] of day.recent_releases) {
      if (stamp < start || stamp > day.at_ms) continue;
      const words = [`Release ${release}`, labels.time(stamp, day.at_ms), items.map(number => `#${number}`).join(', ')]
        .filter(Boolean).join(' · ');
      const dot = svg(doc, 'circle', {
        cx: x(stamp), cy: 93, r: Math.min(9, 2.6 + Math.max(0, items.length - 1) * 1.4),
        class: 'release-day-release', tabindex: 0, role: 'img', 'aria-label': words, 'data-release': release,
      });
      dot.append(svg(doc, 'title', {}, words));
      const show = () => { readout.textContent = words; };
      const leave = () => { if (doc.activeElement !== dot) readout.textContent = ''; };
      dot.addEventListener('pointerenter', show);
      dot.addEventListener('pointerleave', leave);
      dot.addEventListener('focus', show);
      dot.addEventListener('blur', () => { readout.textContent = ''; });
      chart.append(dot);
      if (String(release) === focusRelease) dot.focus({ preventScroll: true });
    }
  }
  let width = 640;
  draw(width);
  const Resize = doc.defaultView?.ResizeObserver;
  if (Resize) {
    const observer = new Resize(([entry]) => {
      if (!frame.isConnected) { observer.disconnect(); return; }
      const measured = Math.floor(entry.contentRect.width);
      if (measured === width || measured < 100) return;
      width = measured;
      draw(width);
    });
    observer.observe(frame);
  }
  return frame;
}

function dayWait(doc, item, ref) {
  const names = item.waiting_for;
  if (names && ref) {
    const link = linkNode(doc, waitingLabel(names), { route: askRoute(ref), written: true });
    link.classList.add('release-day-wait');
    link.setAttribute('aria-label', `Open Ask for item ${item.number} · Waiting on ${names.join(', ')}`);
    return link;
  }
  const note = doc.createElement('span');
  note.className = 'release-day-wait';
  note.textContent = names ? waitingLabel(names) : `waits: ${item.wait}`;
  if (names) note.title = `Waiting on ${names.join(', ')}`;
  return note;
}

function dayCard(doc, day, range, asks, passages) {
  const labels = dayLabels(day.time_zone);
  const finishSpan = passages.get('Next');
  const finishQuote = dayForecastQuote(finishSpan, day, labels);
  const text = (tag, className, words) => {
    const node = doc.createElement(tag);
    node.className = className;
    node.textContent = words;
    return node;
  };
  const card = doc.createElement('section');
  card.className = 'release-day-card';
  card.setAttribute('aria-label', 'Next release finish');
  const head = doc.createElement('header');
  head.className = 'release-day-head';
  const blockedCount = (day.blocked_next ?? []).reduce((total, group) => total +
    group.numbers.reduce((count, value) => count + (Array.isArray(value) ? value[1] - value[0] + 1 : 1), 0), 0);
  const nextCount = blockedCount ? `${day.items_left} of ${day.items_left + blockedCount}` : day.items_left;
  head.append(
    text('h3', 'release-day-heading', `Next · ${nextCount} ${day.items_left + blockedCount === 1 ? 'item' : 'items'}`),
    text('span', 'release-day-snapshot', `At ${labels.clock.format(day.at_ms)} ${labels.weekday.format(day.at_ms)}${labels.zoneSuffix(day.at_ms)}`),
  );
  const finish = doc.createElement('p');
  finish.className = 'release-day-finish';
  finish.append(text('strong', 'release-day-expected', day.expected_ms === null ?
    'No finish estimate yet' : labels.time(day.expected_ms, day.at_ms)));
  if (day.slow_ms !== null) {
    finish.append(text('span', 'release-day-slow', `likely by ${labels.time(day.slow_ms, day.at_ms)}`));
  }
  const released = day.recent_releases.length;
  const sixHoursAgo = day.at_ms - 6 * HOUR_MS;
  const start = range ? Math.max(sixHoursAgo, range.start_ms) : sixHoursAgo;
  const sinceMidnight = start > sixHoursAgo;
  const history = sinceMidnight ? 'since midnight' : 'over the last 6 hours';
  const pace = text('p', 'release-day-pace', day.shipped_items ?
    `At ${day.pace_per_hour.toFixed(1)} items an hour: ${day.shipped_items} ${day.shipped_items === 1 ? 'item' : 'items'} shipped in ${released} ${released === 1 ? 'release' : 'releases'} ${history}.` :
    (sinceMidnight ? 'No items shipped since midnight.' : 'No items shipped in the last 6 hours.'));
  markDayForecast(finish, finishSpan, finishQuote);
  card.append(head, finish, pace, dayTimeline(doc, day, labels, start,
    sinceMidnight ? 'since midnight' : '6 h', finishSpan, finishQuote));
  const nextRow = item => {
    const row = doc.createElement('li');
    row.className = 'release-day-row';
    const number = text('span', 'release-day-number', `#${item.number}`);
    const title = text('span', 'release-day-title', item.title);
    title.title = item.title;
    row.append(number, title);
    if (item.late_minutes !== null && item.first_ms !== null) {
      row.classList.add('release-day-late');
      const status = text('span', 'release-day-status', '');
      status.append(text('span', 'release-day-overdue',
        `${item.late_minutes} min past its ${labels.time(item.first_ms, day.at_ms)} time`));
      if (item.waiting_for) status.append(' · ', dayWait(doc, item, asks.get(item.number)));
      else if (item.hold) status.append(` · held: ${item.hold}`);
      row.append(status);
    } else if (item.wait) {
      row.append(dayWait(doc, item, asks.get(item.number)));
    } else if (item.first_ms !== null) {
      row.append(text('span', 'release-day-status', `~${labels.time(item.first_ms, day.at_ms)}`));
    }
    const span = passages.get(String(item.number));
    markDayForecast(row, span, dayForecastQuote(span, day, labels, item));
    return row;
  };
  if (day.held_now?.length) {
    card.append(text('h4', 'release-day-list-heading', 'Waiting now'));
    const held = doc.createElement('ul');
    held.className = 'release-day-next';
    held.setAttribute('aria-label', 'Waiting now');
    held.append(...day.held_now.map(nextRow));
    card.append(held);
  }
  if (day.up_next.length || blockedCount) {
    if (day.held_now?.length || blockedCount) card.append(text('h4', 'release-day-list-heading', 'Up next'));
    const list = doc.createElement('ul');
    list.className = 'release-day-next';
    list.setAttribute('aria-label', 'Up next');
    list.append(...day.up_next.map(nextRow));
    card.append(list);
  }
  const more = day.items_left - day.up_next.length;
  if (more > 0) card.append(text('p', 'release-day-more', `+${more} more in Next`));
  if (blockedCount) {
    const label = 'Waiting on other work';
    card.append(text('h5', 'release-day-list-heading', label));
    const waiting = doc.createElement('ul');
    waiting.className = 'release-day-next';
    waiting.setAttribute('aria-label', label);
    for (const group of day.blocked_next) {
      const row = doc.createElement('li');
      row.className = 'release-day-row';
      const numbers = group.numbers.map(value => Array.isArray(value) ? `#${value[0]}–${value[1]}` : `#${value}`).join(', ');
      row.append(text('span', 'release-day-number', numbers), text('span', 'release-day-title', group.title),
        dayWait(doc, { wait: group.needs.join(', ') }));
      waiting.append(row);
    }
    card.append(waiting);
  }
  return card;
}

export function releaseChart(source, doc, offset = null, askRefs = []) {
  const data = parseReleaseChart(source);
  const wrapper = doc.createElement('span');
  wrapper.className = 'dev-release-charts';
  if (!data) {
    wrapper.classList.add('muted');
    wrapper.setAttribute('role', 'note');
    wrapper.textContent = 'This Dev release chart has invalid data.';
    return wrapper;
  }
  const asks = new Map(askRefs.map(ref => [ref.number, ref]));
  const range = data.range;
  if (range) {
    wrapper.classList.add('release-chart-calendar-day');
    const summary = doc.createElement('span');
    summary.className = 'release-chart-range muted';
    const date = new Intl.DateTimeFormat('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', timeZone: range.time_zone,
    }).format(range.start_ms);
    const count = data.releases.length;
    summary.textContent = `${date} · ${count} ${count === 1 ? 'release' : 'releases'}`;
    wrapper.append(summary);
  }
  const dayMarker = data.version === 6 ? DAY_FORECAST_PASSAGES.exec(source) : null;
  if (data.version === 6 && data.day.time_zone &&
      (!range || (data.day.at_ms >= range.start_ms && data.day.at_ms < range.end_ms))) {
    const keys = ['Next', ...data.day.up_next.map(item => String(item.number))];
    const forecasts = offset === null ? new Map() : savedPassages(source, offset, dayMarker, keys,
      key => key === 'Next' ? 'Next: ' : `#${key} · `);
    wrapper.append(dayCard(doc, data.day, range, asks, forecasts));
  }
  if (range && !data.releases.length) return wrapper;
  const rows = data.releases.map(row => ({ ...row, prediction_ms: data.release_predictions?.[row.release] }));
  const rounds = data.version >= 2 ? rows.map(releaseRounds) : null;
  const projectionMarker = data.version === 5 ? PROJECTED_PASSAGES.exec(source) : null;
  const leadMarker = data.lead_split ? LEAD_PASSAGES.exec(source) : null;
  const releaseKeys = rows.map(row => String(row.release));
  const releasePrefix = key => `Release ${key} · `;
  const passages = savedPassages(source, offset, PASSAGES.exec(source), releaseKeys,
    releasePrefix, (projectionMarker ?? leadMarker ?? dayMarker)?.index ?? source.length);
  const leadPassages = savedPassages(source, offset, leadMarker, releaseKeys, releasePrefix, dayMarker?.index);
  if (projectionMarker) {
    const keys = data.projected.map((_, index) => `projected:${index}`);
    for (const [key, span] of savedPassages(source, offset, projectionMarker, keys, () => 'Projected · ')) {
      passages.set(key, span);
    }
  }
  const labels = rows.map((row, index) => passages.get(String(row.release))?.text ?? releaseLabel(row, rounds?.[index]));
  const zone = data.day?.time_zone ?? range?.time_zone;
  const quoteClock = dayLabels(zone);
  const stampedTime = stamp => `${quoteClock.clock.format(stamp)} ${quoteClock.weekday.format(stamp)}${quoteClock.zoneSuffix(stamp)}`;
  const quoteTimes = new Map(rows.map(row => [String(row.release), `Live ${stampedTime(row.deployed_ms)}`]));
  const times = new Map(rows.filter(row => passages.has(String(row.release))).map(row => [
    String(row.release),
    (zone ? quoteTimes.get(String(row.release)) : `Live ${liveTime.format(row.deployed_ms)}`) + (row.prediction_ms === undefined ? '' : ` · Predicted ~${clock.format(row.prediction_ms)}`),
  ]));
  let forecast = null;
  if (data.projected?.length) {
    const times = projectTimes(data.projected, data.releases.at(-1).deployed_ms, data.projected_at_ms, data.version);
    const created = `(forecast at ${stampedTime(data.projected_at_ms)})`;
    const quoteTimes = data.projected.map((row, index) => row.waiting_for ? created :
      `About ${stampedTime(times[index])} ${created}`);
    forecast = { rows: data.projected, times, asks, snapshotTime: data.projected_at_ms, quoteTimes,
      labels: data.projected.map((row, index) => projectedLabel(row, times[index])) };
    const summary = doc.createElement('span');
    summary.className = 'release-chart-projection-summary';
    const history = data.releases.length === 1 ? 'the last release' : `the last ${data.releases.length} releases`;
    const projection = times.length === 1 ? 'the next one projected' : `the next ${times.length} projected`;
    summary.textContent = `Dev delivery across ${history}, and ${projection}.` +
      (data.more_waiting ? " More items waiting on a person aren't shown." : '');
    wrapper.append(summary);
  }
  const frames = [];
  for (const [title, field, defaultCap, rolling] of [
    ['Minutes between releases', 'gap_minutes', data.gap_cap_minutes, true],
    [data.lead_split ? 'Lead time per release' : 'Lead time per release (minutes)',
      'lead_minutes', data.lead_cap_minutes, false],
  ]) {
    const lead = !rolling && data.lead_split ? leadPlot(rows) : null;
    const cap = lead?.cap ?? defaultCap;
    const plotPassages = lead ? leadPassages : passages;
    const plotLabels = lead ? rows.map(row => {
      const saved = leadPassages.get(String(row.release))?.text;
      return isRollbackLabel(saved) ? saved : leadLabel(row);
    }) : labels;
    const card = doc.createElement('figure');
    card.className = 'chart-card';
    const heading = doc.createElement('figcaption');
    heading.textContent = title;
    const audit = rolling ? null : rounds;
    if (audit) heading.append(auditCaption(doc, audit, range));
    const chart = plot(doc, rows, plotLabels, title, field, cap, rolling, audit, forecast, lead);
    const plotBox = plotFrame(doc, chart, cap, lead);
    frames.push(plotBox);
    const readoutArea = doc.createElement('div');
    readoutArea.className = 'release-chart-readout';
    const quotable = offset !== null && plotPassages.size > 0;
    if (!quotable) readoutArea.setAttribute('aria-hidden', 'true');
    const labelSpace = doc.createElement('div');
    labelSpace.className = 'release-chart-label-space';
    for (const [index, label] of [...plotLabels, ...(forecast?.labels ?? [])].entries()) {
      const line = doc.createElement('span');
      paintLabel(doc, line, label, index >= plotLabels.length);
      labelSpace.append(line);
    }
    const readout = doc.createElement('p');
    readout.className = 'chart-readout';
    readoutArea.append(labelSpace, readout);
    const time = times.size ? doc.createElement('span') : null;
    if (time) {
      time.className = 'release-chart-local-time muted';
      readoutArea.append(time);
    }
    const button = quotable ? doc.createElement('button') : null;
    if (button) {
      button.type = 'button';
      button.className = 'release-chart-quote';
      button.textContent = 'Quote';
      button.hidden = true;
      readoutArea.append(button);
    }
    trackMark(doc, chart, readout, { passages: plotPassages, button, times, quoteTimes, time, forecast, lead });
    card.append(heading, plotBox.frame);
    if (rolling) card.append(gapLegend(doc, forecast, rows.some(row => row.prediction_ms !== undefined)));
    if (rolling && rows.some(row => row.schema_step !== undefined)) card.append(schemaLegend(doc));
    if (lead) card.append(leadLegend(doc, rows));
    if (audit) card.append(auditLegend(doc, rows.some((row, index) =>
      row.lead_minutes !== null && audit[index] === null), Boolean(lead)));
    card.append(readoutArea);
    wrapper.append(card);
  }
  if (!data.lead_split) {
    const [gap, lead] = frames.map(({ scroller }) => scroller);
    for (const [source, destination] of [[gap, lead], [lead, gap]]) {
      source.addEventListener('scroll', () => {
        if (destination.scrollLeft !== source.scrollLeft) destination.scrollLeft = source.scrollLeft;
      });
    }
  }
  if (forecast) openAtForecast(doc, frames, data.releases.length * SLOT, forecast.rows.length * SLOT);
  return wrapper;
}
