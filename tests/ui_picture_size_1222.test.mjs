import test from 'node:test';
import assert from 'node:assert/strict';
import { displayPictureSize, pngPicture, shownSize } from '../web/card-picture-layout.mjs';

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
function chunk(kind, data) {
  const result = new Uint8Array(data.length + 12);
  new DataView(result.buffer).setUint32(0, data.length);
  result.set(new TextEncoder().encode(kind), 4);
  result.set(data, 8);
  return result;
}

const header = new Uint8Array(13);
const dimensions = new DataView(header.buffer);
dimensions.setUint32(0, 742);
dimensions.setUint32(4, 298);
header.set([8, 2, 0, 0, 0], 8);
const ihdr = chunk('IHDR', header);

function physical(across, down = across, unit = 1) {
  const data = new Uint8Array(9);
  const view = new DataView(data.buffer);
  view.setUint32(0, across);
  view.setUint32(4, down);
  view.setUint8(8, unit);
  return chunk('pHYs', data);
}

const png = (...chunks) => new Blob([signature, ihdr, ...chunks], { type: 'image/png' });

test('PNG screenshot density keeps the original logical sizes in CSS pixels', async () => {
  const retina = await pngPicture(png(physical(5669)));
  assert.deepEqual(retina, { width: 742, height: 298, scale: 2, exif: false });
  assert.deepEqual(shownSize(retina.width, retina.height, retina.scale), { width: 371, height: 149 });
  for (const [pixelsPerMetre, scale] of [[2835, 1], [7559, 2], [8504, 3], [11811, 1]]) {
    assert.equal((await pngPicture(png(physical(pixelsPerMetre)))).scale, scale);
  }
});

test('absent or unusable PNG density keeps the raw pixel size', async () => {
  const short = physical(5669);
  const cases = [
    png(),
    png(physical(5669, 5669, 0)),
    png(physical(5669, 2835)),
    png(short.slice(0, -4)),
    png(chunk('pHYs', new Uint8Array(10))),
    png(chunk('IDAT', new Uint8Array(0)), physical(5669)),
  ];
  for (const file of cases) {
    assert.deepEqual(await pngPicture(file), { width: 742, height: 298, scale: 1, exif: false });
  }
});

test('PNG metadata after a long ancillary chunk still supplies the density', async () => {
  const longText = chunk('tEXt', new Uint8Array(70000));
  assert.equal((await pngPicture(png(longText, physical(5669)))).scale, 2);
});

test('density reads preserve the hint that a decoder may orient the PNG axes', async () => {
  const exif = chunk('eXIf', new Uint8Array(26));
  assert.equal((await pngPicture(png(physical(5669), exif))).exif, true);
});

test('non-PNG and incomplete image headers fall back to the existing image path', async () => {
  const wrongSignature = Uint8Array.of(137, 80, 78, 71, 0, 0, 0, 0);
  assert.equal(await pngPicture(new Blob([wrongSignature, ihdr, physical(5669)])), null);
  assert.equal(await pngPicture(new Blob([signature, ihdr.slice(0, -1)])), null);
  assert.equal(await pngPicture(new Blob(['photo'], { type: 'image/jpeg' })), null);
});

test('display copies fit the painted area at device scale and preserve the original aspect', () => {
  const source = { width: 3200, height: 3016 };
  const square = { width: 67, height: 67 };
  assert.deepEqual(displayPictureSize(source, square, 2, 'cover'), { width: 143, height: 134 });
  assert.deepEqual(displayPictureSize(source, square, 3, 'cover'), { width: 214, height: 201 });
  assert.deepEqual(displayPictureSize(source, square, 3, 'contain'), { width: 201, height: 190 });
  assert.deepEqual(displayPictureSize(source, { width: 1.5, height: 0 }, 3), null);
  assert.deepEqual(displayPictureSize({ width: 48, height: 32 }, square, 2, 'cover'), { width: 48, height: 32 });
  assert.deepEqual(displayPictureSize(source, { width: 2000, height: 100 }, 2, 'cover'), source);
});

test('a display copy does not change the original logical size or erase the animation flag', async () => {
  const control = chunk('acTL', new Uint8Array(8));
  const longText = chunk('tEXt', new Uint8Array(70000));
  const picture = await pngPicture(png(physical(5669), longText, control));
  assert.equal(picture.animated, true);
  assert.deepEqual(shownSize(picture.width, picture.height, picture.scale), { width: 371, height: 149 });
  assert.deepEqual(displayPictureSize(picture, { width: 300, height: 120 }, 2, 'contain'),
    { width: 598, height: 240 });
  assert.equal((await pngPicture(png(chunk('IDAT', new Uint8Array(0)), control))).animated, undefined);
});
