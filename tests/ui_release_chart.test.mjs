import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { coverSheet } from '../web/dossier-cover.mjs';
import { parseReleaseChart } from '../web/release-chart.mjs';

const deployed = Date.UTC(2026, 10, 30, 15, 30);
const row = (release, extra = {}) => ({ release, deployed_ms: deployed + release * 60000,
  gap_minutes: 25, median_10_minutes: 12, lead_minutes: null, items: [], ...extra });
const snapshot = (rows = [row(1)]) => ({
  version: 1, kind: 'dev_releases', gap_cap_minutes: 60, lead_cap_minutes: 120, releases: rows,
});
const fence = data => '```theseus-chart\n' + JSON.stringify(data) + '\n```';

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

test('a cover draws capped values and a median from one inert release snapshot', () => {
  const doc = miniDocument();
  const data = snapshot([row(7, { gap_minutes: 80, lead_minutes: 150, items: [
    { number: 2, title: 'Keep <b>these words</b>', first_build_ms: deployed },
    { number: 3, title: 'Another item', first_build_ms: null },
  ] }), row(8)]);
  const cover = coverSheet(doc, { stands: `Before\n\n${fence(data)}\n\nAfter`, waiting: [] }, { nameOf: x => x });
  const charts = cover.querySelectorAll('svg');
  assert.equal(charts.length, 2);
  for (const [chart, labels] of [[charts[0], ['0', '30', '60']], [charts[1], ['0', '60', '120']]]) {
    const ticks = chart.querySelectorAll('text').filter(text => text.getAttribute('class') === 'chart-tick');
    const left = ticks.filter(text => text.getAttribute('text-anchor') === 'end');
    const right = ticks.filter(text => text.getAttribute('text-anchor') === 'start');
    assert.deepEqual(left.map(text => text.textContent), labels);
    assert.deepEqual(right.map(text => text.textContent), labels);
    assert.deepEqual(right.map(text => text.getAttribute('y')), left.map(text => text.getAttribute('y')));
    assert.ok(right.every(text => text.getAttribute('aria-hidden') === 'true'));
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
    'First pass: 9 of the last 10 releases · 10 of 11 shown');
  assert.equal(gap.querySelector('.release-chart-audit-caption'), null);
  assert.deepEqual(lead.querySelector('.release-chart-audit-legend').children.map(key => key.textContent),
    ['Held at audit; the ring counts its rounds', 'Solid: passed first time', 'Outline: audit history unavailable']);
  assert.equal(svgPart(stop(lead, '10'), 'text', 'release-chart-round-count').textContent, '4');
  assert.equal(svgPart(stop(lead, '10'), 'circle', 'release-chart-round-ring').getAttribute('r'), '7');
  assert.match(svgPart(stop(lead, '10'), 'rect', 'release-chart-hatching').getAttribute('fill'), /^url\(#release-chart-hatch-\d+\)$/);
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
    'First pass: 1 of 1 recent release · 1 of 1 shown');
  assert.equal(bar(first).getAttribute('class'), 'chart-mark s2');
  assert.equal(bar(unknown).getAttribute('class'), 'chart-mark hollow release-chart-unknown');
  assert.equal(bar(unknown).getAttribute('data-value'), '20');
  assert.match(unknown.getAttribute('aria-label'), /Audit: history unavailable · #42/);
  assert.match(lead.querySelector('.release-chart-audit-legend').text, /Outline: audit history unavailable/);
});
