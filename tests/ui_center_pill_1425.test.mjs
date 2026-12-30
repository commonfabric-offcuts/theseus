import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { MessageMenu } from '../web/message-menu.mjs';
import { paintReplyPill } from '../web/reply-pill.mjs';

function fixture() {
  const doc = miniDocument(), section = doc.byId('center');
  section.dataset.centerDossier = '';
  section.dataset.dossier = 'sent';
  const card = doc.createElement('article');
  card.dataset.id = 'sent';
  section.append(card);
  const calls = [], openers = [], item = { id: 'sent', author_id: 'me' };
  const reply = doc.createElement('button');
  const menu = Object.assign(Object.create(MessageMenu.prototype), {
    doc, lit: card, host: section, item: () => item, acted() {}, buttons: { reply },
    editChoice: () => ({ act: () => calls.push('edit') }),
    inlineReply: (id, anchor, opener) => {
      assert.equal(anchor, card);
      openers.push(opener);
      calls.push('reply ' + id);
    },
  });
  return { menu, calls, openers, reply, card, section, doc };
}

test('1425 Edit on the sent card rechecks the shared choice. R and a stale pencil reply', () => {
  const { menu, calls, openers, reply } = fixture();
  menu.act('edit-pill');
  menu.act('reply');
  menu.editChoice = () => null;
  menu.act('edit-pill');
  assert.deepEqual(calls, ['edit', 'reply sent', 'reply sent']);
  assert.deepEqual(openers, [reply, undefined]);
});

test('1425 a centered opening can still reach its reply during a refresh gap, never a detached or different card', () => {
  const { menu, calls, openers, card, section } = fixture();
  menu.item = () => null;
  menu.act('edit-pill');
  menu.act('reply');
  section.dataset.dossier = 'different';
  menu.act('reply');
  section.dataset.dossier = 'sent';
  card.remove();
  menu.act('edit-pill');
  assert.deepEqual(calls, ['reply sent', 'reply sent']);
  assert.deepEqual(openers, [undefined, undefined]);
});

test('1425 the pill holds its action under the pointer and restores the draft and R semantics on leave', () => {
  const { doc, card } = fixture();
  doc.getElementById = () => ({ querySelector: () => ({ cloneNode: () => doc.createElement('svg') }) });
  const foot = doc.createElement('div'), slot = doc.createElement('span'), pill = doc.createElement('button');
  foot.className = 'message-reactions';
  slot.className = 'message-reply-slot';
  slot.firstElementChild = pill;
  card.append(foot); foot.append(slot); slot.append(pill);
  pill.parentElement = slot;
  card.hasAttribute = key => card.getAttribute(key) !== null;
  const label = doc.createElement('span'), key = doc.createElement('kbd');
  label.className = 'message-reply-label';
  pill.append(doc.createElement('svg'), label, key);
  pill.dataset.author = 'Me';
  pill.ownerDocument = doc;
  pill.hasAttribute = key => pill.getAttribute(key) !== null;
  pill.matches = () => false;
  paintReplyPill(card, true);
  assert.equal(label.textContent, 'Edit');
  assert.equal(pill.querySelector('svg').getAttribute('data-glyph'), 'pencil');
  assert.equal(key.hidden, true);
  assert.equal(pill.getAttribute('aria-keyshortcuts'), null);
  assert.equal(pill.getAttribute('aria-expanded'), null);
  doc.defaultView = { matchMedia: () => ({ matches: true }) };
  pill.matches = selector => selector === ':hover';
  card.setAttribute('data-reply-draft', '');
  paintReplyPill(card, false);
  assert.equal(label.textContent, 'Edit');
  pill.matches = () => false;
  pill.onpointerleave();
  assert.equal(label.textContent, 'Draft');
  assert.equal(pill.querySelector('svg').getAttribute('data-glyph'), 'reply');
  assert.equal(key.hidden, false);
  assert.equal(pill.getAttribute('aria-keyshortcuts'), 'R');
  assert.equal(pill.getAttribute('aria-label'), 'Draft reply to Me');
  paintReplyPill(card, 'beside');
  const companion = slot.querySelector(':scope > [data-card-tool="edit"]');
  assert.deepEqual(slot.children, [pill, companion]);
  assert.equal(pill.getAttribute('aria-label'), 'Draft reply to Me');
  assert.equal(companion.getAttribute('aria-label'), 'Edit');
  paintReplyPill(card);
  assert.deepEqual(slot.children, [pill, companion], 'draft updates retain the separate action');
  paintReplyPill(card, true);
  assert.deepEqual(slot.children, [pill], 'an earlier editable card returns to its single Edit action');
  assert.equal(pill.getAttribute('aria-label'), 'Edit');
});
