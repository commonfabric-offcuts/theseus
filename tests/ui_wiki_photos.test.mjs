import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { WikiPagePhotos } from '../web/wiki-page-photos.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

for (const change of ['after the failure', 'during the read', 'during the read and back again']) {
  test('an intersecting Wiki photo retries when its source changes ' + change, async () => {
    const doc = miniDocument();
    let entered, observed;
    doc.defaultView = { IntersectionObserver: class {
      constructor(callback) { entered = callback; }
      observe(button) { observed = button; }
      unobserve() {}
      disconnect() {}
    } };
    const node = (tag, className = '', textContent = '') =>
      Object.assign(doc.createElement(tag), { className, textContent });
    const frame = { doc, node, button: (words, click, classes) => Object.assign(node('button', classes, words), { click }) };
    const photos = new WikiPagePhotos(frame, () => true, new AbortController().signal);
    const firstRead = Promise.withResolvers();
    const sourcesRead = [];
    photos.media = (_attachment, source) => {
      sourcesRead.push(source.id);
      if (sourcesRead.length === 1) return firstRead.promise;
      return Promise.resolve({ blob: new Blob(['photo']), inline: true });
    };
    const picture = id => ({ attachment: { id: 'photo' }, caption: 'West pier', source_ref: { kind: 'message', id } });
    photos.root.hidden = false;
    try {
      photos.paint([picture('old-source')], null);
      const tile = observed;
      entered([{ target: tile, isIntersecting: true }]);
      if (change !== 'after the failure') photos.paint([picture('new-source')], null);
      if (change === 'during the read and back again') photos.paint([picture('old-source')], null);
      firstRead.reject(Error('This source no longer carries the photo.'));
      await setImmediate();
      if (change === 'after the failure') photos.paint([picture('new-source')], null);
      await setImmediate();
      assert.equal(photos.grid.children[0], tile);
      assert.deepEqual(sourcesRead, ['old-source', change === 'during the read and back again' ? 'old-source' : 'new-source']);
      assert.match(tile.querySelector('img').src, /^blob:/);
    } finally {
      photos.dispose();
    }
  });
}
