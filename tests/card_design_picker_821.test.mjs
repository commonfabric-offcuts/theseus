import assert from 'node:assert/strict';
import test from 'node:test';
import { CardDesignPicker } from '../web/card-design-picker.mjs';

test('the design picker shares one image read within its draft cycle', async () => {
  const picker = Object.assign(Object.create(CardDesignPicker.prototype), { imageReads: new Map(), show() {} });
  const editor = { clientCycleId: 'first', context: { instanceId: 'instance', actor: 'writer' } };
  const file = { id: 'clip' };
  const first = new Blob(['first']), second = new Blob(['second']);
  let reads = 0;
  let unstall;
  const held = new Promise(resolve => { unstall = resolve; });
  const update = loadImage => CardDesignPicker.prototype.update.call(picker, {
    editor, recipients: ['reader'], readOnly: false, item: { attachments: [file] }, context: { loadImage },
  });

  update(async () => { reads++; return held; });
  const old = picker.context.loadImage;
  const thumbs = Array.from({ length: 7 }, () => old(file));
  unstall(first);
  assert.deepEqual(await Promise.all(thumbs), Array(7).fill(first));
  assert.equal(reads, 1);

  editor.clientCycleId = 'second';
  update(async () => { reads++; return second; });
  assert.equal(await old(file), null);
  assert.equal(await picker.context.loadImage(file), second);
  assert.equal(reads, 2);
});

test('the design picker restores an explicit choice for the same saved draft', () => {
  const values = new Map();
  const local = { setItem: (key, value) => values.set(key, value), getItem: key => values.get(key) };
  const design = { family: 'broadsheet', face: 'playfair-display', crop: 'photo', loudness: 2, seed: 45,
    palette: { ground: '#ffffff', ink: '#333333', accent: '#444444' } };
  const editor = { key: 'editor', draft: { id: 'draft', generation: 'first' } };
  const state = { choices: [design], index: 0, loudness: 2, steer: 'angrier', lockFamily: true,
    lockPalette: true, subject: 'true:true', customized: true };
  CardDesignPicker.prototype.rememberDesign.call({ editor, local, state });
  const restored = CardDesignPicker.prototype.recoveredDesign.call({ local }, editor);
  assert.deepEqual(restored.choices[restored.index], design);
  assert.equal(restored.lockFamily, true);
  assert.equal(restored.lockPalette, true);
  assert.equal(CardDesignPicker.prototype.recoveredDesign.call({ local },
    { ...editor, draft: { id: 'draft', generation: 'successor' } }), null);
});
