import test from 'node:test';
import assert from 'node:assert/strict';
import { imageDensity, stepZoom, zoomKey } from '../web/image-view.mjs';

function png(ppm, unit = 1) {
  const header = Buffer.from('89504e470d0a1a0a0000000d4948445200000870000005dc080200000000000000', 'hex');
  const chunks = [header];
  if (ppm != null) {
    const phys = Buffer.alloc(21);
    phys.writeUInt32BE(9);
    phys.write('pHYs', 4);
    phys.writeUInt32BE(ppm, 8);
    phys.writeUInt32BE(ppm, 12);
    phys[16] = unit;
    chunks.push(phys);
  }
  return new Blob(chunks, { type: 'image/png' });
}

test('1322 Screen size uses the physical PNG resolution, independent of thumbnail scaling', async () => {
  assert.equal(await imageDensity(png(5669)), 2);
  assert.equal(await imageDensity(png(2835)), 1);
  assert.equal(await imageDensity(png(11811)), 300 / 72);
  for (const file of [png(), png(5669, 0), png(0), png(5669).slice(0, -2), new Blob(['GIF89a'])])
    assert.equal(await imageDensity(file), 1);
});

function segment(marker, data) {
  const head = Buffer.from([255, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}
const jpeg = (...parts) => new Blob([Uint8Array.of(255, 216), ...parts, Uint8Array.of(255, 217)], { type: 'image/jpeg' });
const jfif = (resolution, unit) => segment(224, Buffer.from([74, 70, 73, 70, 0, 1, 1, unit, 0, resolution, 0, resolution, 0, 0]));

function exif(little, resolution, unit = 2, divisor = 1, pointer = 38) {
  const tiff = Buffer.alloc(46);
  const put16 = little ? tiff.writeUInt16LE.bind(tiff) : tiff.writeUInt16BE.bind(tiff);
  const put32 = little ? tiff.writeUInt32LE.bind(tiff) : tiff.writeUInt32BE.bind(tiff);
  tiff.write(little ? 'II' : 'MM');
  put16(42, 2); put32(8, 4); put16(2, 8);
  put16(0x11a, 10); put16(5, 12); put32(1, 14); put32(pointer, 18);
  put16(0x128, 22); put16(3, 24); put32(1, 26); put16(unit, 30);
  put32(resolution, 38); put32(divisor, 42);
  return segment(225, Buffer.concat([Buffer.from('Exif\0\0'), tiff]));
}

test('1322 EXIF IFD0 resolution takes priority over JFIF, in either byte order', async () => {
  for (const little of [true, false]) {
    assert.equal(await imageDensity(jpeg(jfif(72, 1), exif(little, 288, 2, 2))), 2);
    assert.equal(await imageDensity(jpeg(exif(little, 100, 3))), 254 / 72);
  }
});

test('1322 JFIF accepts dpi and dpcm, ignores aspect-only units and backs up malformed EXIF', async () => {
  assert.equal(await imageDensity(jpeg(jfif(144, 1))), 2);
  assert.equal(await imageDensity(jpeg(jfif(100, 2))), 254 / 72);
  assert.equal(await imageDensity(jpeg(jfif(144, 0))), 1);
  for (const bad of [exif(true, 144, 1), exif(false, 144, 2, 0), exif(true, 144, 2, 1, 0xfffffff0)]) {
    assert.equal(await imageDensity(jpeg(bad)), 1);
    assert.equal(await imageDensity(jpeg(bad, jfif(216, 1))), 3);
  }
  assert.equal(await imageDensity(jpeg(exif(false, 144)).slice(0, 27)), 1);
  assert.equal(await imageDensity(jpeg(segment(218, Buffer.alloc(6)), jfif(144, 1))), 1);
});

test('1322 zoom steps bracket arbitrary Fit and pinch amounts and stop at either end', () => {
  const steps = [.25, .33, .5, .67, 1, 1.5, 2, 3, 4];
  for (const [i, zoom] of steps.entries()) {
    assert.equal(stepZoom(zoom, 1), steps[i + 1] ?? zoom);
    assert.equal(stepZoom(zoom, -1), steps[i - 1] ?? zoom);
  }
  assert.equal(stepZoom(.59, 1), .67);
  assert.equal(stepZoom(.59, -1), .5);
  assert.equal(stepZoom(.1, 1), .25);
  assert.equal(stepZoom(6, -1), 4);
});

test('1322 only plain image zoom keys are consumed', () => {
  for (const [key, action] of [['+', 'in'], ['=', 'in'], ['-', 'out'], ['−', 'out'], ['0', 'fit'], ['1', 'screen']]) {
    assert.equal(zoomKey({ key }), action);
    for (const flag of ['metaKey', 'ctrlKey', 'altKey', 'defaultPrevented', 'isComposing'])
      assert.equal(zoomKey({ key, [flag]: true }), undefined);
  }
  assert.equal(zoomKey({ key: '+', shiftKey: true }), 'in');
  for (const key of ['Escape', 'Enter', '2', 'ArrowLeft', 'Tab', 'toString']) assert.equal(zoomKey({ key }), undefined);
});
