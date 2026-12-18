import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, noWriting } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { TopicRail, bindPencilLink, isPencilClick, pencilTarget, topicBehindPencil } from '../web/topic-navigation.mjs';

const workspace = { id: 'field', title: 'Field team' };
const item = { id: 'reports', title: 'Daily reports' };
const target = { kind: 'topic', topicId: 'reports', workspaceId: 'field', outcome: 'Field team', topic: 'Daily reports' };

test('Shift-Command-click takes precedence over row selection, waiting and unread navigation, including a card opener', () => {
  const link = {}, card = {}, events = [];
  const rail = { links: new Map([[item.id, link]]), rowItems: new Map([[link, item]]),
    compose: (chosen, opener) => events.push([chosen, opener]), selectTopic: () => events.push('select'),
    open: () => events.push('navigate') };
  TopicRail.prototype.activate.call(rail, item.id, { shiftKey: true, metaKey: true, button: 0, currentTarget: card,
    preventDefault: () => events.push('prevented') });
  assert.deepEqual(events, ['prevented', [item, card]]);
  rail.rowItems.clear();
  TopicRail.prototype.activate.call(rail, item.id, { shiftKey: true, metaKey: true, button: 0, preventDefault: () => events.push('stale') });
  assert.deepEqual(events, ['prevented', [item, card], 'stale']);
});

test('A preserved rail follows the page’s current pencil availability', () => {
  const link = {}, calls = [];
  let enabled = false;
  const rail = { links: new Map([[item.id, link]]), rowItems: new Map([[link, item]]),
    canCompose: () => enabled, compose: () => calls.push('compose'), selectTopic: () => calls.push('select') };
  const click = () => TopicRail.prototype.activate.call(rail, item.id, { shiftKey: true, metaKey: true, button: 0,
    preventDefault: () => calls.push('prevent') });
  click();
  enabled = true;
  click();
  assert.deepEqual(calls, ['select', 'prevent', 'compose']);
});

test('Only the primary button with Shift and Command alone opens the pencil', () => {
  for (const button of [0, 1, 2]) for (let flags = 0; flags < 16; flags++)
    assert.equal(isPencilClick({ button, altKey: !!(flags & 1), metaKey: !!(flags & 2), ctrlKey: !!(flags & 4),
      shiftKey: !!(flags & 8) }), button === 0 && flags === 10);
});

test('Rail destinations use # identities and normalized labels, including Conversation', () => {
  assert.deepEqual(pencilTarget(workspace, item), target);
  assert.deepEqual(pencilTarget(workspace, { id: 'room', kind: 'conversation' }),
    { ...target, kind: 'outcome', topicId: 'room', topic: 'Conversation' });
  assert.equal(pencilTarget(workspace, { ...item, title: '  A\n  ' + '🍎'.repeat(200) }).topic, 'A ' + '🍎'.repeat(158));
});

function writing() {
  const editor = new Editor({ instanceId: 'site', actor: 'author', kind: 'reply', topicId: 'source',
    sourceRef: { kind: 'topic', id: 'source' } }, noWriting());
  editor.edit({ body: 'Keep this draft', addressees: ['colleague'], intent: 'tell', whisper: false });
  const events = [];
  const pencil = { editor, presentation: { topic: { id: 'source' } }, opening: Symbol(), conversation: {},
    callbacks: { edit: () => events.push('save') }, admits: () => true, state: () => ({}), pageBusy: () => false,
    notice: text => { if (text) events.push(text); }, chooseKind: kind => events.push(kind), focusWritingEnd: () => events.push('focus') };
  return { editor, pencil, events, choose: value => InlineComposer.prototype.applyDestination.call(pencil, value) };
}

test('Changing and clearing a destination preserve the body and deliberate addressing', () => {
  const { editor, events, choose } = writing();
  const before = structuredClone(editor.draft);
  choose(target);
  assert.deepEqual(editor.draft, { ...before, pencil_destination: target });
  assert.deepEqual(events, ['save', 'message', 'focus']);
  choose({ ...target, topicId: 'source' });
  assert.deepEqual(editor.draft, before);
});

test('The Outcome Dossier tab is scoped to the addressed opening, even with a saved destination', () => {
  const composer = Object.create(InlineComposer.prototype);
  composer.presentation = { editors: { reply: { draft: { pencil_destination: target } } } };
  composer.opening = Symbol();
  assert.equal(composer.addressedDossier, false);
  composer.targetedOpening = composer.opening;
  assert.equal(composer.addressedDossier, true);
  composer.opening = Symbol();
  assert.equal(composer.addressedDossier, false);
});

test('A blocked handoff leaves the entire draft, its prior destination and any unconfirmed send intact', () => {
  for (const block of [
    f => f.editor.edit({ whisper: true }), f => f.editor.edit({ wiki_subject: { wiki_id: 'wiki' } }),
    f => f.editor.edit({ quotes: [{ text: 'Here' }] }), f => f.editor.edit({ attachments: [{ id: 'photo' }] }),
    f => { f.editor.imageBusy = true; }, f => { f.editor.conflict = {}; }, f => { f.editor.authorityRecovery = {}; },
    f => { f.editor.submissions.push({ status: 'prepared' }); }, f => { f.pencil.postingSelected = f.editor; },
    f => { f.pencil.conversation.pending = { target }; }, f => { f.pencil.conversation.checking = true; },
    f => { f.pencil.conversation.sending = true; }, f => { f.pencil.destinationClearing = f.editor; },
  ]) {
    const f = writing();
    f.editor.edit({ pencil_destination: target });
    block(f);
    const draft = structuredClone(f.editor.draft), pending = f.pencil.conversation.pending;
    f.choose({ ...target, topicId: 'another' });
    assert.deepEqual(f.editor.draft, draft);
    assert.equal(f.pencil.conversation.pending, pending);
    assert.equal(f.events.length, 1);
    assert.match(f.events[0], /draft/);
  }
});

test('A backdrop press must end over the same real topic link, with Shift and Command still held', () => {
  const event = { clientX: 10, clientY: 5, button: 0, shiftKey: true, metaKey: true };
  const first = { href: '?topic=a', getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 10 }) };
  const second = { href: '?topic=b' };
  let under = first;
  const doc = { querySelectorAll: () => [first], elementFromPoint: () => ({ closest: () => under }) };
  const calls = [];
  bindPencilLink(first, opener => calls.push(opener));
  assert.equal(topicBehindPencil(doc, { ...event, clientY: 11 }), undefined);
  const press = topicBehindPencil(doc, event);
  under = second;
  press(event);
  under = first;
  press({ ...event, shiftKey: false });
  first.href = second.href;
  press(event);
  assert.deepEqual(calls, []);
  topicBehindPencil(doc, event)(event);
  assert.deepEqual(calls, [first]);
});
