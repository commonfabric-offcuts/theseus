import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, noWriting } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { PencilConversation } from '../web/pencil-conversation.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const target = { kind: 'topic', topicId: 'east', outcome: 'Harbor', topic: 'Inspections' };
const answer = { topic: { id: 'east' }, message_id: 'posted', next_draft: { id: 'draft', revision: 3, generation: 'next' } };
function setup() {
  const doc = miniDocument(), field = doc.createElement('textarea');
  const editor = new Editor({ instanceId: 'site', actor: 'writer', topicId: 'source', kind: 'reply',
    sourceRef: { kind: 'topic', id: 'source' } }, { ...noWriting(), body: 'Ready', pencil_destination: target,
    id: 'draft', generation: 'old', revision: 2 });
  const presentation = { editors: { reply: editor } };
  const conversation = new PencilConversation({ bootstrap: { instance_id: 'site', actor: 'writer' }, sourceTopicId: 'source',
    changed() {} });
  const pending = { target, request: { operation_id: 'post', args: { body: 'Ready', attachments: [], quotes: [] } } };
  conversation.remember = value => { conversation.pending = value; };
  conversation.send = async () => {
    conversation.remember(pending);
    return answer;
  };
  const composer = Object.assign(Object.create(InlineComposer.prototype), {
    presentation, mode: 'message', kind: 'message', field, opening: Symbol(), sheet: { open: true },
    root: { ownerDocument: doc }, $: id => doc.byId(id),
    callbacks: { admits: () => true, conversation: { ownsDraft: () => true, keepDraft: async () => true },
      renderPending() {}, reviewState: () => ({ hidden: true }) },
    state: () => ({ sign: 'saved', message: 'Saved to Theseus' }), conversation,
    paintRecipients() {}, paintChoice() {}, paintImages() {}, paintKind() {}, drawEditor() { field.value = editor.draft.body; },
    notice(error) { throw error; },
  });
  doc.body = doc.createElement('body');
  field.focus();
  const status = composer.$('save-state');
  Object.defineProperties(status, { ownerDocument: { value: doc }, firstElementChild: { get() { return this.children[0] ?? null; } } });
  return { composer, editor, doc, conversation, status, pending,
    send: options => composer.sendToConversation(presentation, editor, { target, ...options }) };
}

test('a confirmed route releases only its own saved draft and keeps the keyboard sheet open', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { composer, editor, conversation, send, status, doc } = setup();
  await send({ pencilCurrent: () => true });
  assert.equal(conversation.pending, null);
  assert.ok(!composer.selectedPost());
  assert.equal(editor.draft.body, '');
  assert.equal(editor.draft.generation, 'next');
  assert.equal(editor.ackVersion, editor.localVersion);
  assert.equal(composer.sheet.open, true);
  assert.equal(doc.activeElement, composer.field);
  assert.equal(status.children.map(child => child.text ?? child).join(''), 'Sent to Harbor › Inspections · Open dossier');
  const link = status.querySelector('a');
  assert.equal(new URL(link.href, 'http://fixture.invalid').searchParams.get('message'), 'posted');
  composer.paintStatus();
  assert.equal(status.querySelector('a'), link, 'repaint preserves keyboard focus on the link');
  t.mock.timers.tick(9999);
  assert.equal(status.dataset.save, 'sent');
  t.mock.timers.tick(1);
  assert.equal(status.dataset.save, 'saved');
  assert.equal(composer.routedReceipt, null);
});

test('a replaced or dismissed receipt cannot expire a later receipt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { composer, send } = setup();
  await send();
  t.mock.timers.tick(5000);
  composer.showRoutedReceipt({ target, href: '?topic=east&message=later' });
  composer.paintStatus();
  t.mock.timers.tick(5000);
  assert.match(composer.routedReceipt.href, /later/);
  composer.clearRoutedReceipt();
  composer.paintStatus = () => assert.fail('dismissed receipt repainted after leaving');
  t.mock.timers.tick(10000);
});

test('a later opening or later text is never replaced by the previous send receipt', async () => {
  for (const change of ['opening', 'body']) {
    const { composer, editor, send, doc } = setup();
    const outside = doc.createElement('button');
    composer.callbacks.conversation.keepDraft = async () => {
      if (editor.draft.generation === 'next') {
        if (change === 'opening') composer.opening = Symbol();
        else editor.edit({ body: 'Next draft' });
        outside.focus();
      }
      return true;
    };
    await send();
    assert.equal(editor.draft.body, change === 'body' ? 'Next draft' : '');
    assert.ok(!composer.routedReceipt);
    assert.equal(doc.activeElement, outside);
  }
});

test('an unconfirmed successor keeps the saved operation for recovery', async () => {
  const { composer, conversation, pending, send } = setup();
  composer.callbacks.conversation.keepDraft = async (p, editor) => editor.draft.generation === 'old';
  await send();
  assert.equal(conversation.pending, pending);
  assert.ok(!composer.routedReceipt);
});

test('ordinary Conversation confirms once across a slow draft save and retires its retry', async () => {
  const { composer, conversation, editor } = setup();
  const opened = [], saved = Promise.withResolvers();
  composer.mode = 'conversation';
  composer.bar = { fold() {} };
  composer.sheet.close = () => { composer.sheet.open = false; };
  editor.edit({ pencil_destination: null });
  let sends = 0;
  conversation.send = async () => {
    sends++;
    conversation.remember({ request: { args: { body: 'Ready', attachments: [], quotes: [] } } });
    return { topic: answer.topic, message_id: answer.message_id };
  };
  composer.callbacks.conversation.keepDraft = () => saved.promise;
  composer.callbacks.conversation.open = (target, direct) => opened.push({ target, direct });
  const send = () => composer.sendToConversation(composer.presentation, editor);
  const first = send();
  await new Promise(setImmediate);
  assert.equal(composer.sheet.open, true);
  const second = send();
  saved.resolve(true);
  await Promise.all([first, second]);
  assert.equal(sends, 1);
  assert.equal(conversation.pending, null);
  assert.equal(composer.sheet.open, false);
  assert.deepEqual(opened, [{ target: { kind: 'topic', id: 'east', message: 'posted', land: 'dossier' }, direct: true }]);
});

test('a failed retry cleanup keeps the warning and the Conversation pencil open', async () => {
  const { composer, conversation, editor, pending } = setup();
  editor.edit({ pencil_destination: null });
  delete pending.target;
  composer.mode = 'conversation';
  const notices = [], landings = [];
  composer.notice = error => notices.push(error.message);
  composer.callbacks.conversation.open = (_, direct) => landings.push(direct);
  conversation.remember = value => {
    if (!value) throw Error('Could not clear the saved operation');
    conversation.pending = value;
  };
  await composer.sendToConversation(composer.presentation, editor);
  assert.deepEqual(notices, ['Could not clear the saved operation']);
  assert.equal(composer.sheet.open, true);
  assert.equal(conversation.pending, pending);
  assert.deepEqual(landings, [false]);
});

test('background discovery alone has no recovery link, but actual warnings retain it', () => {
  const { composer, status } = setup();
  const review = { hidden: false, text: 'Check recovery' };
  composer.callbacks.reviewState = () => review;
  const button = composer.$('review-versions');
  composer.paintStatus();
  assert.equal(status.dataset.save, 'saved');
  assert.equal(button.hidden, true);
  review.warning = 'A saved version differs';
  composer.paintStatus();
  assert.equal(status.dataset.save, 'attention');
  assert.equal(status.textContent, review.warning);
  assert.equal(button.hidden, false);
  composer.state = () => ({ sign: 'attention', message: 'Runtime changed' });
  composer.paintStatus();
  assert.equal(status.textContent, 'Runtime changed');
  assert.equal(button.hidden, false);
});

test('a recovered post and a different unresolved copy keep both actions available', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { composer, status, send } = setup();
  const warning = 'Saved writing needs review';
  composer.callbacks.reviewState = () => ({ hidden: false, text: 'Check recovery', warning });
  await send();
  assert.equal(status.dataset.save, 'sent');
  assert.ok(status.querySelector('a'));
  assert.equal(composer.$('review-versions').hidden, false);
  const detail = composer.$('recovery-warning');
  assert.equal(detail.hidden, false);
  assert.equal(detail.textContent, warning);
  t.mock.timers.tick(10000);
  assert.equal(detail.hidden, true);
  assert.equal(status.dataset.save, 'attention');
  assert.equal(status.textContent, warning);
  assert.equal(composer.$('review-versions').hidden, false);
});

test('a recovered operation can confirm before the opening version scan finishes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { composer, conversation, editor, pending, status } = setup();
  conversation.remember(pending);
  editor.edit({ body: '', pencil_destination: null });
  editor.bindDraftIdentity(answer.next_draft);
  editor.openingRecovery = 'checking';
  composer.state = () => editor.openingRecovery ? { sign: '', message: 'Checking saved versions before sending.' }
    : { sign: 'saved', message: 'Saved to Theseus' };
  await composer.sendToConversation(composer.presentation, editor, { target }, answer);
  assert.equal(conversation.pending, null);
  assert.equal(status.textContent, 'Checking saved versions before sending.');
  t.mock.timers.tick(15_000);
  editor.openingRecovery = null;
  composer.paintStatus();
  t.mock.timers.tick(9999);
  assert.equal(status.dataset.save, 'sent');
  assert.ok(status.querySelector('a'));
  t.mock.timers.tick(1);
  assert.equal(status.dataset.save, 'saved');
});

test('Back waits for an earlier Conversation post only on its original source and account', async () => {
  const post = Promise.withResolvers(), closed = [];
  const open = (sourceTopicId, actor = 'writer') => new PencilConversation({
    bootstrap: { instance_id: 'site', actor }, sourceTopicId, changed() {},
  });
  const original = open('pier');
  original.finishOnDeparture(post.promise, () => closed.push('pier'));
  const back = open('pier');
  assert.ok(back.settling);
  assert.ok(!open('pier', 'someone-else').settling);
  assert.ok(!open('other').settling);
  assert.deepEqual(closed, []);
  post.resolve();
  await back.settleEarlier(() => false);
  // The prefetched editor can outlive the departing page, even when the
  // new composer is constructed just after the post resolves.
  const reopened = open('pier');
  assert.ok(reopened.settling);
  await reopened.settleEarlier(() => true);
  assert.deepEqual(closed, ['pier']);
  assert.equal(reopened.pending, null);
  assert.equal(reopened.recoverWriting(), null);
  assert.ok(!open('pier').settling);
});
