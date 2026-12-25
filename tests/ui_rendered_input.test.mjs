import test from 'node:test';
import assert from 'node:assert/strict';
import {deletionRange} from '../web/rendered-input.mjs';

test('when beforeinput omits a target, deletion takes one grapheme at a time', () => {
  for (const unit of ['🧑🏾‍💻', 'e\u0301', '\r\n', '🇨🇦', '家']) {
    const text = 'a' + unit + 'b', range = {start:1, end:1 + unit.length};
    assert.deepEqual(deletionRange(text, 1, 'deleteContentForward'), range);
    assert.deepEqual(deletionRange(text, range.end, 'deleteContentBackward'), range);
  }
  assert.equal(deletionRange('words', 0, 'deleteContentBackward'), null);
  assert.equal(deletionRange('words', 5, 'deleteContentForward'), null);
});

test('word and line deletion fall back to the appropriate side of the caret', () => {
  const value = 'one\r\ntwo  three\nlast';
  for (const [at, type, start, end] of [
    [7, 'WordBackward', 5, 7], [7, 'WordForward', 7, 8],
    [10, 'WordBackward', 5, 10], [8, 'WordForward', 8, 15],
    [7, 'HardLineBackward', 5, 7], [7, 'HardLineForward', 7, 15],
    [7, 'SoftLineBackward', 5, 7], [7, 'SoftLineForward', 7, 15],
    [5, 'HardLineBackward', 3, 5], [3, 'HardLineForward', 3, 5],
    [7, 'EntireSoftLine', 5, 15],
  ]) assert.deepEqual(deletionRange(value, at, 'delete' + type), {start, end}, type);
});
