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
    { ...snapshot(), version: 2 },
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
  const invalid = coverSheet(doc, { stands: fence({ ...data, version: 2 }), waiting: [] }, { nameOf: x => x });
  assert.match(invalid.text, /invalid data/);
  assert.equal(invalid.querySelectorAll('svg').length, 0);
});
