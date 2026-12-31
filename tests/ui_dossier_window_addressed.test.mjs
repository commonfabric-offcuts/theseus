import assert from 'node:assert/strict';
import test from 'node:test';
import { DossierWindowRecord } from '../web/dossier-window-record.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

function dossier({ viewer = 'reader', before = 0 } = {}) {
  const doc = escapeDocument(), body = doc.createElement('div'), stream = doc.createElement('div');
  const heading = doc.createElement('h3');
  body.append(heading, stream);
  doc.body.append(body);
  const window = new DossierWindowRecord({
    id: 'root', body, stream, heading, viewer, unread: item => item.unread,
    earlier: item => item.seq < before, writing: () => false, current: () => true, reading() {},
  });
  const rows = [];
  const add = (id, fields = {}) => {
    const entry = doc.createElement('article');
    entry.setAttribute('data-floating-entry', '');
    entry.id = id;
    const item = { id, seq: rows.length + 1, author_id: 'author', reply_to: 'root', ...fields };
    rows.push({ item, entry });
    stream.append(entry);
    return item;
  };
  const shown = () => stream.children.map(entry => entry.id);
  const paint = arrival => window.paint(rows, arrival && new Set([arrival]));
  return { add, window, paint, shown };
}

const named = { addressees: ['someone', 'reader'] };

test('a dossier window keeps read messages to me out of the initial Record and counts only filed cards', () => {
  const { add, window, paint, shown } = dossier();
  const direct = add('direct', named);
  add('everyone');
  add('other', { addressees: ['someone'] });
  add('folded', { ...named, acts: { folded: true } });
  add('star', { acts: { starred: true } });
  window.ids = new Set(['direct', 'everyone', 'other', 'folded', 'star']);
  paint();
  assert.deepEqual(shown(), ['direct', 'star']);
  assert.equal(window.toggle.getAttribute('aria-label'), 'Record · 3');
  for (let i = 0; i < 2; i++) {
    window.show(true);
    paint();
    assert.deepEqual(shown(), ['direct', 'star']);
    window.show(false);
  }
  direct.acts = { folded: true };
  add('later');
  add('new');
  paint('new');
  assert.ok(window.ids.has('direct'), 'a personal fold releases the message on the next arrival');
  direct.acts = { folded: false };
  paint();
  assert.deepEqual(shown(), ['direct', 'star', 'later', 'new']);
});

test('earlier pages release an unfolded message even with Record open, but respect availability and personal folds', () => {
  const { add, paint, shown, window } = dossier({ before: 20 });
  const direct = add('direct', { ...named, acts: { folded: true } });
  for (const key of ['withdrawal', 'removal', 'withheld']) add(key, { ...named, [key]: {} });
  paint();
  assert.deepEqual(shown(), []);
  window.show(true);
  direct.acts = { folded: false };
  paint();
  assert.deepEqual(shown(), ['direct']);
  window.show(false);
  assert.deepEqual([...window.ids], ['withdrawal', 'removal', 'withheld']);
});

test('reading and successive arrivals never create a Record for just the messages naming me', () => {
  const { add, paint, shown, window } = dossier();
  const tell = add('tell', { ...named, unread: true, exchange: 'Schedule' });
  paint();
  tell.unread = false;
  add('follow-up', named);
  paint('follow-up');
  add('latest');
  paint('latest');
  assert.deepEqual(shown(), ['tell', 'follow-up', 'latest']);
  assert.equal(window.toggle.hidden, true);
  assert.equal(window.record.hidden, true);
});
