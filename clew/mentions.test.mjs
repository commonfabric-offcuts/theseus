import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionMembers, mountWritingField, threadAuthors } from './src/mentions.mjs';
import { miniDocument } from '../tests/fixtures/mini_dom.mjs';
import { mentionChoices, MentionPick } from '../web/mention-pick.mjs';

test('only receiving participants other than the reader are offered', () => {
  const roster = [
    { actor_id: 'me' }, { actor_id: 'off', enabled: false },
    { actor_id: 'readonly', outside: true, receiving: false },
    { actor_id: 'guest', outside: true, receiving: true },
    { actor_id: 'fern', name: 'Finch', kind: 'agent' },
    { actor_id: 'briar', name: 'Finch', kind: 'agent' },
  ];
  const members = mentionMembers(roster, 'me', []);
  assert.deepEqual(members.map(row => row.id), ['guest', 'fern', 'briar']);
  const names = mentionChoices(members, 'fin');
  assert.deepEqual(names.map(row => row.id), ['briar', 'fern']);
  assert.notEqual(names[0].choiceLabel(), names[1].choiceLabel());
  roster[3].receiving = false;
  assert.equal(mentionChoices(mentionMembers(roster, 'me', []), 'guest').length, 0);
});

test('an unnamed person has no invented handle, and incomplete names cannot be tokens', () => {
  const id = 'p-' + 'a'.repeat(32);
  const [unknown, cropped, pat] = mentionMembers([
    { actor_id: id, kind: 'human' },
    { actor_id: 'short', name: 'Ann', name_truncated: true, kind: 'human' },
    { actor_id: 'public', name: 'Pat', kind: 'human' },
  ], 'me', []);
  assert.equal(unknown.name, undefined);
  assert(!unknown.choiceLabel().includes(id));
  assert.equal(cropped.preferName, false);
  assert.equal(pat.preferName, true);
});

test('thread priority follows the visible writer and excludes other and retired messages', () => {
  const root = { id: 'A', author_id: 'root' };
  const reply = { id: 'B', stack_position: { root_id: 'A' }, author_id: 'owner', writer_id: 'guest' };
  const items = [root, reply, { id: 'C', author_id: 'elsewhere' },
    { id: 'D', dossier: { root_id: 'A' }, author_id: 'other' },
    ...['whisper', 'removal', 'withdrawal', 'withheld'].map(key => ({
      id: key, [key]: true, author_id: key, dossier: { root_id: 'A' },
    }))];
  const messages = new Map(items.map(item => [item.id, item]));
  assert.deepEqual([...threadAuthors(messages, reply)], ['root', 'guest', 'other']);
  assert.deepEqual([...threadAuthors(messages, root)], ['root', 'guest', 'other']);
  assert.equal(threadAuthors(messages, null).size, 0);
});

// Use the actual shared token selection, including its opaque ID fallback.
function tokens(people, team) {
  const doc = miniDocument(), field = doc.createElement('textarea');
  field.ownerDocument = doc;
  field.after = () => {};
  const picker = new MentionPick({ field, members: () => mentionMembers(people, 'me', team), broadcast: () => null });
  picker.query = { filter: '' };
  picker.paint();
  return [...picker.list?.children ?? []].map(row => row.dataset.token);
}

test('a name must resolve to the selected person across the whole outcome', () => {
  const pat = { actor_id: 'p-' + 'a'.repeat(32), name: 'Pat', kind: 'human' };
  assert.deepEqual(tokens([pat]), [], 'the team has not loaded');
  assert.deepEqual(tokens([pat], [{ actor_id: 'pat' }]), [], 'an outcome handle wins');
  assert.deepEqual(tokens([pat], [{ actor_id: 'buddy', name: 'PAT' }]), []);
  assert.deepEqual(tokens([pat], [{ ...pat, name: 'New' }]), [], 'rename on a newer team page');
  assert.deepEqual(tokens([pat], [{ actor_id: 'pat', enabled: false }, pat]), ['Pat']);
  assert.deepEqual(tokens([pat, { actor_id: 'pat', outside: true, receiving: false }], []), []);
  assert.deepEqual(tokens([{ ...pat, actor_id: 'pa' }], [{ actor_id: 'pat' }]), ['pa']);
  for (const name of ['All', 'HERE', 'everyone']) {
    assert.deepEqual(tokens([{ ...pat, name }], []), []);
    assert.deepEqual(tokens([{ actor_id: name, kind: 'agent' }], []), []);
  }
});

test('For you rereads the topic on reopening and discards an earlier answer', async () => {
  const doc = miniDocument(), field = doc.createElement('textarea');
  field.ownerDocument = doc;
  const replies = [];
  const picker = mountWritingField(field, {
    signal: new AbortController().signal, bootstrap: { actor: 'me', instance_id: 'test' }, topicId: 'garden',
    api: { view: kind => kind === 'workspace_members' ? { instance_id: 'test', items: [], next_cursor: null } :
      new Promise(resolve => replies.push(name => resolve({
      instance_id: 'test', topic: { id: 'garden' }, participants: [{ actor_id: 'same', name, kind: 'agent' }],
    }))) },
  });
  assert.deepEqual(picker.members(), []);
  picker.close();
  assert.deepEqual(picker.members(), []);
  replies[1]('New');
  replies[0]('Old');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(picker.members()[0].name, 'New');
});

const human = { actor_id: 'p-' + 'a'.repeat(32), name: 'Pat', kind: 'human' };
test('even a public fallback must be one complete unambiguous handle', () => {
  const agent = actor_id => ({ actor_id, kind: 'agent' });
  assert.deepEqual(tokens([agent('pat')]), [], 'no team, no verified handle');
  assert.deepEqual(tokens([agent('pat')], [agent('Pat')]), []);
  assert.deepEqual(tokens([agent('Pat'), agent('pat')], []), []);
  assert.deepEqual(tokens([agent('pat')], [agent('pat'), { ...agent('Pat'), enabled: false }]), ['pat']);
  for (const id of ['all.', 'Here...', 'everyone.', 'pat.', 'pat,other', 'pat @all', 'pat!']) {
    assert.deepEqual(tokens([agent(id)], []), [], id);
  }
});

function setupPick(person, token, view) {
  const doc = miniDocument(), field = doc.createElement('textarea');
  const controller = new AbortController();
  Object.assign(field, {
    root: true, ownerDocument: doc, value: '@pa', selectionStart: 3, selectionEnd: 3,
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    setRangeText(text, a, b) {
      this.value = this.value.slice(0, a) + text + this.value.slice(b);
      this.setSelectionRange(a + text.length, a + text.length);
    },
    dispatchEvent() { picker.track(); picker.update(); },
  });
  field.focus();
  const picker = mountWritingField(field, {
    signal: controller.signal, bootstrap: { actor: 'me', instance_id: 'test' }, topicId: 'garden', api: { view },
  });
  picker.snapshot = { roster: [person], team: [person] };
  picker.paint = () => {};
  picker.insert = text => {
    field.setRangeText(text, field.selectionStart, field.selectionEnd);
    field.dispatchEvent();
  };
  const row = { isConnected: true, dataset: { actorId: person.actor_id, token, label: picker.members()[0].choiceLabel() } };
  picker.update();
  const checked = picker.pick(row);
  assert.equal(field.value, '@' + token + ' ');
  return { picker, field, checked, controller };
}

for (const [pat, token, newcomer, scope] of [
  [human, 'Pat', 'pat', 'team'],
  [{ actor_id: 'pat', kind: 'agent' }, 'pat', 'Pat', 'team'],
  [human, 'Pat', 'pat', 'topic'],
]) test(`a late ${scope} member ${newcomer} retracts only @${token} and stops Send`, async () => {
  const calls = [];
  const { picker, field, checked } = setupPick(pat, token, async (name, { workspace_id, topic_id, cursor }) => {
    calls.push([name, workspace_id ?? topic_id, cursor]);
    if (name === 'topic') return { instance_id: 'test', topic: { id: 'garden', workspace_id: 'outcome' },
      participants: scope === 'topic' ? [pat, { actor_id: newcomer }] : [pat] };
    return { instance_id: 'test', items: cursor ? [{ actor_id: newcomer }] : [pat],
      next_cursor: scope === 'team' && !cursor ? 'second' : null };
  });
  picker.insert('can you');
  const sent = picker.whenChecked(() => assert.fail('sent an ambiguous name'));
  await Promise.all([checked, sent]);
  assert.equal(field.value, '@ can you');
  assert.equal(field.selectionStart, 1);
  assert.equal(picker.query.filter, '');
  assert.deepEqual(calls, [['topic', 'garden', undefined], ['workspace_members', 'outcome', undefined],
    ...(scope === 'team' ? [['workspace_members', 'outcome', 'second']] : [])]);
});

test('failed verification keeps the name, with just one send for the submitted draft', async () => {
  const { picker, field } = setupPick(human, 'Pat', async () => { throw Error('offline'); });
  picker.insert('can you');
  const sent = [];
  const send = () => sent.push(field.value);
  const first = picker.whenChecked(send), second = picker.whenChecked(send);
  assert.deepEqual(sent, []);
  await Promise.all([first, second]);
  assert.deepEqual(sent, ['@Pat can you']);
});

for (const action of ['close', 'replace', 'undo', 'abort', 'prefix']) {
  test(`a pending check respects subsequent edits and dismissal: ${action}`, async () => {
    const { picker, field, checked, controller } = setupPick(human, 'Pat', async name => name === 'topic'
      ? { instance_id: 'test', topic: { id: 'garden', workspace_id: 'outcome' }, participants: [human] }
      : { instance_id: 'test', items: action === 'undo' ? [] : [{ actor_id: 'pat' }], next_cursor: null });
    const sent = picker.whenChecked(() => assert.fail('sent a modified or dismissed draft'));
    if (action === 'abort') controller.abort();
    if (action === 'close') picker.cancelSubmit();
    if (action === 'replace') { field.setSelectionRange(0, 4); picker.insert('@Sam'); }
    if (action === 'prefix') { field.setSelectionRange(0, 0); picker.insert('Ask '); }
    if (action === 'undo') { picker.insert('x'); field.setSelectionRange(5, 6); picker.insert(''); }
    await Promise.all([checked, sent]);
    assert.equal(field.value, { replace: '@Sam ', prefix: 'Ask @ ', close: '@ ', abort: '@Pat ', undo: '@Pat ' }[action]);
  });
}

test('changes to a non-text part of the submission cancel a delayed save', async () => {
  const { picker } = setupPick(human, 'Pat', async () => { throw Error('offline'); });
  let version = 1;
  const saving = picker.whenChecked(() => assert.fail('saved different attachments'), () => version);
  version++;
  await saving;
});

test('writing keys respect composition, locked fields and retired writers', () => {
  const controller = new AbortController();
  const field = Object.assign(new EventTarget(), {
    ownerDocument: {}, value: 'Pears\nPlums', selectionStart: 1, selectionEnd: 1,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
  });
  field.ownerDocument.activeElement = field;
  mountWritingField(field, { api: {}, signal: controller.signal });
  const end = (props = {}) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'e', ctrlKey: true }, props);
    field.dispatchEvent(event);
    return [event.defaultPrevented, field.selectionStart, field.selectionEnd];
  };
  const untouched = [false, 1, 1];
  field.dispatchEvent(new Event('compositionstart'));
  assert.deepEqual(end(), untouched);
  field.dispatchEvent(new Event('compositionend'));
  assert.deepEqual(end({ isComposing: true }), untouched);
  assert.deepEqual(end({ keyCode: 229 }), untouched);
  field.readOnly = true;
  assert.deepEqual(end(), untouched);
  field.readOnly = false;
  field.disabled = true;
  assert.deepEqual(end(), untouched);
  field.disabled = false;
  assert.deepEqual(end(), [true, 5, 5]);
  field.setSelectionRange(1, 1);
  controller.abort();
  assert.deepEqual(end(), untouched);
});

test('Undo after a draft replacement cannot revive the previous draft', () => {
  const controller = new AbortController();
  const field = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: { InputEvent: Event } },
    value: 'Previous draft', selectionStart: 14, selectionEnd: 14,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
  });
  const picker = mountWritingField(field, { api: {}, signal: controller.signal });
  field.value = 'Restored';
  field.setSelectionRange(8, 8);
  picker.resetHistory();
  // A quote insertion, unlike a keystroke, emits only input.
  field.value += '\n\n> Quote\n\n';
  field.setSelectionRange(field.value.length, field.value.length);
  field.dispatchEvent(new Event('input'));
  for (let i = 0; i < 2; i++) {
    field.dispatchEvent(Object.assign(new Event('beforeinput', { cancelable: true }), { inputType: 'historyUndo' }));
    assert.equal(field.value, 'Restored');
    assert.deepEqual([field.selectionStart, field.selectionEnd], [8, 8]);
  }
  controller.abort();
});
