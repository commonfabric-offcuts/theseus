import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nearestWikiPicturePin, wikiPictureRowKey } from '../web/wiki-picture.mjs';

const pins = [
  { number: 1, x: 48, y: 40 },
  { number: 2, x: 51, y: 40 },
  { number: 3, x: 0, y: 100 },
];

test('picture targets use physical distances inside the 44-pixel hit areas', () => {
  const box = { left: 20, top: 100, width: 300, height: 200 };
  assert.equal(nearestWikiPicturePin(pins, box, 168, 180)?.number, 1);
  assert.equal(nearestWikiPicturePin(pins, box, 172, 180)?.number, 2);
  assert.equal(nearestWikiPicturePin(pins, box, 22, 298)?.number, 3);
  assert.equal(nearestWikiPicturePin(pins, box, 63, 257)?.number, 3);
  assert.equal(nearestWikiPicturePin(pins, box, 159, 205), undefined);
  assert.equal(nearestWikiPicturePin(pins, box, 168.5, 180)?.number, 1);
});

test('overlapping edge targets select the nearer visible number', () => {
  const edge = [
    { number: 1, x: 0, y: 50, main: true },
    { number: 2, x: 3, y: 50 },
  ];
  const box = { left: 0, top: 0, width: 320, height: 180 };
  assert.equal(nearestWikiPicturePin(edge, box, 16, 90)?.number, 1);
  assert.equal(nearestWikiPicturePin(edge, box, 11.5, 90)?.number, 2);
});

test('row names match folded sharp S and preserve dotless I', () => {
  assert.equal(wikiPictureRowKey('  STRAẞE '), wikiPictureRowKey('straSSe'));
  assert.notEqual(wikiPictureRowKey('ı'), wikiPictureRowKey('I'));
});
