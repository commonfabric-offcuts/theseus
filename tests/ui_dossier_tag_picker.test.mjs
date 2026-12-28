import assert from 'node:assert/strict';
import test from 'node:test';
import { Element } from './fixtures/mini_dom.mjs';
import { openDossierTagPicker } from '../web/dossier-tag-picker.mjs';

async function openPicker(t) {
  const doc = new EventTarget();
  doc.defaultView = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  doc.createElement = tag => Object.assign(new Element(tag, doc), { style: {} });
  doc.body = Object.assign(doc.createElement('body'), { root: true });
  const anchor = Object.assign(doc.createElement('button'), {
    ownerDocument: doc, getBoundingClientRect: () => ({ top: 0, right: 50, bottom: 30 }),
  });
  doc.body.append(anchor);
  const writes = [];
  const picker = openDossierTagPicker({
    anchor, isCurrent: () => true, dossierName: 'Walk', outcomeName: 'Outdoors',
    loadTags: async () => ({ name: 'Walk', tags: [] }), readNames: async () => ({ items: [] }),
    writeTag(tag, applied, callbacks) {
      writes.push(tag.name);
      callbacks.refused({ receipt: { error: { code: 'TAG_IS_A_PLACE' } } });
    },
  });
  t.after(() => picker.close());
  await new Promise(setImmediate);
  const field = picker.root.querySelector('input'), done = picker.root.querySelector('.dossier-tag-done');
  const status = picker.root.querySelector('[role=status]');
  async function submit(name) {
    field.value = name;
    field.listeners.input({});
    await done.listeners.click();
    assert.equal(field.value, name);
    assert.equal(doc.activeElement, field);
    return status.textContent;
  }
  return { submit, writes };
}

test('Archive and Archived point to Archive without writing a tag', async t => {
  const { submit, writes } = await openPicker(t);
  for (const name of ['Archive', 'Archived', '  aRCHIVED  ']) {
    assert.equal(await submit(name), 'Use Archive for this place.');
  }
  assert.deepEqual(writes, []);
});

test('a reserved place refused by Core names the current menu actions', async t => {
  const { submit, writes } = await openPicker(t);
  // Core case-folds a long s to an s. The picker only lowercases it.
  assert.equal(await submit('ſtar'), 'Use Star, Archive or Move to Trash for those places.');
  assert.deepEqual(writes, ['ſtar']);
});
