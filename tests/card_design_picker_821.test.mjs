import assert from 'node:assert/strict';
import test from 'node:test';
import { CardDesignPicker } from '../web/card-design-picker.mjs';
import { cardDesignCrops, photoCanCrop, rollCardDesigns } from '../web/card-design-roll.mjs';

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
  const state = { choices: [design], index: 0, loudness: 2, steer: 'angrier', lockFamily: true, enabled: true,
    lockPalette: true, subject: 'true:true', cropPicture: 'clip', customized: true };
  CardDesignPicker.prototype.rememberDesign.call({ editor, local, state });
  const restored = CardDesignPicker.prototype.recoveredDesign.call({ local }, editor);
  assert.deepEqual(restored.choices[restored.index], design);
  assert.equal(restored.lockFamily, true);
  assert.equal(restored.lockPalette, true);
  assert.equal(restored.cropPicture, 'clip');
  assert.equal(restored.enabled, true);
  assert.equal(CardDesignPicker.prototype.recoveredDesign.call({ local },
    { ...editor, draft: { id: 'draft', generation: 'successor' } }), null);
});

test('only explicit legacy draft choices keep Design on after recovery', () => {
  const key = 'theseus-design-preference:["instance","writer","reader"]';
  const editor = { key: 'editor', draft: { id: 'draft', generation: 'first' },
    context: { instanceId: 'instance', actor: 'writer', topicId: 'topic' } };
  const values = new Map();
  const picker = Object.assign(Object.create(CardDesignPicker.prototype), {
    local: { getItem: key => values.get(key) },
  });
  const recovered = (state, value) => {
    values.set(key, value);
    values.set('theseus-design-draft:editor', JSON.stringify({ id: 'draft', generation: 'first', state }));
    return picker.recoveredDesign(editor, ['reader']).enabled;
  };
  assert.equal(recovered({}, 'true'), false);
  assert.equal(recovered({ toggled: true }, 'true'), true);
  assert.equal(recovered({ customized: true }, 'true'), true);
  assert.equal(recovered({ customized: true }, 'false'), true);
  assert.equal(recovered({ toggled: true }, 'false'), false);
  assert.equal(recovered({ customized: true, toggled: true }, 'false'), false);
  assert.equal(recovered({ enabled: false, toggled: true }, 'true'), false);
  assert.equal(recovered({ enabled: true }, 'false'), true);
});

test('recipient preferences never change a fresh or toggled draft switch', () => {
  const picker = Object.assign(Object.create(CardDesignPicker.prototype), {
    toggle: {}, imageReads: new Map(),
    local: { getItem: key => key.includes('reader') ? 'false' : 'true' },
    show() {},
  });
  const editor = { clientCycleId: 'one', context: { instanceId: 'instance', actor: 'writer', topicId: 'topic' } };
  const update = (recipients, inline, hasWriting) => picker.update({
    editor, recipients, inline, hasWriting, item: { attachments: [] }, context: {},
  });
  update([], false, false);
  assert.equal(picker.enabled(), false);
  update(['reader'], false, true);
  assert.equal(picker.enabled(), false);
  picker.state.enabled = true;
  update(['reader'], false, true);
  assert.equal(picker.enabled(), true);
  update([], true, true);
  assert.equal(picker.enabled(), true);
  update([], true, false);
  assert.equal(picker.enabled(), false, 'clearing the writing resets Design in the same composer');
  picker.state.enabled = true;
  editor.clientCycleId = 'two';
  update(['reader'], true, false);
  assert.equal(picker.enabled(), false);
});

test('a topic with no recipients has its own preference and can submit a design', () => {
  const values = new Map([
    ['theseus-design-draft:editor', JSON.stringify({ id: 'draft', generation: 'first', state: { toggled: true } })],
    ['theseus-design-topic-preference:["instance","writer","t1"]', 'false'],
  ]);
  const picker = Object.assign(Object.create(CardDesignPicker.prototype), {
    imageReads: new Map(), show() {}, panel: { hidden: false }, local: { getItem: key => values.get(key) },
  });
  const editor = { key: 'editor', clientCycleId: 'one', context: { instanceId: 'instance', actor: 'writer', topicId: 't1' },
    draft: { id: 'draft', generation: 'first' } };
  const design = { family: 'broadsheet', crop: 'whole' };
  picker.update({ editor, recipients: [], item: { attachments: [] }, context: {} });
  assert.equal(picker.recoveredDesign(editor).enabled, false);
  picker.state.choices = [design];
  assert.equal(picker.value(editor, []), design);
  assert.equal(picker.value(editor, null), undefined);
  assert.equal(picker.value(editor, ['reader']), undefined);
});

test('failed picker image reads can be retried in the same draft', async () => {
  const picker = Object.assign(Object.create(CardDesignPicker.prototype), { imageReads: new Map(), show() {} });
  const editor = { clientCycleId: 'same', context: { instanceId: 'instance', actor: 'writer' } };
  const file = { id: 'clip' }, blob = new Blob(['recovered']);
  const answers = [new Error('temporarily unavailable'), null, blob];
  picker.update({ editor, recipients: ['reader'], item: { attachments: [file] },
    context: { async loadImage() {
      const result = answers.shift();
      if (result instanceof Error) throw result;
      return result;
    } },
  });
  await assert.rejects(picker.context.loadImage(file), /temporarily unavailable/);
  assert.equal(await picker.context.loadImage(file), null);
  assert.equal(await picker.context.loadImage(file), blob);
  assert.equal(await picker.context.loadImage(file), blob);
});

test('locked rolls only offer variations that change face, palette or the available photograph', () => {
  const palette = { ground: '#ffffff', ink: '#333333', accent: '#444444' };
  const family = { family: 'telegram', faces: ['special-elite'] };
  const options = { body: 'Words', lockedFamily: family.family, lockedPalette: palette, loudness: 0 };
  const textOnly = rollCardDesigns([family], options, () => .5);
  assert.equal(textOnly.length, 1);
  assert.deepEqual(textOnly[0].palette, palette);
  const photos = rollCardDesigns([family], { ...options, image: true }, () => .5);
  assert.deepEqual(new Set(photos.map(record => record.crop)), new Set(['photo', 'whole']));

  const poster = { family: 'poster', faces: ['archivo-black'] };
  const posterPhotos = rollCardDesigns([poster], { ...options, lockedFamily: poster.family, image: true }, () => .5);
  assert.deepEqual(new Set(posterPhotos.map(record => record.crop)), new Set(['photo', 'whole', 'headline']));
  assert.ok(posterPhotos.every(record => record.family === poster.family));
});

test('Design crop choices start with Whole image and require photo proportions', () => {
  const crops = (family, content_type, width, height) =>
    cardDesignCrops(family, photoCanCrop({ content_type, width, height }));
  assert.deepEqual(crops('poster', 'image/jpeg', 400, 200), ['whole', 'photo', 'headline']);
  assert.deepEqual(crops('swiss', 'image/heic', 200, 400), ['whole', 'photo', 'headline']);
  assert.deepEqual(crops('telegram', 'image/jpeg', 400, 300), ['whole', 'photo']);
  assert.deepEqual(crops('poster', 'image/png', 400, 300), ['whole']);
  assert.deepEqual(crops('poster', 'image/jpeg', 401, 200), ['whole']);
  assert.deepEqual(crops('poster', 'image/jpeg', 199, 400), ['whole']);
  assert.deepEqual(crops('poster', 'image/jpeg', undefined, undefined), ['whole']);
});

test('a draft keeps its chosen crop before the same attached photo decodes again', () => {
  const design = { family: 'broadsheet', face: 'playfair-display', crop: 'photo', loudness: 1, seed: 45,
    palette: { ground: '#ffffff', ink: '#333333', accent: '#444444' } };
  const editor = { key: 'editor', clientCycleId: 'same', draft: { id: 'draft', generation: 'first' } };
  const saved = { id: 'draft', generation: 'first',
    state: { choices: [design], index: 0, loudness: 1, enabled: true, customized: true, cropPicture: 'original' } };
  const picker = Object.assign(Object.create(CardDesignPicker.prototype), {
    imageReads: new Map(), wholeChoices: new WeakMap(), panel: { hidden: false },
    local: { getItem: () => JSON.stringify(saved) }, show() {},
  });
  const update = (id, content_type) => picker.update({
    editor, recipients: [], hasWriting: true, item: { attachments: [{ id, content_type }] }, context: {},
  });

  update('original', 'image/jpeg');
  assert.equal(picker.value(editor, []).crop, 'photo');
  update('replacement', 'image/png');
  assert.equal(picker.value(editor, []).crop, 'whole');
});
