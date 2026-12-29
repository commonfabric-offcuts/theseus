import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { coverSheet } from '../web/dossier-cover.mjs';
import { parseReleaseChart, releaseChartQuoteSpan } from '../web/release-chart.mjs';
import { sourcePosition } from '../web/message-format.mjs';

const deployed = Date.UTC(2026, 10, 30, 15, 30);
const row = (release, extra = {}) => ({ release, deployed_ms: deployed + release * 60000,
  gap_minutes: 25, median_10_minutes: 12, lead_minutes: null, items: [], ...extra });
const snapshot = (rows = [row(1)]) => ({
  version: 1, kind: 'dev_releases', gap_cap_minutes: 60, lead_cap_minutes: 120, releases: rows,
});
const fence = data => '```theseus-chart\n' + JSON.stringify(data) + '\n```';
const plots = cover => cover.querySelectorAll('svg').filter(node => node.getAttribute('class') === 'chart');

function chartDocument() {
  const doc = miniDocument();
  doc.getSelection = () => null;
  const svg = doc.createElementNS;
  doc.createElementNS = (namespace, tag) => {
    const node = svg(namespace, tag), set = node.setAttribute.bind(node);
    node.setAttribute = (name, value) => {
      set(name, value);
      if (name === 'class') node.className = value;
      if (name === 'data-release') node.dataset.release = value;
      if (name === 'data-projected') node.dataset.projected = value;
    };
    return node;
  };
  return doc;
}

test('release chart validation bounds the schema and rejects hostile or invalid values', () => {
  assert.deepEqual(parseReleaseChart(JSON.stringify(snapshot())), snapshot());
  const rows = [snapshot().releases[0], row(2)];
  for (const value of [
    { ...snapshot(), version: 3 },
    { ...snapshot(), gap_cap_minutes: 0 },
    { ...snapshot(), url: 'https://example.test' },
    snapshot([]),
    snapshot(Array.from({ length: 41 }, (_, n) => row(n + 1))),
    snapshot(rows.reverse()),
    snapshot([row(1, { gap_minutes: -1 })]),
    snapshot([row(1, { deployed_ms: 9e15 })]),
    snapshot([row(1, { items: [{ number: 5, title: 'Thing', first_build_ms: deployed + 999999 }] })]),
  ]) assert.equal(parseReleaseChart(JSON.stringify(value)), null);
  assert.equal(parseReleaseChart('{"version":1'), null);
});

test('the day snapshot draws both past plots and keeps the saved release quote', () => {
  const at = deployed + 60000;
  const passage = 'Release 1 · Since previous release 25 min · #9 Open sooner';
  const data = { ...snapshot(), version: 6, day_predictions: [],
    day: { at_ms: at, items_left: 1, shipped_items: 0, pace_per_hour: 0, time_zone: 'UTC',
      recent_releases: [[1, at, []]], expected_ms: null, slow_ms: null,
      up_next: [{ number: 10, title: 'Check a phone', wait: 'Tony', hold: 'Tony',
        first_ms: null, late_minutes: null }] } };
  const stands = 'Next: 1 item left · No finish estimate yet\n\n```theseus-chart\n' +
    JSON.stringify(data) + '\nRelease passages\n' + passage + '\n```';
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  for (const broken of [
    { ...data, projected: [] },
    { ...data, first_predictions: [] },
    { ...data, day: { ...data.day, slow_ms: at, expected_ms: at } },
    { ...data, day: { ...data.day, items_left: 2 } },
    { ...data, day: { ...data.day, time_zone: 'Invalid/Zone' } },
    { ...data, releases: Array.from({ length: 13 }, (_, n) => row(n + 1)) },
  ]) assert.equal(parseReleaseChart(JSON.stringify(broken)), null);
  const doc = chartDocument();
  const options = { nameOf: id => id };
  const cover = coverSheet(doc, { stands, revision: 4, root_id: 'root', waiting: [] }, options);
  assert.equal(plots(cover).length, 2);
  assert.equal(plots(cover.querySelector('.cover-heading')).length, 2);
  assert.equal(plots(cover.querySelector('.cover-deep-body')).length, 0);
  assert.equal(cover.querySelector('.release-day-expected').text, 'No finish estimate yet');
  assert.equal(cover.querySelector('.release-day-run'), null);
  for (const point of cover.querySelectorAll('.release-chart-stop')) {
    const { start, end } = releaseChartQuoteSpan(point).span;
    assert.equal(stands.slice(start, end), passage);
  }
  assert.equal(cover.querySelector('[data-projected]'), null);
  const { day_predictions, ...legacyDay } = data;
  const { time_zone, ...oldFields } = legacyDay.day;
  const oldDay = { ...legacyDay, day: oldFields, first_predictions: day_predictions };
  assert.deepEqual(parseReleaseChart(JSON.stringify(oldDay)), oldDay);
  const oldDayCover = coverSheet(doc, { stands: stands.replace(JSON.stringify(data), JSON.stringify(oldDay)),
    revision: 4, root_id: 'root', waiting: [] }, options);
  assert.equal(plots(oldDayCover).length, 2);
  assert.equal(oldDayCover.querySelector('.release-day-card'), null);
  const unzoned = { ...data, day: oldFields };
  const unzonedCover = coverSheet(doc, { stands: fence(unzoned), waiting: [] }, options);
  assert.equal(plots(unzonedCover).length, 2);
  assert.equal(unzonedCover.querySelector('.release-day-card'), null);
  const older = { ...snapshot(Array.from({ length: 40 }, (_, n) => row(n + 1))), version: 5,
    projected_at_ms: at, projected: [], first_predictions: [], release_predictions: {} };
  const oldCover = coverSheet(doc, { stands: fence(older), waiting: [] }, options);
  assert.equal(oldCover.querySelectorAll('.release-chart-stop').length, 80);
});

test('both chart stops mark a recorded rollback and preserve its literal passage', () => {
  const rolledBack = row(21);
  const data = { ...snapshot([rolledBack]), version: 6, lead_split: true, day_predictions: [],
    day: { at_ms: rolledBack.deployed_ms, items_left: 0, shipped_items: 0, pace_per_hour: 0,
      recent_releases: [], up_next: [], expected_ms: null, slow_ms: null } };
  const passage = 'Release 21 · Rollback of Release 20 to Release 19 · No pipeline items';
  const original = fence(data);
  const stands = original.slice(0, -3) + 'Release passages\n' + passage +
    '\nLead time passages\n' + passage + '\n' + original.slice(-3);
  const cover = coverSheet(chartDocument(), { stands, revision: 4, root_id: 'root', waiting: [] }, { nameOf: id => id });
  const points = cover.querySelectorAll('.release-chart-stop');
  assert.equal(points.length, 2);
  for (const point of points) {
    assert.equal(point.getAttribute('aria-label'), passage);
    assert.ok(point.querySelectorAll('.chart-label').some(label => label.text === '↶ 21'));
    const { start, end } = releaseChartQuoteSpan(point).span;
    assert.equal(stands.slice(start, end), passage);
  }
});

test('split lead chart keeps the gap passage, breaks an outlier and shows unknown records without guessing', () => {
  const unit = 60000;
  const measured = (release, elapsed, built) => {
    const { deployed_ms } = row(release);
    return row(release, { lead_minutes: elapsed, items: [{ number: release, title: 'Working',
      first_build_ms: deployed_ms - elapsed * unit, review_rounds: release === 2 ? 3 : 1,
      building_ms: built === null ? null : built * unit, filed_to_build_ms: 224 * unit }] });
  };
  const data = { ...snapshot([measured(1, 279, 48), measured(2, 861, null), measured(3, 253, 25)]),
    version: 6, lead_split: true, day_predictions: [], day: { at_ms: deployed + 3 * unit, items_left: 0,
      shipped_items: 3, pace_per_hour: 1, recent_releases: [], up_next: [], expected_ms: null, slow_ms: null } };
  const gapPassages = data.releases.map(({ release }) => `Release ${release} · Since previous release 25 min`);
  const leadPassages = [
    'Release 1 · Lead time 4 h 39 · #1 Working · Building 48 min · Waiting 3 h 51 · Filed 3 h 44 before Build',
    'Release 2 · Lead time 14 h 21 · #2 Working · Split unknown',
    'Release 3 · Lead time 4 h 13 · #3 Working · Building 25 min · Waiting 3 h 48 · Filed 3 h 44 before Build',
  ];
  const delimiter = fence(data).slice(-3);
  const stands = fence(data).slice(0, -3) + 'Release passages\n' + gapPassages.join('\n') +
    '\nLead time passages\n' + leadPassages.join('\n') + '\n' + delimiter;
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  const invalid = structuredClone(data);
  invalid.releases[0].items[0].building_ms = 280 * unit;
  assert.equal(parseReleaseChart(JSON.stringify(invalid)), null);
  const cover = coverSheet(chartDocument(), { stands, revision: 4, root_id: 'root', waiting: [] }, { nameOf: id => id });
  const [gap, lead] = cover.querySelectorAll('.chart');
  assert.equal(gap.querySelectorAll('.release-lead-bar').length, 0);
  assert.equal(lead.querySelectorAll('.release-lead-building').length, 2);
  assert.equal(lead.querySelector('.release-lead-break').text, '⫽');
  assert.equal(lead.querySelector('.release-lead-unknown').text, '?');
  assert.equal(lead.querySelector('.release-chart-round-count').text, '3');
  assert.equal(lead.querySelectorAll('.release-chart-hatching').length, 1);
  assert.match(lead.querySelectorAll('.release-chart-stop')[1].getAttribute('aria-label'), /Audit: 3 rounds$/);
  assert.equal(cover.querySelector('.release-lead-audit-solid').text, 'Solid: passed first time');
  const long = structuredClone(data);
  long.releases[0].items[0].title = 'A'.repeat(450);
  long.releases[0].items.push({ ...long.releases[0].items[0], number: 4, title: 'Another item', filed_to_build_ms: 0 });
  const longStands = stands.replace(JSON.stringify(data), JSON.stringify(long))
    .replace(leadPassages[0], `Release 1 · Lead time 4 h 39 · #1 ${'A'.repeat(360)}…`);
  const longCover = coverSheet(chartDocument(), { stands: longStands, revision: 4, root_id: 'root', waiting: [] },
    { nameOf: id => id });
  const firstLong = longCover.querySelector('.release-lead-plot').querySelector('.release-chart-stop');
  assert.match(firstLong.getAttribute('aria-label'), /#4 Another item · Building 48 min · Waiting 3 h 51 · Audit: passed first time$/);
  assert.ok(releaseChartQuoteSpan(firstLong).span.text.length <= 400);
  for (const [chart, passages] of [[gap, gapPassages], [lead, leadPassages]]) {
    const [point] = chart.querySelectorAll('.release-chart-stop');
    const { start, end } = releaseChartQuoteSpan(point).span;
    assert.equal(stands.slice(start, end), passages[0]);
  }
});

test('day forecast separates blocked work and shows saved release grades', () => {
  const at = deployed + 60000;
  const item = { number: 9, title: 'Earlier work', first_build_ms: null, review_rounds: null,
    prediction_miss: { number: 9, promised_ms: at + 2 * 60000, miss_minutes: -2 } };
  const day = { at_ms: at, items_left: 1, shipped_items: 1, pace_per_hour: 1, time_zone: 'UTC',
    recent_releases: [[1, at, [9]]], expected_ms: at + 60000, slow_ms: null,
    blocked_next: [{ numbers: [[486, 491]], needs: [501, 502], title: 'Agent cards' }],
    up_next: [{ number: 10, title: 'Can start', wait: null, hold: null,
      first_ms: at + 60000, late_minutes: null }] };
  const data = { ...snapshot([row(1, { items: [item] })]), version: 6, day_predictions: [],
    prediction_workspace: 'w1', day_promises: [[at + 60000, [10]]], day };
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  const cover = coverSheet(chartDocument(), { stands: fence(data), waiting: [] }, { nameOf: id => id });
  assert.equal(cover.querySelector('.release-day-heading').text, 'Next · 1 of 7 items');
  const waiting = cover.querySelector('[aria-label="Waiting on other work"]');
  assert.equal(waiting.querySelector('.release-day-number').text, '#486–491');
  assert.equal(waiting.querySelector('.release-day-wait').text, 'waits: 501, 502');
  assert.equal(waiting.querySelector('.release-day-status'), null);
  assert.match(cover.querySelector('.release-chart-stop').getAttribute('aria-label'), /#9 promise: 2 min early/);
});

test('the finish card shows the saved pace, release dots, waits and growing late times', () => {
  const at = Date.UTC(2026, 11, 6, 6, 30);
  const hour = 60 * 60000;
  const expected = at + 3 * hour;
  const late = { number: 3, title: 'Review a long item with a title that needs room',
    first_ms: at - 42 * 60000, late_minutes: 42, hold: 'audit round 2', wait: null };
  const day = { at_ms: at, items_left: 7, shipped_items: 14, pace_per_hour: 14 / 6, time_zone: 'America/Los_Angeles',
    recent_releases: [[3, at - hour, [1, 2]]], expected_ms: expected, slow_ms: at + 5 * hour,
    up_next: [late, { number: 4, title: 'Use a phone', first_ms: null, late_minutes: null, hold: null, wait: 'your iPhone' },
      { number: 5, title: 'Ship it', first_ms: expected, late_minutes: null, hold: null, wait: null },
      { number: 6, title: 'Measure it', first_ms: expected, late_minutes: null, hold: null, wait: null }] };
  const data = { ...snapshot(), version: 6, day_predictions: [], day };
  const paint = input => coverSheet(chartDocument(), { stands: fence(input), waiting: [] }, { nameOf: id => id });
  const cover = paint(data);
  assert.equal(cover.querySelector('.release-day-expected').text, '1:30 AM Sun');
  assert.equal(cover.querySelector('.release-day-slow').text, 'likely by 3:30 AM Sun');
  assert.match(cover.querySelector('.release-day-pace').text, /14 items shipped in 1 release/);
  assert.equal(cover.querySelector('.release-day-more').text, '+3 more in Next');
  assert.equal(cover.querySelector('.release-day-wait').text, 'waits: your iPhone');
  assert.match(cover.querySelector('.release-day-late').text, /42 min past.*held: audit round 2/);
  assert.match(cover.querySelector('.release-day-overdue').text, /^42 min past.* time$/);
  assert.equal(cover.querySelector('.release-day-slow-range').tag, 'rect');
  assert.equal(cover.querySelector('.release-day-midnight').text, 'Sun');
  const dot = cover.querySelector('.release-day-release');
  assert.equal(dot.getAttribute('tabindex'), '0');
  const label = dot.getAttribute('aria-label');
  assert.match(label, /^Release 3 .* #1, #2$/);
  dot.listeners.focus();
  assert.equal(cover.querySelector('.release-day-readout').text, label);
  dot.listeners.blur();
  assert.equal(cover.querySelector('.release-day-readout').text, '');
  const later = paint({ ...data, day: { ...day, at_ms: at + 60000, slow_ms: null,
    up_next: [{ ...late, late_minutes: 43 }, ...day.up_next.slice(1)] } });
  assert.match(later.querySelector('.release-day-late').text, /43 min past/);
  assert.equal(later.querySelector('.release-day-slow-range'), null);
  assert.equal(later.querySelector('.release-day-slow'), null);
  assert.equal(plots(later).length, 2);
});

test('a saved chart date labels and limits the plotted history', () => {
  const start = Date.UTC(2026, 11, 5, 8);
  const range = { date: '2026-12-05', time_zone: 'America/Los_Angeles', start_ms: start,
    end_ms: start + 24 * 60 * 60_000 };
  const rows = Array.from({ length: 42 }, (_, index) => row(index + 1, {
    deployed_ms: start + index * 60_000,
  }));
  const data = { ...snapshot(rows), version: 6, range, day_predictions: [],
    day: { at_ms: range.end_ms, items_left: 0, shipped_items: 0, pace_per_hour: 0, time_zone: 'America/Los_Angeles',
      recent_releases: [], expected_ms: null, slow_ms: null, up_next: [] } };
  const paint = chart => coverSheet(chartDocument(), { stands: fence(chart), waiting: [] }, { nameOf: id => id });
  const cover = paint(data);
  assert.equal(cover.querySelector('.release-chart-range').text, 'Saturday, December 5 · 42 releases');
  assert.equal(cover.querySelectorAll('.release-chart-stop').length, 84);
  assert.equal(cover.querySelector('.release-day-card'), null);
  assert.equal(paint({ ...data, releases: [] }).querySelector('.release-chart-range').text,
    'Saturday, December 5 · 0 releases');
  assert.equal(parseReleaseChart(JSON.stringify({ ...data, releases: [row(1, { deployed_ms: range.end_ms })] })), null);
  assert.equal(parseReleaseChart(JSON.stringify({ ...data, range: { ...range, time_zone: 'Invalid/Zone' } })), null);
  assert.equal(parseReleaseChart(JSON.stringify({ ...data, range: { ...range, end_ms: range.end_ms + 60_000 } })), null);
  const active = { ...data, releases: rows.slice(0, 1),
    day: { ...data.day, at_ms: start + 30 * 60_000 } };
  assert.match(paint(active).querySelector('.release-day-pace').text, /since midnight/);
});

test('the gap chart distinguishes schema changes and neutral evidence and accepts older snapshots', () => {
  const data = snapshot([row(1, { schema_step: true }), row(2, { schema_step: false }), row(3)]);
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  for (const value of [null, 'true', 0]) {
    assert.equal(parseReleaseChart(JSON.stringify(snapshot([row(1, { schema_step: value })]))), null);
  }
  assert.equal(parseReleaseChart(JSON.stringify(snapshot([row(1, { invented_field: true })]))), null);
  const doc = chartDocument();
  const cover = coverSheet(doc, { stands: fence(data), waiting: [] }, { nameOf: id => id });
  const [gap, lead] = cover.querySelectorAll('figure');
  assert.deepEqual(gap.querySelector('.release-chart-schema-legend').children.map(key => key.text),
    ['Schema step', 'No schema step']);
  assert.equal(lead.querySelector('.release-chart-schema-legend'), null);
  const points = gap.querySelectorAll('.release-chart-stop');
  assert.match(points[0].getAttribute('aria-label'), / · Schema step$/);
  assert.match(points[1].getAttribute('aria-label'), / · No schema step$/);
  assert.doesNotMatch(points[2].getAttribute('aria-label'), /schema step/i);
  assert.equal(points[0].querySelectorAll('.release-chart-schema-hatching').length, 1);
  const stripePatterns = gap.querySelectorAll('pattern');
  assert.equal(stripePatterns.length, 2, 'the chart and legend each have a schema pattern');
  for (const pattern of stripePatterns) {
    assert.equal(pattern.getAttribute('height'), '3');
    assert.equal(pattern.getAttribute('patternTransform'), null);
    assert.equal(pattern.querySelector('path').getAttribute('d'), 'M0 1.5H3');
  }
  assert.equal(points[1].querySelectorAll('.release-chart-schema-hatching').length, 0);
  assert.ok(points[2].querySelector('.release-chart-schema-neutral'));

  const legacy = coverSheet(doc, { stands: fence(snapshot()), waiting: [] }, { nameOf: id => id });
  assert.equal(plots(legacy).length, 2);
  assert.equal(legacy.querySelector('.release-chart-schema-legend'), null);
});

test('the saved day forecast quotes the finish, timeline, and row without moving release anchors', () => {
  const at = deployed + 60000;
  const data = { ...snapshot(), version: 6, day_predictions: [],
    day: { at_ms: at, items_left: 1, shipped_items: 1, pace_per_hour: 3, time_zone: 'America/New_York',
      recent_releases: [[1, at, []]], expected_ms: at + 20 * 60000, slow_ms: at + 35 * 60000,
      up_next: [{ number: 10, title: 'Check a phone 🧭', wait: null, hold: null,
        first_ms: at + 20 * 60000, late_minutes: null }] } };
  const release = 'Release 1 · Since previous release 25 min';
  const finish = 'Next: 1 item left, done about 10:51 AM Monday (forecast at 10:31 AM Mon)';
  const item = '#10 · Check a phone 🧭 · ~10:51 AM (forecast at 10:31 AM Mon)';
  const leading = 'Before 🧭\n\n```theseus-chart\n';
  const doc = chartDocument();
  const options = { nameOf: id => id };
  const marker = '\nDay forecast passages\n';
  const source = JSON.stringify(data) + '\nRelease passages\n' + release + marker + finish + '\n' + item;
  const stands = leading + source + '\n```';
  const cover = coverSheet(doc, { stands, revision: 4, root_id: 'root', waiting: [] }, options);
  for (const [selector, expected] of [['.release-day-finish', finish], ['.release-day-run', finish],
    ['.release-day-row', item], ['.release-chart-stop', release]]) {
    const mark = cover.querySelector(selector);
    assert.ok(mark, selector);
    const quote = releaseChartQuoteSpan(mark);
    assert.ok(quote, selector);
    const { start, end, text } = quote.span;
    assert.equal(text, expected);
    assert.equal(stands.slice(start, end), expected);
  }
  const empty = { ...data, releases: [] };
  const early = leading + JSON.stringify(empty) + marker + finish + '\n' + item + '\n```';
  const earlyCover = coverSheet(doc, { stands: early, revision: 5, root_id: 'root', waiting: [] }, options);
  assert.equal(earlyCover.querySelectorAll('.release-chart-stop').length, 0);
  assert.equal(releaseChartQuoteSpan(earlyCover.querySelector('.release-day-row')).span.text, item);
});

test('both release plots and the surrounding prose point into the saved cover', () => {
  const doc = chartDocument();
  const passage = 'Release 1 · Live at noon · #1 Read the chart 🧭';
  const data = JSON.stringify(snapshot());
  const stands = 'Before 🧭\n\n```theseus-chart\n' + data + '\nRelease passages\n' + passage + '\n```\n\nAfter.';
  const cover = coverSheet(doc, { stands, revision: 4, root_id: 'root', waiting: [] }, { nameOf: id => id });
  const words = cover.querySelector('.cover-stands');
  const points = cover.querySelectorAll('.release-chart-stop');
  assert.equal(points.length, 2);
  const [gap, lead] = points.map(releaseChartQuoteSpan);
  assert.equal(gap.span, lead.span);
  assert.equal(stands.slice(lead.span.start, lead.span.end), passage);
  assert.equal(points[0].getAttribute('aria-label'), passage);
  const leading = words.children[0], trailing = words.children.at(-1);
  assert.equal(sourcePosition(leading, 0), 0);
  assert.equal(sourcePosition(trailing, 2), stands.indexOf('After.'));
});

test('version 5 draws the wait and maps both projected marks to their saved passage', () => {
  const data = { ...snapshot(), version: 5, projected_at_ms: deployed + 10 * 60000,
    projected: [{ items: [{ number: 381, title: 'Show the forecast 🧭', size: 'small' }],
      gap_minutes: 12, waiting_on: 'landing_path' }], first_predictions: [], release_predictions: {} };
  const known = 'landing path not checked yet, so estimated as judged';
  const passage = `Projected · #381 Show the forecast 🧭 · ${known} · projected gap 12 min`;
  const stands = 'Before 🧭\n\n```theseus-chart\n' + JSON.stringify(data) +
    '\nRelease passages\nRelease 1 · Earlier work\nProjected passages\n' + passage + '\n```\n\nAfter.';
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  assert.equal(parseReleaseChart(JSON.stringify({ ...data, projected: [
    { ...data.projected[0], waiting_on: 'elsewhere' }] })), null);
  const doc = chartDocument();
  const cover = coverSheet(doc, { stands, revision: 4, root_id: 'root', waiting: [] }, { nameOf: id => id });
  const marks = cover.querySelectorAll('.release-chart-stop').filter(node => node.getAttribute('data-projected') === '0');
  assert.equal(marks.length, 2);
  for (const mark of marks) {
    assert.ok(mark.getAttribute('aria-label').includes(known));
    const { span } = releaseChartQuoteSpan(mark);
    assert.equal(stands.slice(span.start, span.end), passage);
  }
});

test('a person-held forecast has no ETA or gap bar and keeps a quotable wait', () => {
  const held = { items: [{ number: 1, title: 'Check a phone', size: 'small' }], gap_minutes: 0,
    waiting_on: 'holding_ask', waiting_for: ['Tony'] };
  const next = { items: [{ number: 2, title: 'Build a change', size: 'small' }], gap_minutes: 12,
    waiting_on: 'hands_on' };
  const data = { ...snapshot(), version: 5, projected_at_ms: deployed + 10 * 60000,
    projected: [held, next], first_predictions: [], release_predictions: {} };
  const passage = 'Projected · #1 Check a phone · waiting on Tony';
  const stands = fence(data).replace('\n```', '\nRelease passages\nRelease 1 · Earlier work\nProjected passages\n' +
    passage + '\nProjected · #2 Build a change · hands-on work · projected gap 12 min\n```');
  const cover = coverSheet(chartDocument(), { stands, revision: 4, root_id: 'root', waiting: [] }, { nameOf: id => id });
  const marks = cover.querySelectorAll('.release-chart-stop').filter(node => node.getAttribute('data-projected') === '0');
  assert.equal(marks.length, 2);
  for (const mark of marks) {
    assert.match(mark.getAttribute('aria-label'), /waiting on Tony$/);
    assert.doesNotMatch(mark.getAttribute('aria-label'), /about|projected gap/);
    assert.deepEqual(mark.querySelectorAll('text').map(text => text.textContent), ['#1', 'on Tony']);
    assert.equal(mark.querySelector('.release-chart-forecast-mark'), null);
    const { span } = releaseChartQuoteSpan(mark);
    assert.equal(stands.slice(span.start, span.end), passage);
  }
  const recipient = coverSheet(chartDocument(), { stands, revision: 4, root_id: 'root', waiting: [],
    chart_asks: [{ number: 1, topic_id: 'phone-check', message_id: 'phone-ask' }] }, { nameOf: id => id });
  for (const mark of recipient.querySelectorAll('[data-projected="0"]')) {
    assert.equal(mark.getAttribute('role'), 'link');
    assert.equal(mark.getAttribute('href'), '?topic=phone-check&message=phone-ask');
    const { span } = releaseChartQuoteSpan(mark);
    assert.equal(stands.slice(span.start, span.end), passage);
  }
  assert.equal(parseReleaseChart(JSON.stringify({ ...data, projected: [{ ...held, gap_minutes: 10 }] })), null);
});

test('a full forecast indicates the waits outside the chart while showing the next buildable estimate', () => {
  const held = Array.from({ length: 9 }, (_, index) => ({
    items: [{ number: index + 1, title: 'Held work', size: 'small' }],
    gap_minutes: 0, waiting_on: 'holding_ask', waiting_for: ['Tony'],
  }));
  const buildable = { items: [{ number: 11, title: 'Build this', size: 'small' }],
    gap_minutes: 20, waiting_on: 'build' };
  const data = { ...snapshot(), version: 5, projected_at_ms: deployed + 10 * 60000,
    projected: [...held, buildable], more_waiting: true, first_predictions: [], release_predictions: {} };
  const cover = coverSheet(chartDocument(), { stands: fence(data), waiting: [] }, { nameOf: id => id });
  assert.match(cover.querySelector('.release-chart-projection-summary').textContent, /More items waiting on a person aren't shown[.]$/);
  const points = cover.querySelectorAll('.release-chart-stop').filter(node => node.getAttribute('data-projected') === '9');
  assert.equal(points.length, 2);
  for (const point of points) assert.match(point.getAttribute('aria-label'), /#11 Build this.*about .*20 min$/);
});

test('a cover draws capped values and a median from one inert release snapshot', () => {
  const doc = miniDocument();
  const data = snapshot([row(7, { gap_minutes: 80, lead_minutes: 150, items: [
    { number: 2, title: 'Keep <b>these words</b>', first_build_ms: deployed },
    { number: 3, title: 'Another item', first_build_ms: null },
  ] }), row(8)]);
  const cover = coverSheet(doc, { stands: `Before\n\n${fence(data)}\n\nAfter`, waiting: [] }, { nameOf: x => x });
  const charts = plots(cover);
  assert.equal(charts.length, 2);
  const frames = cover.querySelectorAll('.release-chart-frame');
  for (const [frame, labels] of [[frames[0], ['0', '30', '60']], [frames[1], ['0', '60', '120']]]) {
    const [leftScale, plot, rightScale] = frame.querySelectorAll('svg');
    const left = leftScale.querySelectorAll('text'), right = rightScale.querySelectorAll('text');
    assert.equal(leftScale.getAttribute('aria-label'), 'Minute scale, ' + labels.join(', '));
    assert.equal(rightScale.getAttribute('aria-hidden'), 'true');
    assert.equal(rightScale.getAttribute('aria-label'), null);
    assert.deepEqual(left.map(text => text.textContent), labels);
    assert.deepEqual(right.map(text => text.textContent), labels);
    assert.deepEqual(right.map(text => text.getAttribute('y')), left.map(text => text.getAttribute('y')));
    assert.ok([...left, ...right].every(text => text.getAttribute('aria-hidden') === 'true'));
    assert.ok(plot.querySelectorAll('text').every(text => text.getAttribute('class') !== 'chart-tick'));
  }
  const bar = node => node.querySelectorAll('rect').find(rect => rect.getAttribute('data-value') !== null);
  const stop = (chart, release) => chart.querySelectorAll('g').find(mark => mark.getAttribute('data-release') === release);
  assert.equal(bar(charts[0]).getAttribute('height'), '112');
  assert.equal(charts[0].querySelectorAll('text').find(node => node.getAttribute('class') === 'chart-value').textContent, '80');
  assert.equal(charts[1].querySelectorAll('text').find(node => node.getAttribute('class') === 'chart-value').textContent, '150');
  assert.match(charts[0].querySelector('path').getAttribute('d'), /^M[\d.]+ [\d.]+L/);
  const label = stop(charts[0], '7').getAttribute('aria-label');
  assert.match(label, /Release 7 · Live .* · Since previous release 80 min · Lead time 150 min · #2 Keep <b>these words<\/b> · #3 Another item/);
  assert.equal(bar(stop(charts[1], '8')), undefined);
  assert.equal(cover.querySelectorAll('iframe').length, 0);
  assert.equal(cover.querySelectorAll('b').length, 0);
  assert.match(cover.text, /Before/);
  assert.match(cover.text, /After/);
  assert.doesNotMatch(cover.text, /First pass:|Held at audit/);
  assert.doesNotMatch(label, /Audit:/);
  const invalid = coverSheet(doc, { stands: fence({ ...data, version: 3 }), waiting: [] }, { nameOf: x => x });
  assert.match(invalid.text, /invalid data/);
  assert.equal(invalid.querySelectorAll('svg').length, 0);
});

test('the lead chart shows the highest audit round and excludes unknown releases from yield', () => {
  const doc = miniDocument();
  const item = (number, review_rounds) => ({ number, title: 'Review the field notes', first_build_ms: deployed, review_rounds });
  const past = (release, ...items) => row(release, { lead_minutes: 15, items });
  const data = { ...snapshot([
    ...Array.from({ length: 9 }, (_, n) => past(n + 1, item(n + 1, 1))),
    past(10, item(11, 2), item(12, 4)),
    past(11, item(13, 1)),
    past(12, item(14, 3), item(15, null)),
    past(13),
  ]), version: 2 };
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  for (const invalid of [0, -1, 1.5, '2', undefined]) {
    const items = [item(1, invalid)];
    assert.equal(parseReleaseChart(JSON.stringify({ ...data, releases: [past(1, ...items)] })), null);
  }
  const cover = coverSheet(doc, { stands: fence(data), waiting: [] }, { nameOf: x => x });
  const [gap, lead] = cover.querySelectorAll('figure');
  const stop = (chart, release) => chart.querySelectorAll('g').find(mark => mark.getAttribute('data-release') === release);
  const svgPart = (group, tag, style) => group.querySelectorAll(tag).find(node => node.getAttribute('class') === style);
  assert.equal(lead.querySelector('.release-chart-audit-caption').text,
    'First pass: 7 of 8 recent releases · 10 of 11 shown');
  assert.equal(gap.querySelector('.release-chart-audit-caption'), null);
  assert.deepEqual(lead.querySelector('.release-chart-audit-legend').children.map(key => key.textContent),
    ['Held at audit; the ring counts its rounds', 'Solid: passed first time', 'Outline: audit history unavailable']);
  assert.equal(svgPart(stop(lead, '10'), 'text', 'release-chart-round-count').textContent, '4');
  assert.equal(svgPart(stop(lead, '10'), 'circle', 'release-chart-round-ring').getAttribute('r'), '7');
  assert.match(svgPart(stop(lead, '10'), 'rect', 'release-chart-hatching').getAttribute('fill'), /^url\(#release-chart-hatch-\d+\)$/);
  assert.equal(lead.querySelector('pattern').getAttribute('patternTransform'), 'rotate(45)');
  assert.match(stop(lead, '10').getAttribute('aria-label'), /Audit: 4 rounds · #11/);
  assert.match(stop(gap, '11').getAttribute('aria-label'), /Audit: passed first time · #13/);
  assert.equal(svgPart(stop(lead, '11'), 'circle', 'release-chart-round-ring'), undefined);
  assert.equal(svgPart(gap, 'rect', 'release-chart-hatching'), undefined);
  assert.equal(svgPart(stop(lead, '12'), 'circle', 'release-chart-round-ring'), undefined);
  assert.match(stop(lead, '12').getAttribute('aria-label'), /Audit: history unavailable/);
});

test('a partial audit history uses the available sample and an outlined unknown lead-time bar', () => {
  const doc = miniDocument();
  const audited = rounds => [{ number: 42, title: 'Field notes', first_build_ms: deployed, review_rounds: rounds }];
  const data = { ...snapshot([
    row(1, { lead_minutes: 15, items: audited(1) }),
    row(2, { lead_minutes: 20, items: audited(null) }),
  ]), version: 2 };
  const cover = coverSheet(doc, { stands: fence(data), waiting: [] }, { nameOf: x => x });
  const lead = cover.querySelectorAll('figure')[1];
  const [first, unknown] = lead.querySelectorAll('g');
  const bar = stop => stop.querySelectorAll('rect').find(rect => rect.getAttribute('data-value') !== null);
  assert.equal(lead.querySelector('.release-chart-audit-caption').text,
    'First pass: 1 of 1 recent release');
  assert.equal(bar(first).getAttribute('class'), 'chart-mark s2');
  assert.equal(bar(unknown).getAttribute('class'), 'chart-mark hollow release-chart-unknown');
  assert.equal(bar(unknown).getAttribute('data-value'), '20');
  assert.match(unknown.getAttribute('aria-label'), /Audit: history unavailable · #42/);
  assert.match(lead.querySelector('.release-chart-audit-legend').text, /Outline: audit history unavailable/);
});

test('the day chart caption handles absent and partial audit history', async t => {
  const start = Date.UTC(2026, 11, 5, 8);
  const range = { date: '2026-12-05', time_zone: 'America/Los_Angeles', start_ms: start, end_ms: start + 86_400_000 };
  const caption = reviewRounds => {
    const releases = [1, 2].map(number => row(number, {
      deployed_ms: start + number * 60_000, lead_minutes: 15,
      items: [{ number, title: 'Field notes', first_build_ms: start, review_rounds: reviewRounds[number - 1] }],
    }));
    const chart = { ...snapshot(releases), version: 6, range, day_predictions: [],
      day: { at_ms: range.end_ms, items_left: 0, shipped_items: 0, pace_per_hour: 0, time_zone: range.time_zone,
        recent_releases: [], expected_ms: null, slow_ms: null, up_next: [] } };
    return coverSheet(chartDocument(), { stands: fence(chart), waiting: [] }, { nameOf: id => id })
      .querySelector('.release-chart-audit-caption').text;
  };
  await t.test('today’s releases without audit history explain the empty sample', context => {
    context.mock.method(Date, 'now', () => range.end_ms - 1);
    assert.equal(caption([null, null]), "No audit history for today's releases yet");
  });
  await t.test('today’s releases with audit history keep their first-pass count', context => {
    context.mock.method(Date, 'now', () => range.end_ms - 1);
    assert.equal(caption([1, null]), 'First pass: 1 of 1 release today with audit history');
  });
  await t.test('a finished day with no audit history refers to its releases', context => {
    context.mock.method(Date, 'now', () => range.end_ms);
    assert.equal(caption([null, null]), 'No audit history for these releases');
  });
  await t.test('a finished day’s first-pass counts refer to that day', context => {
    context.mock.method(Date, 'now', () => range.end_ms);
    assert.equal(caption([1, null]), 'First pass: 1 of 1 release that day with audit history');
    assert.equal(caption([1, 2]), 'First pass: 1 of 2 releases that day');
  });
});

const forecastItem = (number, title = 'Check the records', size = 'medium') => ({ number, title, size });
const projected = (gap_minutes, ...items) => ({ items, gap_minutes });
const forecastAt = deployed + 45 * 60000;
const forecastFence = forecast => ({
  ...snapshot([row(1), row(2, { items: [{ number: 72, title: 'First', first_build_ms: deployed, review_rounds: 1 }] })]),
  version: 3, projected_at_ms: forecastAt, projected: forecast,
});

test('the first prediction adds a hollow tick and reports early or late on a shipped release', () => {
  const data = { ...forecastFence([]), version: 4, first_predictions: [[forecastAt, [[5, 8], 10]]],
    release_predictions: { 2: row(2).deployed_ms - 15 * 60000 } };
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  for (const invalid of [
    { ...data, first_predictions: [[forecastAt, [[5, 8]]], [forecastAt + 1, [8]]] },
    { ...data, first_predictions: [[forecastAt, [5]], [forecastAt, [8]]] },
    { ...data, first_predictions: [[-1, [5, 8]]] },
    { ...data, release_predictions: { '02': forecastAt } },
    { ...data, release_predictions: { 2: 9e15 } },
  ]) assert.equal(parseReleaseChart(JSON.stringify(invalid)), null);

  const doc = miniDocument();
  const draw = value => coverSheet(doc, { stands: fence(value), waiting: [] }, { nameOf: x => x });
  const cover = draw(data), [gap, lead] = plots(cover);
  const stop = (chart, release) => chart.querySelectorAll('g').find(mark => mark.getAttribute('data-release') === release);
  const tickOf = mark => mark.querySelector('[class="release-chart-prediction-tick"]');
  const barOf = mark => mark.querySelectorAll('rect').find(rect => rect.getAttribute('data-value') !== null);
  const late = stop(gap, '2'), tick = tickOf(late), bar = barOf(late);
  assert.equal(tick.getAttribute('width'), '30');
  assert.equal(tick.getAttribute('height'), '4');
  assert.equal(Number(tick.getAttribute('x')), Number(bar.getAttribute('x')) - 4);
  assert.equal(Number(tick.getAttribute('width')), Number(bar.getAttribute('width')) + 8);
  assert.ok(late.children.indexOf(tick) > late.children.indexOf(bar));
  assert.ok(Number(tick.getAttribute('y')) > Number(bar.getAttribute('y')));
  assert.equal(tick.getAttribute('aria-hidden'), 'true');
  assert.equal(tickOf(stop(gap, '1')), null);
  assert.equal(tickOf(stop(lead, '2')), null);
  assert.match(stop(gap, '2').getAttribute('aria-label'), /Predicted ~.+ · 15 min late/);
  const earlyCover = draw({ ...data, release_predictions: { 2: row(2).deployed_ms + 5 * 60000 } });
  const early = stop(plots(earlyCover)[0], '2');
  assert.match(early.getAttribute('aria-label'), /Predicted ~.+ · 5 min early/);
  assert.ok(Number(tickOf(early).getAttribute('y')) + 4 < Number(barOf(early).getAttribute('y')));
  assert.equal(tickOf(draw(forecastFence([]))), null);
});

test('version 3 bounds the projected rows, validates item groups and checks forecast time overflow', () => {
  const valid = projected(0, forecastItem(120));
  for (const count of [0, 1, 10]) {
    const data = forecastFence(Array.from({ length: count }, (_, index) => projected(20, forecastItem(index + 1))));
    assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  }
  for (const data of [
    forecastFence(Array(11).fill(valid)),
    forecastFence([projected(-1, forecastItem(1))]),
    forecastFence([projected(null, forecastItem(1))]),
    forecastFence([projected(4)]),
    forecastFence([projected(4, forecastItem(1, 'Too big', 'giant'))]),
    forecastFence([projected(4, forecastItem(0))]),
    forecastFence([projected(4, forecastItem(1, '  '))]),
    forecastFence([{ item_numbers: [], gap_minutes: 4 }]),
    forecastFence([{ item_numbers: [0], gap_minutes: 4 }]),
    forecastFence([{ item_numbers: [[8, 4]], gap_minutes: 4 }]),
    forecastFence([{ item_numbers: [[3, 3]], gap_minutes: 4 }]),
    forecastFence([{ item_numbers: [[3, 9, 10]], gap_minutes: 4 }]),
    forecastFence([{ item_numbers: [[3, Number.MAX_SAFE_INTEGER + 1]], gap_minutes: 4 }]),
    forecastFence([{ ...valid, item_numbers: [120] }]),
    forecastFence([valid, projected(1e16, forecastItem(4))]),
    { ...forecastFence([valid]), projected_at_ms: -1 },
    { ...forecastFence([valid]), version: 2 },
  ]) assert.equal(parseReleaseChart(JSON.stringify(data)), null);
});

test('a compact forecast lists its item numbers and ranges at one chart stop', () => {
  const data = forecastFence([{ item_numbers: [[201, 264], 999, [311, 374]], gap_minutes: 21 },
    projected(29, forecastItem(405, 'Write the summary'))]);
  assert.deepEqual(parseReleaseChart(JSON.stringify(data)), data);
  const cover = coverSheet(miniDocument(), { stands: fence(data), waiting: [] }, { nameOf: x => x });
  for (const plot of plots(cover)) {
    const stops = plot.querySelectorAll('g').filter(node => node.getAttribute('data-projected') !== null);
    assert.equal(stops.length, 2);
    assert.equal(stops[0].querySelectorAll('text')[0].textContent, '#201');
    assert.match(stops[0].getAttribute('aria-label'), /Projected · #201–#264, #999, #311–#374 · about .* · projected gap 21 min/);
    assert.match(stops[1].getAttribute('aria-label'), /#405 Write the summary · medium/);
  }
});

test('projected columns share the release axis and use the clamped forecast time and last median', () => {
  const doc = miniDocument();
  const data = forecastFence([
    projected(10, forecastItem(192), forecastItem(193, 'File the summary', null)),
    projected(70, forecastItem(194, 'Compare the results', 'large')),
  ]);
  const cover = coverSheet(doc, { stands: fence(data), waiting: [] }, { nameOf: x => x });
  const [gap, lead] = plots(cover);
  const forecasts = chart => chart.querySelectorAll('g').filter(node => node.getAttribute('data-projected') !== null);
  const svgPart = (group, tag, style) => group.querySelectorAll(tag).find(node => node.getAttribute('class') === style);
  const labelTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const axisTime = time => labelTime.formatToParts(time).filter(part => part.type !== 'dayPeriod')
    .map(part => part.value).join('').trim();
  assert.equal(cover.querySelector('.release-chart-projection-summary').textContent,
    'Dev delivery across the last 2 releases, and the next 2 projected.');
  assert.equal(gap.getAttribute('width'), lead.getAttribute('width'));
  for (const chart of [gap, lead]) {
    const [first, second] = forecasts(chart);
    assert.equal(forecasts(chart).length, 2);
    assert.deepEqual(first.querySelectorAll('text').map(node => node.textContent), ['#192', '~' + axisTime(forecastAt)]);
    assert.equal(second.querySelectorAll('text').at(-1).textContent, '~' + axisTime(forecastAt + 70 * 60000));
    assert.match(first.getAttribute('aria-label'), /Projected · #192 Check the records · medium · #193 File the summary · unsized · about .* · projected gap 10 min/);
    assert.equal(svgPart(chart, 'text', 'release-chart-forecast-stamp').textContent,
      'Projected at ' + labelTime.format(forecastAt));
    assert.equal(svgPart(chart, 'line', 'release-chart-forecast-boundary').getAttribute('x1'), '88');
  }
  const mark = stop => svgPart(stop, 'rect', 'release-chart-forecast-mark');
  assert.equal(mark(forecasts(gap)[0]).getAttribute('width'), '20');
  assert.equal(mark(forecasts(gap)[1]).getAttribute('height'), '112');
  assert.ok(forecasts(lead).every(stop => !mark(stop) && !svgPart(stop, 'circle', 'release-chart-round-ring')));
  const median = svgPart(gap, 'line', 'release-chart-forecast-median');
  assert.equal(median.getAttribute('x1'), '66');
  assert.equal(median.getAttribute('x2'), '154');
  assert.equal(median.getAttribute('y1'), median.getAttribute('y2'));
  assert.equal(svgPart(lead, 'line', 'release-chart-forecast-median'), undefined);
  assert.match(cover.querySelector('.release-chart-forecast-legend').text, /Projected, from the Next orderWhere the record ends/);
});

test('an empty version 3 forecast renders the release history without a projection header or columns', () => {
  const doc = miniDocument(), data = forecastFence([]);
  const cover = coverSheet(doc, { stands: fence(data), waiting: [] }, { nameOf: x => x });
  assert.equal(cover.querySelector('.release-chart-projection-summary'), null);
  assert.ok(cover.querySelector('.release-chart-audit-caption'));
  assert.ok(cover.querySelectorAll('g').every(node => node.getAttribute('data-projected') === null));
});
