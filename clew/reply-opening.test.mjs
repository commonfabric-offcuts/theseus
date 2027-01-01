import assert from 'node:assert/strict';
import test from 'node:test';
import { RecoveryJournal } from '../web/journal.mjs';
import { openWriter } from './src/writer.mjs';

const bootstrap = { instance_id: 'board', actor: 'reader',
  authority: { authority_id: 'one', authority_epoch: 'epoch', continuity: 'initial' } };
const ref = id => ({ kind: 'message', id });
function state(id, body) {
  return { instance_id: 'board', source_ref: ref(id), source_available: true,
    destination: { topic_id: 'garden' }, destination_available: true,
    draft: { id: 'saved', generation: 'first', revision: 1, source_ref: ref(id),
      body, attachments: [], addressees: ['original'], quotes: [] },
    submissions: { instance_id: 'board', items: [], next_cursor: null, reply_through: 0 } };
}

function setup() {
  const reads = [], rows = new Map();
  const journal = new RecoveryJournal({ get: id => rows.get(id), put: row => rows.set(row.id, row) }, 'writer');
  journal.resumeUnsaved = async () => null;
  const api = { async view(name, args) {
    assert.equal(name, 'editor_state');
    assert.deepEqual(args, { topic_id: 'garden', source_ref: ref('a'), limit: 1, unsent: true });
    reads.push(args);
    return state('a', 'Latest');
  } };
  return { reads, journal, open: (editor, live) => openWriter({ bootstrap, live, commit: 7, topicId: 'garden', api, journal, editor,
    signal: new AbortController().signal, target: { id: 'a', topic_id: 'garden', author_id: 'gardener' } }) };
}

test('a matching opening restores the same saved reply and recipient without a second read', async () => {
  const { open, reads } = setup();
  const { editor } = await open(state('a', 'Saved'));
  assert.equal(reads.length, 0);
  assert.equal(editor.draft.body, 'Saved');
  assert.deepEqual(editor.draft.addressees, ['original']);
});

test('a newer content notice during opening requires a fresh reply, but a read receipt does not', async () => {
  const { open, reads } = setup();
  const opening = state('a', 'Earlier');
  const live = { seq: 8, contentCurrentAt: commit => commit === 7 };
  assert.equal((await open(opening, live)).editor.draft.body, 'Earlier');
  assert.equal(reads.length, 0);
  live.contentCurrentAt = () => false;
  assert.equal((await open(opening, live)).editor.draft.body, 'Latest');
  assert.equal(reads.length, 1);
});

test('a peer save announced during journal recovery refreshes the bundled reply just once', async () => {
  const { open, reads, journal } = setup();
  const live = { seq: 7, contentCurrentAt: () => false };
  const own = journal.own.bind(journal);
  journal.own = key => { live.seq++; return own(key); };
  const { editor } = await open(state('a', 'Earlier'), live);
  assert.equal(editor.draft.body, 'Latest');
  assert.equal(reads.length, 1);
});

test('absent, differently ordered or stale opening targets read only the selected message', async () => {
  const { open, reads } = setup();
  for (const candidate of [undefined, state('b', 'Other'), { ...state('a', 'Old'), source_ref: { ...ref('a'), revision: 1 } },
    { ...state('a', 'Wrong board'), instance_id: 'other' }, { ...state('a', 'Wrong topic'), destination: { topic_id: 'other' } }]) {
    assert.equal((await open(candidate)).editor.draft.body, 'Latest');
  }
  assert.equal(reads.length, 5);
});

test('device edits and caret survive a matching opening just as they do on the separate read', async () => {
  const { open, reads, journal } = setup();
  const { editor } = await open();
  editor.edit({ body: 'On this device', caret: { start: 2, end: 8 } });
  await journal.save(editor.snapshot());
  const bundled = await open(state('a', 'Latest'));
  assert.equal(reads.length, 1);
  assert.deepEqual(bundled.editor.draft, editor.draft);
  assert.deepEqual((await open()).editor.draft, editor.draft);
  assert.equal(reads.length, 2);
});
