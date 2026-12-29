import assert from 'node:assert/strict';
import test from 'node:test';
import { stackMenuItems } from '../web/stack-menu-items.mjs';
import { DossierSetMenu } from '../web/dossier-set-menu.mjs';
import { messagePaletteParts } from '../web/message-palette.mjs';

test('a dossier menu names the action and shows its glyph', () => {
  for (const [below, keepOnArchive, asideCount, label, glyph, keys] of [
    [false, false, null, 'Archive dossier', 'archive', '⌘→'],
    [false, false, 1, 'Archive dossier', 'archive', '⌘→'],
    [false, true, 2, 'Close · or swipe right', 'close', '⌘→'],
    [true, true, null, 'Bring back dossier', 'back', ''],
    [true, false, 1, 'Bring back: 1 message', 'back', ''],
    [true, false, 30, 'Bring back: 30 messages', 'back', ''],
  ]) {
    const calls = [];
    const { first } = stackMenuItems({ position: true, trash: true, below, keepOnArchive, asideCount },
      (...args) => calls.push(args));
    const archive = first.find(item => item.key === 'aside');
    const trash = first.find(item => item.key === 'trash');
    assert.deepEqual([archive.label, archive.glyph, archive.keys], [label, glyph, keys]);
    const palette = messagePaletteParts(first);
    assert.ok((below ? palette.marks : palette.rows).includes(archive));
    assert.deepEqual([trash.label, trash.keys], ['Move to Trash', '⌘⌫']);
    archive.act();
    trash.act();
    assert.deepEqual(calls, [['aside', !below], ['trash']]);
  }
});

test('a topic dossier offers Close separately from Archive at both layouts', () => {
  for (const phone of [false, true]) {
    const calls = [];
    const { first } = stackMenuItems({ position: true, keepDossier: true, phone }, (...args) => calls.push(args));
    const keep = first.find(item => item.key === 'keep-dossier');
    const archive = first.find(item => item.key === 'aside');
    assert.deepEqual([keep.label, keep.glyph, keep.showLabel], ['Close · or swipe right', 'close', phone]);
    assert.deepEqual([archive.label, archive.glyph, archive.keys], ['Archive dossier', 'archive', '⌘→']);
    keep.act();
    archive.act();
    assert.deepEqual(calls, [['keep-dossier'], ['aside', true]]);
  }
});

// Preserve the release comparison identity for this amended order check.
test('Mark done sits between Close and Archive, and hides on dossiers already done', () => {
  const state = { position: true, keepDossier: true, dockShortcuts: true, trash: true };
  const calls = [];
  const offer = flags => stackMenuItems({ ...state, ...flags }, (...args) => calls.push(args)).first;
  const menu = offer({});
  const index = menu.findIndex(item => item.key === 'mark-done');
  assert.deepEqual(menu.slice(index, index + 4).map(item => [item.label, item.keys]), [
    ['Mark done', '⇧⌘→'], ['Archive dossier', ''], ['Close · or swipe right', '⌘→'], ['Move to Trash', '⌘⌫'],
  ]);
  menu[index].act();
  assert.deepEqual(calls, [['mark-done']]);
  assert.ok(offer({ below: true }).some(item => item.key === 'mark-done'));
  assert.ok(!offer({ below: true, asideDone: { manual: true } }).some(item => item.key === 'mark-done'));
  assert.ok(!offer({ trashed: true }).some(item => item.key === 'mark-done'));
});

test('a set menu counts the stars read for that set while keeping one archive batch', () => {
  for (const [stars, label, glyph] of [
    [[false, false, false], 'Archive 3', 'archive'],
    [[true, false, false], 'Archive 2, close 1', 'archive'],
    [[true, true, true], 'Close 3', 'close'],
  ]) {
    const menu = new DossierSetMenu({});
    const calls = [];
    menu.batch = (...args) => calls.push(args);
    menu.show = (_session, items) => {
      const archive = items.find(item => item.key === 'aside');
      assert.deepEqual([archive.label, archive.glyph], [label, glyph]);
      assert.equal(items.find(item => item.key === 'trash').label, 'Move 3 to Trash');
      archive.act();
    };
    const ids = ['a', 'b', 'c'];
    const session = { handles: { topic: { kind: 'topic' }, bootstrap: {} }, ids, current: () => true };
    const state = { items: ids.map((message_id, i) => ({ message_id, starred: stars[i], aside_revision: i, through: i + 10 })) };
    menu.menu(session, state);
    assert.deepEqual(calls, [[session, 'stack.aside', { clear_new: true },
      ids.map((message_id, i) => ({ message_id, revision: i, through: i + 10 })), 'aside']]);
  }
});
