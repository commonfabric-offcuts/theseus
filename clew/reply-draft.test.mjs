import assert from 'node:assert/strict';
import test from 'node:test';
import { RecoveryJournal } from '../web/journal.mjs';
import { openWriter, restoreReply } from './src/writer.mjs';
import { replyDraft } from './src/reply-draft.mjs';

const bootstrap = { instance_id: 'island', actor: 'reader',
  authority: { authority_id: 'one', authority_epoch: 'epoch', continuity: 'initial' } };
const ref = { kind: 'message', id: 'post' };
const base = { id: 'draft', generation: 'first', revision: 1,
  body: '', source_ref: ref, attachments: [], addressees: [], quotes: [] };
const state = draft => ({ instance_id: 'island', source_available: true, source_ref: ref, draft,
  destination: { topic_id: 'garden' }, destination_available: true,
  submissions: { instance_id: 'island', items: [], next_cursor: null, reply_through: 0 } });
const next = { ...base, generation: 'second', revision: 2 };
const locks = { request(key, { signal }, work) { assert.match(key, /^clew-reply:/); signal.throwIfAborted(); return work(); } };

async function setup(live) {
  const store = new Map(), abort = new AbortController();
  const journal = new RecoveryJournal({ get: id => store.get(id), put: row => store.set(row.id, row) }, 'writer');
  journal.resumeUnsaved = async () => null;
  const log = { reads: 0, writes: [], remote: state(base), confirms: 0 };
  const api = {
    async view(name, args) {
      assert.equal(name, 'editor_state');
      assert.deepEqual(args, { topic_id: 'garden', source_ref: ref, limit: log.reads ? 20 : 1, unsent: true });
      log.reads++;
      return log.read ? log.read() : log.remote;
    },
    async command(envelope) {
      const { instance_id, kind, operation_id } = envelope;
      log.writes.push(envelope);
      const result = { instance_id, operation_id, kind, recorded: true };
      if (log.refuse) return { ...result, status: 'rejected', error: { code: log.refuse() } };
      return { ...result, status: 'committed', result: {
        draft_id: 'draft', generation: log.remote.draft.generation, draft_revision: log.remote.draft.revision + 1 } };
    },
  };
  const session = await openWriter({ bootstrap, api, journal, topicId: 'garden', signal: abort.signal,
    target: { topic_id: 'garden', id: ref.id, author_id: 'gardener' }, commit: 1, live });
  const guard = replyDraft(session, abort.signal, notice => { log.notice = notice; },
    () => { log.confirms++; return log.allow; }, locks);
  const e = session.editor;
  e.edit({ body: 'mine', caret: { start: 2, end: 2 } });
  return { e, session, guard, log, journal, abort };
}

test('a recorded revision conflict rereads once and saves the same writing against an empty successor', async () => {
  const { e, log, guard } = await setup();
  log.refuse = () => {
    log.refuse = null;
    log.remote = state(next);
    return 'REVISION_CONFLICT';
  };
  await guard.save();
  assert.equal(log.reads, 3);
  assert.equal(log.writes.length, 2);
  assert.notEqual(log.writes[0].operation_id, log.writes[1].operation_id);
  assert.deepEqual(e.draft.caret, { start: 2, end: 2 });
  assert.deepEqual(e.draft.addressees, ['gardener']);
  assert.equal(e.draft.body, 'mine');
  assert.equal(e.draft.generation, 'second');
  assert.equal(e.conflict, null);
  assert.equal(e.dirty, false);
});

test('a persistent refusal stops and hard conflicts remain hard', async () => {
  for (const code of ['REVISION_CONFLICT', 'INVALID_ARGUMENT']) {
    const { e, log, guard } = await setup();
    log.refuse = () => code;
    await guard.save();
    assert.equal(log.writes.length, code === 'REVISION_CONFLICT' ? 2 : 1);
    assert.equal(e.conflict.error.code, code);
    assert.equal(Boolean(e.sendConflict), code !== 'REVISION_CONFLICT');
    assert.equal(e.draft.body, 'mine');
  }
});

test('typing during a slow recheck keeps the latest edit and caret, navigation cancels it', async () => {
  for (const retired of [false, true]) {
    const { e, guard, log, abort } = await setup();
    log.remote = state(next);
    log.read = () => {
      e.edit({ body: 'mine too', caret: { start: 3, end: 7 } });
      if (retired) abort.abort();
      return log.remote;
    };
    await guard.save();
    assert.equal(log.writes.length, retired ? 0 : 1);
    assert.equal(e.draft.generation, retired ? 'first' : 'second');
    assert.deepEqual(e.draft.caret, { start: 3, end: 7 });
    assert.equal(e.draft.body, 'mine too');
  }
});

test('only the same source, destination, instance and valid empty identity can resume', async () => {
  for (const response of [{ ...state(next), instance_id: 'elsewhere' }, { ...state(next), destination_available: false },
    { ...state(next), source_ref: { ...ref, id: 'wrong' } }, { ...state(next), destination: { topic_id: 'elsewhere' } },
    { ...state(next), submissions: { instance_id: 'elsewhere', items: [], reply_through: 1 } },
    state({ ...next, generation: '' }), state({ ...next, revision: 0 }), state({ ...next, source_ref: null }),
    state({ ...next, attachments: null }), state({ ...next, addressees: ['someone'] }), state(null)]) {
    const { e, log, guard } = await setup();
    log.remote = response;
    await guard.save();
    assert.deepEqual(log.writes, []);
    assert.equal(e.draft.generation, 'first');
    assert.equal(e.draft.body, 'mine');
  }
});

test('an occupied draft stops autosave, private or unsupported content never reaches the preview or Send', async () => {
  for (const patch of [{ whisper: true }, { intent: 'ask' }, { quotes: [{}] }, { attachments: [{}] },
    { exchange_id: 'x' }, { reply_to: 'other' }, { pencil_destination: {} }, { wiki_subject: 'title' }]) {
    const { e, log, guard } = await setup();
    log.remote = state({ ...next, body: 'private', ...patch });
    await guard.save();
    await guard.send();
    assert.equal(log.notice.reason, 'occupied');
    assert(!log.notice.body);
    assert.equal(e.draft.body, 'mine');
    assert.equal(log.confirms, 0);
    assert.deepEqual(log.writes, []);
    assert(!JSON.stringify(e.snapshot()).includes('private'));
  }
});

test('a public backup survives a text-only journal round trip before preparation', async () => {
  const { e, guard, log, session, journal } = await setup();
  log.remote = state({ ...base, revision: 2, body: 'theirs' });
  await guard.save();
  assert.equal(log.notice.body, 'theirs');
  assert.deepEqual(log.writes, []);
  session.send = async () => {
    const row = await journal.own(e.key);
    assert.deepEqual(row.snapshot.clewCopies, ['theirs']);
    assert.equal(row.snapshot.draft.body, 'mine');
    return 'prepared';
  };
  assert.equal(await guard.send(), 'prepared');
  const restored = await restoreReply(e.context, state(next), journal);
  assert.deepEqual(restored.editor.snapshot().clewCopies, ['theirs']);
  assert.equal(restored.editor.draft.body, 'mine');
  assert.equal(log.confirms, 0);
});

test('a failed backup readback requires explicit confirmation and leaves both texts intact on Cancel', async () => {
  const { e, guard, log, session, journal } = await setup();
  log.remote = state({ ...base, revision: 2, body: 'theirs' });
  journal.own = async () => null;
  session.send = async () => 'sent';
  assert.equal(await guard.send(), undefined);
  assert.equal(log.confirms, 1);
  assert.equal(e.draft.body, 'mine');
  assert.equal(log.notice.body, 'theirs');
  log.allow = true;
  assert.equal(await guard.send(), 'sent');
  assert.equal(log.confirms, 2);
});

test('session recovery never binds automatically or resumes over another draft', async () => {
  const { session, e, log, guard } = await setup();
  session.recovery = { phase: 'ready', remote: { ...next, body: 'other' } };
  await guard.save();
  await guard.send();
  let checked = false;
  session.retryAuthority = async () => { checked = true; };
  await guard.recover();
  assert(checked);
  assert.deepEqual(log.writes, []);
  assert.equal(e.draft.generation, 'first');
  assert.equal(e.draft.body, 'mine');
});

test('first input pins the last observed commit until a new reply starts', async () => {
  const live = { seq: 19 };
  const { e } = await setup(live);
  assert.deepEqual(e.replyEdit, { through: 0, commit: 19 });
  live.seq++;
  e.edit({ body: 'still mine' });
  assert.equal(e.replyEdit.commit, 19);
  e.edit({ body: '' });
  e.edit({ body: 'new words' });
  assert.equal(e.replyEdit.commit, 20);
});

test('a different cycle needs a matching committed public send and its actual successor', async () => {
  const previous = { reply_through: 0, instance_id: 'island', topic_id: 'garden', source_ref: ref, send_status: 'committed',
    id: 'submission', send_operation_id: 'operation', draft_id: base.id, draft_generation: base.generation,
    draft_revision: 1, body: 'theirs', attachments: [], authority: { authority_id: 'one', authority_epoch: 'epoch' },
    send_receipt: { instance_id: 'island', kind: 'message.send', operation_id: 'operation', status: 'committed',
      result: { submission_id: 'submission', message_id: 'message' } } };
  for (const patch of [{ send_receipt: null }, { draft_id: 'other' }, { source_ref: { kind: 'topic', id: 'garden' } },
    { draft_revision: 2 }, { attachments: null }, { draft_generation: 'second' }, { send_operation_id: 'other' },
    { authority: { authority_id: 'different', authority_epoch: 'epoch' } }, { body: 'mine' }, {}]) {
    const { e, guard, session, log } = await setup();
    log.remote = state(next);
    log.remote.submissions.reply_through = 7;
    const reads = [];
    session.api.view = async (name, args) => {
      reads.push([name, args]);
      if (name === 'editor_state') return log.remote;
      if (name === 'submissions') return { instance_id: 'island', reply_through: 7, through: 7, items: [previous] };
      return { ...previous, ...patch };
    };
    await guard.save();
    assert.deepEqual(reads.slice(1), [
      ['submissions', { topic_id: 'garden', source_ref: ref, cursor: 0, limit: 20 }],
      ['submission', { submission_id: 'submission' }],
    ]);
    if (Object.keys(patch).length) {
      assert.equal(log.notice.reason, patch.body ? 'sent' : 'read');
      assert.equal(e.draft.reply_through, 0);
      assert.deepEqual(log.writes, []);
    } else {
      assert.equal(log.notice, null);
      assert.equal(e.draft.reply_through, 7);
      assert.equal(log.writes.length, 1);
    }
  }
});

test('a missing predecessor, unfinished page or failed history read leaves the original cycle writable', async () => {
  for (const failure of ['gap', 'limit', 'busy']) {
    const { e, guard, session, log } = await setup();
    log.remote = state(next);
    log.remote.submissions.reply_through = 17;
    session.api.view = async (name, args) => {
      if (name === 'editor_state') return log.remote;
      if (name === 'submissions') {
        assert.equal(args.cursor, 0);
        assert.equal(args.limit, 20);
        return { instance_id: 'island', reply_through: 17, through: 17, next_cursor: failure === 'limit' ? 8 : null,
          items: [{ id: 'a', reply_through: failure === 'gap' ? 1 : 0, send_status: 'committed', source_ref: ref, topic_id: 'garden' }] };
      }
      throw Error('busy');
    };
    await guard.send();
    assert.equal(log.notice.reason, failure === 'limit' ? 'limit' : 'read');
    assert.equal(log.notice.notSent, true);
    assert.deepEqual(log.writes, []);
    assert.equal(e.draft.body, 'mine');
    assert.equal(e.draft.reply_through, 0);
    e.edit({ body: 'still mine' });
    assert.equal(e.draft.body, 'still mine');
  }
});

test('explicit recheck after a refused read clears the notice without saving an unchanged draft', async () => {
  const { guard, log, e } = await setup();
  e.ackVersion = e.localVersion;
  log.read = () => { throw Error('busy'); };
  await guard.send();
  assert.equal(log.notice.reason, 'read');
  log.read = null;
  await guard.save(true);
  assert.equal(log.notice, null);
  assert.deepEqual(log.writes, []);
});

test('no prepare or save on a partial unsent list, even if it starts with a rejected reply', async () => {
  for (const next_cursor of [7, undefined]) {
    const { e, guard, log } = await setup();
    Object.assign(log.remote.submissions, { next_cursor, items: [{ send_status: 'rejected' }] });
    await guard.save();
    await guard.send();
    assert.equal(log.notice.notSent, true);
    assert.deepEqual(log.writes, []);
    e.edit({ body: 'still writing' });
    assert.equal(e.draft.body, 'still writing');
  }
});

test('every pending reply must be distinct, including after a rejection and edits during a read', async () => {
  const held = id => ({ id, send_status: 'unknown', send_operation_id: 'op-' + id, topic_id: 'garden', source_ref: ref });
  for (const body of ['mine', 'edited', 'distinct']) {
    const { e, guard, log, session } = await setup();
    log.remote.submissions.items = [{ send_status: 'rejected' }, held('edited'), held('mine')];
    const checked = [];
    session.api.view = async (name, args) => {
      if (name === 'editor_state') return log.remote;
      assert.equal(name, 'submission');
      const id = args.submission_id;
      checked.push(id);
      if (id === 'mine') e.edit({ body });
      return { ...held(id), instance_id: 'island', draft_id: base.id, draft_generation: 'prior-' + id,
        draft_revision: 0, body: id, attachments: [], send_receipt: null,
        authority: { authority_id: 'one', authority_epoch: 'epoch' } };
    };
    session.send = async () => 'prepared';
    assert.equal(await guard.send(), body === 'distinct' ? 'prepared' : undefined);
    assert.deepEqual(checked, ['edited', 'mine']);
    assert.equal(e.draft.body, body);
    if (body !== 'distinct') assert.equal(log.notice.reason, 'sending');
  }
});

test('an omitted topic editor opens offline but can only send on a confirmed empty slot', async () => {
  for (const condition of ['empty', 'occupied', 'busy', 'foreign', 'pending', 'partial', 'unavailable']) {
    const abort = new AbortController(), source = { kind: 'topic', id: 'garden' };
    const journal = new RecoveryJournal({ get: () => undefined }, 'writer');
    journal.resumeUnsaved = async () => null;
    const current = { ...state(null), source_ref: source };
    if (condition === 'occupied') current.draft = { ...base, source_ref: source, body: 'another writer' };
    if (condition === 'foreign') current.instance_id = 'elsewhere';
    if (condition === 'pending') current.submissions.items.push({ send_status: 'unknown' });
    if (condition === 'partial') current.submissions.next_cursor = 1;
    if (condition === 'unavailable') current.destination_available = false;
    let calls = 0, notice;
    const api = { async view(name, args) {
      calls++;
      assert.equal(name, 'editor_state');
      assert.deepEqual(args, { topic_id: 'garden', source_ref: source, limit: 20, unsent: true });
      if (condition === 'busy') throw Error('503');
      return current;
    } };
    const session = await openWriter({ bootstrap, api, journal, topicId: 'garden', signal: abort.signal,
      editor: null, newThread: {}, commit: 10 });
    assert.equal(calls, 0);
    session.editor.edit({ body: 'fresh' });
    session.send = async () => 'prepared';
    const guard = replyDraft(session, abort.signal, event => { notice = event; }, () => false, locks);
    const answer = await guard.send();
    assert.equal(calls, 1);
    assert.equal(answer, condition === 'empty' ? 'prepared' : undefined);
    assert.equal(session.editor.draft.reply_through, condition === 'empty' ? 0 : undefined);
    assert.equal(session.editor.draft.body, 'fresh');
    if (condition !== 'empty') assert(notice.notSent);
  }
});

test('a topic draft opened offline checks peer sends since that opening, even after reload', async () => {
  const source = { kind: 'topic', id: 'garden' };
  const remote = { ...state({ ...next, source_ref: source }), source_ref: source };
  remote.submissions.reply_through = 27;
  for (const scenario of ['same', 'different', 'earlier', 'gap', 'reload', 'missing receipt', 'wrong slot',
    'retry', 'retry same', 'bad cycle', 'new attempt']) {
    const abort = new AbortController(), store = new Map();
    const journal = new RecoveryJournal({ get: key => store.get(key), put: row => store.set(row.id, row) }, 'writer');
    journal.resumeUnsaved = async () => null;
    const calls = [];
    const retry = scenario.startsWith('retry');
    remote.submissions.through = retry ? 31 : 27;
    remote.submissions.items = retry ? [{ seq: 31, send_status: 'rejected' }] : [];
    const api = { async view(name, args) {
      if (name === 'editor_state') return remote;
      if (name === 'submissions') {
        assert.equal(args.limit, 1);
        const seq = args.cursor + 1;
        calls.push(seq);
        return { instance_id: 'island', reply_through: 27, through: scenario === 'new attempt' ? 35 : remote.submissions.through,
          items: [{ seq, id: String(seq), reply_through: seq === 27 ? (retry ? 24 : 9) : 0,
            dossier_cycle: seq === 27 ? (scenario === 'bad cycle' ? 28 : 9) : 0, source_ref: source, topic_id: 'garden',
            send_status: 'committed', send_operation_id: 'op-' + seq }] };
      }
      assert.equal(name, 'submission');
      const id = args.submission_id, last = id === '27', op = 'op-' + id;
      const receipt = { instance_id: 'island', kind: 'message.send', operation_id: op, status: 'committed',
        result: { submission_id: id, message_id: 'm-' + id, reply_commit_seq: last ? 102 : scenario === 'earlier' ? 98 : 101,
          next_draft: { id: base.id, generation: scenario === 'wrong slot' ? 'wrong' : next.generation,
            reply_through: scenario === 'gap' && !last ? 7 : Number(id) } } };
      return { id, instance_id: 'island', topic_id: 'garden', source_ref: source, send_operation_id: op,
        draft_revision: 1, draft_generation: 'first', body: last || scenario === 'different' || scenario === 'retry' ? 'distinct' : 'same',
        attachments: [], authority: { authority_id: 'one', authority_epoch: 'epoch' },
        send_receipt: scenario === 'missing receipt' ? null : receipt };
    } };
    const open = (editor, commit) => openWriter({ bootstrap, journal, api, topicId: 'garden',
      newThread: {}, signal: abort.signal, editor, commit });
    let session = await open(null, 100);
    session.editor.edit({ body: 'same' });
    if (scenario === 'reload') {
      await journal.save(session.editor.snapshot());
      session = await open(remote, 104);
      assert.equal(session.editor.draft.body, 'same');
      assert.equal(session.editor.draft.reply_through, undefined);
    }
    let notice;
    session.send = async () => 'prepared';
    const guard = replyDraft(session, abort.signal, value => { notice = value; }, () => false, locks);
    const ok = ['different', 'earlier', 'retry'].includes(scenario);
    assert.equal(await guard.send(), ok ? 'prepared' : undefined, scenario);
    assert.equal(session.editor.draft.reply_through, ok ? 27 : undefined, scenario);
    assert.equal(session.editor.draft.body, 'same');
    if (['same', 'reload', 'retry same'].includes(scenario)) assert.equal(notice.reason, 'sent');
    if (!ok) assert(notice);
    assert.deepEqual(calls, ['wrong slot', 'missing receipt', 'bad cycle', 'new attempt'].includes(scenario) ? [27] : [27, 9]);
  }
});
