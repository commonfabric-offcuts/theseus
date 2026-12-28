import assert from 'node:assert/strict';
import test from 'node:test';
import {cardTypeCases, assertCardTypeHeld, assertListOpening} from './card_type_probe.mjs';

function frames() {
  const sample = {portTop: 16, cardTop: 6, fontFamily: 'system-ui', fontSize: '16px', lineHeight: '27.2px', visible: true,
    title: [[28,21,99,40]], inserted: [[210,71,248,89], [28,98,72,116]],
    lines: Array.from({length: 36}, (_, i) => [[28,71 + i*54,220,89 + i*54]])};
  return [true, true, false, false, false].map(editing => ({editing, ...structuredClone(sample)}));
}

test('the expanded card type matrix includes all standing checks and fine and coarse pointers at 390px', () => {
  const all = [...cardTypeCases(true)];
  assert.equal(new Set(all.map(c => JSON.stringify(c))).size, 32);
  for (const standard of cardTypeCases()) assert.ok(all.some(c => JSON.stringify(c) === JSON.stringify(standard)));
  for (const look of ['black', 'paper']) for (const type of ['system', 'editorial']) {
    for (const theme of ['light', 'dark']) {
      assert.ok(all.some(c => c.look === look && c.type === type && c.width === 1280 && c.pointer === 'mouse' && c.theme === theme));
    }
    for (const pointer of ['touch', 'mouse']) {
      assert.ok(all.some(c => c.look === look && c.type === type && c.width === 390 && c.pointer === pointer));
    }
  }
});

test('desktop card sizes can be less than 16px only outside the phone rule', () => {
  const desktop = frames().map(sample => ({...sample, fontSize: '14.72px'}));
  assert.throws(() => assertCardTypeHeld(desktop), /phone zoom/);
  assertCardTypeHeld(desktop, {phone: false});
  desktop[2].fontSize = '16px';
  assert.throws(() => assertCardTypeHeld(desktop, {phone: false}), /fontSize changed/);
});

test('a transient move of any text fragment fails even after the card returns to its starting position', () => {
  const samples = frames();
  samples[2].inserted[1][1] += 1;
  assertCardTypeHeld(samples);
  samples[2].inserted[1][1] += .01;
  assert.throws(() => assertCardTypeHeld(samples), /Kept words fragment 1/);
  const title = frames();
  title[2].title[0][1] -= 21;
  assert.throws(() => assertCardTypeHeld(title), /Long card fragment 0/);
  assert.throws(() => assertCardTypeHeld(frames(), {restingTitle: [[28,0,99,19]]}), /Long card fragment 0/);
  for (const key of ['cardTop', 'portTop']) {
    const opening = frames();
    opening[1][key] += 2;
    assert.throws(() => assertCardTypeHeld(frames(), {opening}), new RegExp(key + ' changed'));
  }
  const lower = frames();
  lower[3].lines[11][0][3] -= 44;
  assert.throws(() => assertCardTypeHeld(lower), /Line 12 fragment 0/);
});

test('missing, obscured, rewrapped or resized text and incomplete traces cannot pass', () => {
  for (const change of [s => s.inserted.pop(), s => s.lines[11] = [], s => s.visible = false,
    s => s.fontSize = '14.72px', s => s.lineHeight = '25px', s => s.missing = true]) {
    const samples = frames();
    change(samples[2]);
    assert.throws(() => assertCardTypeHeld(samples), assert.AssertionError);
  }
  assert.throws(() => assertCardTypeHeld(frames().slice(0, 3)), /two rendered frames/);
});

test('a list must keep the first bullet and both title lines visible from before the tap', () => {
  const samples = frames();
  samples[0].editing = false;
  for (const s of samples) s.title.push([28, 41, 80, 60]);
  assertListOpening(samples, 2);
  assert.throws(() => assertListOpening(samples, 1), /line count/);
  samples[1].visible = false;
  assert.throws(() => assertListOpening(samples, 2), /remain visible/);
  samples[1].visible = true;
  samples[1].title[1][1] += 2;
  assert.throws(() => assertListOpening(samples, 2), /List title fragment 1/);
  samples[1].title[1][1] -= 2;
  samples[0].lines[0][0][1] -= 2;
  assert.throws(() => assertListOpening(samples, 2), /Line 1 fragment 0/);
});
