import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { editChangeMark } from '../web/message-changes.mjs';
import { MessageMenu } from '../web/message-menu.mjs';
import { cardPaletteParts } from '../web/message-palette.mjs';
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

test('816 card menu keeps Close at both widths when offered, with Ask for update on the icon row', () => {
  const choices = ['keep-dossier','fold','Copy text','Ask for update','Copy Link','star','Mark unread',
    'reply','open-reader','mark-done','aside','trash','Tags…','move-up','split-sources','cover-refresh',
    'Start a topic from this','Start a new dossier','File to wiki…'].map(key => ({ key, label: key }));
  const wide = cardPaletteParts(choices);
  const { leading, marks, keys } = wide;
  const narrow = choices.map(choice => ['keep-dossier', 'Ask for update'].includes(choice.key) ?
    { ...choice, toolbarOverflow: true } : choice);
  const folded = cardPaletteParts(narrow);
  assert.deepEqual(folded.leading.map(x => x.key), ['reply']);
  assert.deepEqual(folded.marks.map(x => x.key), marks.map(x => x.key));
  // The two layouts must retain the actual offered Close action, including
  // the narrow layout's overflow metadata. Reader has its own controls.
  const rows = parts => parts.sections.flat().flatMap(x => x.entries ?? [x]);
  for (const [parts, close] of [[wide, choices[0]], [folded, narrow[0]]]) {
    const items = rows(parts);
    assert.deepEqual(items.map(x => x.key),
      ['mark-done','keep-dossier','Start a new dossier','Start a topic from this','open-reader','File to wiki…']);
    assert.equal(items[1], close);
    assert.equal(items[0], choices.find(choice => choice.key === 'mark-done'));
  }
  assert.ok(!rows(cardPaletteParts(choices.slice(1))).some(x => x.key === 'keep-dossier'));
  assert.ok(!rows(cardPaletteParts(choices, { reader: true })).some(x => x.key === 'keep-dossier'));
  assert.deepEqual(leading.map(x => x.key), ['reply']);
  assert.deepEqual(marks.map(x => x.key), ['star','Mark unread','Ask for update','Copy Link','Copy text']);
  assert.deepEqual(keys, []);
  const split = { key: 'split' }, retract = { key: 'retract-message' };
  const mine = cardPaletteParts([split, retract, { key: 'Edit' }, { key: 'star' }]);
  assert.deepEqual(mine.danger, [retract]);
  assert.deepEqual(mine.marks.map(x => x.key), ['star','Edit']);
  assert.equal(mine.sections.flat().at(-1), split);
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

test('1279 a pending thumb announces its state without leaving a tooltip on the shared bar', () => {
  const button = miniDocument().createElement('button');
  Object.defineProperty(button, 'title', {
    get() { return this.getAttribute('title'); }, set(value) { this.setAttribute('title', value); },
  });
  for (const [pending, id, name] of [[true, 'one', 'Saving thumbs-up…'], [null, 'one', 'Thumbs up'], [null, 'two', 'Thumbs up']]) {
    MessageMenu.prototype.paintThumbAction.call({ viewer: 'me', pending: () => pending }, button, { id, author_id: 'them' });
    assert.equal(button.getAttribute('title'), null);
    assert.equal(button.getAttribute('aria-label'), name);
  }
});
