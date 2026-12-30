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

test('a return must stay put after first landing, even if the final frame recovers', () => {
  for (const mode of [{ returning: true }, { trigger: 'close' }]) {
    const run = { ...mode, target: 100 };
    const travel = [sample(1, null), sample(5, 135), sample(10, 101)];
    assert.equal(summarize({ ...run, frames: [...travel, settled] }).withinPixel, true);
    for (const top of [145, null]) {
      const result = summarize({ ...run, frames: [...travel, sample(20, top), settled] });
      assert.equal(result.landedMs, 10);
      assert.equal(result.withinPixel, false);
    }
  }
});

test('a delayed restore cannot undo a new reading position before or after the arrival', () => {
  const run = { returning: true, startY: 500, cancelMs: 1, intent: { index: 2, top: 100, y: 675 },
    frames: [{ y: 500 }, { y: 675 }, { y: 675, intentTop: 100 }, { y: 710, intentTop: 100 }] };
  const kept = change => summarize({ ...run, ...change }).intent.kept;
  assert.equal(kept({}), true);
  assert.equal(kept({ intent: { ...run.intent, y: 500 } }), false);
  for (const intentTop of [275, null]) {
    const restore = { y: 500, intentTop };
    assert.equal(kept({ frames: [...run.frames, restore] }), false);
    assert.equal(kept({ frames: [...run.frames, restore, run.frames.at(-1)] }), false);
  }
});
