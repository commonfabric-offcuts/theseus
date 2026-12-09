import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageWindows } from '../web/message-windows.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('648 reading an older reply paged into a cover leaves the same card in its window', () => {
  const doc = miniDocument(), feed = doc.byId('feed'), stream = doc.byId('cover-messages');
  const index = {
    id: 'root', openedThrough: 42, priorUnread: new Set(), references: new Map(), stream,
    cover: { section: feed, sheet: doc.byId('cover') }, since: doc.byId('since'), fresh: doc.byId('fresh'),
  };
  const recent = { id: 'recent', seq: 42, topic_id: 'topic', stack_position: { root_id: 'root' }, unread: false };
  const earlier = { ...recent, id: 'earlier', seq: 7, reply_to: 'root', author_id: 'agent', sent_ms: 7, unread: true };
  const messages = new Map([[recent.id, recent]]);
  const card = doc.createElement('article');
  const moved = new Map();
  const surface = Object.assign(Object.create(MessageWindows.prototype), {
    topicId: 'topic', windows: new Map([['cover:root', index]]), unrestored: new Map(), moved, coverTearouts: new Map(),
    current: () => true, desktop: { matches: true }, messages: () => messages, entry: () => card,
    unread: item => item.unread, nameOf: id => id, paintThumb() {}, save() {},
    materialize: () => card,
    move(window, item, entry) {
      moved.set(item.id, { window, entry, line: doc.createElement('div'), jump: {}, newLabel: {} });
      stream.append(entry);
    },
    returnCard(id) {
      feed.append(moved.get(id).entry);
      moved.delete(id);
    },
    paint(window) { this.paintCoverReading(window); },
  });

  surface.sync();
  assert.equal(stream.children.length, 0);

  messages.set(earlier.id, earlier);
  feed.append(card);
  surface.sync();
  assert.equal(stream.children[0], card);
  assert.equal(card.getAttribute('data-cover-window-new'), '');
  assert.equal(index.since.textContent, 'New since you looked · 1');

  messages.set(earlier.id, { ...earlier, unread: false });
  surface.sync();
  assert.ok(stream.children[0] === card, 'reconciliation keeps the same card in the cover window');
  assert.equal(feed.children.length, 0);
  assert.equal(card.getAttribute('data-cover-window-new'), null);
  assert.equal(index.since.textContent, 'Since you looked');
});
