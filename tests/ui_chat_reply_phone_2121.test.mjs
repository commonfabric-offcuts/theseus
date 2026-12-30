// Exercise the page's reply lifetime. The native browser driver checks the
// bound history traversal, draft restoration, delivery and keyboard layout.
import assert from 'node:assert/strict';
import { fixture, test } from './ui_inline_wiring.mjs';

test('2121 a refused Back keeps the editor, and rotating or retiring releases just its own history step', async () => {
  const f = fixture();
  const stack = f.get('chat'), replies = f.get('rows'), card = f.get('reply'), root = f.get('writing');
  stack.className = 'reply-stack';
  stack.dataset.view = 'chat';
  replies.className = 'stack-replies';
  card.matches = query => query === '[data-chat-bubble]';
  f.get('messages').append(stack);
  stack.append(replies);
  replies.append(card);
  const width = f.runObservation('phoneChatWidth');
  width.matches = true;
  let rotate, dismiss, released = 0;
  width.addEventListener = (type, handler, { signal }) => {
    assert.equal(type, 'change');
    rotate = handler;
    signal.addEventListener('abort', () => { rotate = null; });
  };
  const shell = f.runObservation('shell');
  shell.railSheetHistory = handle => {
    assert.equal(dismiss, undefined);
    dismiss = handle;
    return () => { released++; dismiss = undefined; };
  };
  // Keep a failed save in the same editor.
  f.runObservation(`
    captureListAnchor = () => null;
    replyInCard = async () => { cardReplyRequest++; return {}; };
    cardReplies = { shown: () => true, close: async () => false, surface: () => ({ root: $('writing') }) };
    paintNewAbove = paintNewBelow = () => {};
  `);
  await f.runObservation('isolateChatReply')('reply', card);
  assert.equal(f.runObservation("feedInteraction($('messages'))"), null);
  assert.equal(f.runObservation("feedOwnsField($('writing'))"), false);
  assert.equal(await dismiss(), false);
  assert.equal(root.children.at(-1).textContent, 'Back');
  assert.equal(card.hasAttribute('data-chat-reply-focus'), true);
  width.matches = false;
  rotate();
  assert.equal(root.children.length, 0);
  assert.equal(released, 1);
  width.matches = true;
  rotate();
  assert.equal(root.children.length, 1);
  card.isConnected = false;
  f.runObservation('syncIsolatedChatReply()');
  assert.equal(rotate, null);
  assert.equal(released, 2);
  assert.equal(root.children.length, 0);
  assert.deepEqual(stack.children, [replies]);
});

test('2121 only the current phone Send follows the posted card through a late repaint', () => {
  for (const mode of ['phone', 'desktop', 'read elsewhere', 'new gesture']) {
    const f = fixture();
    f.get('messages').append(f.get('sent'));
    const capture = f.runObservation(`
      const source = $('source'), posted = $('sent');
      isolatedChatReply = { card: source, releasePhone: ${mode === 'desktop' ? 'null' : '() => {}'} };
      messageEntries.set('sent', posted);
      globalThis.cardIn = node => node;
      captureWritingPlace = () => {
        const gesture = readingGesture;
        return { room: $('messages'), current: () => gesture === readingGesture };
      };
      takeWritingPlace = settleWritingPlace = rememberListAnchor = () => {};
      revealLanding = node => { node.revealed = true; };
      captureDossierSend(source, null)
    `);
    const item = {};
    capture(item);
    if (mode === 'new gesture') f.runObservation('readingGesture++');
    f.runObservation('dossierSends').get(item)('sent', () => mode !== 'read elsewhere');
    const mark = f.runObservation('listActAnchor');
    assert.equal(Boolean(f.get('sent').revealed), mode === 'phone', mode);
    if (mode !== 'phone') { assert.equal(mark, null); continue; }
    assert.equal(mark.id, 'sent');
    assert.equal(mark.top, f.get('sent').getBoundingClientRect().top);
    assert.equal(mark.sent, true);
    const touch = f.events.find(([kind, type]) => kind === 'document-handler' && type === 'touchstart');
    touch[2]({});
    assert.equal(f.runObservation('listActAnchor'), null);
  }
});

test('2155 a visible desktop reply to an older bubble holds its place through a late fold until the next gesture', () => {
  for (const mode of ['older', 'adjacent', 'offscreen', 'Cards', 'not isolated', 'new gesture', 'new editor', 'stale']) {
    const f = fixture(), posted = f.get('posted');
    f.get('messages').append(posted);
    if (mode !== 'Cards') posted.dataset.chatBubble = 'own';
    if (mode !== 'adjacent') posted.dataset.replyEcho = '';
    if (mode === 'offscreen') posted.box = { top: 750, bottom: 800, height: 50 };
    const capture = f.runObservation(`
      const source = $('source');
      isolatedChatReply = ${mode === 'not isolated' ? 'null' : '{ card: source }'};
      messageEntries.set('posted', $('posted'));
      globalThis.cardIn = node => node;
      captureWritingPlace = () => {
        const gesture = readingGesture;
        return { room: $('messages'), current: () => gesture === readingGesture };
      };
      takeWritingPlace = settleWritingPlace = rememberListAnchor = () => {};
      revealLanding = () => { throw Error('desktop must not scroll to reveal a send'); };
      captureDossierSend(source, null)
    `);
    const item = {};
    capture(item);
    f.runObservation('isolatedChatReply = null');
    if (mode === 'new gesture') f.runObservation('readingGesture++');
    if (mode === 'new editor') f.runObservation('registry.pendingOpen = {}');
    f.runObservation('dossierSends').get(item)('posted', () => mode !== 'stale');
    const mark = f.runObservation('listActAnchor');
    if (mode !== 'older') { assert.equal(mark, null, mode); continue; }
    assert.ok(mark, 'the visible older reply becomes the reading anchor');
    assert.equal(mark.id, 'posted');
    assert.equal(mark.top, posted.getBoundingClientRect().top);
    assert.equal(mark.sent, false, 'desktop uses the same temporary room as a focused card');
    const wheel = f.events.find(([kind, type]) => kind === 'document-handler' && type === 'wheel');
    wheel[2]({ deltaX: 0, deltaY: 5 });
    assert.equal(f.runObservation('listActAnchor'), null);
  }
});
