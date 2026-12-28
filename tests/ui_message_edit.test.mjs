// Editing a message (docs/message-edit.md), the client's side: an open page
// takes an edited message's later revision and keeps going; a person edits
// their own message in the Reader's edit mode, whose writing journals the
// frozen envelope before it is sent and keeps one operation through every
// retry; "Edited" shows where the message does. Core is a typed fake of the
// frozen interface (message.edit, view('operation'), topic_messages
// {message_ids}), so each state is reached as Core would answer it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TopicViews, followEdits } from '../web/topic-views.mjs';
import { Freshness } from '../web/freshness.mjs';
import { keyAction, Editor } from '../web/editor.mjs';
import { paintAuthor } from '../web/marks.mjs';
import * as fold from '../web/fold.mjs';
import { CardScroll } from '../web/card-scroll.mjs';
import { Reader } from '../web/reader.mjs';
import { AttemptError } from '../web/api.mjs';
import { MessageEditWriting, mayEdit, revisionOf, wasEdited } from '../web/message-edit-writing.mjs';
import { MessageEdit, paintEditRecovery, SAY } from '../web/message-edit.mjs';
import { MessageEditRecovery } from '../web/message-edit-recovery.mjs';
import { miniDocument as baseDocument } from './fixtures/mini_dom.mjs';
import { isDeepStrictEqual } from 'node:util';

const copy = structuredClone;
const INSTANCE = 'i1';
const page = items => ({ instance_id: INSTANCE, items, next_cursor: null, relevant_versions: { topic: 3 } });
// A topic_messages item as Core gives it; old: one from before revisions were kept, with no revision fields.
const item = (id, seq, body, more = {}) => ({ id, seq, topic_id: 't1', author_id: 'tony', body, ...more });

// The Save preview copies field styles and formats pending words even when
// the draft race runs without a global document.
function miniDocument() {
  const doc = baseDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: {} });
  return doc;
}

function withDocument(t) {
  const previous = { document: globalThis.document, window: globalThis.window };
  const document = miniDocument();
  globalThis.document = document;
  globalThis.window = { getSelection: () => null };
  t.after(() => Object.assign(globalThis, previous));
  return document;
}

test('an old-shape page holding a message reads a newest page with it at revision 2: it takes the new words, repaints and does not stop', () => {
  const painted = [];
  const v = new TopicViews({ instanceId: INSTANCE, topicId: 't1', paint: kind => painted.push(kind) });
  // The page as a tab loaded before this release holds it: no revision, no edited_ms.
  v.messagesPage(page([item('m1', 1, 'Ship 228 tomorow'), item('m2', 2, 'On it', { reply_to: 'm1', reply_to_author: 'tony', reply_to_excerpt: 'Ship 228 tomorow' })]), { initial: true });
  painted.length = 0;
  assert.doesNotThrow(() => v.messagesPage(page([item('m1', 1, 'Ship 228 tomorrow', { revision: 2, edited_ms: 5 }),
    item('m2', 2, 'On it', { revision: 1, edited_ms: null, reply_to: 'm1', reply_to_author: 'tony', reply_to_excerpt: 'Ship 228 tomorrow' })]), { initial: true }),
    'a changed body at a later revision is an edit, not a broken page');
  assert.equal(v.messages.get('m1').body, 'Ship 228 tomorrow');
  assert.equal(revisionOf(v.messages.get('m1')), 2);
  assert.ok(painted.includes('edited'), 'the edited message is repainted');
  assert.deepEqual([...v.takeRevised()].sort(), ['m1', 'm2'], 'the message and the loaded reply to it are repainted');
  // A page read before the edit, answering late, puts back nothing.
  v.messagesPage(page([item('m1', 1, 'Ship 228 tomorow', { revision: 1, edited_ms: null })]), { initial: true });
  assert.equal(v.messages.get('m1').body, 'Ship 228 tomorrow', 'a lower revision is ignored');
  assert.equal(revisionOf(v.messages.get('m1')), 2);
  assert.deepEqual([...v.takeRevised()], [], 'and repaints nothing');
});

test('what makes a message itself still holds: a moved, re-authored or same-revision rewritten message is refused', () => {
  const v = new TopicViews({ instanceId: INSTANCE, topicId: 't1' });
  v.messagesPage(page([item('m1', 1, 'Words', { revision: 2 })]), { initial: true });
  assert.throws(() => v.messagesPage(page([item('m1', 1, 'Other words', { revision: 2 })]), { initial: true }), /immutable/);
  assert.throws(() => v.messagesPage(page([item('m1', 1, 'Words', { revision: 3, author_id: 'warp' })]), { initial: true }), /immutable/);
});

test('an edit:<id> refresh reads topic_messages for that message alone, takes its later revision, and rewrites the reply lines of loaded replies', async () => {
  const painted = [];
  const v = new TopicViews({ instanceId: INSTANCE, topicId: 't1', paint: kind => painted.push(kind) });
  v.messagesPage(page([item('m1', 1, 'Ship 228 tomorow', { revision: 1, edited_ms: null }),
    item('m2', 2, 'On it', { author_id: 'warp', reply_to: 'm1', reply_to_author: 'tony', reply_to_excerpt: 'Ship 228 tomorow' }),
    item('m3', 3, 'Elsewhere', { author_id: 'warp' })]), { initial: true });
  v.takeRevised();
  const asked = [];
  const read = async (name, args) => { asked.push([name, args]); return page([item('m1', 1, 'Ship 228 tomorrow '.repeat(10), { revision: 2, edited_ms: 9 })]); };
  assert.equal(await v.refresh('edit:m1', 2, read), true);
  assert.deepEqual(asked, [['topic_messages', { topic_id: 't1', message_ids: ['m1'] }]]);
  assert.equal(v.messages.get('m1').edited_ms, 9);
  assert.equal(v.messages.get('m2').reply_to_excerpt, Array.from('Ship 228 tomorrow '.repeat(10)).slice(0, 120).join(''), 'the reply line reads the first 120 characters');
  assert.equal(v.messages.get('m3').reply_to_excerpt, undefined, 'a message replying to something else is left alone');
  assert.deepEqual([...v.takeRevised()].sort(), ['m1', 'm2']);
  assert.ok(painted.includes('edited'));
  // Not loaded here: nothing is read.
  asked.length = 0;
  assert.equal(await v.refresh('edit:m9', 2, read), true);
  assert.deepEqual(asked, []);
  // An answer behind the change's revision is read again.
  await assert.rejects(v.refresh('edit:m1', 3, read), error => error.code === 'RESOURCE_NOT_CURRENT');
});

test('an edit of a message older than the loaded page is read by its id when a loaded reply answers it, and that reply line reads the latest words', async () => {
  const painted = [];
  const v = new TopicViews({ instanceId: INSTANCE, topicId: 't1', paint: kind => painted.push(kind) });
  // The newest page holds m40, which answers m1, older than the page; m41's line is hidden from this reader; m42 answers another.
  v.messagesPage(page([item('m40', 40, 'On it', { author_id: 'warp', reply_to: 'm1', reply_to_author: 'tony', reply_to_excerpt: 'Ship it at 5', revision: 1, edited_ms: null }),
    item('m41', 41, 'Noted', { author_id: 'warp', reply_to: 'm1', reply_to_author: null, reply_to_excerpt: null }),
    item('m42', 42, 'Elsewhere', { author_id: 'warp', reply_to: 'm2', reply_to_author: 'tony', reply_to_excerpt: 'Other words' })]), { initial: true });
  v.takeRevised(); v.takeEdits(); painted.length = 0;
  const asked = [];
  let answer = item('m1', 1, 'Ship it at 6', { revision: 2, edited_ms: 9 });
  const read = async (name, args) => { asked.push([name, args]); return page(args.message_ids.includes('m1') ? [answer] : []); };
  assert.equal(await v.refresh('edit:m1', 2, read, () => true), true);
  assert.deepEqual(asked, [['topic_messages', { topic_id: 't1', message_ids: ['m1'] }]], 'the edited message is read alone, by its id');
  assert.equal(v.messages.get('m40').reply_to_excerpt, 'Ship it at 6', 'the loaded reply line reads the latest words');
  assert.equal(v.messages.get('m41').reply_to_excerpt, null, 'a line hidden from this reader stays hidden');
  assert.equal(v.messages.get('m42').reply_to_excerpt, 'Other words', 'a reply to another message is left alone');
  assert.equal(v.messages.has('m1'), false, 'the edited message is not taken into the loaded page: paging up reads it');
  assert.deepEqual([...v.takeRevised()], ['m40'], 'the reply\'s card is repainted');
  assert.deepEqual([...v.takeEdits().keys()], ['m1'], 'and what else holds the page\'s words hears of the edit');
  assert.ok(painted.includes('edited'));
  // A later edit, then an answer read before it arriving last: the line keeps the later words.
  answer = item('m1', 1, 'Ship it at 7', { revision: 3, edited_ms: 10 });
  await v.refresh('edit:m1', 3, read, () => true);
  answer = item('m1', 1, 'Ship it at 6', { revision: 2, edited_ms: 9 });
  await v.refresh('edit:m1', 2, read, () => true);
  assert.equal(v.messages.get('m40').reply_to_excerpt, 'Ship it at 7', 'an answer at a lower revision puts back nothing');
  // An answer behind the change is read again; neither loaded nor quoted here: nothing is read.
  await assert.rejects(v.refresh('edit:m1', 4, read, () => true), error => error.code === 'RESOURCE_NOT_CURRENT');
  asked.length = 0;
  assert.equal(await v.refresh('edit:m2x', 2, read, () => true), true);
  assert.deepEqual(asked, [], 'a message no loaded card shows or quotes is not read');
});

test('an edit of a message only another holder on the page shows (the conversation\'s own read) is read, and given to that holder', async () => {
  const held = new Set(['m7']);
  const v = new TopicViews({ instanceId: INSTANCE, topicId: 't1', holds: id => held.has(id) });
  v.messagesPage(page([item('m40', 40, 'Newest')]), { initial: true });
  const asked = [];
  const read = async (name, args) => { asked.push(args.message_ids); return page([item(args.message_ids[0], 7, 'Later words', { revision: 2, edited_ms: 9 })]); };
  assert.equal(await v.refresh('edit:m7', 2, read, () => true), true);
  assert.deepEqual(asked, [['m7']]);
  assert.equal(v.takeEdits().get('m7').body, 'Later words');
  assert.equal(await v.refresh('edit:m8', 2, read, () => true), true);
  assert.deepEqual(asked, [['m7']], 'one no holder shows is not read');
});

test('the conversation\'s own items follow each edit: the edited message\'s later revision, and the line of each reply to it', () => {
  const items = new Map([
    ['m1', item('m1', 1, 'Ship it at 5', { revision: 1, edited_ms: null, item: { state: 'new' } })],
    ['m40', item('m40', 40, 'On it', { reply_to: 'm1', reply_to_excerpt: 'Ship it at 5', item: { state: 'answered' } })],
    ['m41', item('m41', 41, 'Noted', { reply_to: 'm1', reply_to_excerpt: null })],
    ['m42', item('m42', 42, 'Elsewhere', { reply_to: 'm2', reply_to_excerpt: 'Other words' })]]);
  followEdits(items, new Map([['m1', item('m1', 1, 'Ship it at 6', { revision: 2, edited_ms: 9, preview: false })]]));
  assert.deepEqual({ ...items.get('m1') }, { ...item('m1', 1, 'Ship it at 6', { revision: 2, edited_ms: 9, preview: false, item: { state: 'new' } }) },
    'the edited message takes the later words and keeps what the conversation says of it');
  assert.equal(items.get('m40').reply_to_excerpt, 'Ship it at 6');
  assert.equal(items.get('m40').item.state, 'answered');
  assert.equal(items.get('m41').reply_to_excerpt, null, 'a hidden line stays hidden');
  assert.equal(items.get('m42').reply_to_excerpt, 'Other words', 'a reply to another message is left alone');
  followEdits(items, new Map([['m1', item('m1', 1, 'Ship it at 5', { revision: 1, edited_ms: null })]]));
  assert.equal(items.get('m1').body, 'Ship it at 6', 'a lower revision puts back nothing');
  assert.equal(items.get('m40').reply_to_excerpt, 'Ship it at 6');
});

test('an actor-scope edit change asks for its message to be read again; other private changes do not', async () => {
  const bootstrap = { instance_id: INSTANCE, actor: 'tony', authority: { authority_id: 'a', authority_epoch: 'e' },
    transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class', foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 }, background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
  const cursor = (after_seq, scope) => ({ v: 1, kind: 'checkpoint', instance_id: INSTANCE, actor_id: 'tony', authority_id: 'a', authority_epoch: 'e', scope, after_seq });
  const actor = { kind: 'actor', id: 'tony' };
  const f = new Freshness({ api: {}, bootstrap, topicId: 't1', checkpoint: cursor(10, { kind: 'topic', id: 't1' }), actorCheckpoint: cursor(5, actor), read: () => {}, keys: () => [], refresh: async () => true });
  const answer = { instance_id: INSTANCE, scope: actor, baseline: false, has_more: false, continuation: null,
    covered_versions: {}, checkpoint: cursor(10, actor), items: [
    { seq: 6, resource_kind: 'edit', resource_id: 'm1', version: 2 }, { seq: 7, resource_kind: 'delivery', resource_id: 'd1', version: 1 }] };
  await f.readWhispers(async () => answer, () => true);
  assert.deepEqual([...f.dirty.keys()], ['edit:m1']);
  assert.equal(f.dirty.get('edit:m1').version, 2);
});

test('an actor-scope edit_session change asks the page editing that message to compare it; a whisper\'s or a delivery\'s does not', async () => {
  const bootstrap = { instance_id: INSTANCE, actor: 'tony', authority: { authority_id: 'a', authority_epoch: 'e' },
    transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class', foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 }, background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
  const cursor = (after_seq, scope) => ({ v: 1, kind: 'checkpoint', instance_id: INSTANCE, actor_id: 'tony', authority_id: 'a', authority_epoch: 'e', scope, after_seq });
  const actor = { kind: 'actor', id: 'tony' };
  const f = new Freshness({ api: {}, bootstrap, topicId: 't1', checkpoint: cursor(10, { kind: 'topic', id: 't1' }), actorCheckpoint: cursor(5, actor), read: () => {}, keys: () => [], refresh: async () => true });
  const answer = { instance_id: INSTANCE, scope: actor, baseline: false, has_more: false, continuation: null,
    covered_versions: {}, checkpoint: cursor(10, actor), items: [
    { seq: 6, resource_kind: 'edit_session', resource_id: 'm1', version: 4 }, { seq: 7, resource_kind: 'delivery', resource_id: 'd1', version: 1 },
    { seq: 9, resource_kind: 'whisper', resource_id: 't1', version: 3 }] };
  const malformed = { ...answer, items: [...answer.items, { seq: 10, resource_kind: 'edit_session', resource_id: null, version: 5 }] };
  await assert.rejects(f.readWhispers(async () => malformed, () => true), { code: 'INVALID_FRESHNESS_VIEW' });
  assert.equal(f.actorCheckpoint.after_seq, 5, 'a malformed actor change does not advance the cursor');
  assert.equal(f.dirty.size, 0);
  await f.readWhispers(async () => answer, () => true);
  assert.deepEqual([...f.dirty.keys()], ['edit_session:m1', 'whisper:3'], 'a session change of a named message, and the whisper as before');
  assert.equal(f.dirty.get('edit_session:m1').version, 4);
});

test('"Edited" shows in a card\'s author line and is part of what it shows, so marking an edit repaints it', t => {
  withDocument(t);
  const author = document.createElement('span');
  paintAuthor(author, 'Tony', null, false, false);
  const before = author.dataset.shows;
  assert.doesNotMatch(author.text, /Edited/);
  paintAuthor(author, 'Tony', null, false, true);
  assert.notEqual(author.dataset.shows, before);
  assert.match(author.text, /Edited/);
  assert.equal(wasEdited({ revision: 2, edited_ms: 3 }), true);
  assert.equal(wasEdited({ revision: 1, edited_ms: null }), false);
  assert.equal(wasEdited({}), false, 'an item from before revisions were kept was never edited');
});

test('a folded line\'s words follow the message\'s latest words', t => {
  const doc = withDocument(t);
  doc.createTextNode = text => text;
  const card = doc.createElement('button');
  const folded = fold.foldCard(card, { id: 'm1', seq: 1, author_id: 'tony', addressees: ['warp'], body: 'Old words' }, doc);
  fold.paintFoldWords(folded, { id: 'm1', seq: 1, author_id: 'tony', addressees: ['warp'], body: 'New words' });
  assert.equal(folded.text, ' to warp: New words');
  assert.doesNotMatch(folded.text, /Old words/);
});

test('folded names follow the directory through edits without turning names into links or changing routing', t => {
  const doc = withDocument(t);
  doc.createTextNode = text => text;
  const writer = 'p-' + '1'.repeat(32), recipient = 'p-' + '2'.repeat(32);
  const names = new Map([[writer, 'Lee'], [recipient, 'Sam'], ['helper', 'Project helper']]);
  const message = item('m1', 1, 'Old words', { author_id: writer, addressees: [recipient, 'helper'] });
  const entry = fold.foldCard(doc.createElement('button'), message, doc, id => names.get(id));
  fold.paintFold(entry, true);
  const line = entry.querySelector('.fold-line'), words = line.querySelector('.fold-words');
  assert.equal(line.querySelector('.author-name').text, 'Lee');
  assert.equal(words.text, ' to Sam, Project helper: Old words');
  line.onclick();
  names.set(recipient, 'https://name.example');
  for (const revision of [2, 3]) {
    fold.paintFoldWords(entry, { ...message, revision, body: 'Changed ' + revision + ' https://body.example' });
    assert.equal(words.text, ' to https://name.example, Project helper: Changed ' + revision + ' https://body.example');
    assert.equal(fold.foldedWordsRevision(entry), revision);
    assert.equal(words.querySelectorAll('a').length, 1);
    const link = words.querySelector('a');
    names.set(writer, 'Lee ' + revision);
    fold.paintFold(entry, true);
    assert.equal(line.querySelector('.author-name').text, 'Lee ' + revision);
    assert.equal(words.querySelector('a'), link);
    assert.equal(line.querySelectorAll('.unread-mark').length, 1);
    assert.equal(line.getAttribute('aria-expanded'), 'true');
  }
  assert.deepEqual(message.addressees, [recipient, 'helper']);
  assert.equal(message.author_id, writer);
});

test('a card read whole forgets the old whole words once its message is edited', async () => {
  const scroll = new CardScroll({ read: async id => ({ source_ref: { id }, body: 'Whole old words' }) });
  assert.equal(await scroll.whole('m1'), 'Whole old words');
  const card = Object.assign(new (miniDocument().createElement('div').constructor)('button'), { style: { maxHeight: '80px' } });
  card.dataset.whole = 'shown'; card.dataset.full = 'shown'; card.classList.add('scroll-in-place');
  scroll.forget('m1', card);
  assert.equal(scroll.known('m1'), undefined);
  assert.equal(card.dataset.whole, undefined); assert.equal(card.dataset.full, undefined);
  assert.equal(card.style.maxHeight, ''); assert.equal(card.classList.contains('scroll-in-place'), false);
});

test('in the edit mode ⌘Return saves the edit and Return is a new line', () => {
  const key = (more = {}) => ({ key: 'Enter', metaKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 13, repeat: false, ...more });
  assert.equal(keyAction(key({ metaKey: true }), { context: 'edit' }), 'save-edit');
  assert.equal(keyAction(key(), { context: 'edit' }), 'newline');
  assert.equal(keyAction(key({ metaKey: true }), { context: 'reply' }), 'send-return', 'the reply keeps its own keys');
});

test('Edit shows only on a person\'s own message, in a topic they can read whose outcome is not reached', () => {
  const own = { author_id: 'tony' };
  assert.equal(mayEdit(own, { actor: 'tony', actorKind: 'human' }), true);
  assert.equal(mayEdit({ author_id: 'warp' }, { actor: 'tony', actorKind: 'human' }), false, 'someone else\'s message');
  assert.equal(mayEdit({ author_id: 'warp' }, { actor: 'warp', actorKind: 'agent' }), false, 'an agent\'s own message');
  assert.equal(mayEdit(own, { actor: 'tony', actorKind: 'human', unavailable: true }), false, 'a topic no longer readable');
  assert.equal(mayEdit(own, { actor: 'tony', actorKind: 'human', reached: true }), false, 'a reached outcome');
});

// The Reader as ui_reader_step.test.mjs builds it, showing message m1.
function reader(t, source = { source_ref: { kind: 'message', id: 'm1' }, body: 'Quoted passage', author: 'tony' }) {
  const doc = withDocument(t);
  const context = { instanceId: 'reader-edit', actor: 'tony', sourceRef: { kind: 'message', id: 'm1' }, topicId: 't1' };
  const reply = new Editor({ ...context, kind: 'reply' }, { id: 'reply', revision: 1, generation: 'g1', body: 'An unsent reply' });
  const note = new Editor({ ...context, kind: 'note' }, { id: 'note', revision: 1, body: '' });
  const elements = { 'reader-notice': Object.assign(doc.createElement('p'), { hidden: true }), 'reader-origin': doc.createElement('p'),
    'recipient-input': doc.createElement('input'), 'recipient-chips': Object.assign(doc.createElement('div'), { root: true }),
    'intent-row': doc.createElement('div'), 'send-reply': doc.createElement('button'), 'destination-note': doc.createElement('p'),
    'next-message': doc.createElement('button'), 'previous-message': doc.createElement('button'), 'message-edit': doc.createElement('div') };
  const acts = [];
  const r = Object.assign(Object.create(Reader.prototype), {
    narrow: {matches: true}, // Data-only Reader fixture uses the phone's fixed layout.
    sessions: { reply, note }, mode: 'reply', presentation: {}, source, dialog: { open: true },
    field: doc.createElement('textarea'), sourceBody: Object.assign(doc.createElement('article'), { root: true }), $: id => elements[id],
    selectedPassage: () => 'Quoted passage', insertText: () => {}, disarm() {}, stepTo: where => acts.push(['step', where]),
    close: () => acts.push(['close']), send: () => acts.push(['send']),
    callbacks: { admits: () => true, writes: () => true, edit: () => {}, actorName: id => id, actor: () => 'tony',
      people: () => ({ kindOf: () => undefined, everyone: [] }) },
  });
  return { r, reply, elements, acts, doc };
}
const keyOn = (target, more) => ({ key: 'Enter', metaKey: false, shiftKey: false, altKey: false, keyCode: 0, isComposing: false, repeat: false,
  target, preventDefault() {}, stopPropagation() {}, ...more });

test('a quote names the revision of the message it was taken from, 1 for a message never edited', t => {
  const edited = reader(t, { source_ref: { kind: 'message', id: 'm1' }, body: 'Quoted passage', revision: 2 });
  edited.r.quote();
  assert.deepEqual(edited.reply.draft.quotes.map(quote => quote.source), [{ kind: 'message', id: 'm1', revision: 2 }]);
  const never = reader(t, { source_ref: { kind: 'message', id: 'm1' }, body: 'Quoted passage' });
  never.r.quote();
  assert.deepEqual(never.reply.draft.quotes.map(quote => quote.source), [{ kind: 'message', id: 'm1', revision: 1 }]);
  const page = reader(t, { source_ref: { kind: 'memory', id: 'n1', revision: 4 }, body: 'Quoted passage' });
  page.r.quote();
  assert.deepEqual(page.reply.draft.quotes.map(quote => quote.source), [{ kind: 'memory', id: 'n1', revision: 4 }], 'a Notebook page\'s quote is as it was');
});

test('while the Reader edits a message, ⌘↑ and ⌘↓ do not step, ⌘Return saves the edit and not the reply, and Escape leaves the edit keeping its writing', t => {
  const { r, acts, reply } = reader(t);
  const editing = { field: document.createElement('textarea'), saves: 0, leaves: 0, save() { this.saves++; }, leave() { this.leaves++; } };
  editing.field.closest = () => editing.field;
  r.editing = editing;
  const elsewhere = { closest: () => null };
  r.key(keyOn(elsewhere, { key: 'ArrowUp', metaKey: true }));
  r.key(keyOn(elsewhere, { key: 'ArrowDown', metaKey: true }));
  assert.deepEqual(acts, [], 'no step while editing');
  r.key(keyOn(editing.field, { metaKey: true }));
  assert.equal(editing.saves, 1);
  assert.deepEqual(acts, [], 'the reply is not sent');
  r.escape();
  assert.equal(editing.leaves, 1);
  assert.deepEqual(acts, [], 'Escape does not close the Reader while editing');
  assert.equal(reply.draft.body, 'An unsent reply', 'the unsent reply is untouched');
  // Not editing, the keys are the Reader's again.
  r.editing = null;
  r.key(keyOn(elsewhere, { key: 'ArrowUp', metaKey: true }));
  assert.deepEqual(acts, [['step', 'above']]);
});

test('the Reader\'s provenance says Edited for an edited message, and nothing for one never edited', t => {
  const { r, elements } = reader(t);
  r.paintOrigin({ source_ref: { kind: 'message', id: 'm1' }, author: 'tony', body: 'x', revision: 2, edited_ms: 1700000000000 });
  assert.match(elements['reader-origin'].text, /Edited/);
  r.paintOrigin({ source_ref: { kind: 'message', id: 'm1' }, author: 'tony', body: 'x', revision: 1, edited_ms: null });
  assert.doesNotMatch(elements['reader-origin'].text, /Edited/);
});

// Core as the frozen interface says it answers message.edit, the session
// commands (message.edit_open, message.edit_draft, message.edit_close),
// view('operation') and source, for message m1 by tony. next: how the next
// command's answer goes wrong; nextOf[kind]: the same for the next command of
// that kind: 'drop' (it commits and the answer is lost), 'lost' (nothing
// reaches Core), 'busy' (Core is busy and takes nothing), or a function that
// is the answer (a promise the test settles).
const DRAFT_LIMIT = 40;
class FakeCore {
  constructor(body = 'Ship 228 tomorow') {
    this.revisions = [{ revision: 1, body }]; this.ops = new Map(); this.sent = []; this.next = null; this.nextOf = {}; this.views = [];
    this.session = null; this.sessionRevision = 0; this.changes = [];
  }
  get current() { return this.revisions.at(-1); }
  get saves() { return this.sent.filter(envelope => envelope.kind === 'message.edit'); }
  of(kind) { return this.sent.filter(envelope => envelope.kind === kind); }
  get kinds() { return this.sent.map(envelope => envelope.kind.slice('message.'.length)); }
  editElsewhere(body) { this.revisions.push({ revision: this.current.revision + 1, body }); }
  // Another device's page, through Core: it opens the session for its holder.
  openElsewhere(holder = 'h-phone') { return this.apply({ kind: 'message.edit_open', args: { holder } }); }
  receipt(envelope, status, recorded, more) {
    return { instance_id: INSTANCE, operation_id: envelope.operation_id, kind: envelope.kind, status, recorded, result: null, affected: [], ...more };
  }
  refuse(envelope, code, recorded, more = {}) {
    return this.receipt(envelope, 'rejected', recorded, { error: { code, message: `Core says ${code}`, ...more } });
  }
  moveSession(state, more = {}) {
    this.sessionRevision++; Object.assign(this.session, { state, revision: this.sessionRevision, ...more });
    this.changes.push(this.sessionRevision);
  }
  // What Core does with one envelope, as message_edit.py does it.
  apply(envelope) {
    const s = this.session, open = s?.state === 'open', args = envelope.args;
    if (envelope.kind === 'message.edit_open') {
      assert.deepEqual(Object.keys(args), ['holder']);
      const taken = open && s.holder !== args.holder;
      if (!open) this.session = { base_revision: this.current.revision, draft: this.current.body };
      this.moveSession('open', { holder: args.holder });
      const base = this.revisions.find(r => r.revision === this.session.base_revision);
      return { status: 'committed', result: { message_id: 'm1', session_revision: this.sessionRevision, holder: args.holder, taken, base_revision: base.revision,
        base_words: base.body, draft: this.session.draft, revision: this.current.revision, words: this.current.body, renewed_ms: 1, hold_ms: 120000 } };
    }
    if (envelope.kind === 'message.edit_draft') {
      assert.deepEqual(Object.keys(args).sort(), ['base_revision', 'body', 'holder']);
      if (args.body.length > DRAFT_LIMIT) return { refuse: ['BODY_TOO_LARGE', true] };
      if (!open) return { refuse: ['EDIT_CLOSED', false] };
      if (s.holder !== args.holder) return { refuse: ['EDIT_TAKEN', false] };
      if (envelope.expected.session_revision !== s.revision) return { refuse: ['REVISION_CONFLICT', true, { current_versions: { session_revision: s.revision } }] };
      this.moveSession('open', { draft: args.body, base_revision: args.base_revision });
      return { status: 'committed', result: { message_id: 'm1', session_revision: this.sessionRevision, renewed_ms: 2 } };
    }
    if (envelope.kind === 'message.edit_close') {
      assert.deepEqual(Object.keys(args), ['holder']);
      if (!open) return { status: 'committed', result: { message_id: 'm1', closed: false } };
      if (s.holder !== args.holder) return { refuse: ['EDIT_TAKEN', false] };
      this.moveSession('closed');
      return { status: 'committed', result: { message_id: 'm1', closed: true, session_revision: this.sessionRevision } };
    }
    assert.equal(envelope.kind, 'message.edit');
    assert.deepEqual(Object.keys(envelope.target), ['message_id']);
    assert.ok(Number.isSafeInteger(envelope.expected.message_revision), 'the base revision is expected');
    assert.ok(['body', 'body,holder'].includes(Object.keys(args).join()), 'args are {body} or {body, holder}');
    if (envelope.expected.message_revision !== this.current.revision) {
      return { refuse: ['REVISION_CONFLICT', true, { current_versions: { message_revision: this.current.revision } }] };
    }
    if (!args.body.trim()) return { refuse: ['EMPTY_MESSAGE', false] };
    if (args.body === this.current.body) return { refuse: ['INVALID_ARGUMENT', false] };
    const revision = this.current.revision + 1;
    this.revisions.push({ revision, body: args.body });
    const closes = open && s.holder === args.holder;
    if (closes) this.moveSession('saved');
    return { status: 'committed', result: { message_id: 'm1', revision, edited_ms: 1000 + revision, corrections: 0, session_closed: closes,
      ...(closes ? { session_revision: this.sessionRevision } : {}) } };
  }
  async command(envelope) {
    this.sent.push(copy(envelope));
    let fault = this.nextOf[envelope.kind] ?? this.next;
    if (this.nextOf[envelope.kind] !== undefined) delete this.nextOf[envelope.kind]; else this.next = null;
    if (typeof fault === 'function') return fault(envelope);
    if (fault === 'lost') throw new AttemptError('Connection interrupted.', 0, null);
    if (fault === 'busy') return this.receipt(envelope, 'retryable', false, { error: { code: 'DATABASE_BUSY', message: 'busy', retryable: true } });
    const fingerprint = JSON.stringify(envelope), held = this.ops.get(envelope.operation_id);
    if (held) return held.fingerprint === fingerprint ? held.receipt : this.refuse(envelope, 'OPERATION_PAYLOAD_MISMATCH', false);
    const done = this.apply(envelope);
    const receipt = done.refuse ? this.refuse(envelope, done.refuse[0], done.refuse[1], done.refuse[2]) :
      this.receipt(envelope, done.status, true, { result: done.result, affected: [{ kind: 'message', id: 'm1', version: this.current.revision }] });
    if (!done.refuse || done.refuse[1]) this.ops.set(envelope.operation_id, { fingerprint, receipt });
    if (fault === 'drop') throw new AttemptError('Connection interrupted.', 0, null);
    return receipt;
  }
  async view(name, args) {
    this.views.push(name);
    if (name !== 'operation') throw Error('unexpected view ' + name);
    return this.ops.get(args.operation_id)?.receipt ?? { instance_id: INSTANCE, operation_id: args.operation_id, status: 'unknown', recorded: false };
  }
}
// The device copy, as messageEditStore keeps it; at: what it held when each command left.
function deviceStore(core) {
  const store = { held: null, deleted: 0, closed: false, at: [] };
  Object.assign(store, { get: async () => copy(store.held), put: async value => { store.held = copy(value); }, delete: async () => { store.held = null; store.deleted++; },
    close: () => { store.closed = true; } });
  const command = core.command.bind(core);
  core.command = async envelope => { store.at.push(copy(store.held)); return command(envelope); };
  return store;
}
// A clock the test moves: timers fire when it passes their time, in order, and never otherwise.
class FakeTimers {
  constructor() { this.time = 0; this.due = new Map(); this.id = 0; }
  now() { return this.time; }
  setTimeout(fn, ms) { this.due.set(++this.id, { at: this.time + ms, fn }); return this.id; }
  clearTimeout(id) { this.due.delete(id); }
  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const [id, next] = [...this.due].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0] ?? [];
      if (!next) break;
      this.due.delete(id); this.time = next.at; next.fn();
      await settle();
    }
    this.time = end; await settle();
  }
}
const settle = async () => { for (let n = 0; n < 20; n++) await new Promise(resolve => setImmediate(resolve)); };
const BOOT = { instance_id: INSTANCE, actor: 'tony', authority: { authority_id: 'a', authority_epoch: 'e' } };
function writer(core = new FakeCore(), store = deviceStore(core), message = { id: 'm1', revision: 1, body: core.current.body, attachments: [] },
  timers = new FakeTimers()) {
  const w = new MessageEditWriting({ message, bootstrap: BOOT, api: core, store, timers, read: async () => copy(core.current) });
  return { w, core, store, timers };
}
// Edit opened as the page opens it: the device row read, the session taken, a kept Save resumed.
async function opened(...args) {
  const made = writer(...args);
  await made.w.open();
  await settle();
  return made;
}

test('edit opt-out is device-only and survives abandoning words Core already kept', async () => {
  const { w, core, store } = await opened();
  const scout = { id: 'scout', name: 'Scout', kind: 'agent' };
  w.members = [scout, { id: 'reader', kind: 'human' }];
  w.edit('New words @scout @reader');
  assert.deepEqual(w.envelope().args.asks, ['scout']);
  await w.toggleAsk();
  assert.equal(Object.hasOwn(w.envelope().args, 'asks'), false);
  await w.flushDraft();
  assert.equal(w.value, w.kept);
  const second = writer(core, deviceStore(core));
  second.w.members = [scout];
  second.w.value = w.value;
  assert.deepEqual(second.w.envelope().args.asks, ['scout']);
  await w.abandon();
  assert.equal(store.held.doNotAsk, true);
  assert.equal(Object.hasOwn(store.held, 'value'), false);
  const returned = writer(core, store);
  await returned.w.load();
  assert.equal(returned.w.doNotAsk, true);
});

test('an edit rebuilds mention choices against the newer words and earlier asks on conflict', async () => {
  const { w } = writer();
  w.members = ['scout', 'keeper', 'writer'].map(id => ({ id, kind: 'agent' }));
  w.message.addressees = ['scout'];
  w.value = 'New words @scout @keeper @writer';
  assert.deepEqual(w.envelope().args.asks, ['keeper', 'writer']);
  w.conflict = { revision: 2, body: 'Words @keeper', added_edit_asks: ['writer'] };
  assert.deepEqual(w.newAgents, []);
  w.conflict.body = null;
  assert.deepEqual(w.newAgents, []);
});
// A command whose answer the test gives: answer() lets it through Core, lose() drops it unanswered.
function heldBack(core) {
  let release;
  const command = FakeCore.prototype.command;
  const gate = envelope => new Promise((resolve, reject) => {
    release = { answer: () => { core.sent.pop(); resolve(command.call(core, envelope)); }, lose: () => reject(new AttemptError('Connection interrupted.', 0, null)) };
  });
  return { gate, get release() { return release; } };
}

test('opening Edit takes the session before anything shows: one edit_open with this device\'s holder, kept on the device first', async () => {
  const { w, core, store } = await opened();
  assert.deepEqual(core.kinds, ['edit_open']);
  assert.equal(typeof w.holder, 'string');
  assert.equal(store.at[0]?.holder, w.holder, 'the holder was on the device before edit_open left');
  assert.deepEqual(core.sent[0].args, { holder: w.holder });
  assert.equal(core.session.state, 'open');
  assert.equal(w.sessionRevision, 1); assert.equal(w.kept, 'Ship 228 tomorow'); assert.equal(w.value, 'Ship 228 tomorow');
  assert.equal(store.held.holder, w.holder, 'the row stays while the edit is unended, clean or not');
});

test('Edit could not start: refused, busy or unanswered, nothing opens, the Reader says why, and the row is left as it was', async () => {
  for (const [fault, words] of [[env => ({ instance_id: INSTANCE, operation_id: env.operation_id, kind: env.kind, status: 'rejected', recorded: true,
    error: { code: 'OUTCOME_REACHED', message: 'Field was reached; its topics are kept to read.' } }), 'Field was reached; its topics are kept to read.'],
  ['busy', 'Theseus was busy'], ['lost', 'Theseus did not answer']]) {
    const { w, core, store } = writer();
    store.held = { v: 1, binding: w.binding, base: { revision: 1, body: 'Ship 228 tomorow' }, value: 'Half typed', pending: null, conflict: null,
      holder: 'h-kept', session_revision: 3, kept: 'Ship 228 tomorow', closing: null };
    const before = copy(store.held);
    core.nextOf['message.edit_open'] = fault;
    await assert.rejects(w.open(), error => error.message === `Edit could not start: ${words}`);
    assert.deepEqual(core.kinds, ['edit_open'], 'nothing else is sent');
    assert.equal(core.sent[0].args.holder, 'h-kept', 'the holder kept on the device goes');
    assert.deepEqual(store.held, before, 'the row is untouched');
    assert.equal(w.started, false);
    w.edit('More'); await settle();
    assert.deepEqual(core.kinds, ['edit_open'], 'no draft save goes from an edit that never opened');
  }
});

test('the field opens on Core\'s draft, or on this device\'s own words, which become the draft at once', async () => {
  // Core's draft: another device saved a draft on base 1, and this device has nothing kept.
  const core = new FakeCore();
  core.openElsewhere();
  core.apply({ kind: 'message.edit_draft', expected: { session_revision: 1 }, args: { holder: 'h-phone', body: 'Phone draft', base_revision: 1 } });
  const { w } = await opened(core);
  assert.equal(w.value, 'Phone draft'); assert.equal(w.kept, 'Phone draft'); assert.deepEqual(w.base, { revision: 1, body: 'Ship 228 tomorow' });
  assert.deepEqual(core.kinds, ['edit_open'], 'Core\'s own draft is not saved again');
  // Device words Core never confirmed, other than its draft: they open, and one draft save of them goes at once.
  const other = new FakeCore();
  const mine = writer(other);
  mine.store.held = { v: 1, binding: mine.w.binding, base: { revision: 1, body: 'Ship 228 tomorow' }, value: 'Laptop words', pending: null, conflict: null,
    holder: 'h-laptop', session_revision: 1, kept: 'Ship 228 tomorow', closing: null };
  await mine.w.open(); await settle();
  assert.equal(mine.w.value, 'Laptop words');
  assert.deepEqual(other.kinds, ['edit_open', 'edit_draft']);
  assert.deepEqual(other.sent[1].args, { holder: 'h-laptop', body: 'Laptop words', base_revision: 1 });
  assert.equal(other.sent[1].expected.session_revision, 1, 'on the session revision edit_open answered');
  assert.equal(mine.w.kept, 'Laptop words');
  // Clean device words (Core confirmed them, and they are the base's): Core's draft, with no save.
  const clean = writer(new FakeCore());
  clean.store.held = { v: 1, binding: clean.w.binding, base: { revision: 1, body: 'Ship 228 tomorow' }, value: 'Ship 228 tomorow', pending: null, conflict: null,
    holder: 'h-laptop', session_revision: 1, kept: 'Ship 228 tomorow', closing: null };
  await clean.w.open(); await settle();
  assert.deepEqual(clean.core.kinds, ['edit_open']);
});

test('a slice-1 row, with no holder, opens on its words as unconfirmed, and they become the draft', async () => {
  const { w, core, store } = writer();
  store.held = { v: 1, binding: w.binding, base: { revision: 1, body: 'Ship 228 tomorow' }, value: 'Kept by slice 1', pending: null, conflict: null };
  await w.open(); await settle();
  assert.equal(w.value, 'Kept by slice 1');
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft']);
  assert.equal(core.session.draft, 'Kept by slice 1');
  assert.equal(typeof store.held.holder, 'string', 'it was given a holder');
});

test('draft saves: debounced 450 ms idle, 2 s at most, on the session revision; the receipt keeps the words and the status reads Kept', async t => {
  const doc = withDocument(t);
  const { w, core, timers } = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
  w.edit('Ship 228 tomorrow');
  assert.equal(view.status.textContent, SAY.kept, 'on this device until Core confirms them');
  await timers.advance(449);
  assert.deepEqual(core.kinds, ['edit_open'], 'nothing before the idle delay');
  await timers.advance(1);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft']);
  assert.deepEqual(core.sent[1].expected.session_revision, 1);
  assert.equal(w.kept, 'Ship 228 tomorrow'); assert.equal(w.sessionRevision, 2);
  assert.equal(view.status.textContent, SAY.confirmed);
  // Typing without a pause: one save at the 2-second maximum.
  for (let n = 0; n < 8; n++) { w.edit('Ship 228 tomorrow' + '!'.repeat(n + 1)); await timers.advance(300); }
  assert.deepEqual(core.of('message.edit_draft').length, 2, 'one more, at 2 s');
  assert.equal(core.of('message.edit_draft')[1].expected.session_revision, 2);
});

test('a key, a press or the focus in the field renews the hold once a quarter of it has passed, and not sooner', async t => {
  const doc = withDocument(t);
  for (const name of ['keydown', 'focus', 'pointerdown']) {
    const { w, core, timers } = await opened();
    const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
    assert.equal(typeof view.field.listeners[name], 'function', `${name}: the field listens for it`);
    view.field.listeners[name]();
    assert.deepEqual(core.kinds, ['edit_open'], `${name}: not yet`);
    await timers.advance(30000);
    view.field.listeners[name](); await settle();
    assert.deepEqual(core.kinds, ['edit_open', 'edit_draft'], `${name}: renewed`);
  }
});

test('a draft save with no answer goes again under its own operation, and Core answers what it recorded', async () => {
  const { w, core, timers } = await opened();
  core.nextOf['message.edit_draft'] = 'drop';
  w.edit('Ship 228 tomorrow'); await timers.advance(450);
  assert.equal(w.kept, 'Ship 228 tomorow', 'not confirmed');
  w.edit('Ship 228 tomorrow.'); await timers.advance(450);
  const drafts = core.of('message.edit_draft');
  assert.equal(drafts.length, 2);
  assert.deepEqual(drafts[1], drafts[0], 'the lost one goes again, the same');
  assert.equal(w.kept, 'Ship 228 tomorrow');
  await timers.advance(449);
  assert.equal(core.of('message.edit_draft').length, 2, 'the newer words wait for the debounce');
  await timers.advance(1);
  assert.equal(core.of('message.edit_draft').length, 3, 'and then go, the words typed since the lost save');
  assert.equal(core.of('message.edit_draft')[2].args.body, 'Ship 228 tomorrow.');
  assert.notEqual(core.of('message.edit_draft')[2].operation_id, drafts[0].operation_id, 'under a new operation');
  assert.equal(w.kept, 'Ship 228 tomorrow.');
  await timers.advance(5000);
  assert.equal(core.of('message.edit_draft').length, 3, 'and nothing more while the words stay');
});

test('draft refusals: EDIT_CLOSED stops them, BODY_TOO_LARGE pauses them until the words fit, FORBIDDEN makes the edit read-only', async t => {
  const doc = withDocument(t);
  const closed = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: closed.w, doc });
  closed.core.session.state = 'closed';
  closed.w.edit('After a close elsewhere'); await closed.timers.advance(450);
  assert.equal(closed.w.draftClosed, true);
  assert.equal(view.status.textContent, SAY.kept, 'Kept on this device');
  closed.w.edit('More words'); await closed.timers.advance(2000);
  assert.equal(closed.core.of('message.edit_draft').length, 1, 'no more draft saves');
  await closed.w.save();
  assert.equal(closed.w.state, 'saved', 'Save still commits by revision');
  const long = await opened();
  long.w.edit('x'.repeat(DRAFT_LIMIT + 5)); await long.timers.advance(450);
  assert.equal(long.w.state, 'refused'); assert.equal(long.w.error, 'Not saved: too long');
  assert.equal(long.w.value, 'x'.repeat(DRAFT_LIMIT + 5), 'the words stay');
  long.w.edit('x'.repeat(DRAFT_LIMIT + 6)); await long.timers.advance(450);
  assert.equal(long.core.of('message.edit_draft').length, 1, 'paused while the words do not fit');
  long.w.edit('Short again'); await long.timers.advance(450);
  const drafts = long.core.of('message.edit_draft');
  assert.equal(drafts.length, 2); assert.notEqual(drafts[1].operation_id, drafts[0].operation_id, 'a new operation');
  assert.equal(long.w.kept, 'Short again'); assert.equal(long.w.state, 'editing');
  const forbidden = await opened();
  forbidden.core.nextOf['message.edit_draft'] = env => forbidden.core.refuse(env, 'FORBIDDEN', true);
  forbidden.w.edit('Late words'); await forbidden.timers.advance(450);
  assert.equal(forbidden.w.readOnly, true); assert.equal(forbidden.w.state, 'refused'); assert.equal(forbidden.w.value, 'Late words');
  assert.equal(forbidden.w.edit('More'), false);
  await forbidden.w.cancel();
  assert.deepEqual(forbidden.core.kinds, ['edit_open', 'edit_draft', 'edit_close'], 'the read-only Cancel closes the session once');
});

test('a draft save\'s own edit_session change, read while its answer is being kept on the device, is not another device', async () => {
  const { w, core, store, timers } = await opened();
  w.edit('Ship 228 tomorrow'); await settle();
  let release = null;
  const put = store.put;
  store.put = value => new Promise(done => { release = () => done(put(value)); });
  await timers.advance(450);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft']);
  assert.equal(typeof release, 'function', 'the draft save\'s answer waits on the device write');
  w.sessionChanged(core.sessionRevision);
  assert.equal(w.elsewhere, false, 'the change is the page\'s own draft save');
  release(); await settle();
  assert.equal(w.elsewhere, false); assert.equal(w.kept, 'Ship 228 tomorrow');
  w.sessionChanged(core.sessionRevision + 1);
  assert.equal(w.elsewhere, true, 'a change above it is another device');
});

test('a draft save that meets REVISION_CONFLICT on the session revision goes once more, on the current one, as a new operation', async () => {
  const { w, core, timers } = await opened();
  core.sessionRevision++; core.session.revision = core.sessionRevision;
  w.edit('Ship 228 tomorrow'); await timers.advance(450);
  const drafts = core.of('message.edit_draft');
  assert.equal(drafts.length, 2);
  assert.equal(drafts[1].expected.session_revision, 2); assert.notEqual(drafts[1].operation_id, drafts[0].operation_id);
  assert.equal(w.kept, 'Ship 228 tomorrow');
  // Twice in a row: it stops after the once.
  let refusals = 0;
  core.command = (send => async env => {
    if (env.kind !== 'message.edit_draft' || refusals === 2) return send(env);
    refusals++; core.sent.push(copy(env));
    return core.refuse(env, 'REVISION_CONFLICT', true, { current_versions: { session_revision: 9 } });
  })(core.command);
  w.edit('Ship 228 tomorrow!'); await timers.advance(450);
  assert.equal(core.of('message.edit_draft').length, 4, 'the refused one and its one resend, no more');
  assert.equal(w.sessionRevision, 9); assert.equal(w.kept, 'Ship 228 tomorrow');
});

test('Save waits only for a draft save in flight until that request returns, never on the debounce', async () => {
  const { w, core, timers } = await opened();
  const held = heldBack(core);
  core.nextOf['message.edit_draft'] = held.gate;
  w.edit('Ship 228 tomorrow'); await timers.advance(450);
  w.edit('Ship 228 tomorrow!');
  const saving = w.save(); await settle();
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft'], 'the Save waits for the draft request out');
  held.release.lose(); await saving;
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft', 'edit'], 'and goes once it returned with no answer');
  assert.equal(w.state, 'saved'); assert.equal(core.session.state, 'saved', 'the holder\'s Save closed the session');
  await timers.advance(5000);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft', 'edit'], 'the debounced save never goes after the Save, nor any close');
});

// While a Save is pending its own answer decides what the person sees: a draft save's answer, whatever it is and
// whenever it comes, never paints over Saving… or the busy state's Try again, and a settled refusal leaves the
// field editable. With no Save pending, a draft's answer shows as before.
const LONG = 'x'.repeat(DRAFT_LIMIT + 5);
const shownOf = view => ({ state: view.host.dataset.state, status: view.status.textContent, readOnly: view.field.readOnly, save: view.save.disabled,
  cancel: view.cancel.disabled, retry: !view.retry.hidden, here: !view.here.hidden, value: view.field.value });
const SAVING_SHOWN = { state: 'saving', status: SAY.saving, readOnly: true, save: true, cancel: true, retry: false, here: false, value: LONG };
const TOO_LONG_SHOWN = { state: 'refused', status: 'Not saved: too long', readOnly: false, save: false, cancel: false, retry: false, here: false, value: LONG };
// Each answer a draft save can get, given to the held request: refused (too long, read-only, taken, closed), stale,
// accepted, busy, and none at all.
const DRAFT_ANSWERS = {
  'refused too long': (core, env, resolve) => resolve(core.refuse(env, 'BODY_TOO_LARGE', true)),
  'refused read-only': (core, env, resolve) => resolve(core.refuse(env, 'FORBIDDEN', true)),
  'refused taken': (core, env, resolve) => resolve(core.refuse(env, 'EDIT_TAKEN', false)),
  'refused closed': (core, env, resolve) => resolve(core.refuse(env, 'EDIT_CLOSED', false)),
  'stale': (core, env, resolve) => resolve(core.refuse(env, 'REVISION_CONFLICT', true, { current_versions: { session_revision: core.sessionRevision + 1 } })),
  'accepted': (core, env, resolve) => resolve(core.receipt(env, 'committed', true, { result: { message_id: 'm1', session_revision: core.sessionRevision, renewed_ms: 2 } })),
  'busy': (core, env, resolve) => resolve(core.receipt(env, 'retryable', false, { error: { code: 'DATABASE_BUSY', message: 'busy', retryable: true } })),
  'failed': (core, env, resolve, reject) => reject(new AttemptError('Connection interrupted.', 0, null)),
};
// The next command of a kind waits for the test: answer(fn) gives it fn's answer.
function holdNext(core, kind) {
  const held = { answer: null, sent: null };
  core.nextOf[kind] = env => new Promise((resolve, reject) => { held.sent = env; held.answer = how => how(core, env, resolve, reject); });
  return held;
}
const tooLongSave = (core, env, resolve) => resolve(core.refuse(env, 'BODY_TOO_LARGE', true));
// Every paint of the view from now on, as the person would see it.
function paints(view, w) {
  const seen = [], paint = w.changed;
  w.changed = writing => { paint(writing); seen.push(shownOf(view)); };
  return seen;
}
// From Save on, only the two consistent pairs show, in the Save's own order: Saving… with the field read only, then
// its answer, Not saved: too long with the field editable; nothing in between, and never back.
function savingThenTooLong(seen) {
  const kinds = seen.map(shown => (isDeepStrictEqual(shown, SAVING_SHOWN) ? 'saving' : isDeepStrictEqual(shown, TOO_LONG_SHOWN) ? 'too long' : shown));
  const order = kinds.filter((kind, i) => kind !== kinds[i - 1]);
  assert.deepEqual(order, ['saving', 'too long'], 'each paint from Save on is Saving… until the Save\'s answer, then Not saved: too long');
}

test('a draft save answered while the Save is out changes nothing the person sees; the Save\'s own answer decides', async t => {
  for (const [name, answer] of Object.entries(DRAFT_ANSWERS)) {
    await t.test(name, async () => {
      const doc = miniDocument();
      const { w, core, timers } = await opened();
      const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
      const draft = holdNext(core, 'message.edit_draft');
      view.field.value = LONG; view.field.listeners.input();
      await timers.advance(450);
      assert.equal(draft.sent?.args.body, LONG, 'the draft save is out');
      const save = holdNext(core, 'message.edit');
      const seen = paints(view, w);
      const saving = view.save.onclick(); await settle();
      assert.deepEqual(shownOf(view), SAVING_SHOWN, 'Save pressed: Saving…, the field reads only');
      draft.answer(answer); await settle();
      assert.deepEqual(shownOf(view), SAVING_SHOWN, `the draft ${name} while the Save is out: still Saving…, nothing says Not saved`);
      assert.equal(save.sent?.args.body, LONG, 'the Save went once the draft request returned');
      assert.deepEqual(shownOf(view), SAVING_SHOWN, 'and stays Saving… while the Save is held');
      save.answer(tooLongSave); await saving; await settle();
      assert.deepEqual(shownOf(view), TOO_LONG_SHOWN, 'the Save\'s refusal: Not saved: too long, the field editable');
      assert.equal(w.readOnly, false); assert.equal(w.pending, null);
      assert.equal(core.of('message.edit_draft').length, 1, 'no draft save went after Save was pressed: the Save carries the words');
      savingThenTooLong(seen);
    });
  }
});

test('a Save pressed after a draft was refused shows Saving… at once, while its envelope is still being kept on the device', async () => {
  const doc = miniDocument();
  const { w, core, store, timers } = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
  view.field.value = LONG; view.field.listeners.input();
  await timers.advance(450);
  assert.deepEqual(shownOf(view), TOO_LONG_SHOWN, 'the draft refused before the tap: Not saved: too long, editable');
  let release = null;
  const put = store.put;
  store.put = value => new Promise(done => { release = () => { store.put = put; done(put(value)); }; });
  const save = holdNext(core, 'message.edit');
  const seen = paints(view, w);
  const saving = view.save.onclick(); await settle();
  assert.equal(typeof release, 'function', 'the frozen envelope is still being kept on the device');
  assert.equal(save.sent, null, 'nothing has left');
  assert.deepEqual(shownOf(view), SAVING_SHOWN, 'Save pressed: Saving… at once, whatever the draft said; never read-only under Not saved');
  release(); await settle();
  assert.deepEqual(shownOf(view), SAVING_SHOWN, 'the Save out: Saving…');
  save.answer(tooLongSave); await saving; await settle();
  assert.deepEqual(shownOf(view), TOO_LONG_SHOWN, 'the Save\'s refusal: Not saved: too long, the field editable');
  savingThenTooLong(seen);
});

test('a draft save sent while a busy Save waits for Try again, refused, leaves busy and Try again as they were', async () => {
  const doc = miniDocument();
  const { w, core, timers } = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
  core.nextOf['message.edit_draft'] = 'busy';
  view.field.value = LONG; view.field.listeners.input();
  await timers.advance(450);
  core.nextOf['message.edit'] = 'busy';
  await view.save.onclick(); await settle();
  const busy = { state: 'busy', status: SAY.busy, readOnly: true, save: true, cancel: false, retry: true, here: false, value: LONG };
  assert.deepEqual(shownOf(view), busy, 'busy: Try again');
  const draft = holdNext(core, 'message.edit_draft');
  await timers.advance(30000);
  assert.equal(w.touch(), true, 'a touch renews the hold with a draft save'); await settle();
  assert.ok(draft.sent, 'the renewal is out');
  draft.answer(DRAFT_ANSWERS['refused too long']); await settle();
  assert.deepEqual(shownOf(view), busy, 'the renewal refused: still busy, Try again offered');
});

test('a draft save sent while a Save waited for Try again, answered after Try again found the Save refused, leaves the refusal shown', async () => {
  const doc = miniDocument();
  const { w, core, timers } = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
  core.nextOf['message.edit_draft'] = 'busy';
  view.field.value = LONG; view.field.listeners.input();
  await timers.advance(450);
  // Core records the Save's refusal and its answer is lost: uncertain.
  core.nextOf['message.edit'] = env => {
    core.ops.set(env.operation_id, { fingerprint: JSON.stringify(env), receipt: core.refuse(env, 'BODY_TOO_LARGE', true) });
    throw new AttemptError('Connection interrupted.', 0, null);
  };
  await view.save.onclick(); await settle();
  assert.equal(view.status.textContent, SAY.uncertain);
  const draft = holdNext(core, 'message.edit_draft');
  await timers.advance(30000);
  assert.equal(w.touch(), true); await settle();
  assert.ok(draft.sent, 'a renewal went while the Save waited for Try again');
  const retried = view.retry.onclick(); await settle();
  assert.deepEqual(shownOf(view), TOO_LONG_SHOWN, 'Try again: Core recorded the Save refused, too long');
  draft.answer(DRAFT_ANSWERS.accepted); await settle(); await retried;
  assert.deepEqual(shownOf(view), TOO_LONG_SHOWN, 'the renewal accepted afterwards: the Save\'s refusal still shows');
});

test('a draft save answered after Cancel ended the edit leaves it ended', async () => {
  const ended = [];
  const doc = miniDocument();
  const { w, core, timers } = await opened();
  new MessageEdit({ host: doc.createElement('div'), writing: w, done: state => ended.push(state), doc });
  const draft = holdNext(core, 'message.edit_draft');
  w.edit(LONG); await timers.advance(450);
  assert.ok(draft.sent, 'the draft save is out');
  assert.equal(await w.cancel(), true); await settle();
  assert.equal(w.state, 'cancelled'); assert.deepEqual(ended, ['cancelled']);
  draft.answer(DRAFT_ANSWERS['refused too long']); await settle();
  assert.equal(w.state, 'cancelled', 'the late refusal does not reopen the ended edit'); assert.equal(w.error, null);
});

test('with no Save out, a draft save\'s answer shows as it did: too long, read-only, taken', async () => {
  const doc = miniDocument();
  const long = await opened();
  const longView = new MessageEdit({ host: doc.createElement('div'), writing: long.w, doc });
  longView.field.value = LONG; longView.field.listeners.input();
  await long.timers.advance(450);
  assert.deepEqual(shownOf(longView), TOO_LONG_SHOWN, 'too long: Not saved: too long, the field editable');
  const forbidden = await opened();
  const forbiddenView = new MessageEdit({ host: doc.createElement('div'), writing: forbidden.w, doc });
  forbidden.core.nextOf['message.edit_draft'] = env => forbidden.core.refuse(env, 'FORBIDDEN', true);
  forbiddenView.field.value = 'Late words'; forbiddenView.field.listeners.input();
  await forbidden.timers.advance(450);
  assert.equal(forbiddenView.status.textContent, 'Not saved: Core says FORBIDDEN');
  assert.equal(forbiddenView.field.readOnly, true, 'read-only: the field reads only'); assert.equal(forbiddenView.save.disabled, true);
  const taken = await opened();
  const takenView = new MessageEdit({ host: doc.createElement('div'), writing: taken.w, doc });
  taken.core.nextOf['message.edit_draft'] = env => taken.core.refuse(env, 'EDIT_TAKEN', false);
  takenView.field.value = 'Words here'; takenView.field.listeners.input();
  await taken.timers.advance(450);
  assert.equal(takenView.status.textContent, SAY.elsewhere); assert.equal(takenView.here.hidden, false, 'taken: Edit here');
});

test('renewal: a touch 30 s after Core last renewed sends one draft save at once; one sooner sends none; one with a save scheduled sends one', async () => {
  const { w, core, timers } = await opened();
  await timers.advance(29999);
  assert.equal(w.touch(), false); assert.deepEqual(core.kinds, ['edit_open']);
  await timers.advance(1);
  assert.equal(w.touch(), true); await settle();
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft']);
  assert.equal(core.sent[1].args.body, 'Ship 228 tomorow', 'the current words, unchanged');
  await timers.advance(10000);
  assert.equal(w.touch(), false, 'within 30 s of that renewal');
  await timers.advance(20000);
  w.edit('Ship 228 tomorrow');
  assert.equal(w.touch(), true); await settle();
  await timers.advance(3000);
  assert.equal(core.of('message.edit_draft').length, 2, 'the scheduled save was folded into the renewal');
  assert.equal(core.of('message.edit_draft')[1].args.body, 'Ship 228 tomorrow');
});

test('saved: the frozen envelope, with the holder, is on the device before it is sent; the holder\'s Save closes the session and sends no close', async () => {
  const { w, core, store } = await opened();
  w.edit('Ship 228 tomorrow');
  await w.save();
  const [save] = core.saves, at = store.at[core.sent.indexOf(core.sent.find(e => e.kind === 'message.edit'))];
  assert.deepEqual(at.pending, save, 'the envelope was journaled before it left');
  assert.deepEqual(save.args, { body: 'Ship 228 tomorrow', holder: w.holder });
  assert.equal(save.expected.message_revision, 1, 'on the base revision fixed when Edit opened');
  assert.equal(w.state, 'saved'); assert.equal(w.result.revision, 2); assert.equal(store.held, null, 'the journal is cleared');
  assert.deepEqual(core.kinds, ['edit_open', 'edit'], 'no close: Core closed it');
});

test('a close slow to answer: Save and Cancel go off at once, nothing more is sent, and the edit ends when it answers', async t => {
  const doc = withDocument(t);
  const { w, core } = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
  w.edit('Half a thought'); await settle();
  assert.equal(view.cancel.disabled, false); assert.equal(view.save.disabled, false);
  const held = heldBack(core);
  core.nextOf['message.edit_close'] = held.gate;
  const ending = w.cancel(); await settle();
  assert.deepEqual(core.kinds, ['edit_open', 'edit_close']);
  assert.equal(w.state, 'editing', 'the close has not answered');
  assert.deepEqual([view.cancel.disabled, view.save.disabled], [true, true], 'Save and Cancel are off while the close is out');
  assert.equal(await w.cancel(), false); assert.equal(await w.save(), null);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_close'], 'a second Cancel or a Save sends nothing');
  held.release.answer(); await ending;
  assert.equal(w.state, 'cancelled'); assert.equal(core.session.state, 'closed');
});

test('every ending sends one close: Cancel, unchanged, Use saved, and a Save that left the session open', async () => {
  const cancelled = await opened();
  cancelled.w.edit('Half a thought');
  await cancelled.w.cancel();
  assert.equal(cancelled.w.state, 'cancelled'); assert.equal(cancelled.store.held, null);
  assert.deepEqual(cancelled.core.kinds, ['edit_open', 'edit_close']); assert.equal(cancelled.core.session.state, 'closed');
  const same = await opened();
  same.w.edit('Ship 228 tomorrow'); same.w.edit('Ship 228 tomorow');
  await same.w.save();
  assert.equal(same.w.state, 'unchanged'); assert.deepEqual(same.core.kinds, ['edit_open', 'edit_close']);
  const theirs = await opened();
  theirs.w.edit('My words'); theirs.core.editElsewhere('Their words');
  await theirs.w.save(); await theirs.w.resolve(false);
  assert.equal(theirs.w.state, 'discarded'); assert.deepEqual(theirs.core.kinds, ['edit_open', 'edit', 'edit_close']);
  assert.equal(theirs.store.held, null); assert.equal(theirs.core.current.body, 'Their words');
  // A receipt that says the session stayed open (Core closed none: here, a session another page reopened between).
  const left = await opened();
  left.core.nextOf['message.edit'] = async env => {
    const receipt = await FakeCore.prototype.command.call(left.core, env); left.core.sent.pop();
    return { ...receipt, result: { ...receipt.result, session_closed: false } };
  };
  left.w.edit('Ship 228 tomorrow'); await left.w.save();
  assert.equal(left.w.state, 'saved'); assert.deepEqual(left.core.kinds, ['edit_open', 'edit', 'edit_close']);
});

test('conflict: Save mine sends a new operation on the new base and the session closes with it', async () => {
  const mine = await opened();
  mine.w.edit('My words');
  mine.core.editElsewhere('Their words');
  await mine.w.save();
  assert.equal(mine.w.state, 'conflict');
  assert.deepEqual(mine.w.conflict, { revision: 2, body: 'Their words' });
  assert.equal(mine.w.value, 'My words', 'the words are kept');
  await mine.w.resolve(true);
  assert.equal(mine.core.saves.length, 2);
  assert.notEqual(mine.core.saves[1].operation_id, mine.core.saves[0].operation_id, 'a new operation');
  assert.equal(mine.core.saves[1].expected.message_revision, 2, 'on the newer base');
  assert.equal(mine.w.state, 'saved'); assert.equal(mine.core.current.body, 'My words');
  assert.equal(mine.core.of('message.edit_close').length, 0);
});

test('uncertain: no answer; Try again asks Core what it recorded first, and only an operation it does not know is sent again, the same', async () => {
  const committed = await opened();
  committed.w.edit('Ship 228 tomorrow');
  committed.core.nextOf['message.edit'] = 'drop';
  await committed.w.save();
  assert.equal(committed.w.state, 'uncertain');
  assert.ok(committed.store.held.pending, 'the envelope stays on the device');
  await committed.w.retry();
  assert.deepEqual(committed.core.views, ['operation'], 'Core is asked first');
  assert.equal(committed.core.saves.length, 1, 'and its recorded receipt is taken without sending again');
  assert.equal(committed.w.state, 'saved'); assert.equal(committed.core.revisions.length, 2, 'one revision 2');
  const lost = await opened();
  lost.w.edit('Ship 228 tomorrow');
  lost.core.nextOf['message.edit'] = 'lost';
  await lost.w.save();
  assert.equal(lost.w.state, 'uncertain');
  await lost.w.retry();
  assert.deepEqual(lost.core.views, ['operation']);
  assert.equal(lost.core.saves.length, 2);
  assert.deepEqual(lost.core.saves[1], lost.core.saves[0], 'the same journaled envelope goes again');
  assert.equal(lost.w.state, 'saved');
});

test('a reload while saving replays the journaled Save byte for byte, then sends one close: one revision, and the session is not open', async () => {
  // The Save never reached Core: it goes again as it was made, and then one close.
  const first = await opened();
  first.w.edit('Ship 228 tomorrow');
  first.core.nextOf['message.edit'] = 'lost';
  await first.w.save();
  first.w.close();
  const again = await opened(first.core, first.store);
  assert.equal(again.w.state, 'saved');
  assert.equal(first.core.revisions.length, 2, 'one revision 2');
  assert.equal(first.core.saves.length, 2); assert.deepEqual(first.core.saves[1], first.core.saves[0], 'byte for byte');
  assert.deepEqual(first.core.kinds, ['edit_open', 'edit', 'edit_open', 'edit', 'edit_close'], 'then one close');
  assert.notEqual(first.core.session.state, 'open'); assert.equal(first.store.held, null);
  // The Save committed and its answer was lost: the reload's edit_open opened a new session, as the first Save closed
  // the old one, which the recorded receipt cannot say; Core's receipt is taken, and the close ends the new session.
  const dropped = await opened();
  dropped.w.edit('Ship 228 tomorrow');
  dropped.core.nextOf['message.edit'] = 'drop';
  await dropped.w.save();
  dropped.w.close();
  const back = await opened(dropped.core, dropped.store);
  assert.equal(back.w.state, 'saved'); assert.deepEqual(dropped.core.views, ['operation']);
  assert.deepEqual(dropped.core.kinds, ['edit_open', 'edit', 'edit_open', 'edit_close']);
  assert.equal(dropped.core.session.state, 'closed', 'the session the reload opened is not left holding');
  // A slice-1 envelope journaled before this release ({body} alone) replays the same way, and is followed by one close.
  const old = writer();
  const envelope = { v: 1, instance_id: INSTANCE, operation_id: 'op-slice-1', kind: 'message.edit', target: { message_id: 'm1' },
    expected: { authority: { authority_id: 'a', authority_epoch: 'e' }, message_revision: 1 }, args: { body: 'Saved by slice 1' } };
  old.store.held = { v: 1, binding: old.w.binding, base: { revision: 1, body: 'Ship 228 tomorow' }, value: 'Saved by slice 1', pending: envelope, conflict: null };
  await old.w.open(); await settle();
  assert.deepEqual(old.core.saves, [envelope], 'replayed unchanged, with {body} only');
  assert.deepEqual(old.core.kinds, ['edit_open', 'edit', 'edit_close']);
  assert.equal(old.w.state, 'saved'); assert.equal(old.core.session.state, 'closed');
});

test('recovery checks the original save, sends the journaled bytes once if missing, and takes a recorded receipt without sending', async () => {
  for (const fault of ['lost', 'drop']) {
    const { w, core, store } = await opened();
    w.edit('Kept through the reload');
    core.nextOf['message.edit'] = fault;
    await w.save();
    const sent = copy(store.held.pending);
    await w.close();
    const reloaded = writer(core, store).w;
    const result = await reloaded.recover(sent.operation_id, { current: () => true, canSend: () => fault === 'lost' });
    assert.deepEqual(result, { state: 'saved', revision: 2 });
    assert.deepEqual(core.views, ['operation']);
    assert.equal(core.revisions.length, 2);
    assert.deepEqual(core.saves, fault === 'lost' ? [sent, sent] : [sent]);
    assert.equal(core.of('message.edit_open').length, 1, 'recovery did not open an editor');
    assert.equal(store.held, null);
  }
});

test('recovery keeps an unresolved save on the device when the visible revision moved or its retry failed', async () => {
  const { w, core, store } = await opened();
  w.edit('Still kept on this device');
  core.nextOf['message.edit'] = 'lost';
  await w.save();
  const sent = copy(store.held.pending);
  await w.close();
  const blocked = await writer(core, store).w.recover(sent.operation_id, { current: () => true, canSend: () => false });
  assert.deepEqual(blocked, { state: 'failed' });
  assert.deepEqual(core.saves, [sent]);
  core.nextOf['message.edit'] = 'lost';
  const failed = await writer(core, store).w.recover(sent.operation_id, { current: () => true, canSend: () => true });
  assert.deepEqual(failed, { state: 'failed' });
  assert.deepEqual(core.saves, [sent, sent]);
  assert.deepEqual(store.held.pending, sent);
});

test('the card and Reader share auto recovery, show Saving once and show Try again only after failure', async t => {
  const document = withDocument(t);
  const card = document.byId('recovery-card'), reader = document.byId('recovery-reader');
  const authority = BOOT.authority, visits = [], repaints = [];
  const attempt = Promise.withResolvers();
  const recovery = new MessageEditRecovery({ authority: () => authority, current: () => true,
    restore: id => { visits.push(id); return attempt.promise; },
    repaint: id => repaints.push(id), highestKnownRevision: () => 1,
    laggingCopies: () => assert.fail('the edit did not save'), refresh: () => assert.fail('the edit did not save') });
  const paint = host => paintEditRecovery(host, recovery.show('m1', 1, {}, () => true), () => {});
  paint(card);
  paint(reader);
  assert.deepEqual(visits, []);
  assert.equal(card.childElementCount + reader.childElementCount, 0);
  recovery.load(new Map([['m1', { operationId: 'op', baseRevision: 1, authority, body: 'Resuming this edit', state: 'waiting' }]]));
  for (const host of [card, reader]) {
    paint(host);
    assert.equal(host.querySelector('.message-edit-saving-words').text, 'Resuming this edit');
    assert.equal(host.querySelector('.message-edit-status').textContent, SAY.saving);
    assert.equal(host.querySelector('button'), null);
  }
  assert.deepEqual(visits, ['m1']);
  attempt.resolve({ state: 'failed' });
  await settle();
  assert.deepEqual(repaints, ['m1', 'm1']);
  for (const host of [card, reader]) {
    paint(host);
    assert.equal(host.querySelector('.message-edit-status').textContent, SAY.uncertain);
    assert.equal(host.querySelector('button').textContent, 'Try again');
    assert.equal(host.querySelector('.message-edit-saving-words'), null);
  }
  assert.deepEqual(visits, ['m1']);
});

test('a retained recovery bar retries through the current Reader source and keeps its button', async t => {
  const doc = withDocument(t), host = doc.byId('recovery-reader');
  const edit = { operationId: 'op', state: 'failed' };
  const retries = [];
  paintEditRecovery(host, edit, () => retries.push('old'));
  const button = host.querySelector('button');
  button.focus();
  paintEditRecovery(host, edit, () => retries.push('current'));
  assert.equal(host.querySelector('button'), button);
  assert.equal(doc.activeElement, button);
  await button.listeners.click({ stopPropagation() {} });
  assert.deepEqual(retries, ['current']);
  paintEditRecovery(host, null);
  assert.equal(host.childElementCount, 0);
});

test('an image-only Reader revision clears its recovery cue without replacing the words', t => {
  const doc = withDocument(t), sourceBody = doc.byId('source-body');
  const words = doc.createElement('p');
  words.textContent = 'The same words';
  sourceBody.append(words);
  const attachment = { name: 'New image.png' };
  const source = { body: 'The same words', revision: 1, attachments: [] };
  const edit = { operationId: 'image-op', state: 'saved', revision: 2, body: source.body };
  const paintRecovery = () => paintEditRecovery(sourceBody, source.revision < edit.revision ? edit : null);
  paintRecovery();
  assert.ok(sourceBody.querySelector('.message-edit-recovery'));
  assert.equal(sourceBody.getAttribute('data-edit-recovery-saving'), '');
  const painted = [];
  const shown = Object.assign(Object.create(Reader.prototype), {
    source, sourceBody, drawSource: () => assert.fail('unchanged words should stay in place'),
    paintOrigin: current => painted.push([current.revision, ...current.attachments]),
    paintReplyTarget: () => painted.push('reply'),
    callbacks: { paintEditRecovery: paintRecovery, sourceRedrawn: () => assert.fail('there was no body redraw') },
  });
  Object.assign(source, { revision: 2, attachments: [attachment] });
  shown.redrawSource({ replaceWords: false });
  assert.deepEqual(painted, [[2, attachment], 'reply']);
  assert.equal(sourceBody.firstElementChild ?? sourceBody.children[0], words);
  assert.equal(sourceBody.getAttribute('data-edit-recovery-saving'), null);
  assert.equal(sourceBody.querySelector('.message-edit-recovery'), null);
});

test('a recorded edit refreshes only lagging copies regardless of which copy started recovery', async t => {
  const doc = withDocument(t);
  const cases = [
    ['feed', { feed: 2, pins: 1, reader: 2 }, ['pins']],
    ['pins', { feed: 2, pins: 1, reader: 2 }, ['pins']],
    ['pins', { feed: 1, pins: 2, reader: 1 }, ['feed', 'reader']],
    ['reader', { feed: 2, pins: 2, reader: 2 }, []],
  ];
  for (const [first, revisions, expected] of cases) {
    const { w, core, store } = await opened();
    const body = 'Already saved on this device';
    w.edit(body);
    core.nextOf['message.edit'] = 'drop';
    await w.save();
    const sent = copy(store.held.pending);
    await w.close();

    const hosts = { feed: doc.createElement('article'), pins: doc.createElement('article'), reader: doc.createElement('div') };
    doc.byId('recovery-surfaces').replaceChildren(...Object.values(hosts));
    const refreshes = [];
    const paint = surface => paintEditRecovery(hosts[surface], recovery.show('m1', revisions[surface], {}, () => true), () => {});
    const recovery = new MessageEditRecovery({ authority: () => BOOT.authority, current: () => true,
      restore: (_id, _source, entry, current, canSend) =>
        writer(core, store).w.recover(entry.operationId, { current, canSend, expected: entry }),
      repaint: () => {
        paint(first);
        for (const surface of Object.keys(revisions)) if (surface !== first) paint(surface);
      },
      highestKnownRevision: () => Math.max(...Object.values(revisions)),
      laggingCopies: (_id, revision) => new Set(Object.keys(revisions).filter(surface => revisions[surface] < revision)),
      refresh: (id, revision, lagging) => refreshes.push([id, revision, [...lagging]]) });
    recovery.load(new Map([['m1', { operationId: sent.operation_id, baseRevision: 1,
      authority: BOOT.authority, body, state: 'waiting' }]]));
    await settle();
    assert.deepEqual(core.views, ['operation']);
    assert.deepEqual(core.saves, [sent], 'a recorded receipt never sends again');
    assert.deepEqual(refreshes, expected.length ? [['m1', 2, expected]] : []);
    for (const surface of Object.keys(revisions)) {
      revisions[surface] = 2;
      paint(surface);
      assert.equal(hosts[surface].querySelector('.message-edit-status'), null);
    }
    assert.equal(refreshes.length, Number(expected.length > 0), 'a repaint does not request a second refresh');
  }
});

test('an unknown receipt cannot resend through a stale pin when another copy knows a newer revision', async () => {
  for (const withdrawn of [false, true]) {
    const { w, core, store } = await opened();
    const body = 'Kept when the feed advances';
    w.edit(body);
    core.nextOf['message.edit'] = 'lost';
    await w.save();
    const sent = copy(store.held.pending);
    await w.close();
    const view = core.view.bind(core), answer = Promise.withResolvers();
    core.view = async (name, args) => { await answer.promise; return view(name, args); };
    let feedRevision = 2;
    const recovery = new MessageEditRecovery({ authority: () => BOOT.authority, current: () => true,
      restore: (_id, _source, entry, current, canSend) =>
        writer(core, store).w.recover(entry.operationId, { current, canSend, expected: entry }),
      repaint: () => {}, highestKnownRevision: () => feedRevision,
      laggingCopies: () => assert.fail('an unknown receipt did not settle'),
      refresh: () => assert.fail('an unknown receipt must not refresh') });
    recovery.load(new Map([['m1', { operationId: sent.operation_id, baseRevision: 1,
      authority: BOOT.authority, body, state: 'waiting' }]]));
    const showPin = () => recovery.show('m1', 1, {}, () => true);
    assert.equal(showPin().state, 'saving');
    if (withdrawn) {
      assert.equal(recovery.show('m1', 2, {}, () => true), null);
      feedRevision = 0;
    }
    answer.resolve();
    await settle();
    assert.deepEqual(core.views, ['operation']);
    assert.deepEqual(core.saves, [sent], 'the stale pin cannot resend');
    assert.deepEqual(store.held.pending, sent);
    assert.equal(showPin().state, 'failed');
  }
});

test('busy: Theseus took nothing, and Try again sends the same operation', async () => {
  const { w, core } = await opened();
  w.edit('Ship 228 tomorrow');
  core.nextOf['message.edit'] = 'busy';
  await w.save();
  assert.equal(w.state, 'busy');
  await w.retry();
  assert.deepEqual(core.views, [], 'a busy answer is known not taken');
  assert.deepEqual(core.saves[1], core.saves[0]);
  assert.equal(w.state, 'saved');
});

test('empty and refused: blank words send nothing, and Core\'s refusal keeps the words', async () => {
  const blank = await opened();
  blank.w.edit('   ');
  assert.equal(blank.w.empty, true);
  await blank.w.save();
  assert.equal(blank.core.saves.length, 0); assert.equal(blank.w.state, 'editing');
  const images = writer(undefined, undefined, { id: 'm1', revision: 1, body: 'x', attachments: [{ id: 'media-1' }] });
  images.w.edit('');
  assert.equal(images.w.empty, false, 'a message with an image may lose its words');
  // Core refuses blank words where the page thought there were images.
  const refused = await opened(undefined, undefined, { id: 'm1', revision: 1, body: 'Ship 228 tomorow', attachments: [{ id: 'gone' }] });
  refused.w.edit('');
  await refused.w.save();
  assert.equal(refused.w.state, 'refused'); assert.equal(refused.w.value, ''); assert.match(refused.w.error, /needs words/);
  assert.equal(refused.w.readOnly, false);
  const forbidden = await opened();
  forbidden.core.nextOf['message.edit'] = async envelope => forbidden.core.refuse(envelope, 'OUTCOME_REACHED', true, { message: 'Reached; its topics are kept to read.' });
  forbidden.w.edit('Late words');
  await forbidden.w.save();
  assert.equal(forbidden.w.readOnly, true); assert.equal(forbidden.w.value, 'Late words', 'the words are kept');
  assert.equal(forbidden.w.edit('More'), false, 'and nothing more is written');
});

test('an Edit abandoned after edit_open, whose close got no answer, keeps its unconfirmed writing: the next Edit sends the close, then the Save or the words', async () => {
  // A journaled Save whose request never reached Core: the row a lost Save leaves.
  const core = new FakeCore(), store = deviceStore(core);
  const first = writer(core, store);
  const save = { v: 1, instance_id: INSTANCE, operation_id: 'op-save', kind: 'message.edit', target: { message_id: 'm1' },
    expected: { authority: { authority_id: 'a', authority_epoch: 'e' }, message_revision: 1 }, args: { body: 'Ship 228 tomorrow', holder: 'h-kept' } };
  store.held = { v: 1, binding: first.w.binding, base: { revision: 1, body: 'Ship 228 tomorow' }, value: 'Ship 228 tomorrow', pending: save, conflict: null,
    holder: 'h-kept', session_revision: null, kept: null, closing: null };
  // Edit opens (edit_open commits), and the Reader moves on before the field paints: the page abandons it, and its close is lost.
  await first.w.load(); await first.w.start();
  core.nextOf['message.edit_close'] = 'lost';
  await first.w.abandon();
  const lost = core.of('message.edit_close')[0];
  assert.equal(store.held.closing, lost.operation_id, 'the close goes again next time');
  assert.deepEqual(store.held.pending, save, 'and the journaled Save stays on the device beside it');
  // The next Edit: the close first, then edit_open, then the same Save under its own operation, once.
  const next = await opened(core, store);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_close', 'edit_close', 'edit_open', 'edit', 'edit_close']);
  assert.equal(core.sent[2].operation_id, lost.operation_id);
  assert.deepEqual(core.saves, [save], 'the Save goes as it was made, and only once');
  assert.equal(core.current.body, 'Ship 228 tomorrow'); assert.equal(next.w.state, 'saved');
  assert.equal(store.held, null, 'saved and closed: the row goes');
  // Words typed and never confirmed by Core: the same, and they become the draft of the next Edit.
  const typed = await opened();
  typed.w.edit('Half a thought'); await typed.w.serial;
  typed.core.nextOf['message.edit_close'] = 'lost';
  await typed.w.abandon();
  assert.equal(typed.store.held.value, 'Half a thought'); assert.equal(typeof typed.store.held.closing, 'string');
  const again = await opened(typed.core, typed.store);
  assert.deepEqual(typed.core.kinds, ['edit_open', 'edit_close', 'edit_close', 'edit_open', 'edit_draft']);
  assert.equal(again.w.value, 'Half a thought'); assert.equal(typed.core.session.draft, 'Half a thought');
  assert.notEqual(again.w.holder, typed.w.holder, 'a fresh holder for the fresh session');
  // Words Core had confirmed are not kept: the next Edit opens on Core's own draft, with nothing saved again.
  const kept = await opened();
  kept.w.edit('Ship 228 tomorrow'); await kept.timers.advance(450);
  kept.core.nextOf['message.edit_close'] = 'lost';
  await kept.w.abandon();
  assert.deepEqual(kept.store.held, { v: 1, binding: kept.w.binding, holder: kept.w.holder, closing: kept.core.of('message.edit_close')[0].operation_id });
  await opened(kept.core, kept.store);
  assert.deepEqual(kept.core.kinds, ['edit_open', 'edit_draft', 'edit_close', 'edit_close', 'edit_open']);
  assert.equal(kept.core.saves.length, 0);
});

test('a close with no answer keeps only the holder and its operation; the next Edit sends it again first', async () => {
  const left = await opened();
  left.core.nextOf['message.edit_close'] = 'lost';
  left.w.edit('Half'); await left.w.cancel();
  const close = left.core.of('message.edit_close')[0];
  assert.deepEqual(left.store.held, { v: 1, binding: left.w.binding, holder: left.w.holder, closing: close.operation_id }, 'the words go as Cancel meant');
  left.w.close();
  // Busy again: nothing opens, and the row stays as it was.
  const busy = writer(left.core, left.store);
  left.core.nextOf['message.edit_close'] = 'busy';
  await assert.rejects(busy.w.open(), /Edit could not start: Theseus was busy/);
  assert.equal(left.core.of('message.edit_close')[1].operation_id, close.operation_id, 'the same operation');
  assert.equal(left.core.of('message.edit_open').length, 1, 'no edit_open');
  assert.equal(left.store.held.closing, close.operation_id);
  // Answered: the row is cleared, and opening goes on, with a fresh holder.
  const next = await opened(left.core, left.store);
  assert.deepEqual(left.core.kinds.slice(-2), ['edit_close', 'edit_open']);
  assert.equal(left.core.sent.at(-2).operation_id, close.operation_id);
  assert.notEqual(next.w.holder, left.w.holder, 'a fresh row'); assert.equal(next.w.value, 'Ship 228 tomorow');
  // A resend refused (FORBIDDEN: it can never succeed) clears the row the same way.
  const refused = writer();
  refused.store.held = { v: 1, binding: refused.w.binding, holder: 'h-old', closing: 'op-close' };
  refused.core.nextOf['message.edit_close'] = env => refused.core.refuse(env, 'FORBIDDEN', false);
  await refused.w.open();
  assert.deepEqual(refused.core.kinds, ['edit_close', 'edit_open']);
  assert.notEqual(refused.w.holder, 'h-old');
});

test('Escape sends nothing and keeps the row; a reload rejoins the session with the same holder and its words', async () => {
  const left = await opened();
  left.w.edit('Half a thought');
  await left.w.serial;
  left.w.close();
  await left.timers.advance(5000);
  assert.deepEqual(left.core.kinds, ['edit_open'], 'nothing goes to Core, not even the debounced save');
  assert.equal(left.store.closed, true); assert.equal(left.store.held.value, 'Half a thought');
  const back = await opened(left.core, left.store);
  assert.equal(back.w.holder, left.w.holder);
  assert.equal(left.core.of('message.edit_open')[1].args.holder, left.w.holder);
  assert.equal(back.w.value, 'Half a thought'); assert.equal(back.w.state, 'editing');
  assert.deepEqual(left.core.kinds, ['edit_open', 'edit_open', 'edit_draft'], 'its unconfirmed words become the draft');
});

test('Escape while a draft save is out: the one queued behind it never goes', async () => {
  const { w, core, timers } = await opened();
  const held = heldBack(core);
  core.nextOf['message.edit_draft'] = held.gate;
  w.edit('Ship 228 tomorrow'); await timers.advance(450);
  w.edit('Ship 228 tomorrow!'); await timers.advance(450);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft'], 'the second draft save waits behind the first');
  w.close();
  held.release.answer(); await settle();
  await timers.advance(5000);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft'], 'after Escape, nothing more goes to Core');
});

test('another device took the edit: Open on your other device, no draft saves, Save still saves, and neither it nor Cancel closes', async t => {
  const doc = withDocument(t);
  const { w, core, timers } = await opened();
  const view = new MessageEdit({ host: doc.createElement('div'), writing: w, doc });
  assert.equal(view.here.hidden, true, 'Edit here shows only elsewhere');
  core.openElsewhere();
  w.sessionChanged(core.sessionRevision);
  assert.equal(w.elsewhere, true);
  assert.equal(view.status.textContent, SAY.elsewhere); assert.equal(view.here.hidden, false);
  assert.equal(view.here.textContent, 'Edit here'); assert.equal(view.here.getAttribute('title'), null);
  w.edit('Laptop words'); await timers.advance(3000);
  assert.equal(core.of('message.edit_draft').length, 0, 'typing goes into the device row only');
  await w.save();
  assert.equal(w.state, 'saved'); assert.equal(core.saves.at(-1).args.holder, w.holder);
  assert.equal(core.session.state, 'open', 'the other device\'s session stays open');
  assert.equal(core.of('message.edit_close').length, 0);
  // Cancel in elsewhere: none either.
  const other = await opened();
  other.core.openElsewhere(); other.w.sessionChanged(other.core.sessionRevision);
  await other.w.cancel();
  assert.deepEqual(other.core.kinds, ['edit_open'], 'Cancel ends it here alone');
  // A draft save answered EDIT_TAKEN is the other way it learns.
  const taken = await opened();
  taken.core.openElsewhere();
  taken.w.edit('Typed'); await taken.timers.advance(450);
  assert.equal(taken.w.elsewhere, true);
  // A change at or below its own session revision is its own: it stays.
  const own = await opened();
  own.w.sessionChanged(own.w.sessionRevision);
  assert.equal(own.w.elsewhere, false);
});

test('a change read while a session command is out is compared once it answers: Edit here\'s own change leaves the page holding', async () => {
  const { w, core, timers } = await opened();
  core.openElsewhere(); w.sessionChanged(core.sessionRevision);
  assert.equal(w.elsewhere, true);
  w.edit('Laptop words');
  const held = heldBack(core);
  core.nextOf['message.edit_open'] = held.gate;
  const retaking = w.retake(); await settle();
  // Its own edit_open commits in Core and its change is read before its receipt arrives.
  held.release.answer(); w.sessionChanged(core.sessionRevision + 1);
  await retaking; await settle();
  assert.equal(w.elsewhere, false, 'still holding');
  assert.deepEqual(core.kinds.slice(-2), ['edit_open', 'edit_draft'], 'and this device\'s words become the draft');
  assert.equal(core.session.draft, 'Laptop words');
  w.edit('Laptop words, more'); await timers.advance(450);
  assert.equal(core.of('message.edit_draft').length, 2, 'draft saves go on');
  // A later change above it, with nothing out: elsewhere.
  core.openElsewhere(); w.sessionChanged(core.sessionRevision);
  assert.equal(w.elsewhere, true);
  // A command with no answer settles nothing until its resend does.
  const next = await opened();
  next.core.nextOf['message.edit_draft'] = 'lost';
  next.w.edit('One'); await next.timers.advance(450);
  next.w.sessionChanged(next.core.sessionRevision + 5);
  assert.equal(next.w.elsewhere, false, 'not while the draft save\'s outcome is unknown');
  next.w.edit('Two'); await next.timers.advance(450);
  assert.equal(next.w.elsewhere, true, 'its resend answered: the change was above it');
});

test('the edit mode paints each state: its words, its controls and what it says', async t => {
  const doc = withDocument(t);
  const host = doc.createElement('div'), ended = [];
  const { w, core } = await opened();
  const view = new MessageEdit({ host, writing: w, done: state => ended.push(state), doc });
  assert.equal(view.here.hidden, true, 'Edit here only when another device holds the edit');
  const shown = () => ({ status: view.status.textContent || view.status.text, save: view.save.disabled, retry: !view.retry.hidden, conflict: !view.conflictBox.hidden, readOnly: view.field.readOnly });
  assert.deepEqual(shown(), { status: SAY.draft, save: false, retry: false, conflict: false, readOnly: false }, 'normal editing');
  assert.equal(view.status.getAttribute('title'), null);
  view.field.value = '  '; view.field.listeners.input();
  assert.equal(shown().save, true, 'empty: Save is off');
  view.field.value = 'Ship 228 tomorrow'; view.field.listeners.input();
  await w.serial;
  assert.deepEqual(shown(), { status: SAY.kept, save: false, retry: false, conflict: false, readOnly: false }, 'editing: kept on this device');
  let release;
  core.command = envelope => new Promise(resolve => { release = () => resolve(FakeCore.prototype.command.call(core, envelope)); });
  const saving = w.save();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(shown(), { status: SAY.saving, save: true, retry: false, conflict: false, readOnly: true }, 'saving: read only');
  core.next = 'busy'; release(); await saving;
  assert.deepEqual(shown(), { status: SAY.busy, save: true, retry: true, conflict: false, readOnly: true }, 'busy: the words wait for Try again');
  assert.equal(w.edit('Words typed meanwhile'), false, 'busy: the words of the Save that goes again stay as sent');
  assert.equal(w.pending.args.body, 'Ship 228 tomorrow');
  core.command = FakeCore.prototype.command.bind(core);
  core.next = 'lost'; await w.retry();
  assert.deepEqual(shown(), { status: SAY.uncertain, save: true, retry: true, conflict: false, readOnly: true }, 'uncertain: the words wait for Try again');
  assert.equal(w.edit('Words typed meanwhile'), false, 'uncertain: the words stay as sent');
  core.editElsewhere('Their words');
  await w.retry();
  assert.deepEqual(shown(), { status: SAY.conflict, save: true, retry: false, conflict: true, readOnly: false }, 'conflict');
  assert.equal(view.savedWords.textContent, 'Their words');
  assert.equal(view.conflictBox.getAttribute('aria-label'), SAY.conflict);
  view.mine.onclick(); await new Promise(resolve => setTimeout(resolve, 0)); await w.serial;
  assert.deepEqual(ended, ['saved'], 'saved ends the edit mode');
  // Cancel ends it too, with no Save, and closes the session once.
  const second = await opened();
  const cancelled = [];
  const other = new MessageEdit({ host: doc.createElement('div'), writing: second.w, done: state => cancelled.push(state), doc });
  other.cancel.onclick(); await settle();
  assert.deepEqual(cancelled, ['cancelled']); assert.deepEqual(second.core.kinds, ['edit_open', 'edit_close']);
});

test('words kept from an earlier Edit come back into the field, though the cursor is already in it', async t => {
  const doc = withDocument(t);
  const left = await opened();
  left.w.edit('Half a thought'); await left.w.serial; left.w.close();
  const back = writer(left.core, left.store);
  const view = new MessageEdit({ host: doc.createElement('div'), writing: back.w, doc });
  view.field.focus();
  assert.equal(doc.activeElement, view.field, 'the Reader put the cursor in the field before the kept words were read');
  await back.w.open();
  assert.equal(view.field.value, 'Half a thought');
  // While the person types, the field is what they typed: the writing follows it, and paint leaves it be.
  view.field.value = 'Half a thought, and more'; view.field.listeners.input();
  assert.equal(back.w.value, 'Half a thought, and more'); assert.equal(view.field.value, 'Half a thought, and more');
});

// The join pass (contract revision 5): what the writing does on BODY_TOO_LARGE and any other refusal, a draft
// resumed on a base that moved, Save mine with the current words, and an edit refresh Core refuses.
test('too long: "Not saved: too long", the words kept in the field and on the device; changed words go as a new operation', async () => {
  const { w, core, store } = await opened();
  const send = core.command.bind(core);
  core.command = async envelope => {
    core.sent.push(copy(envelope));
    if (envelope.kind === 'message.edit' && envelope.args.body.length > 20) return core.receipt(envelope, 'rejected', true, { error: { code: 'BODY_TOO_LARGE', message: 'Writing exceeds the body limit; it has not been truncated' } });
    core.sent.pop(); return send(envelope);
  };
  w.edit('Words far longer than Core takes');
  await w.save();
  assert.equal(w.state, 'refused');
  assert.equal(w.error, 'Not saved: too long');
  assert.equal(w.value, 'Words far longer than Core takes', 'the words stay in the field');
  await w.serial;
  assert.equal(store.held.value, 'Words far longer than Core takes', 'and on the device');
  assert.equal(store.held.pending, null, 'the refused envelope is not sent again');
  assert.equal(w.readOnly, false, 'the person may shorten them');
  w.edit('Shorter words');
  await w.save();
  assert.equal(w.state, 'saved');
  assert.notEqual(core.saves.at(-1).operation_id, core.saves[0].operation_id, 'a new operation');
  // Any other refusal says Core's words, the words kept.
  const other = await opened();
  other.core.command = async envelope => other.core.receipt(envelope, 'rejected', true, { error: { code: 'ATTACHMENT_INVALID', message: 'Core says these will not do' } });
  other.w.edit('Other words');
  await other.w.save();
  assert.equal(other.w.error, 'Not saved: Core says these will not do');
  assert.equal(other.w.value, 'Other words');
});

test('a draft kept on the device and resumed after the message moved on keeps its base, and its Save is a conflict', async () => {
  const left = await opened();
  left.w.edit('My words, written at revision 1');
  await left.w.serial; left.w.close();
  left.core.editElsewhere('Saved elsewhere');
  // Edit opens again on the Reader's revision 2: the kept draft brings back its own base.
  const back = writer(left.core, left.store, { id: 'm1', revision: 2, body: 'Saved elsewhere', attachments: [] });
  await back.w.open();
  assert.equal(back.w.value, 'My words, written at revision 1');
  await back.w.save();
  assert.equal(left.core.saves[0].expected.message_revision, 1, 'sent on the base the draft was written on');
  assert.equal(back.w.state, 'conflict', 'never an overwrite');
  assert.deepEqual(back.w.conflict, { revision: 2, body: 'Saved elsewhere' });
});

test('Save mine with words equal to the current revision ends the edit unchanged and sends nothing more', async () => {
  const { w, core, store } = await opened();
  w.edit('The same fix');
  core.editElsewhere('The same fix');
  await w.save();
  assert.equal(w.state, 'conflict');
  await w.resolve(true);
  assert.equal(w.state, 'unchanged');
  assert.equal(core.saves.length, 1, 'only the Save that met the conflict was sent');
  assert.deepEqual(core.kinds, ['edit_open', 'edit', 'edit_close'], 'and the ending closed the session');
  assert.equal(store.held, null, 'the journal is cleared');
  // Cancel clears the journal; leaving keeps it (Escape).
  const cancelled = await opened();
  cancelled.w.edit('Half'); await cancelled.w.serial;
  assert.equal(cancelled.store.held.value, 'Half');
  await cancelled.w.cancel();
  assert.equal(cancelled.store.held, null);
});

test('an edit refresh that Core refuses leaves the card as it is, and does not stop the page', async () => {
  const painted = [];
  const v = new TopicViews({ instanceId: INSTANCE, topicId: 't1', paint: kind => painted.push(kind) });
  v.messagesPage(page([item('m1', 1, 'Ship 228 tomorow', { revision: 1, edited_ms: null })]), { initial: true });
  v.takeRevised(); painted.length = 0;
  for (const code of ['FORBIDDEN', 'INVALID_ARGUMENT']) {
    const read = async () => ({ instance_id: INSTANCE, error: { code, message: 'No readable source', retryable: false } });
    // What the refresh throws is its answer here, so a refusal that stops the page fails on an assertion.
    const ended = refresh => refresh.catch(error => `threw ${error.message}`);
    assert.equal(await ended(v.refresh('edit:m1', 2, read, () => true)), true, `${code}: the refresh is done`);
    assert.equal(v.messages.get('m1').body, 'Ship 228 tomorow', `${code}: the card's words stay`);
    assert.deepEqual(painted, []);
    // The page's own reads throw what Core refused (freshness.mjs, checkedView): the same.
    const thrown = async () => { throw Object.assign(Error('No readable source'), { details: { instance_id: INSTANCE, error: { code, message: 'No readable source' } } }); };
    assert.equal(await ended(v.refresh('edit:m1', 2, thrown, () => true)), true, `${code}, thrown: the refresh is done`);
    assert.equal(v.messages.get('m1').body, 'Ship 228 tomorow');
  }
  // Busy is not a refusal: it is read again.
  await assert.rejects(v.refresh('edit:m1', 2, async () => ({ instance_id: INSTANCE, error: { code: 'DATABASE_BUSY', message: 'busy', retryable: true } }), () => true));
});

test('the right rail reads again each place that holds an edited message, and only those', async () => {
  const { ThingsRail } = await import('../web/things-rail.mjs');
  const changed = [];
  const rail = Object.assign(Object.create(ThingsRail.prototype), { handles: { topic: { id: 't1' } }, serial: 0,
    kept: new Map([
      ['t1', { version: 3, limit: 24, value: { messages: [{ id: 'm1', body: 'https://github.com/acme/field/pull/1' }], images: [] } }],
      ['t2', { version: 5, limit: 24, value: { messages: [{ id: 'm9', body: 'elsewhere' }], images: [] } }],
    ]), changed: () => changed.push(true) });
  assert.equal(rail.messageEdited('m1'), true);
  assert.deepEqual([...rail.kept.keys()], ['t2'], 'the place holding it is read again; the other is kept');
  assert.equal(changed.length, 1, 'and the rail reads');
  assert.equal(rail.serial, 1, 'the edited active pair gets one invalidation');
  assert.equal(rail.messageEdited('m404'), false, 'a message no place holds reads nothing');
  assert.equal(rail.messageEdited('m9'), true, 'an off-topic edit discards its saved pair');
  assert.deepEqual([...rail.kept.keys()], []);
  assert.equal(changed.length, 1);
  assert.equal(rail.serial, 1, 'an off-topic edit does not supersede the active read');
});

test('edit timing observes the actual overlapping draft, receipt and device cleanup, without issuing a close', async () => {
  const { w, core, store, timers } = writer();
  const events = [];
  const timing = { mark: name => events.push(name), span: name => {
    events.push(name + ' start'); return () => events.push(name + ' end');
  } };
  const command = core.command.bind(core), clear = store.delete;
  store.delete = async () => { events.push('clear'); await clear(); };
  core.command = (envelope, options) => {
    if (envelope.kind === 'message.edit_draft') {
      assert.notEqual(options.timing, timing);
      assert.equal(options.timing.wantsResourceTag(), false);
      events.push('draft');
    } else events.push([envelope.kind, options.timing === timing]);
    return command(envelope);
  };
  w.observeDraft = true;
  await w.load(); await w.start(timing); await w.resume();
  const held = heldBack(core);
  core.nextOf['message.edit_draft'] = held.gate;
  w.edit('Updated'); await timers.advance(450); w.edit('Updated again');
  const saving = w.save(timing);
  await settle();
  assert.deepEqual(events, [['message.edit_open', true], 'draft', 'edit_draft_wait start']);
  held.release.lose(); await saving;
  assert.deepEqual(events.slice(3), ['edit_draft_wait end', ['message.edit', true], 'edit_confirmed', 'clear']);
  assert.deepEqual(core.kinds, ['edit_open', 'edit_draft', 'edit']);
  assert.equal(store.at[2].pending.operation_id, core.sent[2].operation_id);
  assert.equal(w.state, 'saved');
});

test('an ambiguous receipt is never a confirmation and recording cannot block recovery', async () => {
  const { w, core } = await opened();
  const marks = [], timing = { mark(name) { marks.push(name); throw Error('recorder failed'); } };
  const command = core.command.bind(core);
  core.command = async envelope => {
    const answer = await command(envelope);
    return envelope.kind === 'message.edit' ? { ...answer, operation_id: 'wrong' } : answer;
  };
  w.edit('My correction');
  await w.save(timing);
  assert.equal(w.state, 'uncertain');
  assert.deepEqual(marks, []);
  await w.retry(timing);
  assert.equal(w.state, 'saved');
  assert.deepEqual(marks, ['edit_confirmed']);
  assert.deepEqual(core.kinds, ['edit_open', 'edit']);
});

test('an image-only save keeps the appended ids locally even when descriptors must come from the Reader refresh', async () => {
  for (const delayed of [false, true]) {
    const { w, core, store } = await opened();
    const old = { id: 'existing' }, image = { id: 'appended' };
    w.base.attachments = [old];
    store.images = { end: () => store.delete() };
    w.images = { refs: [image], confirmedAttachments: refs => delayed ? null : refs, stop() {} };
    core.nextOf['message.edit'] = sent => core.receipt(sent, 'committed', true, {
      result: { message_id: 'm1', revision: 2, session_closed: true, session_revision: 2 },
    });
    const marks = [];
    await w.save({ mark: (...args) => marks.push(args) });
    assert.equal(w.state, 'saved');
    assert.deepEqual(core.saves[0].args.attachments, [old, image]);
    assert.equal(w.result.body, w.base.body);
    assert.deepEqual(w.result.addedImageIds, [image.id]);
    assert.deepEqual(w.result.attachments, delayed ? null : [old, image]);
    assert.deepEqual(marks, [['edit_confirmed']]);
  }
});
