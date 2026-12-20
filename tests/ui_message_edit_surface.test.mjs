import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { messageEditSurface, focusMessageEdit } from '../web/message-edit.mjs';

function fixture() {
  const doc = miniDocument();
  function child(parent, tag, name = '') {
    const el = doc.createElement(tag);
    el.className = name;
    parent?.append(el);
    return el;
  }
  const card = child(null, 'div', 'message-card');
  card.setAttribute('role', 'button');
  card.setAttribute('tabindex', '0');
  const host = child(card, 'div', 'message-edit');
  const field = child(host, 'div', 'message-edit-field');
  return { card, host, field, child };
}

test('editing card accepts its byline, padding and feedback, leaving the text to the browser', () => {
  const { card, host, field, child } = fixture();
  const author = child(child(card, 'span', 'message-author'), 'span', 'author-name');
  const status = child(host, 'span', 'message-edit-status');
  for (const target of [card, author, host, status]) assert.equal(messageEditSurface(field, target), true);
  for (const target of [field, child(field, 'strong'), fixture().card]) assert.equal(messageEditSurface(field, target), false);
  assert.equal(messageEditSurface(null, author), false);
  const calls = [];
  field.value = 'Trip 🗺️';
  field.focus = options => calls.push(options);
  field.setSelectionRange = (...range) => calls.push(range);
  focusMessageEdit(field);
  assert.deepEqual(calls, [{ preventScroll: true }, [field.value.length, field.value.length]]);
});

test('nested controls, mention choices, images and menus keep their own actions', () => {
  const { host, field, child } = fixture();
  for (const tag of ['button', 'a', 'input', 'select', 'img', 'textarea', 'summary']) {
    assert.equal(messageEditSurface(field, child(child(host, tag), 'span')), false, tag);
  }
  for (const name of ['chip', 'card-image', 'image-choice', 'card-reply-composer']) {
    assert.equal(messageEditSurface(field, child(host, 'div', name)), false, name);
  }
  for (const role of ['button', 'link', 'menu', 'listbox']) {
    const control = child(host, 'div');
    control.setAttribute('role', role);
    assert.equal(messageEditSurface(field, child(control, 'span')), false, role);
  }
});

test('Reader edit surface includes the byline and message padding but excludes reply and divider', () => {
  const { child } = fixture();
  const reader = child(null, 'dialog');
  reader.id = 'reader';
  const header = child(reader, 'header', 'reader-header');
  const pane = child(reader, 'section', 'reading-pane');
  const host = child(pane, 'div');
  host.id = 'message-edit';
  const field = child(host, 'textarea');
  for (const target of [pane, host, child(header, 'span', 'reader-origin-text')])
    assert.equal(messageEditSurface(field, target), true);
  for (const target of [reader, field, child(header, 'button'), child(reader, 'section', 'writing-pane'),
    child(reader, 'div', 'divider'), child(pane, 'div', 'reader-cover')])
    assert.equal(messageEditSurface(field, target), false);
});
