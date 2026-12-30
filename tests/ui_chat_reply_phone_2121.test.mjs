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
