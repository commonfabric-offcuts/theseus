import assert from 'node:assert/strict';
import test from 'node:test';
import { editCaption } from './src/cards.mjs';
import { pinContent } from './src/pin-content.mjs';

const doc = { createElement: () => ({ setAttribute() {} }) };
const localPin = {
  id: 'carrier',
  kind: 'picture',
  source_ref: { kind: 'message', id: 'carrier' },
  attachment: { id: 'photo', name: 'Sketch.png' },
  update_message: { id: 'carrier', revision: 4, author_id: 'agent', author_kind: 'agent' },
};

function load(pin, actor, fetch = async () => ({ blob: new Blob(['image']), inline: true })) {
  return pinContent({
    doc, pin, topicId: 'topic', workspaceId: 'workspace', signal: new AbortController().signal,
    session: { api: { media: fetch }, bootstrap: { actor, instance_id: 'local' } }, alive: () => true,
  });
}

test('picture controls use the exact update target supplied with the admitted pin', async () => {
  const pin = { ...localPin, latest_attachment: { id: 'new-photo', name: 'Latest sketch.png' } };
  const piece = await load(pin, 'reader', async (instance, attachment, source, options) => {
    assert.equal(instance, 'local');
    assert.equal(attachment.id, 'new-photo');
    assert.equal(source.id, 'carrier');
    assert.equal(options.messagePicture, true);
    return { blob: new Blob(['image']), inline: true };
  });
  try {
    assert.equal(piece.nodes[0].alt, 'Latest sketch.png');
    assert.equal(piece.update, localPin.update_message);
  } finally { piece.dispose(); }
});

test('the picture action stays hidden for own, human and removed content and for files', async () => {
  const human = { ...localPin, update_message: { ...localPin.update_message, author_kind: 'human' } };
  for (const [pin, reader] of [[localPin, 'agent'], [human, 'reader']]) {
    const piece = await load(pin, reader);
    try { assert.equal(piece.update, undefined); }
    finally { piece.dispose(); }
  }
  const noRead = () => assert.fail('The pin must not fetch its attachment.');
  assert.equal((await load({ ...localPin, kind: 'file' }, 'reader', noRead)).update, undefined);
  await assert.rejects(load({ ...localPin, attachment: { removal: true } }, 'reader', noRead), /unavailable/);
});

test('the edit time in a pinned heading determines when the original needs a date', () => {
  const at_ms = new Date(2026, 2, 8, 18, 7).getTime();
  const first = (year, day) => editCaption({
    sent_ms: new Date(year, 2, day, 17, 41).getTime(), edited_ms: at_ms,
  }, { at_ms });
  assert.equal(first(2026, 8), 'Edited, first sent 5:41 PM');
  assert.equal(first(2026, 7), 'Edited, first sent Mar 7, 5:41 PM');
  assert.equal(first(2025, 7), 'Edited, first sent Mar 7, 2025, 5:41 PM');
});
