import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { planMove, undoMove } from '../web/draft-move.mjs';
import { Editor, noWriting } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { feedKey } from '../web/panes.mjs';
import { TopicRail, bindPencilLink, isPencilClick, pencilTarget, topicBehindPencil } from '../web/topic-navigation.mjs';

const workspace = { id: 'field', title: 'Field team' };
const item = { id: 'reports', title: 'Daily reports' };
const target = { kind: 'topic', topicId: 'reports', workspaceId: 'field', outcome: 'Field team', topic: 'Daily reports' };

test('1576 Shift-Command-Return uses the current hovered Pencil binding once and returns to the prior focus', () => {
  const calls = [], focus = { isConnected: true };
  const link = { closest: () => null, getClientRects: () => [{}] };
  let hovered = link, available = true, modal = false;
  const doc = { body: {}, activeElement: focus,
    querySelector: selector => selector === 'dialog[open]:not(.notebook-docked)' && modal,
    querySelectorAll: selector => selector.includes(':hover') && hovered ? [hovered] : [] };
  const press = (options = {}, expected = false) => {
    let prevented = 0;
    const event = { key: 'Enter', metaKey: true, shiftKey: true, target: doc.body,
      preventDefault() { prevented++; }, ...options };
    assert.equal(feedKey(event, doc), expected);
    assert.equal(prevented, Number(expected));
  };
  press(); // A matching anchor without a Pencil binding.
  bindPencilLink(link, opener => calls.push(opener), () => available);
  press({}, true);
  press({ repeat: true }, true);
  doc.activeElement = doc.body;
  press({}, true);
  doc.activeElement = { isConnected: false };
  press({}, true);
  assert.deepEqual(calls, [focus, link, link]);

  doc.activeElement = focus;
  for (const options of [{ ctrlKey: true }, { altKey: true }, { metaKey: false },
    { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) press(options);
  for (const field of ['input', 'textarea', 'select', '[contenteditable]', '.composer', '[role="menu"]']) {
    const writing = { closest: selector => selector.split(', ').includes(field) };
    press({ target: writing });
    doc.activeElement = writing;
    press();
    doc.activeElement = focus;
  }
  modal = true; press(); modal = false;
  hovered = null; press(); press({ repeat: true }); hovered = link;
  link.getClientRects = () => []; press(); link.getClientRects = () => [{}];
  for (const attribute of ['[hidden]', '[inert]']) {
    link.closest = selector => selector.includes(attribute);
    press();
  }
  link.closest = () => null;
  available = false; press(); available = true;
  bindPencilLink(link, null);
  press();
  assert.equal(calls.length, 3);
});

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
  const api = { view: async (name, args) => name === 'topic' ?
    { instance_id: 'site', topic: { id: args.topic_id, workspace_id: 'field' }, participants: [] } :
    { instance_id: 'site', items: [{ actor_id: 'colleague' }], next_cursor: null } };
  const pencil = Object.assign(Object.create(InlineComposer.prototype), {
    presentation: { topic: { id: 'source' }, editors: { reply: editor } }, opening: Symbol(), conversation: {},
    sheet: { open: true }, paintStatus() {}, paintRecipients() {},
    callbacks: { conversation: { api, bootstrap: { instance_id: 'site' } }, edit: () => events.push('save') }, admits: () => true, state: () => ({}), pageBusy: () => false,
    notice: text => { if (text) events.push(text); }, chooseKind: kind => events.push(kind), focusWritingEnd: () => events.push('focus') });
  return { editor, pencil, events, api, choose: value => pencil.applyDestination(value) };
}

test('Changing and clearing a destination preserve the body and deliberate addressing', async () => {
  const { editor, events, choose } = writing();
  const before = structuredClone(editor.draft);
  await choose(target);
  assert.deepEqual(editor.draft, { ...before, pencil_destination: target });
  assert.deepEqual(events, ['save', 'message', 'focus']);
  await choose({ ...target, topicId: 'source' });
  assert.deepEqual(editor.draft, before);
});

test('The Outcome Pencil prefers a saved destination over its opening default, including after Search', () => {
  const composer = Object.create(InlineComposer.prototype);
  const draft = { pencil_destination: target };
  composer.presentation = { editors: { reply: { draft } } };
  composer.outcome = true;
  composer.mode = 'message';
  composer.defaultDestination = pencilTarget(workspace, { kind: 'conversation', id: 'room' });
  assert.equal(composer.selectedPost(), target);
  composer.mode = 'search';
  assert.equal(composer.selectedPost(), null);
  composer.mode = 'message';
  assert.equal(composer.selectedPost(), target);
  draft.pencil_destination = null;
  assert.equal(composer.selectedPost().topicId, 'room');
  assert.equal(draft.pencil_destination, null);
});

test('A blocked handoff leaves the entire draft, its prior destination and any unconfirmed send intact', async () => {
  for (const block of [
    f => { f.editor.conflict = {}; }, f => { f.editor.authorityRecovery = {}; },
    f => { f.editor.submissions.push({ status: 'prepared' }); }, f => { f.pencil.postingSelected = f.editor; },
    f => { f.pencil.conversation.pending = { target }; }, f => { f.pencil.conversation.checking = true; },
    f => { f.pencil.conversation.sending = true; }, f => { f.pencil.destinationClearing = f.editor; },
  ]) {
    const f = writing();
    f.editor.edit({ pencil_destination: target });
    block(f);
    const draft = structuredClone(f.editor.draft), pending = f.pencil.conversation.pending;
    await f.choose({ ...target, topicId: 'another' });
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

test('1404 moving a topic draft twice carries completed and uploading attachments silently', async () => {
  const f = writing();
  f.editor.edit({ attachments: [{ id: 'ready' }] });
  f.editor.imageBusy = true;
  for (const topicId of ['one', 'two']) {
    await f.choose({ ...target, topicId });
    assert.equal(f.editor.draft.pencil_destination.topicId, topicId);
    assert.deepEqual(f.editor.draft.attachments, [{ id: 'ready' }]);
    assert.equal(f.editor.draft.body, 'Keep this draft');
    assert.deepEqual(f.events.splice(0), ['save', 'message', 'focus']);
  }
});

test('1404 only absent people leave, including a prose name, and Undo keeps later edits', async () => {
  const f = writing();
  const members = [{ id: 'gone' }, { id: 'colleague' }];
  f.editor.edit({ body: '@gone keep this', addressees: ['gone', 'colleague'], whisper: true,
    intent: null, attachments: [{ id: 'photo' }], pencil_destination: target });
  const before = structuredClone(f.editor.draft);
  const move = planMove(before, { to: { ...target, topicId: 'other' }, names: before.addressees,
    people: new Set(['colleague']), members, label: id => id === 'gone' ? 'Sam' : id });
  assert.deepEqual(move.losses, ['Whisper', 'To: Sam']);
  f.editor.edit(move.patch);
  f.pencil.members = () => members;
  assert.deepEqual(f.pencil.names(), ['colleague']);
  assert.equal(f.editor.draft.whisper, false);
  f.editor.edit({ body: before.body + ' and this', attachments: [...before.attachments, { id: 'later' }] });
  f.editor.edit(move.previous);
  assert.deepEqual(f.editor.draft, { ...before, body: before.body + ' and this',
    attachments: [...before.attachments, { id: 'later' }] });
});

test('1404 a failed or stale roster read never applies its destination', async () => {
  for (const stale of [f => { f.pencil.opening = Symbol(); }, f => f.editor.edit({ body: 'New text' }),
    f => { f.editor.conflict = {}; }, f => { f.pencil.sheet.open = false; }, () => { throw Error('offline'); }]) {
    const f = writing();
    const view = f.api.view;
    f.api.view = async (...args) => {
      if (args[0] === 'topic') stale(f);
      return view(...args);
    };
    await f.choose(target);
    assert.equal(f.editor.draft.pencil_destination, undefined);
    assert.deepEqual(f.editor.draft.addressees, ['colleague']);
    assert.equal(f.pencil.destinationClearing, null);
    assert.ok(!f.events.includes('save'));
  }
});

test('1404 the same recipients survive from either team membership or the topic, never an ended seat', async () => {
  const f = writing();
  f.editor.edit({ addressees: ['colleague', 'guest', 'ended', 'off', 'gone'] });
  const view = f.api.view;
  f.api.view = async (...args) => {
    const result = await view(...args);
    if (args[0] === 'topic') result.participants.push({ actor_id: 'guest' }, { actor_id: 'ended', seat_ended: true },
      { actor_id: 'off', enabled: false });
    return result;
  };
  await f.choose(target);
  assert.deepEqual(f.editor.draft.addressees, ['colleague', 'guest']);
});

test('1404 Undo reverses only the move’s recipient changes, after a later change of intent and names', () => {
  const previous = { addressees: ['Ana', 'Ben'], mention_exclusions: ['Drew'], whisper: true, intent: null };
  const moved = { addressees: ['Ana'], mention_exclusions: ['Drew', 'Ben'], whisper: false, intent: 'tell' };
  const current = { addressees: ['Cam'], mention_exclusions: ['Ben', 'Ana'], whisper: false, intent: 'ask' };
  assert.deepEqual(undoMove(current, previous, moved), {
    addressees: ['Ben', 'Cam'], mention_exclusions: ['Ana'], whisper: false, intent: 'ask',
  });
});

test('1404 a prose name hidden by Whisper does not return in a topic where it is absent', async () => {
  const f = writing();
  f.pencil.members = () => [{ id: 'colleague' }, { id: 'away' }];
  f.editor.edit({ whisper: true, intent: null, body: 'Ask @away later.' });
  await f.choose(target);
  assert.deepEqual(f.pencil.names(), ['colleague']);
  assert.deepEqual(f.editor.draft.mention_exclusions, ['away']);
  assert.equal(f.editor.draft.body, 'Ask @away later.');
});

test('1404 selecting the current topic from the Dossier picker still addresses the topic', async () => {
  const f = writing();
  f.pencil.mode = 'message';
  f.pencil.field = { setSelectionRange() {} };
  f.pencil.input = { deleteSelection() {} };
  const here = { ...target, topicId: 'source' };
  await f.pencil.applyDestination(here, { start: 0, end: 2 });
  assert.deepEqual(f.editor.draft.pencil_destination, here);
});

test('1404 Undo cancels a second people lookup even if the answer arrives after another pick', async () => {
  for (const fail of [false, true]) {
    const { pencil, editor, api, choose, events } = writing();
    pencil.doc = miniDocument();
    pencil.doc.body = pencil.doc.byId('body');
    pencil.field = { focus() {} };
    editor.edit({ whisper: true, intent: null });
    await choose(target);
    assert.equal(editor.draft.whisper, false);
    const lookup = api.view;
    const delayed = Promise.withResolvers();
    api.view = async (...args) => {
      if (args[1].topic_id === 'second') await delayed.promise;
      return lookup(...args);
    };
    const pending = choose({ ...target, topicId: 'second' });
    assert.equal(pencil.destinationClearing, editor);
    await pencil.doc.body.querySelector('.draft-move-notice').querySelector('button').onclick();
    assert.equal(editor.draft.whisper, true);
    assert.equal(editor.draft.pencil_destination, undefined);
    assert.equal(pencil.destinationClearing, null);
    assert.equal(pencil.doc.body.querySelector('.draft-move-notice'), null);
    await choose({ ...target, topicId: 'third' });
    if (fail) delayed.reject(Error('offline'));
    else delayed.resolve();
    await pending;
    assert.equal(editor.draft.pencil_destination.topicId, 'third');
    assert.equal(events.some(event => event instanceof Error), false);
    await pencil.doc.body.querySelector('.draft-move-notice').querySelector('button').onclick();
    assert.equal(editor.draft.whisper, true);
  }
});

test('1402 restored writing can change destination twice while pending sends still block it', async () => {
  const { editor, choose } = writing();
  editor.bindDraftIdentity({ id: 'draft', revision: 0, generation: 'first' });
  const send = editor.beginPrepare({ submissionId: 'attempt', prepareOperationId: 'prepare', sendOperationId: 'send' });
  for (const status of ['preparing', 'prepared']) {
    send.status = status;
    await choose(target);
    assert.equal(editor.draft.pencil_destination, undefined);
  }
  editor.bindDraftIdentity({ id: 'draft', revision: 1, generation: 'next' });
  send.status = 'refused';
  send.receipt = { error: { code: 'SEND_NOT_RECEIVED' } };
  assert.ok(editor.restoreRefused(send));
  for (const topicId of ['one', 'two']) {
    await choose({ ...target, topicId });
    assert.equal(editor.draft.pencil_destination?.topicId, topicId);
    assert.equal(editor.draft.body, 'Keep this draft');
    assert.deepEqual(editor.draft.addressees, ['colleague']);
  }
});
