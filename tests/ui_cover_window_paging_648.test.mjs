import assert from 'node:assert/strict';
import test from 'node:test';
import { DossierWindowRecord } from '../web/dossier-window-record.mjs';
import { MessageWindows } from '../web/message-windows.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

test('648 reading an older reply paged into a cover leaves the same card in its window', () => {
  const doc = escapeDocument(), feed = doc.createElement('div'), body = doc.createElement('div');
  const sheet = doc.createElement('article'), since = doc.createElement('h3'), stream = doc.createElement('div');
  body.append(sheet, since, stream);
  doc.body.append(feed, body);
  const index = {
    id: 'root', openedThrough: 42, priorUnread: new Set(), references: new Map(), stream,
    cover: { section: feed, sheet }, since, fresh: doc.createElement('span'), title: doc.createElement('button'),
    record: new DossierWindowRecord({ id: 'root', body, stream, heading: since, viewer: 'person',
      unread: item => item.unread, writing: () => false, current: () => true, reading() {} }),
  };
  const recent = { id: 'recent', seq: 42, topic_id: 'topic', stack_position: { root_id: 'root' }, unread: false };
  const earlier = { ...recent, id: 'earlier', seq: 7, reply_to: 'root', author_id: 'agent', sent_ms: 7, unread: true };
  const messages = new Map([[recent.id, recent]]);
  const card = doc.createElement('article');
  card.setAttribute('data-floating-entry', '');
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
    paint(window) { this.paintWindowReading(window); },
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
  assert.equal(index.record.toggle.hidden, true, 'a read without an arrival creates no Record');
});
