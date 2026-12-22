import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { coverKey, coverPreview, coverSheet, coverSummary } from '../web/dossier-cover.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { Reader } from '../web/reader.mjs';

const how = '| Slot | Work |\n| --- | --- |\n| Now | Paint tiles |\n| Next | Check legend |';
const cover = { root_id: 'root', revision: 1, owner: 'owner', waiting: [], birth: { nature: 'Build' },
  sections: [{ key: 'how', text: how }] };
const context = { viewer: 'owner', topicId: 'trail', rootId: 'root', nameOf: id => id };
const name = 'Trail **map** <proof>';

function check(value, dossierName, expected) {
  const doc = miniDocument(), ctx = { ...context, dossierName };
  const sheet = coverSheet(doc, value, ctx);
  assert.equal(sheet.querySelector('.cover-brief')?.text, expected);
  assert.equal(coverPreview(doc, value, ctx).querySelector('.stack-cover-lead')?.text, expected);
  assert.equal(coverPreview(doc, value, ctx, { leadOnly: true })?.text, expected);
  assert.equal(coverSummary(value, doc, ctx), expected);
  assert.doesNotMatch(sheet.text, /Slot, Work · 2 rows/);
  return sheet;
}

test('1514 a literal dossier name heads the cover without impersonating a quoted status or moving Now', () => {
  const sheet = check(cover, name, name);
  assert.equal(sheet.querySelector('.cover-brief').children.length, 0);
  assert.equal(sheet.querySelector('.cover-brief').dataset.coverQuotePart, undefined);
  assert.equal(sheet.querySelector('.cover-full-status'), null);
  assert.equal(sheet.querySelector('.cover-now-step').text, 'Paint tiles');
  assert.equal(sheet.querySelector('.cover-deep-body').querySelector('.cover-section-label').text, 'How');
  assert.match(sheet.querySelector('.cover-deep-body').text, /Check legend/);
});

test('1514 an unnamed How table has a clean heading with or without a current step', () => {
  check({ ...cover, stands: '  ' }, undefined, 'Untitled dossier');
  const future = { ...cover, stands: null, sections: [{ key: 'how', text: how.replace('Now', 'Later') }] };
  assert.equal(check(future, '  ', 'Untitled dossier').querySelector('.cover-now'), null);
  check(future, name, name);
});

test('1514 a named cover keeps its Settled lead ahead of the title, after written Stands', () => {
  const result = { ...cover, sections: [...cover.sections, { key: 'settled', text: 'The trail is open. Bring a map.' }] };
  const sheet = check(result, name, 'The trail is open.');
  assert.equal(sheet.querySelector('.cover-full-status'), null);
  assert.match(sheet.querySelector('.cover-deep-body').text, /Bring a map/);
  check({ ...result, stands: 'New directions.' }, name, 'New directions.');
});

test('1514 authored Stands keeps its formatted first sentence and full detail', () => {
  check({ ...cover, stands: 'The map is ready. Check the legend.' }, name, 'The map is ready.');
  const sheet = coverSheet(miniDocument(), { ...cover, stands: 'The **map** is ready. Check the legend.' },
    { ...context, dossierName: name });
  assert.equal(sheet.querySelector('.cover-brief').querySelector('strong').text, 'map');
  assert.equal(sheet.querySelector('.cover-stands').text, 'The map is ready. Check the legend.');
});

test('1514 the Reader follows a rename on an unloaded root without a cover revision', t => {
  const doc = miniDocument(), previous = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = previous; });
  const position = { root_id: 'root', cover, cover_revision: 1, name: { by: 'owner', text: name }, at: { acts: 2 } };
  const head = { id: 'reply', topic_id: 'trail', reply_to: 'root', stack_position: position, acts: {} };
  const stack = { id: head.id, head, replies: [], dossier: 'root' };
  const feed = { state: { stacks: [stack] }, dossierCover: StackFeed.prototype.dossierCover };
  const host = doc.byId('reader-cover'), line = doc.byId('reader-cover-line');
  host.append(line);
  const reader = Object.assign(Object.create(Reader.prototype), { $: id => doc.byId(id), callbacks: {
    actor: () => 'owner', dossierCover: source => feed.dossierCover(source.source_ref.id, { alone: true }),
  } });
  let key;
  for (const text of [name, 'Revised map', '']) {
    position.name = text ? { by: 'owner', text } : null;
    const next = coverKey(cover, { ...context, dossierName: text });
    assert.notEqual(next, key);
    key = next;
    reader.paintCover({ source_ref: { kind: 'message', id: 'reply' } });
    assert.equal(line.querySelector('.reader-cover-words').text, text || 'Untitled dossier');
    assert.equal(host.querySelector('.cover-brief').text, text || 'Untitled dossier');
    host.open = true;
  }
  // Reader can still have the root title even when only a reply is drawn.
  reader.callbacks.dossierName = () => 'Opening question?';
  reader.paintCover({ source_ref: { kind: 'message', id: 'reply' } });
  assert.equal(line.querySelector('.reader-cover-words').text, 'Opening question?');
  assert.equal(host.querySelector('.cover-brief').text, 'Opening question?');
  assert.equal(host.open, true);
});

test('1514 a single unnamed opening uses its header preview without inventing a Reader tab', () => {
  const head = { id: 'root', topic_id: 'trail', body: 'A **short** question?\n\nMore detail.', acts: { cover } };
  const stack = { id: 'root', head, replies: [], dossier: 'root' };
  const feed = { state: { stacks: [stack] } };
  const found = StackFeed.prototype.dossierCover.call(feed, 'root', { alone: true });
  assert.equal(found.dossierName, 'A short question?');
  check(cover, found.dossierName, 'A short question?');
});
