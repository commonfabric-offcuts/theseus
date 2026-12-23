import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';

// Use the real page controls and reconciliation. The detached DOM never
// requests media. The native case covers decoding, sizing and activation.
function fixture(item, files = [], { actor = 'reader', body = '', attachFiles = false } = {}) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.defineProperties(create(tag), {
    ownerDocument: { value: doc },
    parentNode: { get() { return this.parent; } },
    lastElementChild: { get() { return this.children.at(-1); } },
  });
  const page = Object.assign(Object.create(NotebookPage.prototype), {
    doc, item, attachFiles, bootstrap: { instance_id: 'island', actor }, readOnly: false,
    writing: { images: [], value: { body, attachments: files.map(({id}) => ({id})) },
      base: { source: { source_ref: { kind: 'memory', id: item, revision: 1 }, attachments: files } },
      reading: false, readOnly: false },
  });
  page.setupPageImages();
  page.paintImages();
  return page;
}
const picture = (id, name = id + '.png') => ({ id, name, inline: true, content_type: 'image/png' });

test('the fold is a per-page, per-reader choice across remounts and autosaves', () => {
  const files = Array.from({length: 8}, (_, i) => picture('photo-' + i));
  const p = fixture('fold', files);
  assert.equal(p.imagePanel.children[0], p.imageFold);
  assert.equal(p.imageFold.type, 'button');
  assert.equal(p.imageFold.text, '▶ IMAGES · 8');
  assert.equal(p.imageFold.getAttribute('aria-expanded'), 'false');
  assert.equal(p.imageFold.querySelectorAll('img').length, 5);
  assert.equal(p.imageRows.hidden, true);
  assert.equal(p.addImage.hidden, true);
  const preview = p.imageFold.querySelector('img');
  p.imageFold.onclick();
  assert.equal(p.imageFold.text, '▼ IMAGES · 8');
  assert.equal(p.imageFold.getAttribute('aria-expanded'), 'true');
  assert.equal(p.imageRows.querySelector('img'), preview);
  assert.equal(p.addImage.hidden, true);
  p.addImage.remove(); // A sheet adopts the open page from a window.
  assert.ok(p.imagePanel.children[2] === p.stripAdd);
  assert.equal(p.stripAdd.hidden, false);
  assert.equal(p.stripAdd.onclick, p.addImage.onclick);
  const button = p.imageRows.children[0].removeButton;
  p.paintImages();
  assert.equal(p.imageRows.children[0].removeButton, button);
  assert.equal(fixture('fold', files).imageRows.hidden, false);
  assert.equal(fixture('elsewhere', files).imageRows.hidden, true);
  assert.equal(fixture('fold', files, { actor: 'other' }).imageRows.hidden, true);
  p.imageFold.onclick();
  assert.equal(p.imageFold.querySelector('img'), preview);
  assert.equal(fixture('fold', files).imageRows.hidden, true);
});

test('image names retain their full accessible identity, and removal targets only the selected row', () => {
  const p = fixture('names', [picture('one', 'long.version.2.png'), picture('two', '.test')]);
  p.imageFold.onclick();
  const [a,b] = p.imageRows.children;
  assert.equal(a.words.textContent, 'long.version.2');
  assert.equal(a.title, 'long.version.2.png');
  assert.equal(a.picture.getAttribute('aria-label'), a.title);
  assert.equal(a.removeButton.getAttribute('aria-label'), 'Remove ' + a.title);
  assert.equal(b.words.textContent, '.test');
  const removed = [];
  p.images = { remove: async id => removed.push(id) };
  b.removeButton.onclick();
  assert.deepEqual(removed, ['two']);
  p.writing.readOnly = true;
  p.paintImages();
  assert.equal(a.removeButton.disabled, true);
  assert.equal(p.stripAdd.disabled, true);
  p.writing.reading = true;
  p.paintImages();
  assert.equal(a.removeButton.hidden, true);
  assert.equal(p.stripAdd.hidden, true);
  assert.equal(p.addImage.hidden, true);
});

test('no empty fold, card-only images stay in the card and removal captions never count as tiles', () => {
  const removed = { ...picture('gone'), removal: { reason: 'removed' }, size_bytes: 123 };
  const p = fixture('captions', [removed, picture('card')], { body: '## Words\n\n![card.png](attachment:card)' });
  assert.equal(p.imagePanel.querySelector('.notebook-image-fold'), null);
  assert.equal(p.imageRows.hidden, false);
  assert.equal(p.imageRows.children.length, 1);
  assert.match(p.imageRows.text, /Removed: gone.png/);
  p.writing.value.body = 'Words';
  p.paintImages();
  assert.equal(p.imageFold.text, '▼ IMAGES · 1');
  assert.equal(p.imageRows.children[1].classList.contains('attachment-removal'), true);
  p.writing.value.attachments = [];
  p.paintImages();
  assert.equal(p.imagePanel.querySelector('.notebook-image-fold'), null);
  assert.equal(p.imageRows.children.length, 0);
});

test('a fresh upload or failure reveals its controls once, retry keeps its entry', () => {
  const p = fixture('retry', [picture('kept')]);
  const entry = { id: 'local', name: 'arriving.png', type: 'image/png', bytes: new Uint8Array([1]), error: null };
  p.writing.images.push(entry);
  p.paintImages();
  const tile = p.imageRows.children[1];
  assert.equal(p.imageFold.text, '▼ IMAGES · 2');
  assert.equal(tile.state.textContent, 'Uploading…');
  p.imageFold.onclick();
  p.paintImages();
  assert.equal(p.imageRows.hidden, true);
  entry.error = 'Connection lost';
  p.paintImages();
  assert.equal(p.imageRows.hidden, false);
  assert.equal(tile.state.textContent, entry.error);
  assert.equal(tile.retryButton.hidden, false);
  const retries = [];
  p.images = { run: e => retries.push(e) };
  tile.retryButton.onclick();
  assert.deepEqual(retries, [entry]);
  p.imageFold.onclick();
  p.paintImages();
  assert.equal(p.imageRows.hidden, true);
  p.writing.reading = true;
  p.paintImages();
  assert.equal(tile.retryButton.hidden, true);
});

test('published files keep their own file tile and do not consume an image preview', () => {
  const p = fixture('mixed', [{ id: 'file', name: 'notes.txt', content_type: 'text/plain', inline: false }, picture('sun')]);
  assert.equal(p.imageFold.text, '▶ FILES · 2');
  assert.equal(p.imageFold.querySelectorAll('img').length, 1);
  p.imageFold.onclick();
  assert.equal(p.imageFold.text, '▼ FILES · 2');
  const file = p.imageRows.children[0];
  assert.equal(file.picture.hidden, true);
  assert.equal(file.openButton.hidden, false);
  assert.equal(file.openButton.getAttribute('aria-label'), 'Open notes.txt in a new tab');
  assert.equal(file.openButton.classList.contains('sent-file-tile'), true);
});

test('Wiki Notes uses FILES even with only an image, and the heading follows the tiles on regular pages', () => {
  const wiki = fixture('wiki', [picture('sky')], { attachFiles: true });
  assert.equal(wiki.imageFold.text, '▶ FILES · 1');
  wiki.imageFold.onclick();
  assert.equal(wiki.stripAdd.textContent, 'Attach file');
  const page = fixture('transition', [picture('rose')]);
  page.writing.images.push({ id: 'pending-file', type: 'application/pdf', name: 'Map.pdf' });
  page.paintImages();
  assert.equal(page.imageFold.text, '▼ FILES · 2');
  page.writing.images[0].removed = true;
  page.paintImages();
  assert.equal(page.imageFold.text, '▼ IMAGES · 1');
});
