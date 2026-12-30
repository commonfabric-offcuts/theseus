import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { detailsLine } from '../web/card-details.mjs';
import * as panel from '../web/pin-panel.mjs';

const id = i => 'c-' + String(i).padStart(32, '0');
const marker = detailsLine({ id: id(0), aliases: [], color: 'blue' });
const huge = detailsLine({ id: id(0), aliases: Array.from({length: 120}, (_, n) => id(n + 1)), color: null });

function render(body, overflow = false) {
  const doc = miniDocument();
  const owner = { node(tag, className, text = '') {
    return Object.assign(doc.createElement(tag), { ownerDocument: doc, className, textContent: text });
  } };
  const { preview, foot, fade } = panel.pinPagePreview(owner, { title: 'Plan', body });
  preview.clientHeight = 100;
  preview.scrollHeight = overflow ? 150 : 100;
  fade();
  return [preview.text, foot.text, preview.getAttribute('data-fade') !== null];
}

test('pin and Knowledge previews count and clip only the visible writing', () => {
  assert.deepEqual(render(huge + '\n\nMeet here'), ['Meet here', '1 line', false]);
  assert.deepEqual(render('Meet here\n\n' + marker), ['Meet here', '1 line', false]);
  assert.deepEqual(render(marker), ['', '0 lines', false]);
  assert.deepEqual(render('One\r\nTwo').slice(1), ['2 lines', false]);
  assert.deepEqual(render(marker + '\n\nMeet here', true).slice(1), ['1 line', true]);
  assert.deepEqual(render('x'.repeat(4097)).slice(1), ['1 line', true]);
  assert.deepEqual(render(Array(17).fill('yes').join('\n')).slice(1), ['17 lines', true]);
  assert.deepEqual(render(Array(16).fill('yes').join('\n') + '\n\n' + marker).slice(1), ['16 lines', false]);
});

test('pin previews preserve invalid comments and fenced examples', () => {
  const invalid = '<!-- theseus-card: {} -->';
  assert.deepEqual(render(invalid), [invalid, '1 line', false]);
  const [words, count] = render('~~~\n' + marker + '\n~~~');
  assert.ok(words.includes(marker));
  assert.equal(count, '3 lines');
});

test('Knowledge tiles project the existing Notebook prefix before the tile cut', () => {
  const tile = (body, preview = false) => panel.pinSheetExcerpt({ body, preview });
  assert.equal(tile(marker + '\n\n' + '🌊'.repeat(200)), '🌊'.repeat(160));
  assert.equal(tile(huge.slice(0, 1024), true), '');
  assert.equal(tile('Notes\n' + marker.slice(0, 26), true), 'Notes\n');
  assert.equal(tile('~~~\n' + marker.slice(0, 24), true), '~~~\n' + marker.slice(0, 24));
  assert.equal(tile('<!-- theseus-card: {} -->'), '<!-- theseus-card: {} -->');
});
