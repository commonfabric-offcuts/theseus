import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from './reading_position_2143_report.mjs';

const sample = (ms, top, raw = top) => ({ ms, top, raw, height: 2500 });
const settled = sample(40, 100);

test('a recovered shift still fails, and a correction keeps its raw displacement', () => {
  const frames = [sample(0, 100), sample(20, 103), settled];
  const shifted = summarize({ target: 100, frames });
  assert.equal(shifted.final, 0);
  assert.equal(shifted.peak, 3);
  assert.equal(shifted.withinPixel, false);
  const fixed = summarize({ target: 100, frames: [sample(15, 101, 478), settled] });
  assert.equal(fixed.rawPeak, 378);
  assert.equal(fixed.withinPixel, true);
});

test('exclude travel before first landing and after a new gesture, never count missing text as stable', () => {
  const run = { target: 100, heading: true, firstMs: 15,
    frames: [sample(5, -600), sample(15, 100), sample(20, 110), settled] };
  assert.equal(summarize(run).peak, 10);
  const cancelled = summarize({ ...run, cancelMs: 19 });
  assert.equal(cancelled.peak, 0);
  assert.equal(cancelled.withinPixel, null);
  assert.equal(summarize({ ...run, firstMs: null }).withinPixel, false);
  assert.equal(summarize({ target: 100, frames: [sample(5, null), settled] }).withinPixel, false);
  assert.equal(summarize({ returning: true, target: 100, frames: [sample(5, null), settled] }).withinPixel, true);
  assert.equal(summarize({ returning: true, target: 100, frames: [sample(5, null)] }).withinPixel, false);
  assert.equal(summarize({ follow: true, frames: [settled] }).withinPixel, null);
});
