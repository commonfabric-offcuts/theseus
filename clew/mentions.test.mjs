import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionMembers, threadAuthors } from './src/mentions.mjs';
import { mentionChoices } from '../web/mention-pick.mjs';

test('only receiving participants other than the reader are offered', () => {
  const roster = [
    { actor_id: 'me' }, { actor_id: 'off', enabled: false },
    { actor_id: 'readonly', outside: true, receiving: false },
    { actor_id: 'guest', outside: true, receiving: true },
    { actor_id: 'fern', name: 'Finch', kind: 'agent' },
    { actor_id: 'briar', name: 'Finch', kind: 'agent' },
  ];
  const members = mentionMembers(roster, 'me');
  assert.deepEqual(members.map(row => row.id), ['guest', 'fern', 'briar']);
  const names = mentionChoices(members, 'fin');
  assert.deepEqual(names.map(row => row.id), ['briar', 'fern']);
  assert.notEqual(names[0].choiceLabel(), names[1].choiceLabel());
  roster[3].receiving = false;
  assert.equal(mentionChoices(mentionMembers(roster, 'me'), 'guest').length, 0);
});

test('an unnamed person has no invented handle, and incomplete names cannot be tokens', () => {
  const id = 'p-' + 'a'.repeat(32);
  const [unknown, cropped, pat] = mentionMembers([
    { actor_id: id, kind: 'human' },
    { actor_id: 'short', name: 'Ann', name_truncated: true, kind: 'human' },
    { actor_id: 'public', name: 'Pat', kind: 'human' },
  ], 'me');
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
