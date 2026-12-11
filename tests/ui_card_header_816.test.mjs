import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { editChangeMark } from '../web/message-changes.mjs';
import { barMoreMenuItems } from '../web/message-menu.mjs';
import { paintVisitNew } from '../web/visit-new.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { doc, byClass } from './message_changes_fixture_1169.mjs';

test('816 editChangeMark keeps revised words and timestamp inside one inline span so flex rows preserve the space', () => {
  const struck = { revision: 1, cuts: [{ at: 0, words: 'old' }], added: [{ start: 0, end: 3 }] };
  const mark = editChangeMark(doc, true, {
    revisedAt: Date.UTC(2026, 11, 10, 1, 19),
    struck,
    shown: () => true,
    toggle: () => {},
  }, '·\u00a0');
  assert.equal(mark.className, 'message-edited');
  // First element child wraps both "·\u00a0revised " and <time>, keeping trailing space inside inline flow.
  const revisedSpan = mark.childNodes[0];
  assert.equal(revisedSpan.tagName, 'SPAN');
  assert.equal(revisedSpan.childNodes[0].textContent, '·\u00a0revised ');
  assert.equal(revisedSpan.childNodes[1].tagName, 'TIME');
  assert.match(revisedSpan.childNodes.map(n => n.textContent).join(''), /^·\u00a0revised \S/);
  assert.equal(byClass(mark, 'message-changes-toggle').length, 1);
});

test('816 barMoreMenuItems omits keep-dossier when Keep is visible on the hover bar and leads with folded items at 320', () => {
  const choices = [
    { key: 'star', label: 'Star for me' },
    { key: 'keep-dossier', label: 'Keep in Open dossiers', glyph: 'dossier' },
    { key: 'Copy Link', label: 'Copy Link', glyph: 'link' },
    { key: 'Ask for update', label: 'Ask for update', glyph: 'refresh' },
    { key: 'fold', label: 'Fold', glyph: 'fold' },
  ];

  // 1280 / 390 hover bar with both ↻ and 📁 visible on the bar: neither duplicates in ⋯.
  const wideBar = barMoreMenuItems(choices, { fromBar: true, overflow: [], keepShown: true });
  assert.deepEqual(wideBar.map(c => c.key), ['star', 'Copy Link', 'fold']);

  // 320 narrow hover bar where both ↻ and 📁 folded into ⋯: ⋯ starts with Ask for update, then Keep in Open dossiers, once each.
  const narrowBar = barMoreMenuItems(choices, { fromBar: true, overflow: ['update', 'keep'], keepShown: false });
  assert.deepEqual(narrowBar.map(c => c.key), ['Ask for update', 'keep-dossier', 'star', 'Copy Link', 'fold']);
  assert.equal(narrowBar[0].toolbarOverflow, true);
  assert.equal(narrowBar[1].toolbarOverflow, true);

  // 320 narrow hover bar on a human/own card where only 📁 was offered and folded: Keep in Open dossiers leads once.
  const narrowOwn = barMoreMenuItems(choices.filter(c => c.key !== 'Ask for update'), {
    fromBar: true, overflow: ['keep'], keepShown: false,
  });
  assert.deepEqual(narrowOwn.map(c => c.key), ['keep-dossier', 'star', 'Copy Link', 'fold']);

  // Card inside a floating window (📁 not shown on hover bar) or floating window header (fromBar: false): Keep remains in ⋯.
  const floatingBar = barMoreMenuItems(choices, { fromBar: true, overflow: [], keepShown: false });
  assert.deepEqual(floatingBar.map(c => c.key), ['star', 'keep-dossier', 'Copy Link', 'fold']);
  const windowHeader = barMoreMenuItems(choices, { fromBar: false, overflow: ['update', 'keep'], keepShown: true });
  assert.deepEqual(windowHeader.map(c => c.key), ['star', 'keep-dossier', 'Copy Link', 'fold']);
});

test('816 aim.css gives non-window message-author and reader-origin a full-row flex message-update with inline waiting dots', () => {
  const css = readFileSync(new URL('../web/aim.css', import.meta.url), 'utf8');
  assert.match(css, /\.message-author:not\(\.message-window-header\)\s*>\s*\.message-update:not\(\[hidden\]\):has\(>\s*\.refresh-request-line:not\(\[hidden\]\)\)/);
  assert.doesNotMatch(css, /\.message-update\s*>\s*\.refresh-request-line\s*\{\s*flex-basis:\s*100%/);
  assert.match(css, /:is\(button:not\(\[data-pending=true\]\),\s*a\)\.message-update-activity\s*\{\s*min-width:\s*32px;\s*min-height:\s*32px;\s*\}/);
});

test('816 paintVisitNew keeps visit-new badge on row 1 ahead of a full-row .message-update child', () => {
  const mdoc = miniDocument();
  const withSiblings = el => Object.defineProperty(el, 'nextSibling', {
    get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; },
  });
  const baseCreate = mdoc.createElement.bind(mdoc);
  mdoc.createElement = tag => { const el = baseCreate(tag); el.ownerDocument = mdoc; return withSiblings(el); };
  const card = mdoc.createElement('div');
  const author = mdoc.createElement('span');
  author.className = 'message-author';
  const name = mdoc.createElement('span');
  name.className = 'author-name';
  const update = mdoc.createElement('span');
  update.className = 'message-update';
  author.append(name, update);
  card.append(author);

  paintVisitNew(card, author, true);
  assert.deepEqual(author.children.map(c => c.className), ['author-name', 'message-visit-new', 'message-update']);
});
