import assert from 'node:assert/strict';
import test from 'node:test';
import { AttemptError } from '../web/api.mjs';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { CoverAsks, drawCoverAsk } from '../web/cover-ask.mjs';
import { configureCoverActions, coverSheet } from '../web/dossier-cover.mjs';
import { configureCoverAnswers } from '../web/cover-answers.mjs';
import { clock } from '../web/times.mjs';
import { Reactions } from '../web/reactions.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { RuntimeAuthority } from '../web/session.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function fixture() {
  const doc = miniDocument();
  doc.defaultView = {};
  doc.getSelection = () => null;
  const rows = new Map(), moved = [], requests = [], reads = [];
  const journal = new RecoveryJournal({
    get: id => rows.get(id),
    capture: (row, bytes) => { rows.set(row.id, row); rows.set(bytes.id, bytes); },
    readBytes: (_, id) => rows.get(id),
    put: row => rows.set(row.id, row),
    forEditor: () => ({ items: [] }),
    transferCover: (row, clear, destination, owns) => {
      assert.equal(destination, null);
      if (rows.get(row.id)?.stamp !== row.stamp || !owns()) return false;
      for (const file of row.snapshot.uploadState?.entries ?? []) rows.delete(file.bytes_ref);
      rows.set(row.id, clear);
      return true;
    },
  }, 'tab');
  const covers = new CoverAsks({ instanceId: 'test', actor: 'owner', nameOf: id => id,
    eligible: () => true, available: () => true, transfer: async args => {
      moved.push(args);
      return { keep: (row, next) => journal.clearCover(row, next, () => true), finish: () => {} };
    } });
  covers.journal = journal;
  const mount = async id => {
    const row = doc.createElement('div');
    doc.byId('fixture').append(row);
    const controls = drawCoverAsk(doc, row);
    controls.options = true;
    covers.mount(controls, { id, keeper: 'agent', topicId: 'topic',
      quote: { source: { kind: 'cover', id, revision: 1, part: 'stands' }, excerpt: 'The plan.' } });
    const entry = [...covers.drafts.values()].find(item => item.id === id);
    await entry.loading;
    assert.equal(entry.ready, true, controls.status.textContent);
    const write = async body => {
      controls.field.value = body;
      controls.field.oninput();
      await entry.saving;
    };
    return { controls, write, entry, draft: async () => (await journal.own(entry.key))?.snapshot.draft };
  };
  const api = {
    command(request) { return new Promise((resolve, reject) => requests.push({request,resolve,reject})); },
    async view(name, args) { reads.push({name, args}); throw Error('read unavailable'); },
  };
  const ports = { api, instanceId: 'test', authority: () => ({ authority_id: 'local', authority_epoch: 1 }) };
  const choices = new AskChoices(ports), reactions = new Reactions({ ...ports, viewer: 'owner', doc });
  const group = { ownerDocument: doc, contains: () => false };
  const choice = { ask_id: 'ask', actor_id: 'owner', revision: 1, can_choose: true, options: ['North', 'South'] };
  const press = (controls, go) => controls.answer(controls.field, writing => go
    ? reactions.answer({ id: 'ask', revision: 1 }, 'yes', null, null, group, writing)
    : choices.choose(choice, 0, () => {}, group, null, null, writing), !go);
  const receipt = ({request}, go) => ({
    instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
    recorded: true, status: 'committed', result: { message_id: 'ask', ...(go
      ? { answer: 'yes', answer_revision: 1, reply_id: 'sent' }
      : { choice: { option: 'North', ordinal: 0, reply_id: 'sent' } }) },
  });
  return { mount, press, receipt, choice, choices, requests, reads, moved, api, covers, doc };
}
const turn = () => new Promise(setImmediate);
for (const go of [false, true]) {
  const kind = go ? 'go-ahead' : 'choice';
  test('1617 ' + kind + ' sends only this cover note and retires it after the exact commit', async () => {
    const f = fixture(), a = await f.mount('root'), b = await f.mount('other');
    await a.write('  Saturday works.  ');
    await b.write('Keep this here.');
    assert.equal(a.controls.status.textContent, 'Your note goes with the option you pick.');
    assert.ok(a.controls.status.classList.contains('cover-note'));
    const pending = f.press(a.controls, go);
    if (!go) assert.equal(f.requests.length, 1, 'the ready note sends on click');
    await turn();
    const first = f.requests[0];
    assert.deepEqual(first.request.args, { ...(go ? {answer: 'yes'} : {ordinal: 0}), note: 'Saturday works.' });
    assert.equal(a.controls.field.readOnly, true);
    assert.equal((await a.draft()).body, '  Saturday works.  ');
    first.resolve(f.receipt(first, go));
    await pending;
    assert.equal((await a.draft()).body, '');
    assert.equal(a.controls.field.value, '');
    assert.equal(a.controls.status.textContent, '');
    assert.equal((await b.draft()).body, 'Keep this here.');
    assert.equal(f.moved.length, 0);
  });
  test('1617 ' + kind + ' refusal keeps the field editable, with a reason', async () => {
    const f = fixture(), a = await f.mount('root');
    await a.write('Try later');
    const pending = f.press(a.controls, go);
    await turn();
    const first = f.requests[0];
    first.resolve({ ...f.receipt(first, go), status: 'rejected', result: null,
      error: { code: 'QUESTION_CHANGED', message: 'Read the edited request.' } });
    await pending;
    assert.equal(a.controls.field.value, 'Try later');
    assert.equal(a.controls.field.readOnly, false);
    assert.match(a.controls.status.textContent, /question changed/i);
    assert.ok(!a.controls.status.classList.contains('cover-note'));
    assert.equal((await a.draft()).body, 'Try later');
  });
  test('1617 ' + kind + ' retries the original operation and keeps newer writing', async () => {
    const f = fixture(), a = await f.mount('root');
    await a.write('Original');
    const pending = f.press(a.controls, go);
    await turn();
    const first = f.requests[0];
    first.reject(new AttemptError('Lost receipt'));
    await pending;
    assert.deepEqual(f.reads[0], {name: 'operation', args: {operation_id: first.request.operation_id}});
    assert.match(a.controls.status.textContent, go ? /unconfirmed/i : /Couldn't save your answer/);
    await a.write('New words');
    const retry = f.press(a.controls, go);
    await turn();
    const second = f.requests[1];
    assert.equal(first.request, second.request);
    assert.equal(second.request.args.note, 'Original');
    second.resolve(f.receipt(second, go));
    await retry;
    assert.equal((await a.draft()).body, 'New words');
    assert.equal(a.controls.field.value, 'New words');
  });
  test('1617 ' + kind + ' can recover the exact receipt without sending twice', async () => {
    const f = fixture(), a = await f.mount('root');
    await a.write('Original');
    f.api.view = async name => {
      if (name !== 'operation') throw Error('unavailable');
      return f.receipt(f.requests[0], go);
    };
    const pending = f.press(a.controls, go);
    await turn();
    f.requests[0].reject(new AttemptError('Lost receipt'));
    await pending;
    assert.equal(f.requests.length, 1);
    assert.equal((await a.draft()).body, '');
  });
}
test('1617 empty field keeps bare answers and ordinary replies', async () => {
  const f = fixture(), a = await f.mount('root');
  await a.write('  ');
  assert.equal(a.controls.status.textContent, '');
  assert.equal(a.controls.replyToChoice(a.controls.field, f.choice, () => 'open'), 'open');
  const pending = f.press(a.controls, false);
  const first = f.requests[0];
  assert.deepEqual(first.request.args, {ordinal: 0});
  first.resolve(f.receipt(first, false));
  await pending;
  assert.equal(f.moved.length, 0);
});
test('1617 Reply and Other transfer the cover draft to the selected child Ask once', async () => {
  const f = fixture(), a = await f.mount('root');
  await a.write('Plan C');
  await a.controls.replyToChoice(a.controls.field, f.choice, assert.fail);
  assert.equal(f.moved.length, 1);
  assert.equal(f.moved[0].choice.ask_id, 'ask');
  assert.equal(f.moved[0].id, 'root');
  assert.equal(f.moved[0].direct, false);
  assert.equal(f.moved[0].body, 'Plan C');
  assert.equal((await a.draft()).body, '');
  assert.equal(f.requests.length, 0);
});

for (const action of ['choice', 'go-ahead', 'Reply', 'Ask']) {
  test('1617 ' + action + ' checks the right target when the keeper becomes ineligible during upload', async () => {
    const f = fixture(), a = await f.mount('root');
    const { editor } = a.entry;
    const cycle = editor.clientCycleId;
    const file = { selection_id: 'map', origin: 'file', binding: { captured_cycle_id: cycle },
      owner: { kind: 'cycle', id: cycle }, selected: true, version: 1, bytes_state: 'durable',
      bytes_ref: 'saved-map', file: { name: 'map.png' }, choice: 0, attempts: [] };
    editor.uploadState = { format: 2, revision: 1, client_cycle_id: cycle, entries: [file], submission_links: {} };
    let uploaded, persisted;
    const upload = new Promise(resolve => { uploaded = resolve; });
    a.entry.uploads = { current: () => [file], removing: new Set(),
      selectionWork: () => ({ tasks: [upload], selections: [file] }) };
    await a.write('');
    const go = action === 'go-ahead';
    const pending = action === 'Reply' ? a.controls.replyToChoice(a.controls.field, f.choice, assert.fail)
      : action === 'Ask' ? f.covers.submit(a.entry, a.controls.field, true) : f.press(a.controls, go);
    f.covers.eligible = () => false;
    assert.equal(a.controls.status.textContent, 'Sending…');
    await turn();
    assert.equal(f.requests.length, 0);
    file.ready_descriptor = { media_id: 'map-image', state: 'ready', media_revision: 2 };
    file.association = { cycle_id: cycle, media_id: 'map-image' };
    editor.edit({ attachments: [{ id: 'map-image' }] });
    await f.covers.save(a.entry);
    a.entry.saving = new Promise(resolve => { persisted = resolve; });
    uploaded();
    await turn();
    assert.equal(f.requests.length, 0);
    persisted();
    await turn();
    const attachments = [{ id: 'map-image' }];
    if (action === 'Ask') {
      await pending;
      assert.equal(f.requests.length, 0);
      assert.equal(f.moved.length, 0);
      assert.deepEqual((await a.draft()).attachments, attachments);
      return;
    }
    if (action === 'Reply') {
      await pending;
      assert.equal(f.requests.length, 0);
      assert.equal(f.moved.length, 1);
      assert.equal(f.moved[0].choice.ask_id, 'ask');
      assert.deepEqual(f.moved[0].attachments, attachments);
    } else {
      assert.equal(f.requests.length, 1);
      const first = f.requests[0];
      assert.deepEqual(first.request.args, { ...(go ? { answer: 'yes' } : { ordinal: 0 }), attachments });
      assert.deepEqual((await a.draft()).attachments, attachments);
      first.resolve(f.receipt(first, go));
    }
    await pending;
    assert.deepEqual((await a.draft()).attachments, []);
  });
}

test('1617 the hint follows available choices and disappears on local settlement before a fresh read', async t => {
  const doc = miniDocument(), original = clock.setTimeout;
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  doc.getSelection = () => null;
  const ctx = { viewer: 'owner', topicId: 'topic', rootId: 'root', nameOf: id => id,
    choices: new AskChoices({ human: false }) };
  const ask = { actor_id: 'owner', ask_id: 'ask', revision: 1, text: 'Which ferry?' };
  const choice = { ...ask, options: ['Early', 'Late'], can_choose: true };
  const go = { ...ask, go_ahead: true, answer_revision: 0 };
  let controls, expire;
  clock.setTimeout = callback => { expire = callback; };
  configureCoverActions({ writeAsk: field => { controls = field; } });
  configureCoverAnswers(() => ({ reactions: { answer: async () => ({ status: 'committed' }) }, changed() {} }));
  t.after(() => {
    clock.setTimeout = original;
    configureCoverActions(null);
    configureCoverAnswers(null);
  });
  const draw = wait => coverSheet(doc, { owner: 'owner', waiting: [wait], revision: 1 }, ctx);
  for (const wait of [{ ...choice, met: true }, { ...choice, revision: 0 },
    { ...go, answer_revision: undefined }, { ...go, go_ahead_changed: true }]) {
    draw(wait);
    assert.equal(controls.options, false, JSON.stringify(wait));
  }
  draw(choice);
  assert.equal(controls.options, true);
  const sheet = draw(go);
  doc.byId('root').append(sheet);
  assert.equal(controls.options, true);
  await sheet.querySelector('button[data-answer]').onclick({ stopPropagation() {} });
  assert.ok(sheet.querySelector('.cover-wait-receipt'));
  assert.equal(controls.options, false);
  expire();
  assert.equal(controls.options, false);
});

test('1617 cover reports why the writing was refused and keeps the words for editing', async () => {
  for (const go of [false, true]) {
    const f = fixture(), a = await f.mount('root');
    await a.write('Keep these words');
    const pending = f.press(a.controls, go);
    await turn();
    const first = f.requests[0];
    first.resolve({ ...f.receipt(first, go), status: 'rejected', result: null,
      error: { code: 'BODY_TOO_LARGE' } });
    await pending;
    assert.match(a.controls.status.textContent, /Shorten your note/);
    assert.equal((await a.draft()).body, 'Keep these words');
  }
});

for (const recover of [false, true]) {
  test('1617 a note stays visible and editable without the keeper after ' + (recover ? 'recovery' : 'refresh'), async () => {
    const f = fixture(), a = await f.mount('root');
    const { controls, entry } = a;
    await a.write('Read this before sending');
    f.covers.eligible = () => false;
    if (recover) {
      entry.ready = false;
      entry.writing = null;
      f.covers.recover(entry);
      await entry.loading;
    } else f.covers.paintRecipients('topic');
    assert.equal(controls.fieldBox.hidden, false);
    assert.equal(controls.field.value, 'Read this before sending');
    assert.equal(controls.field.disabled, false);
    assert.equal(controls.field.readOnly, false);
    assert.equal(controls.ask.hidden, true);
    assert.equal(controls.ask.disabled, true);
    assert.equal(controls.field.placeholder, 'Add a note…');
    assert.equal(controls.writingInput.admits(), true);
    await a.write('Send only this');
    await controls.field.onkeydown({ key: 'Enter', metaKey: true, stopPropagation() {} });
    await turn();
    assert.equal(f.moved.length, 0);
    assert.equal((await a.draft()).body, 'Send only this');
    const pending = f.press(controls, recover);
    await turn();
    const first = f.requests[0];
    assert.equal(first.request.args.note, 'Send only this');
    first.resolve(f.receipt(first, recover));
    await pending;
    assert.equal(controls.field.value, '');
    f.covers.eligible = () => true;
    f.covers.paintRecipients('topic');
    assert.equal(controls.ask.hidden, false);
    assert.equal(controls.field.placeholder, 'Ask agent about this…');
  });
}

test('1617 attachment removal stays active on an edited reply after the keeper leaves', async () => {
  const f = fixture(), a = await f.mount('root');
  await a.write('A new plan');
  const { controls } = a;
  controls.options = false;
  controls.editedReply = true;
  controls.attachmentsMounted = true;
  controls.field.ownerDocument = f.doc;
  controls.closePanel = () => {};
  controls.mention = { close() {}, refresh() {} };
  let removable;
  f.covers.paintAttachments = (_entry, _controls, active) => { removable = active; };
  f.covers.eligible = () => false;
  f.covers.paintRecipients('topic');
  assert.equal(removable, true);
  assert.equal(controls.plus.hidden, false);
  assert.equal(controls.fieldBox.hidden, false);
  assert.equal(controls.status.textContent, '');
  await controls.replyToChoice(controls.field, { ...f.choice, can_reply_after_edit: true, can_choose: false }, assert.fail);
  assert.equal(f.moved[0].body, 'A new plan');
});

for (const edited of [false, true]) {
  test('1617 an exact refusal after a refresh reaches the note with edited reply ' + edited, async () => {
    const f = fixture(), a = await f.mount('root');
    await a.write('Keep this');
    const pending = f.press(a.controls, false);
    await turn();
    const first = f.requests[0];
    f.choices.learn({ ...f.choice, revision: 2, can_choose: !edited, can_reply_after_edit: edited });
    assert.equal(f.choices.state(f.choice), undefined);
    first.resolve({ ...f.receipt(first, false), status: 'rejected', result: null,
      error: { code: 'QUESTION_CHANGED', message: 'Read the edited request.' } });
    await pending;
    assert.match(a.controls.status.textContent, /question changed/i);
    assert.equal(a.controls.field.readOnly, false);
    assert.equal((await a.draft()).body, 'Keep this');
  });
}

// Exercise the upload's own journal writes after the last keystroke.
async function attachMap(f, a) {
  const authority = { authority_id: 'local', authority_epoch: '1', continuity: 'initial' };
  const runtime = new RuntimeAuthority({ instanceId: 'test', authority });
  const media = new Map();
  const api = {
    command({ kind, instance_id, operation_id, target: { media_id }, args }) {
      media.set(media_id, args);
      return { kind, instance_id, operation_id, recorded: true, status: 'committed',
        result: { media_id, media_revision: 1, state: 'pending' } };
    },
    upload({ kind, instance_id, operation_id, target: { media_id } }) {
      const { name, content_type, size_bytes, sha256 } = media.get(media_id);
      return { kind, instance_id, operation_id, recorded: true, status: 'committed',
        result: { instance_id, media_id, name, content_type, size_bytes, sha256, inline: true, media_revision: 2, state: 'ready' } };
    },
  };
  f.covers.uploadOwner = () => ({ api, runtime, bootstrap: { limits: {
    media_name_utf8_bytes: 128, image_bytes: 1024, attachment_count: 5, attachment_bytes: 4096,
  } } });
  await f.covers.attach(a.entry, a.controls, [new File(['map'], 'map.png', { type: 'image/png' })], true);
  const file = a.entry.uploads.current().at(-1);
  assert.equal(file.ready_descriptor?.state, 'ready', JSON.stringify(file.attempts));
  return { id: file.ready_descriptor.media_id };
}

test('1692 a note followed by a ready file clears both only after its choice commits', async () => {
  const f = fixture(), a = await f.mount('root');
  await a.write('Check the bridge.');
  const attachments = [await attachMap(f, a)];
  const ref = a.entry.uploads.current()[0].bytes_ref;
  const pending = f.press(a.controls, false);
  const first = f.requests[0];
  assert.deepEqual(first.request.args, { ordinal: 0, note: 'Check the bridge.', attachments });
  assert.deepEqual((await a.draft()).attachments, attachments);
  first.resolve(f.receipt(first, false));
  await pending;
  assert.equal(a.controls.field.value, '');
  assert.equal(a.controls.status.textContent, '');
  assert.equal(a.entry.uploads, null);
  assert.ok(ref);
  assert.equal(await f.covers.journal.readBytes(a.entry.key, ref), undefined);
  assert.equal((await a.draft()).body, '');
  assert.deepEqual((await a.draft()).attachments, []);
});

test('1692 a file alone clears on recovery of the original choice receipt', async () => {
  const f = fixture(), a = await f.mount('root');
  const attachments = [await attachMap(f, a)];
  f.api.view = async () => f.receipt(f.requests[0], false);
  const pending = f.press(a.controls, false);
  assert.deepEqual(f.requests[0].request.args, { ordinal: 0, attachments });
  f.requests[0].reject(new AttemptError('Lost receipt'));
  await pending;
  assert.equal(f.requests.length, 1);
  assert.equal(a.entry.uploads, null);
  assert.deepEqual((await a.draft()).attachments, []);
});

test('1692 a different saved upload revision or attachment list blocks choice cleanup', async () => {
  for (const update of [saved => saved.uploadState.revision++, saved => saved.draft.attachments = []]) {
    const f = fixture(), a = await f.mount('root');
    await a.write('Check the bridge.');
    await attachMap(f, a);
    const pending = f.press(a.controls, false);
    const journal = f.covers.journal, { snapshot } = await journal.own(a.entry.key);
    const changed = structuredClone(snapshot);
    update(changed);
    const stamp = await journal.save(changed);
    const first = f.requests[0];
    first.resolve(f.receipt(first, false));
    await pending;
    assert.equal((await journal.own(a.entry.key)).stamp, stamp);
    assert.equal(a.controls.field.value, 'Check the bridge.');
    assert.match(a.controls.status.textContent, /draft changed and was kept/);
  }
});

test('1692 retry of a lost receipt cannot erase an upload made since the choice', async () => {
  const f = fixture(), a = await f.mount('root');
  await a.write('Check the bridge.');
  const sent = await attachMap(f, a);
  const pending = f.press(a.controls, false);
  const first = f.requests[0];
  first.reject(new AttemptError('Lost receipt'));
  await pending;
  const newer = await attachMap(f, a);
  const retry = f.press(a.controls, false);
  const second = f.requests[1];
  assert.equal(second.request, first.request);
  assert.deepEqual(second.request.args.attachments, [sent]);
  second.resolve(f.receipt(second, false));
  await retry;
  assert.equal(a.controls.field.value, 'Check the bridge.');
  assert.deepEqual((await a.draft()).attachments, [sent, newer]);
});

test('1692 a ready file sends on click and a changed question preserves the editable note and file', async () => {
  const f = fixture(), a = await f.mount('root');
  await a.write('Check the bridge.');
  const attachments = [await attachMap(f, a)];
  const pending = f.press(a.controls, false);
  const first = f.requests[0];
  assert.deepEqual(first.request.args, { ordinal: 0, note: 'Check the bridge.', attachments });
  first.resolve({ ...f.receipt(first, false), status: 'rejected', result: null, error: { code: 'QUESTION_CHANGED' } });
  await pending;
  assert.equal(a.controls.field.readOnly, false);
  assert.equal(a.controls.field.value, 'Check the bridge.');
  assert.deepEqual((await a.draft()).attachments, attachments);
  assert.match(a.controls.status.textContent, /This question changed/);
});
