import test from 'node:test';
import assert from 'node:assert/strict';
import { StackFeed } from '../web/stack-feed.mjs';
import { renderer799 } from './fixtures/renderer799.mjs';
import { cardIn } from '../web/fold.mjs';
import { MESSAGE_KEY_WORDS, keyAction } from '../web/pane-keys.mjs';
import { stackMenuItems } from '../web/stack-menu-items.mjs';

// Dispatch semantics only: three real rendered dossiers, with action-owner
// spies. Native/Core checks separately prove actual order, archive and Undo.
function fixture() {
  const r = renderer799(), doc = r.list.ownerDocument;
  r.list.id = 'messages'; doc.body = doc.createElement('body'); doc.body.append(r.list);
  doc.querySelector = selector => doc.body.querySelector(selector);
  doc.defaultView = { name: '', sessionStorage: { getItem() { return null; }, setItem() {} } };
  r.add(Array.from({ length: 3 }, (_, i) => [
    { id: 'root' + i, seq: i * 2 + 1, author_id: 'person', author_kind: 'human' },
    { id: 'child' + i, seq: i * 2 + 2, reply_to: 'root' + i, author_id: 'person', author_kind: 'human' },
  ]).flat());
  const feed = new StackFeed({ list: r.list, messages: () => r.messages, doc, viewer: 'reader', instanceId: 'test',
    nameOf: id => id, keep: () => false, unread: () => false, send() { throw Error('Dispatch must delegate to existing owner'); } });
  feed.arrange(); const acts = [];
  feed.setAside = (stack, below) => acts.push(['archive', stack.id, below]);
  feed.move = (entry, way) => acts.push(['move', entry.dataset.id, way]);
  feed.undo = () => acts.push(['undo']);
  const press = (id, key, extra = {}) => {
    const at = typeof id === 'string' ? cardIn(feed.entryFor(id)) : id;
    at.nodeType = 1; at.getClientRects ??= () => [{}]; at.focus(); let consumed = false;
    feed.key({ key, metaKey: true, target: at, preventDefault() { consumed = true; }, ...extra });
    return consumed;
  };
  return { ...r, doc, feed, acts, press };
}

for (const [key, way] of [['ArrowDown', 'down'], ['ArrowUp', 'up']]) test('1037 three-dossier ' + key + ' delegates reorder without archiving', () => {
  const f = fixture(); assert.equal(f.feed.state.stacks.length, 3);
  assert.equal(f.press('root1', key), true);
  assert.deepEqual(f.acts, [['move', 'root1', way]]);
});
for (const selected of ['root1', 'child1']) test('1037 Command-Right from ' + selected + ' archives its containing dossier', () => {
  const f = fixture(); assert.equal(f.press(selected, 'ArrowRight'), true);
  assert.deepEqual(f.acts, [['archive', 'root1', true]]);
});
test('1037 Command-Z stays with Undo and Return stays with its existing owner', () => {
  const f = fixture(); assert.equal(f.press('child1', 'z'), true); assert.deepEqual(f.acts, [['undo']]);
  f.acts.length = 0; assert.equal(f.press('child1', 'Enter', { metaKey: false }), false); assert.deepEqual(f.acts, []);
});
test('1037 writing, no selection, composition and non-Command modifiers keep their keys', () => {
  const f = fixture(); assert.equal(f.press(f.doc.body, 'ArrowRight'), false);
  const writing = f.doc.createElement('textarea'); f.list.append(writing);
  assert.equal(f.press(writing, 'ArrowRight'), false);
  assert.equal(f.press(writing, 'ArrowRight', { shiftKey: true }), false);
  for (const extra of [{ metaKey: false, ctrlKey: true }, { altKey: true }, { shiftKey: true, metaKey: false }, { shiftKey: true, isComposing: true }, { isComposing: true }, { defaultPrevented: true }])
    assert.equal(f.press('root1', 'ArrowRight', extra), false);
  assert.deepEqual(f.acts, []);
  assert.equal(keyAction({ key: 'ArrowRight', metaKey: true }), 'open', 'other panes keep the shared open action');
  for (const key of ['ArrowUp', 'ArrowDown'])
    assert.equal(keyAction({ key, shiftKey: true }), null, 'the right rail can own Shift+Arrow selection');
});
test('952 Shift-Command-Right marks the dossier of the focused card done once', () => {
  const f = fixture();
  f.feed.markDone = (stack, options) => f.acts.push(['mark-done', stack.id, options.focusId]);
  assert.equal(f.press('child1', 'ArrowRight', { shiftKey: true }), true);
  assert.equal(f.press('child1', 'ArrowRight', { shiftKey: true, repeat: true }), true);
  assert.deepEqual(f.acts, [['mark-done', 'root1', 'child1']]);
});
test('1331 the selected dossier tab owns dossier commands', () => {
  const f = fixture();
  const tab = f.feed.state.sections.get('root1').querySelector('.stack-head');
  f.feed.markDone = (stack, options) => f.acts.push(['mark-done', stack.id, options.focusId]);
  f.feed.trashStack = stack => f.acts.push(['trash', stack.id]);
  f.feed.fold = (entry, level) => { f.acts.push(['fold', entry.dataset.id, level]); return true; };
  f.feed.keepDossier = stack => f.acts.push(['keep', stack.id]);
  f.feed.dockShortcuts = true;
  assert.equal(f.press(tab, 'ArrowRight', { shiftKey: true }), true);
  assert.equal(f.press(tab, 'Backspace'), true);
  assert.equal(f.press(tab, 'ArrowLeft', { metaKey: false }), true);
  assert.equal(f.press(tab, 'ArrowRight', { metaKey: false }), true);
  assert.equal(f.press(tab, 'ArrowRight'), true);
  assert.equal(f.press(tab, 'z'), true);
  assert.equal(f.press(tab, 'x', { metaKey: false }), false);
  assert.deepEqual(f.acts, [
    ['mark-done', 'root1', 'root1'], ['trash', 'root1'], ['fold', 'root1', 'fold'],
    ['fold', 'root1', 'open'], ['keep', 'root1'], ['undo'],
  ]);
});

test('327 a focused feed dossier with no confirmed position keeps Command-Backspace', () => {
  const f = fixture();
  const at = cardIn(f.feed.entryFor('root1'));
  at.getClientRects = () => [{}];
  assert.equal(f.press(at, 'Backspace'), true, 'a visible stop owns the chord while its position is being read');
  assert.equal(f.feed.pending.size, 0, 'no Trash write is queued without a current position');
});
test('1037 visible message legend and menu name the restored defaults', () => {
  const legend = new Map(MESSAGE_KEY_WORDS);
  assert.match(legend.get('⌘↓') ?? '', /down/); assert.doesNotMatch(legend.get('⌘↓') ?? '', /below More/);
  assert.match(legend.get('⌘→') ?? '', /close a dossier into Dossiers/i);
  const menu = stackMenuItems({ position: true, found: true, below: false }, () => {});
  assert.equal(menu.first.find(x => x.key === 'aside').keys, '⌘→');
  assert.equal(menu.last.find(x => x.key === 'move-down').keys, '⌘↓');
  const dock = stackMenuItems({ position: true, found: true, below: false, keepDossier: true, dockShortcuts: true }, () => {});
  assert.equal(dock.first.find(x => x.key === 'keep-dossier').keys, '⌘→');
  assert.equal(dock.first.find(x => x.key === 'aside').keys, '');
});

test('1599 a panel can mark its own off-page dossier done but cannot follow a moved reply', () => {
  const { feed, acts } = fixture();
  const reply = { id: 'outside', reply_to: 'omitted', stack_position: { root_id: 'omitted', aside_revision: 5 } };
  feed.setAside = (stack, below, options) => {
    const { item, position } = feed.rootOf(stack);
    acts.push([item.id, position.aside_revision, below, options.done, options.focus, options.dossierTitle]);
  };
  feed.markPanelDone(reply, null, 'Trail');
  assert.deepEqual(acts, [['omitted', 5, true, true, false, 'Trail']]);
  assert.equal(feed.markPanelDone({ ...reply, id: 'child1' }), false, 'loaded in a different dossier');
  assert.equal(feed.markPanelDone({ ...reply, stack_position: null }), false);
  assert.equal(feed.markPanelDone({ ...reply, stack_position: { ...reply.stack_position, trashed: true } }), false);
  assert.equal(acts.length, 1);
});
