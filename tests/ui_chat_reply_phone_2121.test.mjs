// Exercise the page's reply lifetime. The native browser driver checks the
// bound history traversal, draft restoration, delivery and keyboard layout.
import assert from 'node:assert/strict';
import { defer, fixture, test } from './ui_inline_wiring.mjs';

test('2156 only the visible Chat writer follows a send through destination lookup and receipt', async () => {
  for (const scenario of ['stay', 'click Send', 'focus reveal', 'scroll first', 'focus first', 'late scroll event', 'focus elsewhere', 'gesture']) {
    const f = fixture(), { inline, editor } = f;
    const port = f.get('port'), chat = f.get('chat'), other = f.get('other');
    const field = inline.field, lookup = defer();
    f.get('messages').append(chat);
    chat.append(field);
    Object.assign(port, { scrollTop: 300, clientHeight: 844, scrollHeight: 1660 });
    let bottom = 1130, checked = false, sent = false;
    field.closest = selector => selector === '.chat-dossier-reply' ? chat : null;
    field.getBoundingClientRect = chat.getBoundingClientRect = () => ({
      top: bottom - port.scrollTop - 120, bottom: bottom - port.scrollTop
    });
    const clicked = scenario === 'click Send' || scenario === 'focus reveal';
    if (clicked) f.get('inline-send').focus();
    else field.focus();
    if (scenario === 'focus reveal') {
      const focus = field.focus.bind(field);
      // The pending card is already painted when focusin scrolls just
      // enough to expose the field, leaving its last 8px of padding out.
      field.focus = () => { focus(); port.scrollTop += 26; };
    }
    const capture = f.runObservation(`
      window.innerHeight = 844;
      captureWritingPlace = () => {
        const gesture = readingGesture;
        return { room: $('messages'), port: $('port'), current: () => gesture === readingGesture };
      };
      captureDossierSend
    `);
    inline.cardReply = true;
    inline.state = () => ({ sendDisabled: false, imageWork: false });
    inline.notice = error => { throw error; };
    inline.callbacks.captureSend = () => capture(chat, field);
    inline.callbacks.checkReplyTarget = () => { checked = true; return lookup.promise; };
    inline.callbacks.send = () => {
      sent = true;
      if (scenario === 'focus reveal') bottom += 48;
      editor.draft = { ...editor.draft, body: '' };
      editor.submissions.push({ status: 'preparing' });
    };
    editor.edit = patch => Object.assign(editor.draft, patch);
    inline.drawEditor = inline.paintRecipients = inline.paintStatus = inline.finishSend = () => {};
    const sending = inline.send();
    assert.equal(checked, true);
    if (scenario === 'scroll first') port.scrollTop = 0;
    if (scenario === 'focus first') other.focus();
    lookup.resolve(false);
    await sending;
    assert.equal(sent, true);
    if (scenario === 'focus first') assert.equal(f.document.activeElement, other);
    if (clicked) assert.equal(f.document.activeElement, field);
    if (scenario === 'focus reveal') assert.equal(port.scrollTop, 342, scenario);
    else assert.equal(port.scrollTop, scenario === 'scroll first' ? 0 : 300, scenario);
    if (scenario === 'late scroll event') port.scrollTop = 0;
    if (scenario === 'focus elsewhere') other.focus();
    if (scenario === 'gesture') f.runObservation('readingGesture++');
    bottom += 90;
    f.runObservation('settleWritingPlace()');
    const expected = clicked || scenario === 'stay' ? bottom + 8 - 844 : scenario.includes('scroll') ? 0 : 300;
    assert.equal(port.scrollTop, expected, scenario);
  }
});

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
