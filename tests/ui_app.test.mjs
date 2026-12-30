// Authored before application wiring; execution is coordinated with aim-lead.
// Real HTTP/Store outcomes, in-memory journal timing only. Native IDB/Web Locks
// and focus/selection/Undo require the separately assigned browser proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { Api, AttemptError } from '../web/api.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import { Editor, restoreEditor } from '../web/editor.mjs';
import { TopicNavigation } from '../web/topic-navigation.mjs';

const copy = value => structuredClone(value);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

// Inline preparation only: written before the selected implementation. Run
// these checks after Core's reviewed topic-context contract and lane handoff.
test('inline initializes only from confirmed topic editor state without a source or note', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  assert.equal(typeof f.registry.initializeInline, 'function');
  const entered = deferred(), release = deferred(), read = f.transport.view;
  t.after(() => release.resolve());
  f.transport.view = async (name, args, options) => {
    const answer = await read(name, args, options);
    if (name === 'editor_state' && args.source_ref.kind === 'topic') {
      entered.resolve(); await release.promise;
    }
    return answer;
  };
  const opening = f.registry.initializeInline(topic); await entered.promise;
  assert.equal(f.registry.isCurrent(f.registry.inline), false, 'unconfirmed initialization cannot admit input');
  release.resolve(); const p = await opening;
  assert.equal(p.surface, 'inline'); assert.equal(f.registry.inline, p);
  assert.equal(f.registry.current, null); assert.equal(f.registry.isCurrent(p), true);
  assert.deepEqual(Object.keys(p.editors), ['reply']); assert.equal(p.source, undefined);
  assert.deepEqual(p.editors.reply.context.sourceRef, { kind: 'topic', id: topic.id });
  assert.equal(p.editors.reply.context.topicId, topic.id);
  assert.equal(f.registry.sessions.size, 1, 'one registered owner for the topic composer');
  assert.equal(f.calls.some(c => c.type === 'view' && c.name === 'source'), false);
  assert.equal(f.calls.some(c => c.type === 'command'), false, 'opening the composer is read-only');
});

test('inline admission suspends synchronously and resumes after failed or closed modal opens', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const inline = await f.registry.initializeInline(topic), editor = inline.editors.reply;
  const uploads = f.registry.sessionFor(editor).uploads;
  editor.edit({ body: 'Inline writing remains mine', caret: { start: 7, end: 7 } });
  const entered = deferred(), release = deferred(), put = f.backend.put, read = f.transport.view;
  t.after(() => { release.resolve(); f.backend.put = put; f.transport.view = read; });
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  f.transport.view = async (name, args, options) => {
    if (name === 'source') throw Error('Expected source-read refusal');
    return read(name, args, options);
  };
  const opening = f.open(0).then(value => ({ value }), error => ({ error }));
  assert.equal(f.registry.isCurrent(inline, editor), false, 'input stops before the first awaited preservation');
  assert.throws(() => uploads.reserve(inline));
  assert.equal(uploads.valid(), true, 'already-admitted upload completion keeps its registered editor');
  assert.equal(await Promise.race([entered.promise.then(() => true), opening.then(() => false)]), true,
    'opening must wait for inline local preservation before reading its source');
  release.resolve();
  assert.match((await opening).error.message, /Expected source-read refusal/);
  assert.equal(f.registry.isCurrent(inline, editor), true, 'failed opening resumes the same composer');
  assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'Inline writing remains mine');
  f.backend.put = put; f.transport.view = read;
  const modal = await f.open(0);
  assert.equal(f.registry.isCurrent(inline, editor), false);
  assert.equal(f.registry.isCurrent(modal, editor), false, 'a current modal cannot admit another surface editor');
  assert.equal(f.registry.isCurrent(modal, modal.editors.reply), true);
  assert.equal(uploads.valid(), true, 'suspension is not disposal');
  const note = f.registry.setMode('note');
  assert.equal(f.registry.isCurrent(modal, modal.editors.reply), false, 'stale presentation callbacks stay stale');
  assert.equal(await f.registry.close(note, { explicit: true }), true);
  assert.equal(f.registry.inline, inline); assert.equal(f.registry.isCurrent(inline, editor), true);
  assert.deepEqual(editor.draft.caret, { start: 7, end: 7 });
  assert.equal(f.registry.isCurrent(inline, new Editor(editor.context, editor.draft)), false, 'same key does not register a replacement editor');
  f.registry.dispose(); assert.equal(f.registry.isCurrent(inline, editor), false);
});

test('inline explicit saved-copy adoption repaints inline and never manufactures a modal', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const inline = await f.registry.initializeInline(topic), original = inline.editors.reply;
  const old = new Editor(original.context, original.draft); old.edit({ body: 'Retained inline writing' });
  const other = new RecoveryJournal(f.backend, 'closed-inline-document'); await other.save(old.snapshot());
  const row = await other.own(old.key);
  // Memory-only journal timing fixture. This proves presentation routing, not
  // native IDB durability or Web Lock behavior.
  f.backend.adopt = async (key, candidate, guard) => {
    assert.equal(guard(), true);
    const current = f.rows.get(candidate.id); assert.equal(current.stamp, candidate.stamp);
    const adopted = { ...copy(current), id: f.journal.id(key), writerId: f.journal.writerId, stamp: 'adopted-inline' };
    f.rows.set(adopted.id, adopted); return copy(adopted);
  };
  const restored = await f.registry.adoptCandidate(original, row, inline);
  assert.notEqual(restored, original); assert.equal(restored.draft.body, 'Retained inline writing');
  assert.equal(inline.editors.reply, restored); assert.equal(f.registry.current, null);
  assert.equal(f.shown.at(-1), inline); assert.equal(f.registry.isCurrent(inline, restored), true);
  assert.equal(f.registry.isCurrent(inline, original), false, 'a captured callback cannot edit the replaced owner');
});

test('inline restore retains malformed topic writing but blocks save and preparation', () => {
  const context = { instanceId: 'inline-restore', actor: 'fixture-person', kind: 'reply', topicId: 't1', sourceRef: { kind: 'topic', id: 't1' } };
  const remote = { id: 'topic-draft', generation: 'original', revision: 1, source_ref: context.sourceRef, topic_id: 't1' };
  const original = new Editor(context, remote); original.edit({ body: 'Retain every byte', caret: { start: 4, end: 8 } });
  const controls = restoreEditor(context, remote, original.snapshot());
  assert.ok(controls.saveTicket('valid-control'), 'canonical retained writing remains saveable');
  for (const corrupt of [
    s => { s.sourceRef.id = 'elsewhere'; },
    s => { s.sourceRef.revision = 1; },
    s => { s.draft.source_ref = { kind: 'topic', id: 'elsewhere' }; },
    s => { s.draft.topic_id = 'elsewhere'; },
    s => { s.draft.reply_to = null; },
    s => { s.draft.opening = null; },
    s => { s.draft.exchange_id = null; },
    s => { s.draft.quotes = [{ source_ref: { kind: 'message', id: 'm1' }, text: 'retained quote' }]; },
  ]) {
    const retained = original.snapshot(); corrupt(retained); const before = copy(retained);
    const restored = restoreEditor(context, remote, retained);
    assert.deepEqual(retained, before, 'validation cannot rewrite its recovery input');
    assert.deepEqual(restored.draft, retained.draft, 'bad fields remain reviewable, never silently dropped');
    assert.deepEqual(restored.sourceRef, retained.sourceRef);
    assert.equal(restored.saveTicket('must-not-save'), null, 'malformed retained payload cannot be enabled for save');
    assert.throws(() => restored.beginPrepare({ prepareOperationId: 'p', sendOperationId: 's', submissionId: 'i' }));
    assert.deepEqual(restored.draft, retained.draft, 'blocked send cannot rotate or erase the retained draft');
  }
});

test('source lifetime survives modes but rejects a new open, close and disposal', async t => {
  const f = await fixture(t), x = await f.open(0);
  assert.equal(typeof f.registry.isSourceCurrent, 'function');
  for (const mode of ['note', 'reply']) {
    const current = f.registry.setMode(mode);
    assert.notEqual(current, x); assert.equal(current.source, x.source);
    assert.equal(f.registry.isCurrent(x), false);
    assert.equal(f.registry.isSourceCurrent(x), true);
  }
  const y = await f.open(1);
  assert.equal(f.registry.isSourceCurrent(x), false);
  await f.registry.close(y, { explicit: true });
  assert.equal(f.registry.isSourceCurrent(y), false);
  const reopened = await f.open(0);
  assert.notEqual(reopened.source, x.source);
  assert.equal(f.registry.isSourceCurrent(x), false, 'equal source IDs do not share an open lifetime');
  f.registry.dispose(); assert.equal(f.registry.isSourceCurrent(reopened), false);
});

async function holdSource(f, lateFailure = false) {
  const entered = deferred(), release = deferred(), original = f.transport.view;
  f.transport.view = async (name, args) => {
    const answer = await original(name, args);
    if (name === 'source' && args.id === f.facts.sources[1].id) {
      entered.resolve(); await release.promise;
      if (lateFailure) throw Error('Late source refusal');
    }
    return answer;
  };
  const opening = f.open(1).then(value => ({ value }), error => ({ error }));
  await entered.promise;
  return { release, opening };
}

for (const lateFailure of [false, true]) {
  test(`explicit close cancels a held source read (${lateFailure})`, async t => {
    const f = await fixture(t), x = await f.open(0), held = await holdSource(f, lateFailure);
    t.after(() => held.release.resolve());
    x.editors.reply.edit({ body: 'Newest X while Y reads' });
    await f.registry.edited(x.editors.reply);
    assert.equal(await f.registry.close(x, { explicit: true }), true);
    assert.equal(f.registry.current, null); assert.equal(f.registry.pendingOpen, null);
    assert.deepEqual(f.closed, [x]);
    assert.equal((await f.journal.own(x.editors.reply.key)).snapshot.draft.body, 'Newest X while Y reads');
    held.release.resolve(); const settled = await held.opening;
    assert.equal(settled.error, undefined, 'cancelled read cannot report a late error');
    assert.equal(settled.value, null); assert.deepEqual(f.shown, [x]);
  });
  test(`mode cancels a held source read without reviving its error (${lateFailure})`, async t => {
    const f = await fixture(t), x = await f.open(0), held = await holdSource(f, lateFailure);
    t.after(() => held.release.resolve());
    assert.equal(f.registry.isSourceCurrent(x), false, 'X source results are refused while Y is pending');
    const note = f.registry.setMode('note');
    assert.equal(note.source, x.source); assert.equal(note.mode, 'note');
    assert.equal(f.registry.isSourceCurrent(x), true, 'mode cancellation deliberately restores X source lifetime');
    assert.equal(f.registry.pendingOpen, null); assert.equal(f.registry.isCurrent(x), false);
    held.release.resolve(); const settled = await held.opening;
    assert.equal(settled.error, undefined, 'cancelled mode navigation cannot report a late error');
    assert.equal(settled.value, null); assert.equal(f.registry.current, note);
    assert.deepEqual(f.shown, [x]);
  });
}

// A person who presses × is told why the Reader stayed open; only an automatic
// close (a prepared send, a saved note) is refused quietly.
test('an explicit close refused while an image is being kept says why, and an automatic close stays quiet', async t => {
  const f = await fixture(t), x = await f.open(0), uploads = f.registry.sessionFor(x.editors.reply).uploads;
  const token = uploads.reserve(x);
  await assert.rejects(f.registry.close(x, { explicit: true }), /Keep this page open until the selected image is saved or removed/);
  assert.equal(f.registry.current, x); assert.deepEqual(f.closed, []);
  assert.equal(await f.registry.close(x), false, 'an automatic close is refused without an error');
  assert.equal(f.registry.current, x);
  uploads.cancel(token);
  assert.equal(await f.registry.close(x, { explicit: true }), true);
  assert.deepEqual(f.closed, [x]);
});

// An image the person is choosing when they press × is theirs: Close is
// refused at once, as it is when the image is still being kept, and the file
// they pick joins the reply instead of expiring under a Reader that closes.
test('Close pressed while an image is being chosen is refused, and the chosen image joins the reply', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply, uploads = f.registry.sessionFor(reply).uploads;
  const put = f.backend.put, release = deferred(), image = await fixtureImage();
  t.after(() => { release.resolve(); f.backend.put = put; });
  reply.edit({ body: 'Writing beside the image' });
  const token = uploads.reserve(x);
  let first = true;
  f.backend.put = async row => { if (first) { first = false; await release.promise; } return put(row); };
  const closing = f.registry.close(x, { explicit: true }).then(value => ({ value }), error => ({ error: error.message }));
  const chosen = uploads.choose(token, image).then(value => ({ value }), error => ({ error: error.message }));
  release.resolve();
  assert.deepEqual(await closing, { error: 'Keep this page open until the selected image is saved or removed.' });
  const picked = await chosen;
  assert.equal(picked.error, undefined, 'the chosen image is not refused');
  assert.deepEqual(uploads.current().map(entry => entry.selection_id), [picked.value]);
  assert.equal(f.registry.current, x); assert.deepEqual(f.closed, []);
  assert.equal(f.registry.isWritable(x, reply), true, 'the Reader takes typing');
});

// An image whose bytes this device could not keep refuses Close in its own
// words, not in the words for writing the device could not keep.
test('Close refused over an image the device could not keep says so in its own words', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply, uploads = f.registry.sessionFor(reply).uploads;
  const image = await fixtureImage();
  t.after(() => { delete f.backend.capture; });
  f.backend.capture = async () => { throw Error('Injected byte quota failure'); };
  await uploads.add(image, { start: false });
  assert.equal(uploads.current()[0].bytes_state, 'memory-only');
  await assert.rejects(f.registry.close(x, { explicit: true }), error => {
    assert.equal(error.message, 'Keep this page open until the selected image is saved or removed.'); return true;
  });
  assert.equal(f.registry.current, x); assert.deepEqual(f.closed, []);
});

test('failed explicit close still cancels navigation and permits a fresh step', async t => {
  const f = await fixture(t), x = await f.open(0), held = await holdSource(f);
  const put = f.backend.put; t.after(() => { held.release.resolve(); f.backend.put = put; });
  f.backend.put = async () => { throw Error('Injected recovery quota failure'); };
  x.editors.reply.edit({ body: 'Unjournaled X' });
  t.mock.method(console, 'warn', () => {});
  await assert.rejects(f.registry.close(x, { explicit: true }), /^Error: Not closed: this device could not keep your writing\./, 'the refusal reaches the person who pressed close');
  assert.equal(f.registry.current, x); assert.equal(f.registry.pendingOpen, null); assert.deepEqual(f.closed, []);
  assert.match(f.registry.status(x.editors.reply), /Recovery copy unavailable/);
  x.editors.reply.edit({ body: 'Still editable X' });
  held.release.resolve(); assert.equal((await held.opening).value, null);
  assert.deepEqual(f.shown, [x]);
  f.backend.put = put;
  const y = await f.open(1); assert.equal(f.registry.current, y);
  assert.equal((await f.journal.own(x.editors.reply.key)).snapshot.draft.body, 'Still editable X');
});

// While a step waits, the Reader in front still takes typing; every other act
// waits for the step. The inline composer, a superseded presentation and a
// disposed registry take nothing.
test('a waiting step leaves the Reader writable and nothing else', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const held = await holdSource(f); t.after(() => held.release.resolve());
  assert.equal(f.registry.isCurrent(x, reply), false, 'acts on the writing wait for the step');
  assert.equal(f.registry.isWritable(x, reply), true, 'typing in the Reader goes on');
  assert.throws(() => f.registry.sessionFor(reply).uploads.reserve(x), 'images wait for the step');
  assert.equal(f.registry.isWritable(x, new Editor(reply.context, reply.draft)), false, 'only the registered editor');
  held.release.resolve(); const y = (await held.opening).value;
  assert.equal(f.registry.isWritable(x, reply), false, 'the presentation the step replaced takes nothing');
  assert.equal(f.registry.isWritable(y, y.editors.reply), true);
  const note = f.registry.setMode('note');
  assert.equal(f.registry.isWritable(y, y.editors.reply), false, 'a superseded presentation takes nothing');
  assert.equal(f.registry.isWritable(note, note.editors.note), true);
  assert.equal(await f.registry.close(note, { explicit: true }), true);
  const topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const inline = await f.registry.initializeInline(topic), editor = inline.editors.reply;
  assert.equal(f.registry.isWritable(inline, editor), true);
  const step = await holdSource(f); t.after(() => step.release.resolve());
  assert.equal(f.registry.isWritable(inline, editor), false, 'the inline composer waits while the Reader opens over it');
  step.release.resolve(); await step.opening;
  f.registry.dispose(); assert.equal(f.registry.isWritable(f.registry.current, f.registry.current.editors.reply), false);
});

// The step replaces the Reader only once the writing typed while it waited is
// kept on this device; a refused keep leaves the Reader, and its warning, in
// front, as a refused Close does.
test('a step refuses to replace a Reader whose writing typed while it waited was not kept', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const held = await holdSource(f), put = f.backend.put;
  t.after(() => { held.release.resolve(); f.backend.put = put; });
  f.backend.put = async () => { throw Error('Injected recovery quota failure'); };
  reply.edit({ body: 'Typed while the step waits' });
  await assert.rejects(f.registry.edited(reply), /Injected recovery quota failure/);
  assert.match(f.registry.status(reply), /Recovery copy unavailable/);
  held.release.resolve();
  assert.match((await held.opening).error?.message ?? 'the step replaced the Reader', /^Not opened: this device could not keep your writing\./, 'the step is refused and says why');
  assert.equal(f.registry.current, x); assert.deepEqual(f.shown, [x]); assert.equal(f.registry.pendingOpen, null);
  assert.equal(f.registry.isCurrent(x, reply), true, 'the Reader takes every act again');
  assert.match(f.registry.status(reply), /Recovery copy unavailable/, 'the warning stays with the writing');
  f.backend.put = put;
  const y = await f.open(1); assert.equal(f.registry.current, y);
  assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, 'Typed while the step waits');
});

// The last keep before the step replaces the Reader is the last word: the
// Reader takes no typing from when it starts until the step is done.
test('the Reader stops taking typing while a step keeps its writing on this device', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const held = await holdSource(f), put = f.backend.put, entered = deferred(), release = deferred();
  t.after(() => { held.release.resolve(); release.resolve(); f.backend.put = put; });
  reply.edit({ body: 'Typed while the step waits' }); await f.registry.edited(reply);
  assert.equal(f.registry.isWritable(x, reply), true, 'typing goes on while the read waits');
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  held.release.resolve(); await entered.promise;
  assert.equal(f.registry.current, x, 'the Reader is in front while its writing is kept');
  assert.equal(f.registry.isWritable(x, reply), false, 'typing stops so the kept copy is the last word');
  release.resolve(); const y = (await held.opening).value;
  assert.equal(f.registry.current, y); assert.equal(f.registry.isWritable(y, y.editors.reply), true);
  assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, 'Typed while the step waits');
});

// Escape while that last keep runs drops the step, as before the read
// answered: the Reader stays in front and takes typing again.
test('Escape while a step keeps the Reader\'s writing drops the step and the Reader takes typing again', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const held = await holdSource(f), put = f.backend.put, entered = deferred(), release = deferred();
  t.after(() => { held.release.resolve(); release.resolve(); f.backend.put = put; });
  reply.edit({ body: 'Typed while the step waits' }); await f.registry.edited(reply);
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  held.release.resolve(); await entered.promise;
  assert.equal(f.registry.isWritable(x, reply), false);
  assert.equal(f.registry.cancelOpen(), true);
  assert.equal(f.registry.isWritable(x, reply), true, 'Escape gives the Reader its typing back');
  release.resolve();
  assert.equal((await held.opening).value, null, 'the dropped step shows nothing');
  assert.equal(f.registry.current, x); assert.deepEqual(f.shown, [x]);
  assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, 'Typed while the step waits');
});

// A topic chosen on the rail while a step waits leaves with the writing typed
// during the wait saved to Theseus and kept on this device. If the step
// replaces the Reader while that save is out, the rail stays.
test('a topic chosen on the rail while a step waits leaves with the writing typed during the wait', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply, body = 'Typed while the step waits, then a topic';
  const held = await holdSource(f); t.after(() => held.release.resolve());
  reply.edit({ body }); await f.registry.edited(reply);
  const visits = [], navigation = new TopicNavigation({ registry: f.registry, topicId: f.facts.topic_id, navigate: id => visits.push(id) });
  assert.equal(await navigation.open('t-elsewhere'), true); assert.deepEqual(visits, ['t-elsewhere']);
  assert.equal((await f.state(0)).draft.body, body, 'saved to Theseus before leaving');
  assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, body, 'kept on this device before leaving');
});

test('a topic chosen on the rail stays when the step replaces the Reader during its save', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const held = await holdSource(f), saving = deferred(), release = deferred(), command = f.transport.command;
  t.after(() => { held.release.resolve(); release.resolve(); f.transport.command = command; });
  reply.edit({ body: 'Typed while the step waits, then a topic' }); await f.registry.edited(reply);
  f.transport.command = async envelope => { if (envelope.kind === 'draft.save') { saving.resolve(); await release.promise; } return command(envelope); };
  const visits = [], navigation = new TopicNavigation({ registry: f.registry, topicId: f.facts.topic_id, navigate: id => visits.push(id) });
  const leaving = navigation.open('t-elsewhere').then(value => ({ value }), error => ({ error }));
  await saving.promise; held.release.resolve(); const y = (await held.opening).value;
  assert.equal(f.registry.current, y); release.resolve();
  assert.match((await leaving).error?.message ?? 'the rail left', /Writing changed while saving/); assert.deepEqual(visits, []);
});

test('newer open wins over explicit close awaiting local preservation', async t => {
  const f = await fixture(t), x = await f.open(0), entered = deferred(), release = deferred(), put = f.backend.put;
  t.after(() => { release.resolve(); f.backend.put = put; });
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  x.editors.reply.edit({ body: 'X close local preservation' });
  const closing = f.registry.close(x, { explicit: true }); await entered.promise;
  const opening = f.open(1); release.resolve();
  assert.equal(await closing, false); const y = await opening;
  assert.equal(f.registry.current, y); assert.deepEqual(f.closed, []);
});

test('an explicit close a newer open superseded stays quiet when its preservation fails', async t => {
  const f = await fixture(t), x = await f.open(0), entered = deferred(), release = deferred(), put = f.backend.put;
  t.after(() => { release.resolve(); f.backend.put = put; });
  let failing = true;
  f.backend.put = async row => {
    if (!failing) return put(row);
    entered.resolve(); await release.promise; throw Error('Injected late recovery failure');
  };
  x.editors.reply.edit({ body: 'X close local preservation' });
  const closing = f.registry.close(x, { explicit: true }); await entered.promise;
  failing = false; const opening = f.open(1);
  assert.equal(f.registry.isCurrent(x), false, 'the newer open has taken over');
  release.resolve();
  assert.equal(await closing, false, 'the superseded close reports nothing over the newer open');
  const y = await opening; assert.equal(f.registry.current, y); assert.deepEqual(f.closed, []);
});

// A step to another message keeps the writing on this device first; when the
// device cannot keep it, the step is refused in plain words and the cause goes
// to the console.
test('a step whose device save fails says so plainly and keeps the writing in front', async t => {
  const f = await fixture(t), x = await f.open(0), put = f.backend.put;
  t.after(() => { f.backend.put = put; });
  f.backend.put = async () => { throw Error('Injected step quota failure'); };
  x.editors.reply.edit({ body: 'Unkept before the step' });
  const warned = t.mock.method(console, 'warn', () => {});
  const { error } = await f.open(1).then(value => ({ value }), error => ({ error }));
  assert.equal(error?.message, 'Not opened: this device could not keep your writing. It stays here; keep this page open.');
  assert.ok(warned.mock.calls.some(call => call.arguments.some(value => value?.message === 'Injected step quota failure')),
    'the device\'s own error goes to the console');
  assert.equal(x.editors.reply.draft.body, 'Unkept before the step');
});

// Typing after the last save, while the next page loads: each keystroke starts
// keeping the writing on this device at once, and until the device holds it
// the page counts as unprotected, so leaving warns; once held, the writing is
// on this device for the next visit.
test('typing after the last save is guarded from the keystroke until this device holds it', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply, put = f.backend.put;
  const entered = deferred(), release = deferred();
  t.after(() => { release.resolve(); f.backend.put = put; });
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  reply.edit({ body: 'Typed as the next page loads' });
  const kept = f.registry.edited(reply);
  assert.equal(f.registry.hasUnprotectedWriting, true, 'leaving now warns');
  await entered.promise; release.resolve(); await kept;
  assert.equal(f.registry.hasUnprotectedWriting, false);
  assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, 'Typed as the next page loads');
});

// An image still being chosen or kept holds the Reader as it holds Close: a
// step says so in the image's words, not in the words for writing the device
// could not keep, and the Reader stays in front.
test('a step over an image still being kept says so in its own words', async t => {
  const f = await fixture(t), x = await f.open(0), uploads = f.registry.sessionFor(x.editors.reply).uploads;
  const token = uploads.reserve(x);
  const { error } = await f.open(1).then(value => ({ value }), error => ({ error }));
  assert.equal(error?.message, 'Keep this page open until the selected image is saved or removed.');
  assert.equal(f.registry.current, x); assert.deepEqual(f.shown, [x]);
  uploads.cancel(token);
  assert.notEqual(await f.open(1), x, 'with the image cancelled, the step goes');
});

// A second press of Close supersedes the first while the Reader stays in
// front: only the newer close reports the refusal, once.
test('of two explicit closes refused while preservation fails, only the newer one says why', async t => {
  const f = await fixture(t), x = await f.open(0), entered = deferred(), release = deferred(), put = f.backend.put;
  t.after(() => { release.resolve(); f.backend.put = put; });
  f.backend.put = async () => { entered.resolve(); await release.promise; throw Error('Injected recovery quota failure'); };
  x.editors.reply.edit({ body: 'X close local preservation' });
  t.mock.method(console, 'warn', () => {});
  const first = f.registry.close(x, { explicit: true }).then(value => ({ value }), error => ({ error }));
  await entered.promise;
  const second = f.registry.close(x, { explicit: true }).then(value => ({ value }), error => ({ error }));
  assert.equal(f.registry.current, x, 'the Reader is still in front');
  assert.equal(f.registry.isWritable(x, x.editors.reply), false, 'typing waits for the newer close');
  release.resolve();
  assert.deepEqual(await first, { value: false }, 'the superseded close stays quiet');
  assert.match((await second).error?.message ?? '', /^Not closed: this device could not keep your writing\./, 'the newer close says why');
  assert.equal(f.registry.current, x); assert.deepEqual(f.closed, []);
  assert.equal(f.registry.isWritable(x, x.editors.reply), true, 'the Reader takes typing again');
});

// Close keeps the writing on this device before the Reader goes. Typing and
// every act on the writing wait while that save runs, so a Reader that closes
// leaves nothing the device did not keep, even when a later save would fail.
for (const explicit of [true, false]) {
  test(`typing waits while ${explicit ? 'Close' : 'an automatic close'} keeps the writing, so the closed Reader leaves nothing unkept`, async t => {
    const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
    const put = f.backend.put, entered = deferred(), release = deferred();
    t.after(() => { release.resolve(); f.backend.put = put; });
    reply.edit({ body: 'before close' }); await f.registry.edited(reply);
    reply.edit({ body: 'before close, changed' });
    let puts = 0;
    f.backend.put = async row => {
      if (++puts === 1) { entered.resolve(); await release.promise; return put(row); }
      throw Error('Injected recovery failure');
    };
    const closing = f.registry.close(x, { explicit });
    await entered.promise;
    // The Reader's field and its acts ask these before they take anything.
    const writable = f.registry.isWritable(x, reply), current = f.registry.isCurrent(x, reply);
    if (writable) { reply.edit({ body: 'typed during close' }); f.registry.edited(reply).catch(() => {}); }
    release.resolve();
    assert.equal(await closing, true);
    assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, reply.draft.body, 'the device holds what the closed Reader held');
    assert.equal(writable, false, 'typing waits for the close');
    assert.equal(current, false, 'sending and images wait for the close');
    assert.deepEqual(f.closed, [x]);
  });
}

// Close pressed again (or Escape) while the first is keeping the writing: the
// first ending does not reopen typing while the newer one still keeps it.
test('typing waits until the newer of two closes has kept the writing', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const put = f.backend.put, releases = [deferred(), deferred()], entered = [deferred(), deferred()];
  t.after(() => { for (const r of releases) r.resolve(); f.backend.put = put; });
  let puts = 0;
  f.backend.put = async row => { const n = puts++; entered[n].resolve(); await releases[n].promise; return put(row); };
  reply.edit({ body: 'Kept by the newer close' });
  const first = f.registry.close(x, { explicit: true });
  await entered[0].promise;
  const second = f.registry.close(x, { explicit: true });
  releases[0].resolve();
  assert.equal(await first, false, 'the newer close took over');
  assert.equal(await Promise.race([entered[1].promise.then(() => 'keeping'), second]), 'keeping', 'the newer close keeps the writing');
  assert.equal(f.registry.isWritable(x, reply), false, 'typing still waits for the newer close');
  releases[1].resolve();
  assert.equal(await second, true);
  assert.equal((await f.journal.own(reply.key)).snapshot.draft.body, 'Kept by the newer close');
});

// A Close whose device save fails is refused in plain words, and the Reader it
// left in front takes typing again.
test('a Close whose device save fails says so plainly, and the Reader takes typing again', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const put = f.backend.put, entered = deferred(), release = deferred();
  t.after(() => { release.resolve(); f.backend.put = put; });
  f.backend.put = async () => { entered.resolve(); await release.promise; throw Error('Injected recovery quota failure'); };
  reply.edit({ body: 'Unkept writing' });
  const closing = f.registry.close(x, { explicit: true }).then(value => ({ value }), error => ({ error }));
  await entered.promise;
  assert.equal(f.registry.isWritable(x, reply), false, 'typing waits for the close');
  release.resolve();
  const warned = t.mock.method(console, 'warn', () => {});
  const { error } = await closing;
  assert.equal(error?.message, 'Not closed: this device could not keep your writing. It stays here; keep this page open.',
    'plain words on screen, without the device\'s own error');
  assert.ok(warned.mock.calls.some(call => call.arguments.some(value => value?.message === 'Injected recovery quota failure')),
    'the device\'s own error goes to the console');
  assert.equal(f.registry.current, x); assert.deepEqual(f.closed, []);
  assert.equal(f.registry.isWritable(x, reply), true, 'the Reader takes typing again');
  assert.equal(f.registry.isCurrent(x, reply), true, 'and its acts');
  assert.equal(reply.draft.body, 'Unkept writing');
});

for (const action of ['note', 'send']) {
  test(`automatic ${action} completion never cancels a pending user open`, async t => {
    const f = await fixture(t), x = await f.open(0);
    if (action === 'note') f.registry.setMode('note');
    const p = f.registry.current, editor = p.editors[action === 'note' ? 'note' : 'reply'];
    const entered = deferred(), release = deferred(); t.after(() => release.resolve());
    f.transport.command = async envelope => {
      const answer = await f.api.command(envelope);
      if (envelope.kind === (action === 'note' ? 'note.save' : 'submission.prepare')) { entered.resolve(); await release.promise; }
      return answer;
    };
    editor.edit({ body: 'Automatic completion while navigating' }); await f.registry.edited(editor);
    const completion = action === 'note' ? f.registry.saveNote(editor, p) : f.registry.send(editor, { stay: false, presentation: p });
    await entered.promise;
    const held = await holdSource(f); t.after(() => held.release.resolve());
    const token = f.registry.pendingOpen; assert.ok(token);
    release.resolve(); await completion;
    assert.equal(f.registry.pendingOpen, token); assert.equal(f.registry.current, p); assert.deepEqual(f.closed, []);
    held.release.resolve(); const y = (await held.opening).value; assert.equal(f.registry.current, y);
  });
}

test('stepping uses reader eligibility and enables the final neighbor even without a continuation', async t => {
  const f = await fixture(t), p = await f.open(0);
  assert.equal(typeof f.registry.neighbors, 'function', 'bounded neighbor lookup must be implemented');
  const neighbors = await f.registry.neighbors(p);
  // A neighbour is its source ref, with Core's position for it (whether it sits below More) for the Reader's one exit.
  assert.equal(neighbors.previous, null); assert.deepEqual({ kind: neighbors.next.kind, id: neighbors.next.id }, f.facts.sources[1]);
  assert.equal(neighbors.next.position?.below, false, 'Core\'s position for the neighbour comes with it');
  const reads = f.calls.filter(call => call.name === 'topic_messages');
  assert.equal(reads.length, 2);
  assert.ok(reads.every(call => call.args.audience === 'reader' && call.args.limit === 1 && call.args.cursor === p.source.seq));
  assert.equal((await f.api.view('topic_messages', reads.find(call => call.args.direction === 'after').args)).next_cursor, null);
});

test('archived Reader opening and freshness never request topic-wide history', async t => {
  const f = await fixture(t), p = await f.registry.open(f.facts.sources[0], { topicId: f.facts.topic_id, inspectArchive: true });
  assert.ok(p.inspectArchive);
  const none = { previous: null, next: null };
  assert.deepEqual(await f.registry.neighbors(p), none);
  assert.deepEqual(await f.registry.neighbors(p, { read: () => assert.fail('freshness history') }), none);
  assert.deepEqual(f.calls.filter(call => call.name === 'topic_messages'), []);
});

test('an archived step checks placement after the slow reply and keeps the Reader on refusal or Escape', async t => {
  const f = await fixture(t), root = await f.open(), source = deferred(), release = deferred(), read = f.transport.view;
  const next = confirmStep => f.registry.open(f.facts.sources[1], { topicId: f.facts.topic_id, inspectArchive: true, confirmStep });
  t.after(() => release.resolve());
  f.transport.view = async (name, args, options) => {
    const answer = await read(name, args, options);
    if (name === 'source') { source.resolve(); await release.promise; }
    return answer;
  };
  let checks = 0;
  const attempt = next(async () => { checks++; throw Error('Trash'); });
  await source.promise;
  assert.equal(checks, 0);
  release.resolve();
  await assert.rejects(attempt, /Trash/);
  assert.equal(checks, 1);
  assert.equal(f.registry.current, root);
  const started = deferred(), confirmed = deferred();
  t.after(() => confirmed.resolve());
  const late = next(async () => { started.resolve(); await confirmed.promise; });
  await started.promise;
  f.registry.cancelOpen();
  confirmed.resolve();
  assert.equal(await late, null);
  assert.deepEqual(f.shown, [root]);
  assert.ok(f.registry.isCurrent(root));
});

test('freshness neighbors read sequentially and discard an older answer after a newer request', async t => {
  const f = await fixture(t), p = await f.open(0), entered = deferred(), release = deferred(), calls = [];
  t.after(() => release.resolve());
  const read = async (name, args) => {
    calls.push(args.direction);
    const answer = await f.api.view(name, args);
    if (args.direction === 'before') { entered.resolve(); await release.promise; }
    return answer;
  };
  const old = f.registry.neighbors(p, { read }); await entered.promise;
  assert.deepEqual(calls, ['before'], 'a background pair occupies only one read at a time');
  const current = await f.registry.neighbors(p);
  release.resolve(); assert.equal(await old, null);
  assert.deepEqual({ kind: current.next.kind, id: current.next.id }, f.facts.sources[1]);
  assert.equal(f.registry.current, p); assert.deepEqual(f.shown, [p]);
});

test('freshness authority park gates all existing editors before local persistence settles', async t => {
  const f = await fixture(t), p = await f.open(0), entered = deferred(), release = deferred();
  const put = f.backend.put; t.after(() => { release.resolve(); f.backend.put = put; });
  for (const editor of Object.values(p.editors)) {
    editor.edit({ body: 'Exact private ' + editor.context.kind }); await f.registry.edited(editor);
  }
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  const commands = f.calls.filter(c => c.type === 'command').length, reads = f.calls.length;
  const parking = f.registry.parkAuthority({ instance_id: f.bootstrap.instance_id, actor_id: f.bootstrap.actor,
    authority_id: f.bootstrap.authority.authority_id, authority_epoch: f.bootstrap.authority.authority_epoch }, 'INVALID_BINDING');
  for (const editor of Object.values(p.editors)) {
    assert.equal(editor.authorityRecovery.phase, 'parked');
    assert.equal(f.registry.scheduled.has(editor.key), false);
  }
  await entered.promise;
  assert.equal(f.calls.length, reads, 'parking does not probe, read a new private state, or send');
  release.resolve(); await parking;
  for (const editor of Object.values(p.editors)) {
    const row = await f.journal.own(editor.key);
    assert.equal(row.snapshot.draft.body, 'Exact private ' + editor.context.kind);
    assert.equal(row.snapshot.authorityRecovery.phase, 'parked');
  }
  assert.equal(f.calls.filter(c => c.type === 'command').length, commands);
  assert.equal(f.registry.current, p);
});

// A reply prepared on the server from this source, as from another device,
// and sent unless the case says its send never landed.
async function serverReply(f, source, body, { send = true } = {}) {
  const envelope = (kind, args, target, expected = {}, operation_id = crypto.randomUUID()) => ({ v: 1, instance_id: f.bootstrap.instance_id,
    operation_id, kind, target, args, expected: { ...expected, authority: {
      authority_id: f.bootstrap.authority.authority_id, authority_epoch: f.bootstrap.authority.authority_epoch } } });
  const draft = (await f.api.view('editor_state', { source_ref: source, topic_id: f.facts.topic_id })).draft ?? { id: crypto.randomUUID(), revision: 0, generation: crypto.randomUUID() };
  const saved = await f.api.command(envelope('draft.save', { source_ref: source, topic_id: f.facts.topic_id, generation: draft.generation, body },
    { draft_id: draft.id }, { draft_revision: draft.revision }));
  assert.equal(saved.status, 'committed', JSON.stringify(saved));
  const submission = crypto.randomUUID(), sendId = crypto.randomUUID();
  const receipt = await f.api.command(envelope('submission.prepare', { draft_id: draft.id, submission_id: submission, send_operation_id: sendId },
    { topic_id: f.facts.topic_id }, { draft_revision: saved.result.draft_revision }));
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  if (send) assert.equal((await f.api.command(envelope('message.send', { submission_id: submission }, { topic_id: f.facts.topic_id }, {}, sendId))).status, 'committed');
  return { submission, receipt };
}

test('1402 an unrelated device never resolves another writer’s prepared send', async t => {
  const f = await fixture(t), { submission } = await serverReply(f, f.facts.sources[0], 'Prepared elsewhere. '.repeat(100), { send: false });
  const p = await f.open(0), editor = p.editors.reply;
  assert.equal(f.registry.pending(editor).items[0]?.id, submission);
  assert.equal(f.registry.doubt(editor, { localOnly: true }).count, 0, 'a reservation elsewhere does not hold this box open');
  assert.equal(f.registry.doubt(editor).count, 1, 'clear remains protected');
  await f.registry.resumeHeld();
  assert.equal(editor.draft.body, '');
  assert.equal(f.calls.filter(call => call.name === 'submission' || call.type === 'command').length, 0);
});

test('1402 a recorded refusal returns the words without holding the reply window open forever', async t => {
  const f = await fixture(t), p = await f.open(0), editor = p.editors.reply;
  const command = f.transport.command;
  f.transport.command = envelope => envelope.kind === 'submission.prepare'
    ? { instance_id: envelope.instance_id, kind: envelope.kind, operation_id: envelope.operation_id, recorded: true,
        status: 'rejected', error: { code: 'TOPIC_ARCHIVED', message: 'This topic is archived.' } }
    : command(envelope);
  editor.edit({ body: 'Save these words' });
  const item = await f.registry.send(editor, { presentation: p, stay: true });
  assert.equal(item.restoredWriting, true);
  assert.equal(editor.draft.body, 'Save these words');
  assert.equal(editor.retryNotice, false);
  assert.equal(f.registry.doubt(editor).count, 0);
  assert.equal(f.registry.recoveryTimers.size, 0);
});

for (const source of ['message', 'topic']) for (const cut of ['before', 'after', 'during lookup', 'resolution lost', 'newer writing', 'cleared writing', 'authority changed']) {
  test(`1402 ${source} automatic recovery with a connection cut ${cut}`, async t => {
    const timers = new Map();
    let serial = 0;
    const f = await fixture(t, { timers: {
      setTimeout: run => { timers.set(++serial, run); return serial; }, clearTimeout: id => timers.delete(id), now: () => 0,
    } });
    const p = source === 'message' ? await f.open(0) :
      await f.registry.initializeInline((await f.api.view('topic', { topic_id: f.facts.topic_id })).topic);
    const editor = p.editors.reply, { command, view } = f.transport;
    let send, offline = true, sends = 0, resolutions = 0;
    const tick = async () => {
      const timer = f.registry.recoveryTimers.get(f.registry.sessionFor(editor));
      assert.ok(timers.has(timer), 'automatic check scheduled');
      const run = timers.get(timer); timers.delete(timer); await run();
    };
    f.transport.command = async envelope => {
      if (envelope.kind === 'message.send' && ++sends === 1) {
        send = copy(envelope);
        if (cut === 'after') await command(envelope);
        throw Error('Connection dropped');
      }
      if (envelope.kind === 'submission.resolve') {
        resolutions++;
        assert.equal(envelope.args.send_operation_id, send.operation_id);
        if (cut === 'during lookup') await command(send);
        if (cut === 'authority changed') return { status: 'rejected', recorded: false, error: { code: 'AUTHORITY_CHANGED' } };
        const result = await command(envelope);
        if (cut === 'resolution lost') throw new AttemptError('Lost resolution', 500,
          { error: { code: 'REQUEST_UNCONFIRMED', retryable: false } });
        return result;
      }
      return command(envelope);
    };
    f.transport.view = async (name, args, options) => {
      if (name === 'operation' && offline) throw Error('Still disconnected');
      return view(name, args, options);
    };
    const words = 'Keep my exact words  📝';
    editor.edit({ body: words, caret: { start: 3, end: 5 } });
    const item = await f.registry.send(editor, { presentation: p, stay: true });
    assert.equal(item.status, 'prepared');
    const newer = cut === 'newer writing' || cut === 'cleared writing';
    if (newer) editor.edit({ body: 'Later writing' });
    await tick();
    assert.equal(item.status, 'prepared');
    assert.equal(resolutions, 0, 'no decision while offline');
    offline = false;
    await tick();
    if (cut === 'resolution lost') await tick();
    assert.equal(sends, 1, 'no automatic second public send');
    assert.equal(resolutions, cut === 'after' ? 0 : 1);
    if (cut === 'authority changed') {
      assert.ok(editor.authorityRecovery, 'the runtime review gate owns the original attempt');
      assert.equal(item.status, 'prepared');
      assert.equal(item.snapshot.body, words);
      assert.equal(f.registry.recoveryTimers.size, 0);
      return;
    }
    const committed = ['after', 'during lookup'].includes(cut);
    assert.equal(item.status, committed ? 'confirmed' : 'refused');
    assert.equal(editor.draft.body, committed ? '' : newer ? 'Later writing' : words);
    assert.equal(item.snapshot.body, words);
    if (newer) {
      assert.equal(item.waitingForBox, true);
      if (cut === 'newer writing') {
        const other = await f.registry.send(editor, { presentation: p, stay: true });
        assert.equal(other.status, 'confirmed');
      } else {
        editor.edit({ body: '' });
        await f.registry.flush(editor);
      }
      assert.equal(editor.draft.body, words);
    }
    if (!committed) {
      assert.equal(f.registry.doubt(editor).count, 0);
      assert.equal(f.registry.status(editor), "Didn't send. Send again.");
      assert.ok(f.registry.scheduled.has(editor.key), 'save the restored writing into the shared slot');
      await f.registry.flush(editor);
      assert.equal(f.registry.status(editor), "Didn't send. Send again.");
      const server = await view('editor_state', { source_ref: editor.sourceRef, topic_id: editor.context.topicId });
      assert.equal(server.draft.body, words);
      assert.deepEqual(editor.draft.caret, { start: 3, end: 5 });
      const initial = { ...server.draft, reply_through: server.submissions.reply_through };
      const restored = restoreEditor(editor.context, initial, (await f.journal.own(editor.key)).snapshot);
      assert.equal(restored.draft.body, words); assert.equal(restored.retryNotice, true);
      assert.equal(restored.draft.reply_through, server.submissions.reply_through);
      const changed = restoreEditor(editor.context, { ...initial, revision: initial.revision + 1, body: 'Remote edit' },
        (await f.journal.own(editor.key)).snapshot);
      assert.equal(changed.draft.body, 'Remote edit'); assert.equal(changed.retryNotice, false);
      const retry = await f.registry.send(editor, { presentation: p, stay: true });
      assert.equal(retry.status, 'confirmed'); assert.notEqual(retry.sendOperationId, item.sendOperationId);
      assert.equal(editor.draft.body, '');
    }
    assert.equal((await command(send)).status, committed ? 'committed' : 'rejected', 'late original cannot duplicate a retry');
    const messages = await f.api.view('topic_messages', { topic_id: f.facts.topic_id, limit: 50 });
    assert.equal(messages.items.length, cut === 'newer writing' ? 4 : 3);
  });
}

test('failed navigation leaves the displayed reader usable and closable', async t => {
  const f = await fixture(t), x = await f.open(0);
  f.transport.view = async () => { throw Error('temporary read failure'); };
  await assert.rejects(f.open(1), /temporary read failure/);
  assert.equal(f.registry.current, x);
  assert.equal(await f.registry.close(x), true, 'a failed open must not strand the prior reader token');
});

test('Done on a note recognizes an already confirmed current autosave and keeps the Reader open', async t => {
  const f = await fixture(t), p = await f.open(1);
  const notePresentation = f.registry.setMode('note');
  const note = p.editors.note; note.edit({ body: 'Already autosaved private note' });
  await f.registry.edited(note); const receipt = await f.registry.flush(note);
  assert.equal(receipt.status, 'committed');
  assert.equal(await f.registry.saveNote(note), true);
  assert.equal(f.registry.current, notePresentation); assert.deepEqual(f.closed, []);
  assert.equal(f.calls.filter(call => call.type === 'command' && call.envelope.kind === 'message.send').length, 0);
});

// Done's answer means one thing: whether Theseus holds the note as written.
// A note with nothing written has nothing to save, so it is held; a note whose
// save is lost is not; a note no longer in front gets no answer at all.
test('Done on a note with nothing written answers saved, without a save', async t => {
  const f = await fixture(t), p = await f.open(0);
  const notePresentation = f.registry.setMode('note'), note = p.editors.note;
  assert.deepEqual([note.draft.revision, note.dirty, note.draft.body], [0, false, ''], 'a message with no note: nothing written, nothing saved');
  assert.equal(await f.registry.saveNote(note), true, 'nothing to save is not a failed save');
  assert.equal(f.calls.filter(call => call.type === 'command' && call.envelope.kind === 'note.save').length, 0, 'nothing was sent to save');
  assert.equal(f.registry.current, notePresentation); assert.deepEqual(f.closed, []);
});

test('Done on a written note whose save is lost answers not saved', async t => {
  const f = await fixture(t), p = await f.open(0);
  f.registry.setMode('note'); const note = p.editors.note;
  f.transport.command = async envelope => {
    f.calls.push({ type: 'command', envelope: copy(envelope) });
    if (envelope.kind === 'note.save') throw Error('Lost HTTP response');
    return f.api.command(envelope);
  };
  note.edit({ body: 'Words Theseus never got' }); await f.registry.edited(note);
  assert.equal(await f.registry.saveNote(note), false, 'a save with no answer is not read as nothing to save');
  assert.ok(f.calls.some(call => call.type === 'command' && call.envelope.kind === 'note.save'), 'the save was tried');
  assert.equal(note.draft.body, 'Words Theseus never got');
});

// docs/links.md, "A message's link": Core refuses a message the person may not
// read (a whisper they are not in among them) exactly as one that is not there.
test('a message the person may not read opens nothing and says so in plain words, as one that is not there', async t => {
  const f = await fixture(t), x = await f.open(0);
  await assert.rejects(f.registry.open({ kind: 'message', id: 'm-' + '0'.repeat(32) }, { topicId: f.facts.topic_id }),
    { message: 'This message is not available to you.' });
  assert.equal(f.registry.current, x, 'the Reader keeps the message it shows');
  assert.equal(f.shown.length, 1, 'nothing else was shown');
  // A message the person may read still opens.
  assert.equal((await f.open(1)).source.source_ref.id, f.facts.sources[1].id);
});

async function fixture(t, options = {}) {
  const { noReadAdmission = false, ...registryOptions } = options;
  const child = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py'], { cwd: new URL('..', import.meta.url) });
  let serial = 0, errors = '';
  const pending = new Map(), rows = new Map(), calls = [], shown = [], closed = [], changes = [];
  child.stderr.on('data', data => { errors += data; });
  createInterface({ input: child.stdout }).on('line', line => {
    const result = JSON.parse(line), waiter = pending.get(result.id);
    pending.delete(result.id);
    if (result.failure) waiter.reject(Error(result.failure)); else waiter.resolve(result.answer);
  });
  const exited = new Promise(resolve => child.once('exit', code => {
    for (const waiter of pending.values()) waiter.reject(Error(`HTTP fixture exited ${code}: ${errors}`));
    resolve(code);
  }));
  const control = data => new Promise((resolve, reject) => {
    const id = ++serial; pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ ...data, id }) + '\n');
  });
  let registry;
  t.after(async () => {
    registry?.dispose();
    child.stdin.end();
    assert.equal(await exited, 0, errors);
  });
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, init) => fetch(new URL(url, facts.origin), {
    ...init, headers: { ...init.headers, Origin: facts.origin },
  }));
  const backend = {
    put: async row => { rows.set(row.id, copy(row)); },
    get: async id => copy(rows.get(id)),
    forEditor: async key => [...rows.values()].filter(row => row.editorKey === key).map(copy),
    currentCandidates: async (key, ids) => ids.map(id => rows.get(id)).filter(row => row?.editorKey === key).map(copy),
    removeExact: async (id, stamp) => rows.get(id)?.stamp === stamp ? rows.delete(id) : false,
  };
  const journal = new RecoveryJournal(backend, 'fixture-document');
  const transport = {
    bootstrap: async options => {
      const answer = await api.bootstrap(options);
      // Local old-capability arbitration, over the real HTTP fixture. This
      // does not claim to measure the historical server's transport budget.
      if (noReadAdmission) delete answer.transport.read_admission;
      return answer;
    },
    view: (name, args, options) => { calls.push({ type: 'view', name, args: copy(args) }); return api.view(name, args, options); },
    command: envelope => { calls.push({ type: 'command', envelope: copy(envelope) }); return api.command(envelope); },
  };
  const bootstrap = await transport.bootstrap();
  registry = new EditorRegistry({ api: transport, bootstrap, journal,
    present: presentation => shown.push(presentation), closed: presentation => closed.push(presentation),
    changed: editor => changes.push(editor.key), saveDelayMs: 30000, maxSaveDelayMs: 60000, ...registryOptions });
  const open = (index = 0) => registry.open(facts.sources[index], { topicId: facts.topic_id });
  const state = index => api.view('editor_state', { source_ref: facts.sources[index], topic_id: facts.topic_id });
  return { registry, api, transport, bootstrap, journal, backend, rows, calls, shown, closed, changes, facts, open, state, control };
}

const fixtureImage = async () => new File([await readFile(new URL('./fixtures/media/screen.png', import.meta.url))], 'image.png', { type: 'image/png' });

async function cleanupSettled(f, editor) { await f.registry.cleanup?.idle(editor.key); }

test('a cleanup under way when the runtime parks reads nothing more, so a park never brings a bootstrap of its own', async t => {
  const f = await fixture(t), p = await f.open(1), editor = p.editors.reply;
  const entered = deferred(), release = deferred(), view = f.transport.view, boot = f.transport.bootstrap;
  t.after(() => release.resolve());
  let bootstraps = 0;
  f.transport.bootstrap = options => { ++bootstraps; return boot(options); };
  // The cleanup's check of a saved copy reads the bootstrap, the saved version
  // (held here), each operation, and the bootstrap again.
  f.transport.view = async (name, args, options) => {
    if (name === 'editor_state' && args.limit === 1) { entered.resolve(); await release.promise; }
    return view(name, args, options);
  };
  editor.edit({ body: 'Kept through the park' }); await f.registry.edited(editor); await f.registry.flush(editor);
  await entered.promise;
  await f.registry.parkAuthority({ instance_id: f.bootstrap.instance_id, actor_id: f.bootstrap.actor,
    authority_id: f.bootstrap.authority.authority_id, authority_epoch: f.bootstrap.authority.authority_epoch }, 'INVALID_BINDING');
  const parked = bootstraps;
  release.resolve(); await cleanupSettled(f, editor);
  assert.equal(bootstraps, parked, 'nothing reads the bootstrap after the park');
  assert.equal(editor.authorityRecovery.phase, 'parked');
  assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'Kept through the park', 'the copy stays for the review');
  // Without a park the same cleanup finishes its check and retires the copy.
  const q = await fixture(t), r = await q.open(1), other = r.editors.reply;
  other.edit({ body: 'Retired without a park' }); await q.registry.edited(other); await q.registry.flush(other); await cleanupSettled(q, other);
  assert.equal(await q.journal.own(other.key), undefined);
});

test('during a park, Review versions lists an older saved copy as it is and checks it no more while the park lasts', async t => {
  // An older copy from a closed tab, which Core already acknowledged. Review
  // versions lists it; a cleanup check confirms it against Core and retires it.
  const seed = async f => {
    const older = { ...copy(f.row), writerId: 'closed-tab', id: JSON.stringify([f.editor.key, 'closed-tab']), stamp: 'older', availability: 'available' };
    f.rows.set(older.id, older);
    const counts = { currents: 0, retirements: 0 }, current = f.backend.currentCandidates;
    f.backend.forEditor = async () => ({ items: [copy(f.rows.get(older.id))], nextCursor: null });
    // The caps end a check that would otherwise go round for as long as the
    // park lasts: the park lifts after 500 looks at it.
    let looks = 0; const paused = f.registry.cleanup.paused;
    f.registry.cleanup.paused = () => ++looks <= 500 && paused();
    f.backend.currentCandidates = async (key, ids) => {
      if (++counts.currents > 50) throw Error('rechecked 50 times during the park');
      return (await current(key, ids)).map(row => ({ ...row, availability: 'available' }));
    };
    f.backend.retireAcknowledged = async (key, candidate, confirm) => {
      ++counts.retirements;
      if (!await confirm(copy(f.rows.get(candidate.id)))) return false;
      f.rows.delete(candidate.id); return true;
    };
    return { older, counts };
  };
  const f = await retainedAcknowledgement(t), { older, counts } = await seed(f);
  await f.registry.parkAuthority({ instance_id: f.bootstrap.instance_id, actor_id: f.bootstrap.actor,
    authority_id: f.bootstrap.authority.authority_id, authority_epoch: f.bootstrap.authority.authority_epoch }, 'INVALID_BINDING');
  const page = await f.registry.recoveryCandidates(f.editor); await cleanupSettled(f, f.editor);
  assert.deepEqual(counts, { currents: 0, retirements: 0 }, 'a park starts no check of a listed copy and none again');
  assert.deepEqual(page.items.map(row => row.id), [older.id], 'the copy is listed for the review');
  assert.ok(f.rows.has(older.id));
  assert.equal(f.editor.authorityRecovery.phase, 'parked');
  // Without a park the same discovery checks the copy once and retires it.
  const q = await retainedAcknowledgement(t), other = await seed(q);
  const kept = await q.registry.recoveryCandidates(q.editor); await cleanupSettled(q, q.editor);
  assert.deepEqual(other.counts, { currents: 0, retirements: 1 });
  assert.deepEqual(kept.items, []); assert.equal(q.rows.has(other.older.id), false);
});

test('cleanup retires exact real private acknowledgements without recreating on close or caret movement', async t => {
  const f = await fixture(t), p = await f.open(1);
  for (const editor of Object.values(p.editors)) {
    editor.edit({ body: 'Canonical ' + editor.context.kind });
    await f.registry.edited(editor); await f.registry.flush(editor); await cleanupSettled(f, editor);
    assert.equal(await f.journal.own(editor.key), undefined, 'acknowledged own recovery row retired');
    const before = copy(editor.snapshot()), commands = f.calls.filter(c => c.type === 'command').length;
    const put = f.backend.put; let writes = 0;
    f.backend.put = async row => { ++writes; return put(row); };
    editor.draft.caret = { start: 3, end: 3 };
    await f.registry.persistLocal(editor); await f.registry.flush(editor); await cleanupSettled(f, editor);
    assert.equal(await f.journal.own(editor.key), undefined, 'caret-only close/save does not recreate acknowledged work');
    assert.equal(writes, 0, 'unchanged acknowledged snapshot never rewrites the IDB row');
    f.backend.put = put;
    assert.equal(f.calls.filter(c => c.type === 'command').length, commands, 'cleanup never writes to server');
    assert.deepEqual(editor.snapshot(), { ...before, draft: { ...before.draft, caret: { start: 3, end: 3 } } });
    editor.edit({ body: 'New recoverable ' + editor.context.kind }); await f.registry.edited(editor);
    assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'New recoverable ' + editor.context.kind);
    f.registry.cancelSave(editor);
  }
});

test('cleanup exact send successor retires while canonical submission stays discoverable', async t => {
  const f = await fixture(t), p = await f.open(1), editor = p.editors.reply;
  editor.edit({ body: 'An immutable real publication' }); await f.registry.edited(editor);
  const item = await f.registry.send(editor, { stay: true }); await cleanupSettled(f, editor);
  assert.equal(item.status, 'confirmed');
  assert.equal(await f.journal.own(editor.key), undefined, 'exact canonical successor and every act acknowledged');
  editor.draft.caret = { start: 0, end: 0 }; await f.registry.close(p, { explicit: true });
  assert.equal(await f.journal.own(editor.key), undefined, 'empty successor close does not recreate a row');
  assert.equal((await f.api.view('submission', { submission_id: item.id })).body, 'An immutable real publication');
});

// The server restarts, and a reply is sent before the page has the new
// session: the real server refuses it. The page is reloaded before it
// reconnects. The reloaded page holds the new session, and the reply kept on
// this device goes on when its writing is opened, published once.
test('a reply refused by a restarted server and kept across a reload goes on, published once, when the reloaded page opens it', async t => {
  const f = await fixture(t), p = await f.open(1), editor = p.editors.reply, body = 'Sent in the window, then reloaded';
  await f.control({ method: 'server_stop' });
  const restarted = await f.control({ method: 'server_start' });
  editor.edit({ body });
  await f.registry.send(editor, { stay: true });
  assert.equal(editor.submissions[0].status, 'preparing');
  assert.equal(editor.submissions[0].blocked.code, 'SESSION_REQUIRED', 'the real server refused the old session');
  f.registry.dispose();
  f.api.token = restarted.token;
  const reloaded = new EditorRegistry({ api: f.transport, bootstrap: f.bootstrap, journal: new RecoveryJournal(f.backend, 'fixture-document'), saveDelayMs: 30000, maxSaveDelayMs: 60000 });
  t.after(() => reloaded.dispose());
  const again = await reloaded.open(f.facts.sources[1], { topicId: f.facts.topic_id });
  const restored = again.editors.reply;
  assert.equal(restored.submissions[0]?.snapshot.body, body, 'the reply was kept on this device');
  // The open itself took the reply up; wait for that act alone.
  const session = reloaded.sessionFor(restored);
  assert.equal(session.sends.size, 1, 'opening the writing took up the held reply');
  await Promise.allSettled([...session.sends.values()]);
  assert.equal(restored.submissions[0].status, 'confirmed', JSON.stringify(restored.submissions[0].blocked));
  const sent = f.calls.filter(c => c.type === 'command' && c.envelope.kind === 'message.send');
  assert.equal(sent.length, 1, 'sent once');
  assert.equal((await f.api.view('submission', { submission_id: restored.submissions[0].id })).body, body);
});

async function retainedAcknowledgement(t, kind = 'reply', send = false, options = {}) {
  const f = await fixture(t, options), p = await f.open(1), editor = p.editors[kind], session = f.registry.sessionFor(editor);
  const read = f.transport.view;
  f.transport.view = async (name, args) => {
    const answer = await read(name, args);
    return name === 'editor_state' ? { ...answer, draft: null, note: null } : answer;
  };
  editor.edit({ body: 'Exact retained acknowledgement' }); await f.registry.edited(editor);
  await f.registry.flush(editor);
  if (send) await f.registry.send(editor, { stay: true });
  await cleanupSettled(f, editor); f.transport.view = read;
  const row = await f.journal.own(editor.key); assert.ok(row);
  return { ...f, editor, session, row, read };
}

test('cleanup retains unsupported writing in notes and frozen snapshots', async t => {
  const note = await retainedAcknowledgement(t, 'note');
  for (const field of ['reply_to', 'exchange_id', 'opening']) {
    await t.test('note ' + field, async () => {
      const row = copy(note.row); row.snapshot.draft[field] = 'unconfirmed';
      assert.equal(await note.registry.cleanup.confirm(row, note.editor.context), false, 'note metadata stays recoverable: ' + field);
    });
  }
  const reply = await retainedAcknowledgement(t, 'reply', true);
  for (const kind of ['ticket', 'submission']) {
    await t.test('frozen ' + kind, async () => {
      const row = copy(reply.row);
      const draft = kind === 'ticket' ? row.snapshot.attempts.find(a => a.ticket).ticket.draft : row.snapshot.submissions[0].snapshot;
      draft.futureWriting = 'unconfirmed';
      assert.equal(await reply.registry.cleanup.confirm(row, reply.editor.context), false, 'frozen writing stays recoverable: ' + kind);
    });
  }
});

test('cleanup correction keeps stored wrong-typed frozen collections whole before projection', async t => {
  const install = async (f, mutate) => {
    const snapshot = copy(f.row.snapshot); mutate(snapshot);
    f.session.attempts = copy(snapshot.attempts);
    f.editor.submissions = copy(snapshot.submissions);
    f.session.acknowledgedSnapshot = null;
    await f.journal.save(snapshot);
    return f.journal.own(f.editor.key);
  };
  const note = await retainedAcknowledgement(t, 'note');
  for (const field of ['attachments', 'quotes', 'addressees']) {
    for (const value of [{ kept: 'x' }, { length: 0 }, null, 7]) {
      await t.test(`note ${field} ${JSON.stringify(value)}`, async () => {
        const row = await install(note, s => { s.attempts.find(a => a.ticket).ticket.draft[field] = copy(value); });
        await note.registry.cleanup.own(note.session);
        assert.deepEqual(await note.journal.own(note.editor.key), row, 'wrong-typed note ticket keeps the entire stored row');
        assert.equal(note.session.acknowledgedSnapshot, null);
      });
    }
  }
  const reply = await retainedAcknowledgement(t, 'reply', true);
  for (const kind of ['ticket', 'submission']) {
    await t.test('reply ' + kind, async () => {
      const row = await install(reply, s => {
        if (kind === 'ticket') {
          const attempt = s.attempts.find(a => a.ticket);
          attempt.ticket.draft.quotes = { kept: 'x' };
          attempt.envelope.args.quotes = { kept: 'x' };
        } else s.submissions[0].snapshot.quotes = { kept: 'x' };
      });
      const before = reply.calls.filter(c => c.name === 'submission').length;
      await reply.registry.cleanup.own(reply.session);
      assert.deepEqual(await reply.journal.own(reply.editor.key), row, 'wrong-typed reply history keeps the entire stored row');
      assert.equal(reply.session.acknowledgedSnapshot, null);
      if (kind === 'submission') assert.equal(reply.calls.filter(c => c.name === 'submission').length, before,
        'malformed frozen submission refuses before projection and canonical lookup');
    });
  }
  for (const f of [note, reply]) {
    assert.equal(f.row.snapshot.attempts.find(a => a.ticket).ticket.draft.revision, 0, 'first-save ticket remains revision zero');
    await install(f, () => {}); await f.registry.cleanup.own(f.session);
    assert.equal(await f.journal.own(f.editor.key), undefined, 'original valid history still retires');
  }
});

test('cleanup pending refused detached and missing-pin histories retain original envelopes', async t => {
  const f = await retainedAcknowledgement(t, 'reply', true), snapshot = copy(f.row.snapshot);
  for (const mutate of [
    s => { s.attempts[0].receipt = null; }, s => { s.attempts[0].receipt.status = 'rejected'; },
    s => { s.attempts[0].detached = true; }, s => { delete s.attempts[0].envelope.expected.authority; },
    s => { s.attempts[0].envelope.expected.authority.authority_epoch = 'historical'; },
    s => { s.submissions[0].status = 'prepared'; }, s => { s.submissions[0].status = 'refused'; },
    s => { s.submissions[0].detached = true; }, s => { delete s.submissions[0].authority; },
    s => { s.submissions[0].snapshot.quotes.push({ text: 'unconfirmed' }); },
  ]) {
    const altered = copy(snapshot); mutate(altered);
    await f.journal.save(altered); const row = await f.journal.own(f.editor.key);
    assert.equal(await f.registry.cleanup.confirm(row, f.editor.context), false);
    assert.deepEqual(await f.journal.own(f.editor.key), row, 'whole row and exact retained envelope survive');
  }
  await f.journal.save(snapshot); await f.registry.cleanup.own(f.session);
  assert.equal(await f.journal.own(f.editor.key), undefined);
});

test('cleanup held canonical read cannot retire newer writing or a newer exact stamp', async t => {
  const f = await retainedAcknowledgement(t), entered = deferred(), release = deferred();
  f.transport.view = async (name, args) => { const answer = await f.read(name, args); if (name === 'editor_state') { entered.resolve(); await release.promise; } return answer; };
  const cleaning = f.registry.cleanup.own(f.session); await entered.promise;
  f.editor.edit({ body: 'Newer B survives late cleanup' }); await f.registry.edited(f.editor); f.registry.cancelSave(f.editor);
  const newer = await f.journal.own(f.editor.key); release.resolve(); await cleaning; await cleanupSettled(f, f.editor);
  assert.deepEqual(await f.journal.own(f.editor.key), newer); assert.equal(f.editor.dirty, true);
  assert.equal(f.session.acknowledgedSnapshot ?? null, null);
  f.transport.view = f.read;
  await f.registry.flush(f.editor); await cleanupSettled(f, f.editor);
  assert.equal(await f.journal.own(f.editor.key), undefined);
});

test('cleanup deletion failure keeps the copy quiet and reconnect retires it', async t => {
  const f = await retainedAcknowledgement(t, 'reply', true);
  assert.equal(f.editor.submissions[0].status, 'confirmed');
  const remove = f.backend.removeExact;
  f.backend.removeExact = async () => { throw Error('strict cleanup transaction aborted'); };
  await f.registry.cleanup.own(f.session);
  assert.deepEqual(await f.journal.own(f.editor.key), f.row);
  assert.equal(f.editor.dirty, false); assert.equal(f.editor.journalError, null);
  assert.equal(f.registry.status(f.editor), 'Saved to Theseus');
  assert.equal(f.session.acknowledgedSnapshot ?? null, null);
  f.editor.journalError = 'A new draft could not be saved on this device';
  assert.deepEqual(f.registry.saveSign(f.editor),
    { state: 'attention', text: 'Recovery copy unavailable — keep this page open' });
  f.editor.journalError = null;
  f.backend.removeExact = remove;
  f.registry.cleanup.reconnected();
  await cleanupSettled(f, f.editor);
  assert.equal(await f.journal.own(f.editor.key), undefined);
});

test('cleanup newer unpersisted edit and same-snapshot newer stamp each defeat captured retirement', async t => {
  for (const change of ['edit', 'stamp']) {
    const f = await retainedAcknowledgement(t), entered = deferred(), release = deferred();
    f.transport.view = async (name, args) => { const answer = await f.read(name, args); if (name === 'editor_state') { entered.resolve(); await release.promise; } return answer; };
    const cleaning = f.registry.cleanup.own(f.session); await entered.promise;
    if (change === 'edit') f.editor.edit({ body: 'Newer version before persistence' });
    else await f.journal.save(f.row.snapshot);
    const latest = await f.journal.own(f.editor.key); release.resolve(); await cleaning;
    assert.deepEqual(await f.journal.own(f.editor.key), latest, change + ' invalidates the captured retirement');
    assert.equal(f.session.acknowledgedSnapshot ?? null, null);
  }
});

test('cleanup row scope source revision and malformed history fail closed before canonical reads', async t => {
  const f = await retainedAcknowledgement(t), original = f.row;
  for (const mutate of [
    r => { r.scope = JSON.stringify(['foreign', f.bootstrap.actor]); },
    r => { r.snapshot.context.actor = 'foreign'; }, r => { r.snapshot.sourceRef.revision = 23; },
    r => { r.snapshot.context.topicId = 'wrong'; }, r => { r.active = 0; r.superseded_by = 'descendant'; },
    r => { r.snapshot.attempts[0].ticket.key = 'wrong'; },
    r => { r.snapshot.attempts[0].ticket.draft.body = 'changed original ticket'; },
  ]) {
    const row = copy(original); mutate(row);
    assert.equal(await f.registry.cleanup.confirm(row, f.editor.context), false);
    assert.deepEqual(await f.journal.own(f.editor.key), original);
  }
});

test('cleanup confirmations yield every ten exact reads and candidate cleanup considers only the loaded page', async t => {
  const f = await retainedAcknowledgement(t), { editor, session } = f;
  f.transport.view = async (name, args) => { const answer = await f.read(name, args); return name === 'editor_state' ? { ...answer, draft: null } : answer; };
  for (let i = 0; i < 21; ++i) { editor.edit({ body: 'Acknowledged ' + i }); await f.registry.flush(editor); }
  await cleanupSettled(f, editor);
  let confirmations = 0, batches = [], commands = 0;
  f.registry.cleanup.yieldBatch = async () => { batches.push(confirmations); };
  f.transport.view = async (name, args) => { if (name === 'operation') ++confirmations; return f.read(name, args); };
  const command = f.transport.command; f.transport.command = (...args) => { ++commands; return command(...args); };
  const row = await f.journal.own(editor.key);
  await f.registry.cleanup.own(session);
  assert.equal(await f.journal.own(editor.key), undefined);
  assert.equal(confirmations, 22); assert.deepEqual(batches, [10, 20]); assert.equal(commands, 0);
  const all = Array.from({ length: 12 }, (_, n) => ({ ...copy(row), writerId: 'closed-' + n,
    id: JSON.stringify([editor.key, 'closed-' + n]), availability: 'available' }));
  const retired = [], pages = [];
  f.backend.forEditor = async (key, options) => { pages.push({ key, ...options }); return { items: all.slice(0, 10), nextCursor: 'next-page' }; };
  f.backend.retireAcknowledged = async (key, candidate, confirm) => { assert.equal(key, editor.key); if (!await confirm(candidate)) return false; retired.push(candidate.id); return true; };
  const shown = [];
  const page = await f.registry.recoveryCandidates(editor, { limit: 10 }, checked => shown.push(checked));
  assert.equal(page.items.length, 0); assert.equal(page.nextCursor, 'next-page');
  assert.deepEqual(shown, [page], 'the checked page is shown once, as discovery returns it');
  assert.equal(pages.length, 1); assert.deepEqual(retired, all.slice(0, 10).map(r => r.id));
  assert.equal(commands, 0);
});

test('cleanup retirement token cannot suppress recovery after another editor learns a new authority', async t => {
  const f = await fixture(t), p = await f.open(1), editor = p.editors.reply;
  editor.edit({ body: 'Previously acknowledged in E1' }); await f.registry.flush(editor); await cleanupSettled(f, editor);
  assert.equal(await f.journal.own(editor.key), undefined);
  f.registry.runtime.current = { ...f.registry.runtime.current, authority_epoch: 'E2' };
  await f.registry.persistLocal(editor); await cleanupSettled(f, editor);
  assert.equal((await f.journal.own(editor.key))?.snapshot.draft.body, 'Previously acknowledged in E1', 'changed shared authority invalidates acknowledgement token');
});

test('cleanup malformed unrecognized writing cannot be silently omitted from acknowledgement', async t => {
  const f = await retainedAcknowledgement(t);
  const row = copy(f.row); row.snapshot.draft.unrecognizedWriting = 'keep exact recovery';
  assert.equal(await f.registry.cleanup.confirm(row, f.editor.context), false, 'unknown writing is retained');
});

test('without admission capability cleanup-first read drains before foreground pair while local persistence stays independent', async t => {
  const f = await retainedAcknowledgement(t, 'reply', false, { noReadAdmission: true }), entered = deferred(), release = deferred();
  const bootstrap = f.transport.bootstrap; let held = true, overlapped = 0;
  f.transport.bootstrap = async options => { const answer = await bootstrap(options); entered.resolve(); await release.promise; return answer; };
  f.transport.view = (...args) => { if (held && ['source', 'editor_state'].includes(args[0])) ++overlapped; return f.read(...args); };
  const cleaning = f.registry.cleanup.own(f.session); await entered.promise;
  const opening = f.open(0).then(value => ({ value }), error => ({ error }));
  f.editor.edit({ body: 'B journals while cleanup is held' }); await f.registry.edited(f.editor); f.registry.cancelSave(f.editor);
  assert.equal((await f.journal.own(f.editor.key)).snapshot.draft.body, 'B journals while cleanup is held');
  assert.equal((await f.registry.flush(f.editor)).status, 'committed', 'private command proceeds while cleanup is held');
  await new Promise(resolve => setTimeout(resolve, 20));
  const observed = overlapped; held = false; release.resolve(); await cleaning; const result = await opening;
  assert.equal(observed, 0, 'foreground pair cannot overlap the in-flight cleanup read');
  assert.equal(result.error, undefined); assert.deepEqual(result.value.source.source_ref, f.facts.sources[0]);
});

test('foreground-first pair excludes new cleanup reads without retrying or deleting', async t => {
  const f = await retainedAcknowledgement(t), entered = deferred(), release = deferred();
  let reads = 0, cleanupReads = 0;
  const bootstrap = f.transport.bootstrap;
  f.transport.bootstrap = options => { ++cleanupReads; return bootstrap(options); };
  f.transport.view = async (name, args, options) => {
    const answer = await f.read(name, args, options);
    if ((name === 'source' ? args.id : args.source_ref?.id) === f.facts.sources[0].id) {
      if (++reads === 2) entered.resolve(); await release.promise;
    }
    return answer;
  };
  const opening = f.open(0).then(value => ({ value }), error => ({ error })); await entered.promise;
  await f.registry.cleanup.own(f.session);
  const observed = cleanupReads; release.resolve(); const result = await opening;
  assert.equal(observed, 0, 'foreground reservation prevents new cleanup confirmations');
  assert.equal(result.error, undefined); assert.ok(await f.journal.own(f.editor.key));
});

test('opening recovery confirms a kept copy while foreground reading stays reserved', async t => {
  for (const noReadAdmission of [false, true]) {
    await t.test(noReadAdmission ? 'legacy foreground priority' : 'independent background lane', async t => {
      const f = await retainedAcknowledgement(t, 'reply', false, { noReadAdmission });
      const cleanup = f.registry.cleanup, boot = f.transport.bootstrap, classes = [];
      const releases = [cleanup.foreground()];
      f.transport.bootstrap = options => {
        classes.push(options?.readClass);
        releases.push(cleanup.foreground());
        return boot(options);
      };
      try {
        const current = () => f.session.registered();
        const read = cleanup.openingRead(current), started = performance.now();
        await cleanup.discover(f.session, async () => ({ items: [], nextCursor: null }), () => {}, read);
        const kept = await f.journal.own(f.editor.key);
        if (noReadAdmission) {
          assert.deepEqual(classes, []);
          assert.deepEqual(kept, f.row);
        } else {
          assert.deepEqual(classes, ['background', 'background']);
          assert.equal(kept, undefined);
          assert.ok(performance.now() - started < 3_000, 'foreground pressure does not defer the proof');
        }
      } finally {
        for (const foreground of releases) foreground.release();
      }
    });
  }
});

test('an opening recovery pass retains later copies after its first deferral', async t => {
  const f = await retainedAcknowledgement(t), cleanup = f.registry.cleanup;
  const read = cleanup.openingRead(() => f.session.registered());
  const boot = f.transport.bootstrap;
  let attempted = 0;
  f.transport.bootstrap = async () => { attempted++; throw Object.assign(Error('busy'), { status: 503 }); };
  const page = async () => ({ items: [], nextCursor: null });
  await cleanup.discover(f.session, page, () => {}, read);
  f.transport.bootstrap = async options => { attempted++; return boot(options); };
  await cleanup.discover(f.session, page, () => {}, read);
  assert.equal(attempted, 1);
  assert.deepEqual(await f.journal.own(f.editor.key), f.row);
});

test('cleanup busy reply retains exact row and never retries', async t => {
  const f = await retainedAcknowledgement(t), bootstrap = f.transport.bootstrap; let calls = 0;
  f.transport.bootstrap = async () => { ++calls; throw Object.assign(Error('busy'), { status: 503, details: { recorded: false, error: { code: 'SERVER_BUSY', retryable: true } } }); };
  await f.registry.cleanup.own(f.session);
  assert.equal(calls, 1); assert.deepEqual(await f.journal.own(f.editor.key), f.row);
  assert.equal(f.session.acknowledgedSnapshot ?? null, null);
  f.transport.bootstrap = bootstrap; await f.registry.cleanup.own(f.session);
  assert.equal(await f.journal.own(f.editor.key), undefined);
});

test('without admission capability cleanup stalled transport aborts after budget and timed-out foreground never dispatches late', async t => {
  const f = await retainedAcknowledgement(t, 'reply', false, { noReadAdmission: true }), entered = deferred(), bootstrap = f.transport.bootstrap;
  let aborted = false, sourceReads = 0, rescued = false;
  f.registry.runtime.readTimeoutMs = 100;
  f.transport.bootstrap = async options => {
    // Cleanup's budget is already running. Start the foreground drain and
    // observe abort at transport entry, even if HTTP takes the whole budget.
    entered.resolve();
    const signal = options?.signal;
    if (!signal) return bootstrap(options); // the missing abort must still fail below
    const stalled = deferred();
    const abort = () => { aborted = true; stalled.resolve(); };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    let rescue;
    try {
      const answer = await bootstrap(options);
      rescue = setTimeout(() => { rescued = true; stalled.resolve(); }, 250);
      await stalled.promise;
      if (aborted) throw Error('fixture response aborted');
      return answer;
    } finally {
      clearTimeout(rescue);
      signal.removeEventListener('abort', abort);
    }
  };
  f.transport.view = (...args) => { if (args[0] === 'source') ++sourceReads; return f.read(...args); };
  const cleaning = f.registry.cleanup.own(f.session); await entered.promise;
  f.registry.runtime.readTimeoutMs = 20;
  const result = await f.open(0).then(value => ({ value }), error => ({ error }));
  const issued = sourceReads;
  await cleaning;
  assert.ok(result.error, 'foreground drain has a finite failure result');
  assert.equal(issued, 0, 'expired drain starts no source request');
  assert.equal(aborted, true, 'cleanup aborts its own never-arriving response');
  assert.equal(rescued, false, 'instrument rescue never supplies successful cleanup settlement');
  assert.equal(sourceReads, 0, 'late settlement cannot dispatch the expired foreground pair');
  assert.equal((await f.journal.own(f.editor.key)).snapshot.draft.body, f.row.snapshot.draft.body);
  f.transport.bootstrap = bootstrap; f.registry.runtime.readTimeoutMs = 5000;
  assert.deepEqual((await f.open(0)).source.source_ref, f.facts.sources[0]);
  assert.equal(sourceReads, 1, 'only the fresh opening dispatches a source read');
});

test('cleanup serializes actual transport across reply and note editors', async t => {
  const f = await retainedAcknowledgement(t), note = f.registry.current.editors.note;
  f.transport.view = async (name, args, options) => {
    const answer = await f.read(name, args, options); return name === 'editor_state' ? { ...answer, note: null } : answer;
  };
  note.edit({ body: 'Canonical note for transport isolation' }); await f.registry.flush(note); await cleanupSettled(f, note);
  f.transport.view = f.read;
  const bootstrap = f.transport.bootstrap, release = deferred(), entered = deferred();
  let active = 0, maximum = 0;
  f.transport.bootstrap = async options => {
    ++active; maximum = Math.max(maximum, active); entered.resolve();
    try { const answer = await bootstrap(options); await release.promise; return answer; }
    finally { --active; }
  };
  const a = f.registry.cleanup.own(f.session); await entered.promise;
  const b = f.registry.cleanup.own(f.registry.sessionFor(note));
  await new Promise(resolve => setTimeout(resolve, 20)); release.resolve(); await Promise.all([a, b]);
  assert.equal(maximum, 1, 'only one cleanup transport may be in flight in this registry');
  assert.equal(await f.journal.own(f.editor.key), undefined); assert.equal(await f.journal.own(note.key), undefined);
});

test('cleanup correction resumes after a foreground response settles beyond its deadline', async t => {
  const f = await retainedAcknowledgement(t), entered = deferred(), release = deferred(), settled = deferred();
  t.after(() => release.resolve());
  const bootstrap = f.transport.bootstrap; let dispatched = 0;
  f.transport.bootstrap = options => { ++dispatched; return bootstrap(options); };
  f.registry.runtime.readTimeoutMs = 50;
  // This is a client-side hold after Store/HTTP completion, not held server work.
  f.transport.view = async (name, args, options) => {
    if (name !== 'source') return f.read(name, args, options);
    const answer = await f.read(name, args); // deliberately ignores AbortSignal
    entered.resolve(); await release.promise; settled.resolve(); return answer;
  };
  const opening = f.open(0).then(value => ({ value }), error => ({ error }));
  await entered.promise; const result = await opening;
  assert.match(result.error?.message ?? '', /timed out/);
  await cleanupSettled(f, f.editor);
  await f.registry.cleanup.own(f.session);
  assert.equal(dispatched, 0, 'unsettled foreground response still excludes cleanup dispatch');
  t.diagnostic('reservation before late settlement: ' + f.registry.cleanup.foregroundCount);
  release.resolve(); await settled.promise;
  await new Promise(resolve => setImmediate(resolve));
  t.diagnostic('reservation after late settlement: ' + f.registry.cleanup.foregroundCount);
  f.transport.view = f.read; f.registry.runtime.readTimeoutMs = 5000;
  await f.registry.cleanup.own(f.session);
  assert.equal(await f.journal.own(f.editor.key), undefined, 'cleanup retires acknowledged writing after late foreground settlement');
});

test('without admission capability cleanup correction resumes after a foreground drain times out without dispatching', async t => {
  const f = await retainedAcknowledgement(t, 'reply', false, { noReadAdmission: true }), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  const bootstrap = f.transport.bootstrap;
  f.transport.bootstrap = async options => {
    const answer = await bootstrap(options); entered.resolve(); await release.promise; return answer;
  };
  let sourceReads = 0;
  f.transport.view = (...args) => { if (args[0] === 'source') ++sourceReads; return f.read(...args); };
  const cleaning = f.registry.cleanup.own(f.session); await entered.promise;
  f.registry.runtime.readTimeoutMs = 50;
  const result = await f.open(0).then(value => ({ value }), error => ({ error }));
  assert.match(result.error?.message ?? '', /timed out/);
  assert.equal(sourceReads, 0, 'expired foreground drain dispatches no source pair');
  t.diagnostic('reservation after drain timeout: ' + f.registry.cleanup.foregroundCount);
  f.registry.runtime.readTimeoutMs = 5000; release.resolve(); await cleaning;
  await cleanupSettled(f, f.editor);
  assert.equal(sourceReads, 0, 'late cleanup settlement never dispatches the expired foreground');
  assert.equal(await f.journal.own(f.editor.key), undefined, 'cleanup retires acknowledged writing after foreground drain timeout');
});

test('cleanup correction rechecks a queued read when foreground reserves after enqueue', async t => {
  const f = await retainedAcknowledgement(t), note = f.registry.current.editors.note;
  f.transport.view = async (...args) => {
    const answer = await f.read(...args); return args[0] === 'editor_state' ? { ...answer, note: null } : answer;
  };
  note.edit({ body: 'Acknowledged note queued behind reply' });
  await f.registry.flush(note); await cleanupSettled(f, note); f.transport.view = f.read;
  const entered = deferred(), queued = deferred(), release = deferred(), foreground = deferred(), finish = deferred();
  t.after(() => { release.resolve(); finish.resolve(); });
  const bootstrap = f.transport.bootstrap; let bootstraps = 0;
  f.transport.bootstrap = async options => {
    ++bootstraps; const answer = await bootstrap(options);
    if (bootstraps === 1) { entered.resolve(); await release.promise; }
    return answer;
  };
  const read = f.registry.cleanup.read.bind(f.registry.cleanup); let requests = 0;
  f.registry.cleanup.read = operation => {
    const promise = read(operation); if (++requests === 2) queued.resolve(); return promise;
  };
  let pairReads = 0;
  f.transport.view = async (name, args, options) => {
    const answer = await f.read(name, args, options);
    if ((name === 'source' ? args.id : args.source_ref?.id) === f.facts.sources[0].id) {
      if (++pairReads === 2) foreground.resolve(); await finish.promise;
    }
    return answer;
  };
  const a = f.registry.cleanup.own(f.session); await entered.promise;
  const b = f.registry.cleanup.own(f.registry.sessionFor(note)); await queued.promise;
  const opening = f.open(0).then(value => ({ value }), error => ({ error }));
  release.resolve(); await foreground.promise; await Promise.all([a, b]);
  assert.equal(bootstraps, 1, 'already queued cleanup cannot dispatch after foreground reserves');
  assert.ok(await f.journal.own(note.key));
  finish.resolve(); assert.equal((await opening).error, undefined);
  await f.registry.cleanup.own(f.registry.sessionFor(note));
  assert.equal(await f.journal.own(note.key), undefined, 'deferred acknowledged note retires on explicit later cleanup');
});

test('cleanup correction keeps the row when authority changes after confirmation before deletion', async t => {
  const f = await retainedAcknowledgement(t), remove = f.journal.removeExact.bind(f.journal);
  f.journal.removeExact = (...args) => {
    f.registry.runtime.current = { ...f.registry.runtime.current, authority_epoch: 'E2-at-deletion' };
    return remove(...args);
  };
  await f.registry.cleanup.own(f.session);
  assert.deepEqual(await f.journal.own(f.editor.key), f.row, 'post-confirm authority change keeps the exact stored row');
  assert.equal(f.session.acknowledgedSnapshot, null, 'post-confirm authority change issues no retirement token');
});

test('registry opens full source and separately keyed note/reply with one runtime', async t => {
  const f = await fixture(t), p = await f.open();
  const page = await f.api.view('topic_messages', { topic_id: f.facts.topic_id, limit: 1 });
  assert.equal(page.items[0].preview, true);
  assert.ok(p.source.body.length > page.items[0].body.length);
  assert.deepEqual(p.source.source_ref, f.facts.sources[0]);
  assert.notEqual(p.editors.reply.key, p.editors.note.key);
  assert.equal(p.editors.reply.context.actor, f.bootstrap.actor);
  assert.equal(p.editors.note.context.instanceId, f.bootstrap.instance_id);
  assert.equal(f.registry.sessionFor(p.editors.reply).runtime, f.registry.sessionFor(p.editors.note).runtime);
  assert.deepEqual(f.calls.filter(call => call.type === 'command'), []);
});

test('late X source cannot replace Y or create another set of editors', async t => {
  const f = await fixture(t), held = deferred(), entered = deferred();
  f.transport.view = async (name, args) => {
    const answer = await f.api.view(name, args);
    if (name === 'source' && (args.source_ref ?? args).id === f.facts.sources[0].id) { entered.resolve(); await held.promise; }
    return answer;
  };
  const openingX = f.open(0); await entered.promise;
  const y = await f.open(1);
  held.resolve(); await openingX;
  assert.equal(f.registry.current, y); assert.deepEqual(f.shown, [y]);
  const again = await f.open(1);
  assert.equal(again.editors.reply, y.editors.reply);
  assert.equal(again.editors.note, y.editors.note);
});

for (const bad of ['source instance', 'source identity', 'state instance', 'state source', 'destination']) {
  test(`open refuses mismatched ${bad} without showing or writing`, async t => {
    const f = await fixture(t);
    f.transport.view = async (name, args) => {
      const answer = await f.api.view(name, args);
      if (name === 'source' && bad === 'source instance') answer.instance_id = 'other-instance';
      if (name === 'source' && bad === 'source identity') answer.source_ref = f.facts.sources[1];
      if (name === 'editor_state' && bad === 'state instance') answer.instance_id = 'other-instance';
      if (name === 'editor_state' && bad === 'state source') answer.source_ref = f.facts.sources[1];
      if (name === 'editor_state' && bad === 'destination') answer.destination.topic_id = 'other-topic';
      return answer;
    };
    await assert.rejects(f.open(), /identity|instance|source|destination|match/i);
    assert.equal(f.shown.length, 0); assert.equal(f.rows.size, 0);
    assert.equal(f.calls.filter(call => call.type === 'command').length, 0);
  });
}

test('typing journals exact B while an earlier real save response is held', async t => {
  const f = await fixture(t), p = await f.open(), editor = p.editors.reply;
  const entered = deferred(), release = deferred();
  f.transport.command = async envelope => {
    const answer = await f.api.command(envelope);
    if (envelope.kind === 'draft.save') { entered.resolve(); await release.promise; }
    return answer;
  };
  editor.edit({ body: 'Earlier writing' }); await f.registry.edited(editor);
  const saving = f.registry.flush(editor); await entered.promise;
  editor.edit({ body: 'Newer B while network waits', caret: { start: 7, end: 7 } });
  const journaling = f.registry.edited(editor);
  await new Promise(resolve => setImmediate(resolve));
  const row = await f.journal.own(editor.key);
  assert.equal(row.snapshot.draft.body, 'Newer B while network waits');
  await journaling;
  assert.deepEqual(row.snapshot.draft.caret, { start: 7, end: 7 });
  assert.match(f.registry.status(editor), /device|not yet saved/i);
  release.resolve(); await saving;
  assert.equal(editor.draft.body, 'Newer B while network waits'); assert.equal(editor.dirty, true);
  assert.doesNotMatch(f.registry.status(editor), /^Saved to Theseus$/);
});

test('local recovery success alone never claims a server acknowledgement', async t => {
  const f = await fixture(t), p = await f.open(), editor = p.editors.note;
  f.transport.command = async () => { throw Error('Offline fixture'); };
  editor.edit({ body: 'Private local note' }); await f.registry.edited(editor);
  assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'Private local note');
  assert.match(f.registry.status(editor), /device|not yet saved/i);
  await f.registry.flush(editor);
  assert.equal((await f.state(0)).note, null);
  assert.equal(editor.dirty, true); assert.doesNotMatch(f.registry.status(editor), /^Saved to Theseus$/);
});

// The saving sign beside the writing: a short word, and a state the page
// marks it with. It says whether this device and Theseus each hold the
// writing yet, and says so while Close keeps it, so the person knows when it
// is safe to leave.
test('the saving sign follows the writing to this device, then to Theseus, and through Close', async t => {
  const f = await fixture(t), x = await f.open(0), reply = x.editors.reply;
  const put = f.backend.put, command = f.transport.command;
  t.after(() => { f.backend.put = put; f.transport.command = command; });
  const sign = () => [f.registry.saveSign?.(reply).state, f.registry.status(reply)];
  let held = deferred(), entered = deferred();
  f.backend.put = async row => { entered.resolve(); await held.promise; return put(row); };
  reply.edit({ body: 'Signed writing' });
  const local = f.registry.edited(reply); await entered.promise;
  assert.deepEqual(sign(), ['saving', 'Saving on this device…']);
  held.resolve(); await local; f.backend.put = put;
  assert.deepEqual(sign(), ['saving', 'Saved on this device — saving to Theseus…'], 'a save to Theseus is on its way');
  held = deferred(); entered = deferred();
  f.transport.command = async envelope => { entered.resolve(); await held.promise; return command(envelope); };
  const saving = f.registry.flush(reply); await entered.promise;
  assert.deepEqual(sign(), ['saving', 'Saved on this device — saving to Theseus…'], 'the save to Theseus is under way');
  held.resolve(); await saving;
  assert.deepEqual(sign(), ['saved', 'Saved to Theseus'], 'safe to leave from anywhere');
  f.transport.command = async () => { throw Error('Offline fixture'); };
  reply.edit({ body: 'Signed writing, offline' }); await f.registry.edited(reply); await f.registry.flush(reply);
  assert.deepEqual(sign(), ['device', 'Saved on this device — not yet saved to Theseus'], 'nothing is on its way to Theseus');
  held = deferred(); entered = deferred();
  f.backend.put = async row => { entered.resolve(); await held.promise; return put(row); };
  reply.edit({ body: 'Signed writing at Close' });
  const painted = [];
  f.registry.activity = () => painted.push([f.registry.isWritable(x, reply), ...sign()]);
  const closing = f.registry.close(x, { explicit: true }); await entered.promise;
  assert.deepEqual(sign(), ['saving', 'Closing — saving on this device…']);
  assert.deepEqual(painted, [[false, 'saving', 'Closing — saving on this device…']], 'the page is told as Close starts');
  held.resolve(); assert.equal(await closing, true);
  f.backend.put = async () => { throw Error('Injected recovery failure'); };
  const y = await f.open(0), again = y.editors.reply;
  again.edit({ body: 'Not kept' }); await f.registry.edited(again).catch(() => {});
  assert.deepEqual([f.registry.saveSign?.(again).state, f.registry.status(again)], ['attention', 'Recovery copy unavailable — keep this page open']);
});

// The Closing words belong to the Reader being closed; the topic composer
// behind it keeps its own sign.
test('the Closing words mark only the writing being closed', async t => {
  const f = await fixture(t);
  const topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const composer = (await f.registry.initializeInline(topic)).editors.reply;
  const x = await f.open(0), reply = x.editors.reply, put = f.backend.put, entered = deferred(), release = deferred();
  t.after(() => { release.resolve(); f.backend.put = put; });
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  reply.edit({ body: 'Closing writing' });
  const closing = f.registry.close(x, { explicit: true }); await entered.promise;
  assert.equal(f.registry.status(reply), 'Closing — saving on this device…');
  assert.deepEqual(f.registry.saveSign(composer), { state: 'saved', text: 'Saved to Theseus' });
  release.resolve(); assert.equal(await closing, true);
  // A mode change during Close leaves the Reader open, so it is not closing.
  const y = await f.open(1), again = y.editors.reply, held = deferred(), kept = deferred();
  t.after(() => kept.resolve());
  f.backend.put = async row => { held.resolve(); await kept.promise; return put(row); };
  again.edit({ body: 'Writing that stays' });
  const abandoned = f.registry.close(y, { explicit: true }); await held.promise;
  f.registry.setMode('note');
  assert.equal(f.registry.status(again), 'Saving on this device…');
  kept.resolve(); assert.equal(await abandoned, false);
});

test('late close after another source opened does not close the new presentation', async t => {
  const f = await fixture(t), x = await f.open(), entered = deferred(), release = deferred();
  const put = f.backend.put;
  f.backend.put = async row => {
    if (row.editorKey === x.editors.reply.key) { entered.resolve(); await release.promise; }
    return put(row);
  };
  x.editors.reply.edit({ body: 'Retain X before closing' });
  const journaled = f.registry.edited(x.editors.reply); await entered.promise;
  const closing = f.registry.close(x);
  const openingY = f.open(1);
  release.resolve(); await journaled;
  const y = await openingY; await closing;
  assert.equal(f.registry.current, y); assert.equal(f.closed.length, 0);
  assert.equal((await f.journal.own(x.editors.reply.key)).snapshot.draft.body, 'Retain X before closing');
});

test('failed recovery write blocks close while keeping writing editable', async t => {
  const f = await fixture(t), p = await f.open(), editor = p.editors.reply;
  f.backend.put = async () => { throw Error('Injected recovery quota failure'); };
  editor.edit({ body: 'Unjournaled exact writing' });
  await assert.rejects(f.registry.edited(editor), /quota|recovery/i);
  assert.equal(await f.registry.close(p), false);
  assert.equal(f.registry.current, p); assert.equal(f.closed.length, 0);
  assert.equal(editor.draft.body, 'Unjournaled exact writing');
  assert.match(f.registry.status(editor), /Recovery copy unavailable/);
  editor.edit({ body: 'Still editable' }); assert.equal(editor.draft.body, 'Still editable');
});

test('confirmed local recovery allows close while private server save is offline', async t => {
  const f = await fixture(t), p = await f.open(), editor = p.editors.reply;
  f.transport.command = async () => { throw Error('Offline fixture'); };
  editor.edit({ body: 'Recover this after closing' }); await f.registry.edited(editor);
  await f.registry.flush(editor);
  assert.equal(await f.registry.close(p), true);
  assert.deepEqual(f.closed, [p]);
  assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'Recover this after closing');
});

test('send freezes A at the input before a journal wait and preserves B', async t => {
  const f = await fixture(t), p = await f.open(), editor = p.editors.reply;
  editor.edit({ body: 'Exact A' }); await f.registry.edited(editor);
  const entered = deferred(), release = deferred(), put = f.backend.put;
  f.backend.put = async row => { entered.resolve(); await release.promise; return put(row); };
  const sending = f.registry.send(editor, { stay: true, presentation: p });
  assert.equal(editor.submissions.at(-1).snapshot.body, 'Exact A');
  assert.equal(editor.draft.body, '');
  editor.edit({ body: 'Newer B' }); const journaled = f.registry.edited(editor);
  await entered.promise; release.resolve(); await sending; await journaled;
  const item = editor.submissions.at(-1); assert.equal(item.status, 'confirmed');
  const source = await f.api.view('source', { kind: 'message', id: item.receipt.result.message_id });
  assert.equal(source.body, 'Exact A'); assert.equal(editor.draft.body, 'Newer B');
  assert.equal(f.closed.length, 0);
});

test('late send-return preparation cannot navigate away from Y', async t => {
  const f = await fixture(t), x = await f.open(), editor = x.editors.reply;
  const entered = deferred(), release = deferred();
  f.transport.command = async envelope => {
    const answer = await f.api.command(envelope);
    if (envelope.kind === 'submission.prepare') { entered.resolve(); await release.promise; }
    return answer;
  };
  editor.edit({ body: 'A from X' }); await f.registry.edited(editor);
  const sending = f.registry.send(editor, { stay: false, presentation: x }); await entered.promise;
  editor.edit({ body: 'B from X' }); await f.registry.edited(editor);
  const y = await f.open(1);
  release.resolve(); await sending;
  assert.equal(f.registry.current, y); assert.equal(f.closed.length, 0);
  assert.equal(editor.submissions.at(-1).status, 'confirmed'); assert.equal(editor.draft.body, 'B from X');
});

test('late note-save after switching to reply cannot close that reply or send it', async t => {
  const f = await fixture(t), p = await f.open();
  f.registry.setMode('note'); const notePresentation = f.registry.current;
  const entered = deferred(), release = deferred();
  f.transport.command = async envelope => {
    f.calls.push({ type: 'command', envelope: copy(envelope) });
    const answer = await f.api.command(envelope);
    if (envelope.kind === 'note.save') { entered.resolve(); await release.promise; }
    return answer;
  };
  p.editors.note.edit({ body: 'Private note only' }); await f.registry.edited(p.editors.note);
  p.editors.reply.edit({ body: 'Unsent hidden reply' }); await f.registry.edited(p.editors.reply);
  const saving = f.registry.saveNote(p.editors.note, notePresentation); await entered.promise;
  f.registry.setMode('reply'); const replyPresentation = f.registry.current;
  release.resolve();
  assert.equal(await saving, null, 'the note is no longer in front: Done has nothing to say');
  assert.equal(f.registry.current, replyPresentation); assert.equal(f.closed.length, 0);
  assert.equal(p.editors.reply.draft.body, 'Unsent hidden reply');
  assert.equal((await f.state(0)).note.body, 'Private note only');
  assert.ok(f.calls.filter(call => call.type === 'command').every(call => call.envelope.kind === 'note.save'));
});

test('opening retained pending work looks up original operations without replay', async t => {
  const f = await fixture(t), x = await f.open(), editor = x.editors.reply;
  f.transport.command = async envelope => {
    f.calls.push({ type: 'command', envelope: copy(envelope) });
    const answer = await f.api.command(envelope);
    if (envelope.kind === 'message.send') throw Error('Lost HTTP response after commit');
    return answer;
  };
  editor.edit({ body: 'One public A' }); await f.registry.edited(editor);
  await f.registry.send(editor, { stay: true, presentation: x });
  editor.edit({ body: 'Private B' }); await f.registry.edited(editor);
  const count = f.calls.filter(call => call.type === 'command').length;
  await f.open(1); const reopened = await f.open(0);
  await f.registry.checkConfirmation(reopened.editors.reply);
  assert.equal(f.calls.filter(call => call.type === 'command').length, count);
  assert.equal(reopened.editors.reply.submissions.at(-1).status, 'confirmed');
  assert.equal(reopened.editors.reply.draft.body, 'Private B');
  const messages = await f.api.view('topic_messages', { topic_id: f.facts.topic_id, limit: 50 });
  assert.equal(messages.items.filter(message => message.body === 'One public A').length, 1);
});

test('pending continuation is explicit and scoped, and discovery never sends', async t => {
  const f = await fixture(t, { pendingPageSize: 2 });
  const prepared = [];
  for (let index = 0; index < 3; index++) {
    const state = await f.state(0), draft = state.draft;
    const envelope = (kind, args, target, expected = {}) => ({ v: 1, instance_id: f.bootstrap.instance_id,
      operation_id: crypto.randomUUID(), kind, target, args, expected: { ...expected, authority: {
        authority_id: f.bootstrap.authority.authority_id, authority_epoch: f.bootstrap.authority.authority_epoch,
      } } });
    const saved = await f.api.command(envelope('draft.save', {
      source_ref: f.facts.sources[0], topic_id: f.facts.topic_id,
      generation: draft.generation, body: `Previously prepared ${index}`,
    }, { draft_id: draft.id }, { draft_revision: draft.revision }));
    assert.equal(saved.status, 'committed');
    const submission = crypto.randomUUID();
    const receipt = await f.api.command(envelope('submission.prepare', {
      draft_id: draft.id, submission_id: submission, send_operation_id: crypto.randomUUID(),
    }, { topic_id: f.facts.topic_id }, { draft_revision: saved.result.draft_revision }));
    assert.equal(receipt.status, 'committed'); prepared.push(submission);
  }
  const p = await f.open(), reply = p.editors.reply;
  const first = f.registry.pending(reply);
  assert.equal(first.items.length, 2); assert.notEqual(first.next_cursor, null);
  assert.equal(first.items.some(item => item.id === prepared.at(-1)), false);
  assert.equal(f.calls.filter(call => call.type === 'view' && call.name === 'submissions').length, 0);
  assert.equal(f.registry.doubt(reply).unread, true, 'a list not read to its end says more may be in doubt');
  await f.registry.morePending(reply);
  const all = f.registry.pending(reply);
  assert.ok(all.items.some(item => item.id === prepared.at(-1)));
  assert.equal(all.next_cursor, null);
  assert.equal(f.registry.doubt(reply).count, 3, 'read to its end, it says how many');
  const request = f.calls.find(call => call.type === 'view' && call.name === 'submissions');
  assert.deepEqual(request.args.source_ref, f.facts.sources[0]);
  assert.equal(request.args.topic_id, f.facts.topic_id); assert.equal(request.args.cursor, first.next_cursor);
  assert.equal(request.args.limit, 2);
  assert.equal(f.calls.filter(call => call.type === 'command').length, 0);
  const messages = await f.api.view('topic_messages', { topic_id: f.facts.topic_id, limit: 50 });
  assert.equal(messages.items.length, 2, 'only the two seeded sources were published');
});

// Item 118: replies that went do not crowd a reply in doubt off the server's
// list: on another device, with no copy of its own, the page still has a
// Review button for the one reply whose send never landed, in the topic's
// composer and in a message's Reader.
for (const composer of ['topic', 'message']) test(`a reply in doubt behind replies that went still has its Review button on another device: ${composer}`, async t => {
  const f = await fixture(t, { pendingPageSize: 2 });
  const source = composer === 'topic' ? { kind: 'topic', id: f.facts.topic_id } : f.facts.sources[0];
  const prepared = [];
  // The first two went; the last one's send never landed.
  for (let index = 0; index < 3; index++) {
    const { submission, receipt } = await serverReply(f, source, `Reply ${index}`, { send: index < 2 });
    assert.ok(Number.isSafeInteger(receipt.result.seq), 'the prepare answers its place in the list');
    prepared.push(submission);
  }
  const reply = composer === 'topic' ? (await f.registry.initializeInline((await f.api.view('topic', { topic_id: f.facts.topic_id })).topic)).editors.reply
    : (await f.open()).editors.reply;
  assert.deepEqual(reply.submissions, [], 'this device holds no copy');
  assert.deepEqual(f.registry.pending(reply).items.map(item => item.id), [prepared[2]], 'the list holds only the reply not sent');
  assert.deepEqual([...f.registry.doubt(reply).ids], [prepared[2]]);
  assert.equal(f.registry.doubt(reply).count, 1);
});

// Item 118: an open of a message's Reader dropped after its fresh read, by
// Escape or by choosing another message while the step keeps the writing in
// front, may still change what is in doubt for that message, whether or not it
// was opened here before. The Review button under the topic's title is told: a
// reply whose send never landed elsewhere gets its button, and one the read
// shows went loses it. Either way leaving goes at once (item 547).
for (const doubtCase of ['never landed', 'never landed, first open here', 'answer lost']) for (const drop of ['Escape', 'another message']) test(`an open dropped after its read leaves the Review button showing what the read says, and leaving goes at once: ${doubtCase}, ${drop}`, async t => {
  const painted = new Map();
  const f = await fixture(t, { changed(editor) { painted.set(editor.key, this.doubt(editor).count); } });
  const m1 = () => [...f.registry.sessions.values()].map(session => session.editor)
    .find(editor => editor.context.kind === 'reply' && editor.context.sourceRef.id === f.facts.sources[0].id);
  if (doubtCase !== 'never landed, first open here') await f.open(0);
  if (doubtCase === 'answer lost') {
    const command = f.transport.command;
    f.transport.command = async envelope => {
      const answer = await command(envelope);
      if (envelope.kind === 'message.send') throw Error('Lost HTTP response after commit');
      return answer;
    };
    m1().edit({ body: 'Went, answer lost' }); await f.registry.edited(m1());
    await f.registry.send(m1(), { stay: true, presentation: f.registry.current });
    f.transport.command = command;
    assert.equal(painted.get(m1().key), 1, 'shown while its answer is lost');
  }
  const second = await f.open(1);
  second.editors.reply.edit({ body: 'Typing in m2' }); await f.registry.edited(second.editors.reply);
  if (doubtCase !== 'answer lost') {
    await serverReply(f, f.facts.sources[0], 'From the phone, never landed', { send: false });
    assert.equal(m1() && painted.get(m1().key), m1() && 0, 'nothing is in doubt for m1 here yet');
  }
  const entered = deferred(), held = deferred(), keep = f.registry.keepEditorsLocal.bind(f.registry);
  let keeps = 0;
  f.registry.keepEditorsLocal = async editors => { if (++keeps === 2) { entered.resolve(); await held.promise; } return keep(editors); };
  const opening = f.open(0);
  await entered.promise; // its fresh read is in; the step keeps m2's writing
  const newer = drop === 'Escape' ? (assert.equal(f.registry.cancelOpen(), true), null) : f.open(1);
  held.resolve();
  assert.equal(await opening, null, 'the open was dropped');
  await newer; await cleanupSettled(f, m1());
  const answer = f.registry.doubt(m1()).count;
  assert.equal(answer, doubtCase === 'answer lost' ? 0 : 1, 'the fresh read answers');
  assert.equal(painted.get(m1().key) ?? null, answer, 'the registry reports that answer');
  const nav = new TopicNavigation({ registry: f.registry, topicId: f.facts.topic_id, navigate: () => {} });
  assert.equal(await nav.open('other').then(() => null, error => error.message), null, 'leaving goes at once, the reply in doubt or not');
});

// An open that fails after the message's writing is registered here leaves
// that writing registered, so the button is told too; leaving still goes.
test('an open that fails after registering the message\'s writing shows its Review button, and leaving goes at once', async t => {
  const painted = new Map();
  const f = await fixture(t, { changed(editor) { painted.set(editor.key, this.doubt(editor).count); } });
  await serverReply(f, f.facts.sources[0], 'From the phone, never landed', { send: false });
  const candidates = f.journal.candidates.bind(f.journal);
  f.journal.candidates = async () => { f.journal.candidates = candidates; throw Error('This device could not read its saved versions'); };
  await assert.rejects(f.open(0), /could not read its saved versions/);
  const m1 = [...f.registry.sessions.values()].map(session => session.editor).find(editor => editor.context.kind === 'reply');
  assert.ok(m1, 'the writing stays registered');
  assert.equal(f.registry.doubt(m1).count, 1);
  assert.equal(painted.get(m1.key), 1, 'the registry reports it');
  const nav = new TopicNavigation({ registry: f.registry, topicId: f.facts.topic_id, navigate: () => {} });
  assert.equal(await nav.open('other').then(() => null, error => error.message), null, 'leaving goes at once; the reply stays in doubt');
  assert.equal(f.registry.doubt(m1).count, 1, 'and is kept');
});

test('source access refusal still exposes authorized retained writing without old source text', async t => {
  const f = await fixture(t), first = await f.open(), editor = first.editors.reply;
  editor.edit({ body: 'My retained writing' }); await f.registry.edited(editor); await f.registry.flush(editor);
  await f.open(1);
  // Injection tests the composition boundary, not actual Core revocation.
  f.transport.view = async (name, args) => {
    if (name === 'source' && (args.source_ref ?? args).id === f.facts.sources[0].id) {
      return { instance_id: f.bootstrap.instance_id, recorded: false, error: { code: 'FORBIDDEN', message: 'Source access removed' } };
    }
    const answer = await f.api.view(name, args);
    if (name === 'editor_state' && args.source_ref.id === f.facts.sources[0].id) {
      answer.source_available = false; answer.destination_available = false;
    }
    return answer;
  };
  const topic=(await f.api.view('topic',{topic_id:f.facts.topic_id})).topic;
  await assert.rejects(f.registry.initializeCard(f.facts.sources[0],topic),/not available/);
  const restored = await f.open(0);
  assert.equal(restored.sourceUnavailable, true);
  assert.equal(restored.editors.reply.draft.body, 'My retained writing');
  assert.ok(!restored.source.body, 'retained private writing does not authorize redisclosure of cached source text');
  const commands = f.calls.filter(call=>call.type==='command').length;
  restored.editors.reply.edit({body:'Continue private writing while source unavailable'});
  await f.registry.edited(restored.editors.reply); await f.registry.flush(restored.editors.reply);
  assert.equal(f.calls.filter(call=>call.type==='command').length,commands,'unavailable source writing stays local');
  assert.throws(()=>f.registry.send(restored.editors.reply),/unavailable/i);
});

test('continuous typing reaches the maximum save wait without delaying local recovery', async t => {
  let time = 0, timerId = 0;
  const jobs = new Map();
  const timers = {
    now: () => time,
    setTimeout: (action, delay) => { const id = ++timerId; jobs.set(id, { at: time + delay, action }); return id; },
    clearTimeout: id => jobs.delete(id),
    advance: duration => {
      const end = time + duration;
      for (;;) {
        const next = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        time = next[1].at; jobs.delete(next[0]); next[1].action();
      }
      time = end;
    },
  };
  const f = await fixture(t, { timers, saveDelayMs: 20, maxSaveDelayMs: 50 });
  const p = await f.open(), editor = p.editors.reply, reached = deferred();
  f.transport.command = async envelope => {
    f.calls.push({ type: 'command', envelope: copy(envelope) });
    const answer = await f.api.command(envelope);
    if (envelope.kind === 'draft.save') reached.resolve();
    return answer;
  };
  for (let version = 0; version < 4; version++) {
    if (version) timers.advance(15);
    editor.edit({ body: `Continuous writing ${version}` }); await f.registry.edited(editor);
    assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, `Continuous writing ${version}`);
    assert.equal(f.calls.filter(call => call.type === 'command').length, 0);
  }
  timers.advance(5); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(call => call.type === 'command').length, 1, 'maximum wait starts the save under continuous typing');
  await reached.promise; await f.registry.flush(editor);
  assert.equal((await f.state(0)).draft.body, 'Continuous writing 3');
  assert.equal(f.calls.filter(call => call.type === 'command').length, 1);
  assert.equal(editor.dirty, false);
});

// Item 721: placement travels through the real registry and real HTTP/Core.
// A card is an opaque placement value here: native DOM/gestures belong to compose.
test('item 721 placement reuses the same editor session uploads and exact retained writing', async t => {
  const f = await fixture(t), ref = f.facts.sources[1], replyCard = { fixturePlacement: 'chosen card' };
  const p = await f.registry.open(ref, { topicId: f.facts.topic_id, replyCard });
  assert.equal(p.replyCard, replyCard);
  const editor = p.editors.reply, session = f.registry.sessionFor(editor), uploads = session.uploads;
  const words = { body: 'Exact retained words\nwith their newline', quotes: [{ source: ref, excerpt: 'I kept this source' }], caret: { start: 6, end: 14 } };
  editor.edit(words); await f.registry.edited(editor); await f.registry.flush(editor);
  const onServer = await f.state(1);
  assert.equal(onServer.draft.body, words.body);
  assert.deepEqual(onServer.draft.quotes, words.quotes);
  assert.equal(await f.registry.close(p, { explicit: true }), true);
  const full = await f.registry.open(ref, { topicId: f.facts.topic_id });
  assert.equal(full.replyCard, null);
  assert.equal(full.editors.reply, editor);
  assert.equal(f.registry.sessionFor(editor), session);
  assert.equal(session.uploads, uploads);
  assert.deepEqual({ body: editor.draft.body, quotes: editor.draft.quotes, caret: editor.draft.caret }, words);
  const redocked = await f.registry.open(ref, { topicId: f.facts.topic_id, replyCard });
  assert.equal(redocked.replyCard, replyCard);
  assert.equal(redocked.editors.reply, editor);
  assert.equal(f.registry.sessions.size, 2, 'only existing reply and note owners');
  assert.equal(f.calls.some(c => c.envelope?.kind === 'message.send'), false, 'moving surfaces publishes nothing');
});

test('item 721 real send holds A apart from B across a lost HTTP answer and publishes once', async t => {
  const f = await fixture(t), ref = f.facts.sources[1], replyCard = { fixturePlacement: 'same card' };
  const p = await f.registry.open(ref, { topicId: f.facts.topic_id, replyCard }), editor = p.editors.reply;
  const entered = deferred(), release = deferred(), command = f.transport.command;
  t.after(() => release.resolve());
  let published;
  f.transport.command = async envelope => {
    const receipt = await command(envelope);
    if (envelope.kind === 'message.send') { published = receipt; entered.resolve(); await release.promise; throw Error('Lost real HTTP send answer after Core committed'); }
    return receipt;
  };
  editor.edit({ body: 'A with quote, exact', reply_to: ref.id, quotes: [{ source: ref, excerpt: 'Source 1 exact passage.' }] });
  const sending = f.registry.send(editor, { stay: true, presentation: p });
  await entered.promise;
  editor.edit({ body: 'B written while A answer waits', caret: { start: 2, end: 8 } });
  await f.registry.edited(editor); await f.registry.flush(editor);
  const original = editor.submissions[0];
  assert.equal(original.snapshot.body, 'A with quote, exact');
  assert.deepEqual(original.snapshot.attachments, []);
  release.resolve(); await sending;
  await f.registry.checkConfirmation(editor);
  assert.equal(published.status, 'committed', JSON.stringify(published.error));
  assert.equal(original.status, 'confirmed');
  assert.equal(editor.draft.body, 'B written while A answer waits');
  assert.deepEqual(editor.draft.caret, { start: 2, end: 8 });
  const source = await f.api.view('source', { kind: 'message', id: published.result.message_id });
  assert.equal(source.body, original.snapshot.body);
  assert.deepEqual(source.attachments, original.snapshot.attachments);
  assert.deepEqual(source.quotes, original.snapshot.quotes);
  assert.equal(source.topic_id, f.facts.topic_id);
  assert.equal(source.reply_to, ref.id);
  assert.equal(f.calls.filter(c => c.envelope?.kind === 'message.send').length, 1);
  assert.equal(p.replyCard, replyCard);
});

test('907 independent card replies share their exact EditorSession with the Reader', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const cards = await Promise.all([0, 1].map(i => f.registry.initializeCard(f.facts.sources[i], topic)));
  assert.equal(f.registry.current, null, 'saved fields do not open a Reader');
  for (const [i, p] of cards.entries()) {
    assert.equal(f.registry.isCurrent(p, p.editors.reply), true);
    p.editors.reply.edit({ body: `Separate writing ${i}`, caret: { start: i, end: i } });
    await f.registry.edited(p.editors.reply);
  }
  const reader = await f.open(1);
  assert.equal(reader.editors.reply, cards[1].editors.reply);
  assert.equal(reader.editors.reply.draft.body, 'Separate writing 1');
  for (const [i, p] of cards.entries()) {
    assert.equal(f.registry.isCurrent(p), false, 'a modal suspends all cards');
    assert.equal((await f.journal.own(p.editors.reply.key)).snapshot.draft.body, `Separate writing ${i}`);
  }
  await f.registry.close(reader, { explicit: true });
  for (const p of cards) assert.equal(f.registry.isCurrent(p), true);
});

test('907 Escape keeps writing; a failed local save leaves the card editable', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const p = await f.registry.initializeCard(f.facts.sources[1], topic), editor = p.editors.reply;
  editor.edit({ body: 'Kept after Escape', caret: { start: 4, end: 4 } });
  assert.equal(await f.registry.hideCard(p), true);
  assert.equal(f.registry.isCurrent(p), false);
  assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'Kept after Escape');
  p.hidden = false;
  assert.equal(await f.registry.hideCard(p, { finish: () => {
    assert.equal(p.hidden, false, 'the fold can hold the reply before activity paints it hidden');
    p.hidden = true;
    return true;
  } }), true);
  p.hidden = false; editor.edit({ body: 'Do not lose this' });
  const put = f.backend.put; f.backend.put = async () => { throw Error('disk unavailable'); };
  await assert.rejects(f.registry.hideCard(p), /Not closed/);
  assert.equal(p.hidden, false); assert.equal(f.registry.isCurrent(p), true);
  f.backend.put = put;
});

test('907 a card send uses its source and leaves another card writing unchanged', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const a = await f.registry.initializeCard(f.facts.sources[1], topic), b = await f.registry.initializeCard(f.facts.sources[0], topic);
  a.editors.reply.edit({ body: 'Only the first reply sends' }); b.editors.reply.edit({ body: 'Second reply stays', caret: { start: 5, end: 5 } });
  const sent = await f.registry.send(a.editors.reply, { presentation: a, stay: true });
  assert.equal(sent.status, 'confirmed');
  assert.equal(b.editors.reply.draft.body, 'Second reply stays');
  assert.deepEqual(b.editors.reply.draft.caret, { start: 5, end: 5 });
  const frozen = f.calls.find(c => c.envelope?.kind === 'submission.prepare').envelope;
  assert.equal(frozen.args.visible_reply.source_ref.id, f.facts.sources[1].id);
  assert.equal(f.calls.some(c => c.envelope?.kind === 'draft.save'), false);
});

test('907 card input stops before a Reader opening keeps it and resumes after a refused open', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const p = await f.registry.initializeCard(f.facts.sources[0], topic), editor = p.editors.reply;
  editor.edit({ body: 'Before stepping', caret: { start: 3, end: 8 } });
  const entered = deferred(), release = deferred(), read = f.transport.view;
  t.after(() => release.resolve());
  f.transport.view = async (name, args, options) => {
    if (name === 'source') { entered.resolve(); await release.promise; throw Error('source read refused'); }
    return read(name, args, options);
  };
  const opening = f.open(1); const rejected = assert.rejects(opening, /source read refused/);
  assert.equal(f.registry.isWritable(p, editor), false); await entered.promise;
  assert.equal((await f.journal.own(editor.key)).snapshot.draft.body, 'Before stepping');
  release.resolve(); await rejected;
  assert.equal(f.registry.isWritable(p, editor), true);
  assert.deepEqual(editor.draft.caret, { start: 3, end: 8 });
});

test('907 card access retry preserves writing and ignores an older access answer', async t => {
  const f = await fixture(t), topic = (await f.api.view('topic', { topic_id: f.facts.topic_id })).topic;
  const p = await f.registry.initializeCard(f.facts.sources[0], topic), editor = p.editors.reply;
  editor.edit({ body: 'Access may return', caret: { start: 2, end: 7 } });
  const state = await f.api.view('editor_state', { source_ref: editor.context.sourceRef, topic_id: topic.id });
  await f.registry.refreshCard(p, async () => ({ ...state, destination_available: false }));
  assert.equal(editor.unavailable, true); assert.equal(p.availabilityUnconfirmed, false);
  const old = deferred(), checking = f.registry.refreshCard(p, () => old.promise);
  await f.registry.refreshCard(p, async () => state);
  assert.equal(editor.unavailable, false); old.resolve({ ...state, source_available: false }); await checking;
  assert.equal(editor.unavailable, false, 'old refusal cannot reverse the newer confirmation');
  await assert.rejects(f.registry.refreshCard(p, async () => ({ ...state, instance_id: 'elsewhere' })), /identity/);
  assert.equal(editor.unavailable, true); assert.equal(p.availabilityUnconfirmed, true);
  await f.registry.refreshCard(p, async () => state);
  assert.equal(editor.unavailable, false); assert.equal(editor.draft.body, 'Access may return');
  assert.deepEqual(editor.draft.caret, { start: 2, end: 7 });
});
