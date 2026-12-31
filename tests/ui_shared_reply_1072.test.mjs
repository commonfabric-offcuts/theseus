import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { EditorSession } from '../web/session.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import { restoreEditor } from '../web/editor.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { fixtureControl } from './fixture_control.mjs';

const copy = value => structuredClone(value);
async function fixture(t) {
  const process = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py', '--freshness', '--media']);
  const { control, exit, errors } = fixtureControl(process), registries = [], reads = [];
  t.after(async () => {
    for (const registry of registries) registry.dispose();
    process.stdin.end(); assert.deepEqual(await exit, { code: 0, signal: null }); assert.equal(errors(), '');
  });
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, init) => fetch(new URL(url, facts.origin), { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const writes = [];
  const command = api.command.bind(api);
  api.command = (envelope, ...options) => {
    writes.push(envelope.kind);
    return command(envelope, ...options);
  };
  const bootstrap = await api.bootstrap(), source = facts.sources[0];
  const observed = new Map();
  const reader = async (name, args) => { reads.push({ name, args: copy(args) }); return name === 'bootstrap' ? api.bootstrap() : api.view(name, args); };
  const tab = async (name, ref = source) => {
    const rows = new Map(), storage = { fail: false };
    const journal = new RecoveryJournal({
      put: async row => { if (storage.fail) throw Error('1072 scratch disk refused'); await storage.beforePut?.(row); rows.set(row.id, copy(row)); },
      get: async id => copy(rows.get(id)),
      capture: async (row, bytes, guard) => { assert.ok(guard()); rows.set(bytes.id, copy(bytes)); rows.set(row.id, copy(row)); },
      readBytes: async (_rowId, bytesId) => copy(rows.get(bytesId)),
      forEditor: async () => ({ items: [], nextCursor: null }),
      currentCandidates: async () => [], removeExact: async (id, stamp) => { if (rows.get(id)?.stamp === stamp) rows.delete(id); },
    }, name);
    const registry = new EditorRegistry({ api, bootstrap, journal, saveDelayMs: 30000, maxSaveDelayMs: 60000,
      observedReplyCommit: () => observed.get(name) });
    registries.push(registry);
    const p = await (ref.kind === 'topic' ? registry.initializeInline({ id: 't1' }) :
      registry.initializeCard(ref, { id: 't1' }));
    const editor = p.editors.reply;
    return { registry, p, editor, session: registry.sessionFor(editor), journal, rows, storage };
  };
  const a = await tab('A'); a.editor.edit({ body: '1072 exact shared writing' }); await a.registry.flush(a.editor);
  const b = await tab('B');
  assert.deepEqual(b.editor.draft, a.editor.draft);
  const state = ref => api.view('editor_state', { source_ref: ref ?? source, topic_id: 't1' });
  const refresh = (read = reader, current = () => true) => b.registry.refreshSharedReply(source.id, read, current);
  const send = async () => { const item = await a.session.send(); assert.equal(item.receipt.status, 'committed'); return item; };
  return { api, writes, facts, source, bootstrap, a, b, tab, state, refresh, send, reads, reader, observed };
}

test('1072 real Core sent generation retires only the shared clean card writing and keeps its successor', async t => {
  const f = await fixture(t), old = copy(f.b.editor.draft); await f.send();
  const core = await f.state(), result = await f.refresh();
  assert.equal(result.retired, true); assert.equal(result.presentation, f.b.p);
  assert.equal(f.b.editor.draft.id, old.id); assert.notEqual(f.b.editor.draft.generation, old.generation);
  assert.equal(f.b.editor.draft.body, ''); assert.equal(f.b.editor.dirty, false);
  assert.deepEqual((await f.b.journal.own(f.b.editor.key)).snapshot.draft, f.b.editor.draft);
  assert.equal(f.b.editor.draft.generation, core.draft.generation);
  assert.ok(f.reads.filter(r => r.name === 'submissions').every(r => r.args.source_ref.id === f.source.id && r.args.limit === 20));
});

test('1072 never-sent shared writing stays in both sessions with no submission search', async t => {
  const f = await fixture(t), before = copy(f.b.editor.draft);
  await f.refresh(); assert.deepEqual(f.b.editor.draft, before); assert.deepEqual(f.a.editor.draft, before);
  assert.equal(f.reads.some(r => r.name === 'submissions'), false);
});

test('1860 a key during a card read only settles an already acknowledged save', async t => {
  const f = await fixture(t);
  let key = 0;
  const typing = async (name, args) => {
    const state = await f.reader(name, args);
    if (name === 'editor_state') f.b.editor.edit({ body: 'new local ' + ++key });
    return state;
  };
  assert.equal(await f.refresh(typing), true);
  assert.equal(f.b.editor.draft.body, 'new local 1');
  assert.equal(f.b.editor.dirty, true);
  f.a.editor.edit({ body: 'other tab' });
  await f.a.registry.flush(f.a.editor);
  assert.equal(await f.refresh(typing), false);
  assert.equal(f.b.editor.draft.body, 'new local 2');
  assert.equal(f.b.editor.dirty, true);
  await f.send();
  assert.equal(await f.refresh(typing), false);
  assert.equal(f.b.editor.draft.body, 'new local 3');
});

test('1860 queued replies preserve the read and share the newest complete write or its refusal (1906)', async t => {
  const { b, tab, state } = await fixture(t);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (const refuse of [false, true]) {
    const { registry, journal, editor, storage, rows } = refuse ? await tab('C') : b;
    const attempts = [], settled = [], failure = Error('disk full');
    const bodies = () => attempts.map(row => row.snapshot.draft.body);
    let releaseFirst, releaseLast;
    const firstHold = new Promise(resolve => { releaseFirst = resolve; });
    const lastHold = new Promise(resolve => { releaseLast = resolve; });
    storage.beforePut = async row => {
      attempts.push(copy(row));
      if (attempts.length === 1) await firstHold;
      if (row.snapshot.draft.body === 'xy') {
        await lastHold;
        if (refuse) throw failure;
      }
    };
    const type = (body, patch = {}) => {
      editor.edit({ body, caret: { start: body.length, end: body.length }, ...patch });
      const saved = registry.edited(editor);
      const done = () => { settled.push(body); };
      saved.then(done, done);
      return saved;
    };
    const first = type('a', { addressees: ['original'] });
    await tick();
    const second = type('ab'), third = type('abc'), before = copy(editor.draft);
    const read = journal.own(editor.key);
    const waiting = Promise.allSettled([type('abcd'), type('x'), type('xy', { addressees: ['different'] })]);
    const newest = copy(editor.draft);
    try {
      await tick();
      assert.deepEqual(bodies(), ['a']);
      assert.deepEqual(settled, []);
      releaseFirst();
      // Drain promise callbacks while the final put still cannot commit.
      await tick();
      assert.deepEqual(bodies(), ['a', 'abc', 'xy']);
      assert.deepEqual([...settled].sort(), ['a', 'ab', 'abc']);
      assert.deepEqual(rows.get(journal.id(editor.key)), attempts[1]);
      assert.deepEqual(attempts[2].snapshot.draft, newest);
      assert.deepEqual(newest.addressees, ['different']);
      assert.deepEqual(newest.caret, { start: 2, end: 2 });
    } finally {
      releaseFirst();
      releaseLast();
    }
    const [a, ab, abc, kept, results] = await Promise.all([first, second, third, read, waiting]);
    assert.equal(a, attempts[0].stamp);
    assert.notEqual(a, ab);
    assert.equal(ab, abc);
    assert.equal(kept.stamp, abc);
    assert.deepEqual(kept, attempts[1]);
    assert.deepEqual(kept.snapshot.draft, before);
    assert.equal(before.body, 'abc');
    assert.deepEqual(before.caret, { start: 3, end: 3 });
    assert.deepEqual(before.addressees, ['original']);
    assert.deepEqual(bodies(), ['a', 'abc', 'xy']);
    const reloaded = await new RecoveryJournal(journal.backend, journal.writerId).own(editor.key);
    const remote = (await state()).draft;
    assert.notEqual(remote.body, newest.body);
    assert.deepEqual(editor.draft, newest);
    assert.deepEqual(restoreEditor(editor.context, remote, reloaded.snapshot).draft, refuse ? before : newest);
    if (refuse) {
      for (const result of results) {
        assert.equal(result.status, 'rejected');
        assert.equal(result.reason, failure);
      }
      assert.deepEqual(reloaded, kept);
      assert.equal(editor.dirty, true);
      assert.equal(registry.saveSign(editor).state, 'attention');
    } else {
      const stamp = attempts[2].stamp;
      assert.ok(stamp);
      assert.notEqual(stamp, a);
      assert.notEqual(stamp, abc);
      for (const result of results) assert.deepEqual(result, { status: 'fulfilled', value: stamp });
      assert.deepEqual(reloaded, attempts[2]);
    }
  }
});

test('1860 a refused queued copy leaves the last durable reply and retries the complete writing', async t => {
  const { b: { registry, journal, editor, storage }, state } = await fixture(t);
  const type = body => {
    editor.edit({ body, caret: { start: body.length, end: body.length } });
    return registry.edited(editor);
  };
  await type('a');
  let puts = 0;
  storage.beforePut = () => { puts++; throw Error('disk full'); };
  const results = await Promise.allSettled([type('ab'), type('abc')]);
  assert.equal(puts, 1);
  assert.deepEqual(results.map(row => row.reason.message), ['disk full', 'disk full']);
  assert.equal(registry.saveSign(editor).state, 'attention');
  assert.equal((await journal.own(editor.key)).snapshot.draft.body, 'a');
  assert.equal(editor.draft.body, 'abc');
  storage.beforePut = null;
  await registry.flush(editor);
  assert.equal((await state()).draft.body, 'abc');
  assert.equal(registry.saveSign(editor).state, 'saved');
});

test('1860 maximum-delay autosaves keep the journal until typing pauses and normal proof runs', async t => {
  const { b: { registry, editor, journal }, state } = await fixture(t);
  const tasks = new Map(), run = ms => {
    const [id, task] = [...tasks].find(([, job]) => job.ms === ms);
    tasks.delete(id);
    task.fn();
  };
  let serial = 0, saving;
  registry.timers = { now: Date.now, setTimeout(fn, ms) { tasks.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { tasks.delete(id); } };
  const flush = registry.flush.bind(registry);
  registry.flush = (...args) => saving = flush(...args);
  for (const body of ['first pause', 'more typing']) {
    editor.edit({ body });
    await registry.edited(editor);
    if (saving) run(registry.saveDelayMs); // Previous proof lost its version.
    run(registry.maxSaveDelayMs);
    assert.equal((await saving).status, 'committed');
    await registry.cleanup.idle(editor.key);
    assert.equal((await state()).draft.body, body);
    assert.equal((await journal.own(editor.key)).snapshot.draft.body, body);
    assert.equal(editor.dirty, false);
  }
  run(registry.saveDelayMs);
  await registry.cleanup.idle(editor.key);
  assert.ok(!await journal.own(editor.key));
});

test('409 the send receipt binds the next draft without clearing or acknowledging new typing', async t => {
  const f = await fixture(t), topic = { kind: 'topic', id: 't1' };
  const peer = await f.tab('dossier-peer', topic), sender = await f.tab('dossier-sender', topic);
  peer.editor.edit({ body: 'Saved on the other device' });
  assert.equal((await peer.session.save()).status, 'committed');
  sender.editor.edit({ body: 'The visible dossier to send' });
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let arrived;
  const prepareDone = new Promise(resolve => { arrived = resolve; });
  const command = f.api.command.bind(f.api);
  f.api.command = async envelope => {
    if (envelope.kind === 'message.send') { arrived(); await wait; }
    return command(envelope);
  };
  const sending = sender.session.send();
  let beforeReceipt;
  try {
    await Promise.race([prepareDone, sending]);
    assert.equal((await f.state(topic)).draft.body, 'Saved on the other device');
    sender.editor.edit({ body: 'New typing after Send' });
    assert.equal(await sender.session.save(), null);
    assert.equal((await f.state(topic)).draft.body, 'Saved on the other device');
    beforeReceipt = sender.session.snapshot();
  } finally { release(); }
  const sent = await sending;
  assert.equal(sent.receipt.status, 'committed', JSON.stringify(sent.receipt));
  assert.equal(sender.editor.draft.body, 'New typing after Send');
  assert.equal(sender.editor.dirty, true);
  assert.equal(sender.editor.draft.generation, sent.receipt.result.next_draft.generation);
  const state = await f.state(topic);
  const reloaded = restoreEditor(sender.editor.context, { ...state.draft, reply_through: state.submissions.reply_through }, beforeReceipt);
  assert.equal(reloaded.conflict, null, 'a pending send reconciles by receipt without asking about revisions');
  assert.ok(reloaded.acceptSend(sent.receipt));
  assert.equal(reloaded.conflict, null);
  assert.equal(reloaded.saveTicket('next-save').draft.body, 'New typing after Send');
  assert.equal((await sender.session.save()).status, 'committed');
  assert.equal((await f.state(topic)).draft.body, 'New typing after Send');
  const result = await peer.registry.refreshSharedReply('t1', f.reader, () => true, true);
  assert.equal(result.retired, true);
  assert.equal(peer.editor.draft.body, 'New typing after Send', 'the old editor picks up the separate new shared draft');
});

test('409 a confirmed Set aside lets the originating composer save and send again', async t => {
  const f = await fixture(t), sender = await f.tab('dossier-sender', { kind: 'topic', id: 't1' });
  const command = f.api.command.bind(f.api);
  let interrupted = true;
  f.api.command = async envelope => {
    if (interrupted && envelope.kind === 'message.send') throw Error('Connection lost before delivery');
    return command(envelope);
  };
  sender.editor.edit({ body: 'Kept after an interrupted Send' });
  const earlier = await sender.session.send();
  assert.equal(earlier.status, 'prepared');
  assert.equal(sender.editor.dossierSendPending, true);
  // Keep the historic comparison name. The original interruption now
  // resolves automatically and the page has no Set aside command.
  assert.equal(await sender.session.reconcile(earlier, { background: true }), 'recorded');
  assert.equal(earlier.receipt.error.code, 'SEND_NOT_RECEIVED');
  assert.equal(sender.registry.status(sender.editor), "Didn't send. Send again.");
  assert.equal(f.writes.includes('submission.set_aside'), false);
  assert.equal(sender.editor.dossierSendPending, false);
  assert.equal(sender.editor.draft.body, 'Kept after an interrupted Send');
  assert.equal((await sender.session.save()).status, 'committed');
  interrupted = false;
  const next = await sender.session.send();
  assert.equal(next.receipt.status, 'committed', JSON.stringify(next.receipt));
  const source = await f.api.view('source', { kind: 'message', id: next.receipt.result.message_id });
  assert.equal(source.body, 'Kept after an interrupted Send');
});

for (const competing of [false, true]) test(`1402 a restored reply respects another tab's draft (competing save: ${competing})`, async t => {
  const f = await fixture(t), { a } = f, original = a.editor.draft.body;
  const command = f.api.command.bind(f.api);
  f.api.command = async (envelope, options) => {
    if (envelope.kind === 'message.send') throw Error('Connection lost before delivery');
    return command(envelope, options);
  };
  const item = await a.session.send();
  assert.equal(await a.session.reconcile(item, { background: true }), 'recorded');
  assert.equal(a.registry.scheduled.has(a.editor.key), true);
  if (competing) {
    const other = await f.tab('other');
    other.editor.edit({ body: 'Newer words from another tab' });
    assert.equal((await other.registry.flush(other.editor)).status, 'committed');
  }
  const answer = await a.registry.flush(a.editor);
  assert.equal(answer.status, 'committed');
  assert.equal(a.editor.draft.body, original);
  assert.equal(a.registry.status(a.editor), "Didn't send. Send again.");
  const fresh = await f.tab('fresh');
  assert.equal(fresh.editor.draft.body, original, 'the later save wins even after a refusal');
  assert.equal(fresh.registry.doubt(fresh.editor, { localOnly: true }).count, 0);
  assert.equal(f.writes.filter(kind => kind === 'submission.resolve').length, 1);
});

// Keep the historical case names for release comparisons. Item 1401 retires
// history in each of these same scenarios: no displaced words are uploaded.
function noHistory(f) {
  assert.equal(f.writes.includes('submission.keep_discarded_reply'), false);
  assert.equal(f.reads.some(({ name }) => name === 'reply_draft_history'), false);
}

test('1401 old journal history attempts never replay or block confirmation of a sent reply', async t => {
  const f = await fixture(t), { editor, session, journal } = f.b;
  const snapshot = session.snapshot();
  snapshot.attempts.push({ envelope: { kind: 'submission.keep_discarded_reply', operation_id: 'discarded:old:pending' },
    dispatched: true, receipt: null });
  const restored = new EditorSession(editor, { api: f.api, runtime: session.runtime, authority: session.authority,
    journal, snapshot });
  assert.deepEqual(restored.attempts, session.attempts);
  assert.ok(restored.sharedReplyFence());
  noHistory(f);
});

test('409 a composer that missed two sends keeps old words against the send that displaced them', async t => {
  const f = await fixture(t), topic = { kind: 'topic', id: 't1' };
  const sender = await f.tab('dossier-sender', topic), peer = await f.tab('dossier-offline', topic);
  const offline = 'These words were typed before either dossier was sent';
  peer.editor.edit({ body: offline });
  sender.editor.edit({ body: 'First dossier' });
  const first = await sender.session.send();
  assert.equal(first.receipt.status, 'committed');
  sender.editor.edit({ body: 'Second dossier' });
  const second = await sender.session.send();
  assert.equal(second.receipt.status, 'committed');
  sender.editor.edit({ body: 'Current draft after both sends' });
  assert.equal((await sender.session.save()).status, 'committed');

  const result = await peer.registry.refreshSharedReply('t1', f.reader, () => true, true);
  assert.equal(result.retired, true);
  assert.equal(peer.editor.draft.body, 'Current draft after both sends');
  assert.equal(peer.editor.draft.reply_through, second.receipt.result.next_draft.reply_through);
  assert.notEqual(first.receipt.result.message_id, second.receipt.result.message_id);
  noHistory(f);
});

test('1072 prepared but unsent is not a committed send', async t => {
  const f = await fixture(t), before = copy(f.b.editor.draft), held = {};
  let release; const waiting = new Promise(resolve => { release = resolve; });
  const command = f.api.command.bind(f.api);
  f.api.command = async envelope => {
    if (envelope.kind === 'message.send') { held.envelope = envelope; await waiting; }
    return command(envelope);
  };
  const sending = f.a.session.send();
  while (!held.envelope) await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal((await f.state()).draft.body, '');
    await f.refresh(); assert.deepEqual(f.b.editor.draft, before);
  } finally { release(); await sending; }
  assert.equal((await f.refresh()).retired, true);
});

test('383 newer local B words move into reply history after a committed send in A', async t => {
  const f = await fixture(t); f.b.editor.edit({ body: 'Newer B words while A sends' });
  const sent = await f.send(); assert.equal((await f.refresh()).retired, true);
  assert.equal(f.b.editor.draft.body, ''); assert.equal(f.b.editor.dirty, false);
  assert.equal(sent.receipt.status, 'committed');
  assert.equal((await f.b.journal.own(f.b.editor.key)).snapshot.draft.body, '');
  noHistory(f);
});

test('383 an uploaded image and phone-only words move into history when the Mac sends', async t => {
  const f = await fixture(t), uploads = f.b.session.uploads;
  const bytes = await readFile(new URL('./fixtures/media/screen.png', import.meta.url));
  f.b.editor.edit({ body: 'These words have never autosaved' });
  const selection = await uploads.add(new File([bytes], 'phone-draft.png', { type: 'image/png' }));
  const { media_id } = uploads.find(selection).ready_descriptor;
  assert.equal((await f.state()).draft.body, '1072 exact shared writing');
  assert.deepEqual((await f.state()).draft.attachments, []);
  const sent = await f.send();
  assert.equal((await f.refresh()).retired, true);
  assert.equal(f.b.editor.draft.body, '');
  assert.deepEqual(f.b.editor.draft.attachments, []);
  assert.equal(uploads.current().length, 0);
  assert.equal(uploads.find(selection).selected, false);
  assert.ok(media_id);
  assert.deepEqual((await f.api.view('submission', { submission_id: sent.id })).attachments, []);
  noHistory(f);
});

test('383 older B words move into reply history when A sends different words', async t => {
  const f = await fixture(t);
  f.a.editor.edit({ body: 'Different A words sent instead' }); await f.a.registry.flush(f.a.editor); await f.send();
  assert.equal((await f.refresh()).retired, true); assert.equal(f.b.editor.draft.body, '');
  assert.equal((await f.state()).draft.body, '');
  noHistory(f);
});

test('383 a second Send from the same open reply cannot post again', async t => {
  const f = await fixture(t);
  f.observed.set('B', (await f.api.view('health_light', {})).commit_seq);
  f.b.editor.edit({ body: 'The second tap keeps these words' });
  const sent = await f.send();
  f.observed.set('B', sent.receipt.result.reply_commit_seq);
  const published = (await f.state()).submissions.items;
  assert.equal(published.at(-1).id, sent.id);
  const later = await f.b.session.send();
  assert.equal(later.receipt.error.code, 'REPLY_ALREADY_PREPARED');
  assert.equal((await f.refresh()).retired, true);
  assert.equal(f.b.editor.draft.body, '');
  assert.equal(f.b.editor.submissions.length, 0);
  assert.deepEqual((await f.state()).submissions.items, published);
  noHistory(f);
});

test('392 writing begun after the editor hears the earlier send can post once', async t => {
  const f = await fixture(t), first = await f.send();
  f.observed.set('B', first.receipt.result.reply_commit_seq);
  f.b.editor.edit({ body: '' });
  f.b.editor.edit({ body: 'Written after the earlier send' });
  assert.notEqual((await f.refresh())?.retired, true);
  assert.equal(f.b.editor.draft.body, 'Written after the earlier send');
  const next = await f.b.session.send();
  assert.equal(next.receipt.status, 'committed');
  const message = await f.api.view('source', { kind: 'message', id: next.receipt.result.message_id });
  assert.equal(message.body, 'Written after the earlier send');
  assert.equal(message.reply_to, f.source.id);
});

test('409 a late peer refresh leaves writing begun after the dossier send available to send once', async t => {
  const f = await fixture(t), topic = { kind: 'topic', id: 't1' };
  const peer = await f.tab('dossier-peer', topic), sender = await f.tab('dossier-sender', topic);
  sender.editor.edit({ body: 'Earlier dossier' });
  const first = await sender.session.send();
  assert.equal(first.receipt.status, 'committed');
  f.observed.set('dossier-peer', first.receipt.result.reply_commit_seq);
  peer.editor.edit({ body: 'New dossier after seeing the earlier send' });
  const result = await peer.registry.refreshSharedReply('t1', f.reader, () => true, true);
  assert.notEqual(result?.retired, true);
  assert.equal(peer.editor.draft.body, 'New dossier after seeing the earlier send');
  const next = await peer.session.send();
  assert.equal(next.receipt.status, 'committed');
  assert.equal((await f.state(topic)).submissions.items.length, 2);
  noHistory(f);
});

for (const composer of [false, true]) {
  const kind = composer ? 'dossier' : 'reply';
  for (const timing of ['between', 'after', 'during refresh', 'duplicate']) {
    test(`1401 delayed ${kind} refresh across two peer sends, ${timing}`, async t => {
      const f = await fixture(t), ref = composer ? { kind: 'topic', id: 't1' } : f.source;
      const sender = composer ? await f.tab('sender', ref) : f.a;
      const peer = composer ? await f.tab('phone', ref) : f.b;
      const refresh = () => peer.registry.refreshSharedReply(ref.id, f.reader, () => true, composer);
      const initial = peer.editor.draft.reply_through;
      const prior = (await f.state(ref)).submissions.items;
      peer.editor.edit({ body: '' });
      const send = async body => {
        sender.editor.edit({ body });
        const item = await sender.session.send();
        assert.equal(item.receipt.status, 'committed');
        f.observed.set(composer ? 'phone' : 'B', item.receipt.result.reply_commit_seq);
        return item;
      };
      await send('First on the Mac');
      const words = timing === 'duplicate' ? 'Second on the Mac' : 'Different words on the phone';
      if (timing === 'between') peer.editor.edit({ body: words });
      const second = await send('Second on the Mac');
      if (timing === 'during refresh') {
        const delayed = async (name, args) => {
          const answer = await f.reader(name, args);
          if (name === 'editor_state') peer.editor.edit({ body: words });
          return answer;
        };
        assert.equal(await peer.registry.refreshSharedReply(ref.id, delayed, () => true, composer), false,
          'a changed editor must not consume the refresh');
      } else if (timing !== 'between') peer.editor.edit({ body: words });
      assert.equal(peer.editor.draft.reply_through, initial);
      const result = await refresh();
      if (timing === 'between') {
        assert.equal(result.retired, true);
        assert.equal(peer.editor.draft.body, '');
        assert.equal(peer.editor.draft.reply_through, second.prepareReceipt.result.seq);
      } else {
        assert.notEqual(result?.retired, true);
        assert.equal(peer.editor.draft.body, words);
        await refresh();
        const next = await peer.session.send();
        if (timing === 'duplicate') assert.equal(next.receipt.error?.code, 'REPLY_ALREADY_PREPARED');
        else {
          assert.equal(next.receipt.status, 'committed', JSON.stringify(next.receipt));
          const sent = await f.api.view('source', { kind: 'message', id: next.receipt.result.message_id });
          assert.equal(sent.body, words);
          if (!composer) assert.equal(sent.reply_to, f.source.id);
        }
      }
      const page = (await f.state(ref)).submissions;
      assert.deepEqual(page.items.slice(0, prior.length), prior);
      assert.deepEqual(page.items.slice(prior.length).map(row => row.send_status), Array(['after', 'during refresh'].includes(timing) ? 3 : 2).fill('committed'));
      noHistory(f);
    });
  }
}

test('392 an image selected before the other device sent stays in history even when it uploads later', async t => {
  const f = await fixture(t), uploads = f.b.session.uploads;
  const bytes = await readFile(new URL('./fixtures/media/screen.png', import.meta.url));
  f.b.editor.edit({ body: '' });
  f.observed.set('B', (await f.api.view('health_light', {})).commit_seq);
  const selection = await uploads.add(new File([bytes], 'phone-draft.png', { type: 'image/png' }), { start: false });
  const entry = uploads.find(selection);
  assert.equal(entry.ready_descriptor, null);
  const mac = await f.send();
  f.observed.set('B', mac.receipt.result.reply_commit_seq);
  await uploads.run(entry);
  const mediaId = entry.ready_descriptor.media_id;
  const phone = await f.b.session.send();
  assert.equal(phone.receipt.error?.code, 'REPLY_ALREADY_PREPARED');
  await uploads.validateRetained();
  assert.equal((await f.refresh()).retired, true);
  assert.ok(mediaId);
  assert.deepEqual((await f.api.view('submission', { submission_id: mac.id })).attachments, []);
  assert.deepEqual(f.b.editor.draft.attachments, []);
  noHistory(f);
});

test('392 an image selected after the other device sent can publish in a new reply', async t => {
  const f = await fixture(t), uploads = f.b.session.uploads;
  const bytes = await readFile(new URL('./fixtures/media/screen.png', import.meta.url));
  f.b.editor.edit({ body: '' });
  const mac = await f.send();
  f.observed.set('B', mac.receipt.result.reply_commit_seq);
  const selection = await uploads.add(new File([bytes], 'new-phone-image.png', { type: 'image/png' }));
  const mediaId = uploads.find(selection).ready_descriptor.media_id;
  await uploads.validateRetained();
  assert.notEqual((await f.refresh())?.retired, true);
  assert.equal(uploads.find(selection).ready_descriptor.media_id, mediaId);
  const phone = await f.b.session.send();
  assert.equal(phone.receipt.status, 'committed');
  const sent = await f.api.view('source', { kind: 'message', id: phone.receipt.result.message_id });
  assert.equal(sent.attachments[0].id, mediaId);
});

test('1072 actual Core quotes and implicit Tell retire with the exact sent writing', async t => {
  const f = await fixture(t);
  f.a.editor.edit({ body: 'Quoted reply to the agent', quotes: [{ source: f.source, excerpt: 'Source 0 exact passage.' }], addressees: [f.facts.agent], whisper: false, intent: null });
  await f.a.registry.flush(f.a.editor); const b = await f.tab('B-quoted');
  const sent = await f.send(), frozen = await f.api.view('submission', { submission_id: sent.id });
  assert.equal(frozen.intent, 'tell'); assert.equal(frozen.quotes.length, 1);
  assert.equal((await b.registry.refreshSharedReply(f.source.id, f.reader, () => true)).retired, true);
  assert.equal(b.editor.draft.body, ''); assert.deepEqual(b.editor.draft.quotes, []);
});

test('1072 newer B input during the exact submission read fences out retirement', async t => {
  const f = await fixture(t); await f.send();
  const result = await f.refresh(async (name, args) => {
    const answer = await f.reader(name, args);
    if (name === 'submission') f.b.editor.edit({ body: 'Native-time newer writing' });
    return answer;
  });
  assert.notEqual(result?.retired, true); assert.equal(f.b.editor.draft.body, 'Native-time newer writing');
});

test('1072 a later Core writing cycle stays visible after the old sent one retires', async t => {
  const f = await fixture(t); await f.send(); f.a.editor.edit({ body: 'New remote unsent successor' }); await f.a.registry.flush(f.a.editor);
  assert.equal((await f.refresh()).retired, true); assert.equal(f.b.editor.draft.body, 'New remote unsent successor');
  assert.equal(f.b.editor.dirty, false); assert.equal((await f.state()).draft.body, 'New remote unsent successor');
});

test('1072 an unrelated source draft is preserved byte for byte', async t => {
  const f = await fixture(t), other = await f.tab('B-other', f.facts.sources[1]);
  other.editor.edit({ body: 'Unrelated never-sent draft' }); await other.registry.flush(other.editor);
  const before = other.editor.snapshot(); await f.send(); await f.refresh();
  assert.deepEqual(other.editor.snapshot(), before); assert.equal((await f.state(f.facts.sources[1])).draft.body, 'Unrelated never-sent draft');
});

test('1072 selected or unresolved image work never retires with remote text', async t => {
  const f = await fixture(t); f.b.editor.imageBusy = 1; const before = f.b.editor.snapshot();
  await f.send(); await f.refresh(); assert.deepEqual(f.b.editor.snapshot(), before);
});

test('1072 changed authority and stale freshness keep exact writing', async t => {
  const f = await fixture(t), before = f.b.editor.snapshot(); await f.send();
  await f.refresh(async (name, args) => { const value = await f.reader(name, args); return name === 'bootstrap' ? { ...value, authority: { ...value.authority, authority_epoch: 'another-epoch' } } : value; });
  assert.deepEqual(f.b.editor.snapshot(), before);
  assert.notEqual((await f.refresh(f.reader, () => false))?.retired, true); assert.deepEqual(f.b.editor.snapshot(), before);
});

test('1072 a mismatched source or committed receipt cannot retire another draft', async t => {
  const f = await fixture(t), before = f.b.editor.snapshot(); await f.send();
  await f.refresh(async (name, args) => {
    const answer = await f.reader(name, args);
    return name === 'submission' ? { ...answer, source_ref: f.facts.sources[1] } : answer;
  });
  assert.deepEqual(f.b.editor.snapshot(), before);
  await f.refresh(async (name, args) => {
    const answer = await f.reader(name, args);
    return name === 'submission' ? { ...answer, send_receipt: { ...answer.send_receipt, operation_id: 'wrong-operation' } } : answer;
  });
  assert.deepEqual(f.b.editor.snapshot(), before);
});

test('1072 failed journal keep restores exact old writing; later retry retires it', async t => {
  const f = await fixture(t), before = f.b.editor.snapshot(); await f.send(); f.b.storage.fail = true;
  await assert.rejects(f.refresh(), /1072 scratch disk refused/);
  assert.deepEqual(f.b.editor.snapshot(), before);
  f.b.storage.fail = false; assert.equal((await f.refresh()).retired, true);
});

test('1072 registration watermark skips already prepared source history', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 22; i++) {
    await f.a.session.send(); f.a.editor.edit({ body: 'Next shared cycle ' + i }); await f.a.registry.flush(f.a.editor);
  }
  const next = await f.tab('later-B'), through = next.session.sharedThrough;
  assert.ok(through >= 22); await f.send();
  const result = await next.registry.refreshSharedReply(f.source.id, f.reader, () => true);
  assert.equal(result.retired, true);
  assert.ok(f.reads.filter(r => r.name === 'submissions').every(r => r.args.cursor >= through && r.args.limit === 20));
});

test('1072 unknown continuity retains writing without a retirement read', async t => {
  const f = await fixture(t), before = copy(f.b.editor.draft); await f.send();
  f.b.registry.runtime.current.continuity = 'unknown'; await f.refresh();
  assert.deepEqual(f.b.editor.draft, before); assert.equal(f.reads.length, 0);
});

test('1072 passive canonical images retire with their sent writing without touching another row', async t => {
  const f = await fixture(t);
  f.a.editor.edit({ attachments: [{ id: f.facts.media[0].id }] }); await f.a.session.uploads.validateRetained(); await f.a.registry.flush(f.a.editor);
  const b = await f.tab('B-canonical-image'); await b.session.uploads.validateRetained();
  assert.equal(b.editor.passiveImages, true); assert.equal(b.editor.uploadState.entries[0].retained_ref.id, f.facts.media[0].id);
  const other = { id: 'another-journal-row', words: 'Keep this private copy' }; b.rows.set(other.id, copy(other));
  const sent = await f.send(); const submission = await f.api.view('submission', { submission_id: sent.id });
  assert.equal(submission.attachments[0].id, f.facts.media[0].id);
  assert.equal((await b.registry.refreshSharedReply(f.source.id, f.reader, () => true)).retired, true);
  assert.equal(b.editor.draft.attachments.length, 0); assert.equal(b.editor.uploadState.entries.length, 0);
  assert.equal(b.editor.uploadState.client_cycle_id, b.editor.clientCycleId); assert.deepEqual(b.rows.get(other.id), other);
});

test('1072 input arriving during journal keep is persisted and never folded', async t => {
  const f = await fixture(t); await f.send(); let later;
  f.b.storage.beforePut = async () => {
    delete f.b.storage.beforePut;
    f.b.editor.edit({ body: 'New B input while keeping the replacement' });
    later = f.b.registry.edited(f.b.editor);
  };
  assert.notEqual((await f.refresh())?.retired, true); await later;
  assert.equal(f.b.editor.draft.body, 'New B input while keeping the replacement');
  assert.equal((await f.b.journal.own(f.b.editor.key)).snapshot.draft.body, f.b.editor.draft.body);
  assert.equal(f.b.editor.dirty, true);
});

for (const composer of [false, true]) test('219 two writers follow the latest save without replacing typing, composer=' + composer, async t => {
  const f = await fixture(t), ref = composer ? { kind: 'topic', id: 't1' } : f.source;
  const a = composer ? await f.tab('left', ref) : f.a, b = composer ? await f.tab('right', ref) : f.b;
  const refresh = tab => tab.registry.refreshSharedReply(ref.id, f.reader, () => true, composer);
  a.editor.edit({ body: 'Depart at nine' });
  b.editor.edit({ body: 'Depart at ten' });
  assert.equal((await a.session.save()).status, 'committed');
  await refresh(b);
  assert.equal(b.editor.draft.body, 'Depart at ten');
  assert.equal(b.editor.dirty, true);
  assert.equal((await b.session.save()).status, 'committed');
  assert.equal(b.editor.draft.id, a.editor.draft.id);
  assert.equal((await refresh(a)).updated, true);
  assert.equal(a.editor.draft.body, b.editor.draft.body);
  assert.equal(a.editor.dirty, false);
  assert.equal(a.editor.conflict, null);
  assert.equal((await a.session.send()).status, 'confirmed');
  await refresh(b);
  assert.equal(b.editor.draft.body, '');
  assert.equal(f.writes.filter(kind => kind === 'message.send').length, 1);
});

test('219 an offline edit survives a newer server revision and becomes the next save', async t => {
  const f = await fixture(t);
  f.b.editor.edit({ body: 'Typed on the train' });
  const pending = f.b.session.snapshot();
  f.a.editor.edit({ body: 'Changed at home' });
  assert.equal((await f.a.session.save()).status, 'committed');
  const remote = (await f.state()).draft;
  const editor = restoreEditor(f.b.editor.context, remote, pending);
  assert.equal(editor.conflict, null);
  assert.equal(editor.dirty, true);
  assert.equal(editor.draft.body, 'Typed on the train');
  const session = new EditorSession(editor, { api: f.api, authority: f.bootstrap.authority,
    runtime: f.b.registry.runtime, journal: f.b.journal, snapshot: pending });
  assert.equal((await session.save()).status, 'committed');
  assert.equal((await f.state()).draft.body, 'Typed on the train');
});

test('219 notes converge across Readers and a dirty note survives an arriving refresh', async t => {
  const f = await fixture(t);
  const open = async tab => (await tab.registry.open(f.source, { topicId: 't1', mode: 'note' })).editors.note;
  const a = await open(f.a), b = await open(f.b);
  a.edit({ body: 'Call on Monday' });
  b.edit({ body: 'Call on Tuesday' });
  assert.equal((await f.a.registry.flush(a)).status, 'committed');
  await f.refresh();
  assert.equal(b.draft.body, 'Call on Tuesday');
  assert.equal((await f.b.registry.flush(b)).status, 'committed');
  const refreshLeft = () => f.a.registry.refreshSharedReply(f.source.id, f.reader);
  assert.equal((await refreshLeft()).updated, true);
  assert.equal(a.draft.body, b.draft.body);
  assert.equal(a.draft.id, b.draft.id);
  b.edit({ body: 'Call on Wednesday' });
  await f.b.registry.flush(b);
  await refreshLeft();
  assert.equal(a.draft.body, 'Call on Wednesday');
  assert.equal(a.dirty, false);
  assert.equal(f.a.editor.draft.body, '1072 exact shared writing');
});

test('219 the first autosave from a stale tab cannot put sent text back in the successor', async t => {
  const f = await fixture(t), source = { kind: 'topic', id: 't1' };
  const a = await f.tab('author', source), b = await f.tab('delayed', source);
  for (const tab of [a, b]) tab.editor.edit({ body: 'Already on its way' });
  const delayed = b.session.saveEnvelope(b.editor.saveTicket('delayed-first'));
  assert.equal(delayed.expected.reply_through, 0);
  assert.equal((await a.session.send()).status, 'confirmed');
  const late = await f.api.command(delayed);
  assert.equal(late.error.code, 'REVISION_CONFLICT');
  assert.equal((await f.state(source)).draft.body, '');
  assert.equal(f.writes.filter(kind => kind === 'message.send').length, 1);
});

test('219 a peer save received before our own receipt gets a fresh read after the queue drains', async t => {
  const f = await fixture(t), { a, b } = f;
  const refresh = () => a.registry.refreshSharedReply(f.source.id, f.reader);
  const send = f.api.command.bind(f.api);
  f.api.command = async (envelope, ...options) => {
    const receipt = await send(envelope, ...options);
    if (envelope.kind === 'draft.save' && envelope.args.body === 'Our earlier edit') {
      b.editor.edit({ body: 'Peer edit' });
      await b.session.save();
      await refresh();
      assert.equal(a.editor.draft.body, 'Our earlier edit');
      assert.equal(a.session.sharedSaveDue, true);
    }
    return receipt;
  };
  a.editor.edit({ body: 'Our earlier edit' });
  await a.session.save();
  assert.equal(a.editor.dirty, false);
  assert.equal((await refresh()).updated, true);
  assert.equal(a.editor.draft.body, 'Peer edit');
});

test('219 a busy reply does not delay an independent Reader note update', async t => {
  const f = await fixture(t);
  const open = async tab => (await tab.registry.open(f.source, { topicId: 't1', mode: 'note' })).editors;
  const a = await open(f.a), b = await open(f.b);
  const replySession = f.b.registry.sessionFor(b.reply);
  replySession.sends.set('busy', Promise.resolve());
  try {
    assert.equal(replySession.sharedReplyFence({ forSave: true }), null);
    a.note.edit({ body: 'Call on Thursday' });
    assert.equal((await f.a.registry.flush(a.note)).status, 'committed');
    assert.equal((await f.refresh()).updated, true);
    assert.equal(b.note.draft.body, 'Call on Thursday');
    assert.equal(b.reply.draft.body, '1072 exact shared writing');
  } finally { replySession.sends.delete('busy'); }
});

test('219 Notebook Reader follows the first saved reply and note from a second tab', async t => {
  const f = await fixture(t), ref = { kind: 'memory', id: 'fixture-notebook', revision: 1 };
  const open = async tab => (await tab.registry.open(ref, { topicId: 't1', mode: 'note' })).editors;
  const a = await open(f.a), b = await open(f.b);
  assert.equal(b.reply.draft.revision, 0);
  assert.equal(b.reply.visibleReply, false);
  for (const kind of ['note', 'reply']) {
    a[kind].edit({ body: 'New ' + kind });
    assert.equal((await f.a.registry.flush(a[kind])).status, 'committed');
    assert.equal((await f.b.registry.refreshSharedReply(ref.id, f.reader)).updated, true);
    assert.equal(b[kind].draft.body, 'New ' + kind);
    assert.equal(b[kind].draft.id, a[kind].draft.id);
    assert.equal(b[kind].dirty, false);
  }

  const send = f.api.command.bind(f.api), session = f.a.registry.sessionFor(a.reply);
  f.api.command = async (envelope, ...options) => {
    const receipt = await send(envelope, ...options);
    if (envelope.kind === 'draft.save' && envelope.args.body === 'Saved before the peer') {
      b.reply.edit({ body: 'Later Notebook words' });
      await f.b.registry.flush(b.reply);
      await f.a.registry.refreshSharedReply(ref.id, f.reader);
      assert.equal(session.sharedSaveDue, true);
    }
    return receipt;
  };
  a.reply.edit({ body: 'Saved before the peer' });
  await f.a.registry.flush(a.reply);
  assert.equal((await f.a.registry.refreshSharedReply(ref.id, f.reader)).updated, true);
  assert.equal(a.reply.draft.body, 'Later Notebook words');
});

test('219 upgrade moves a refused first save into the shared draft without replaying the refusal', async t => {
  const { journalEnvironment } = await import('./fixtures/item_721_idb.mjs');
  const { openJournal } = await import('../web/journal.mjs');
  const f = await fixture(t), ref = { kind: 'topic', id: 't1' };
  const a = await f.tab('first', ref), b = await f.tab('offline', ref);
  a.editor.edit({ body: 'Friday at noon' });
  assert.equal((await a.session.save()).status, 'committed');
  b.editor.edit({ body: 'Friday at two' });
  const { instanceId, actor } = b.editor.context;
  const { rows, win } = journalEnvironment(t);
  const previous = await openJournal({ instanceId, actor, win: { ...win, sessionStorage } });
  const ticket = b.editor.saveTicket(crypto.randomUUID()), envelope = b.session.saveEnvelope(ticket);
  const error = { code: 'REVISION_CONFLICT' };
  const receipt = { recorded: true, kind: 'draft.save', instance_id: instanceId,
    operation_id: ticket.operationId, status: 'rejected', error };
  const older = previous.row({ ...b.session.snapshot(), conflict: { error, attempted: ticket.draft },
    attempts: [{ ticket, envelope, receipt, dispatched: true }] });
  rows.set(older.id, older);
  previous.close();
  await new Promise(resolve => setImmediate(resolve));
  const journal = await openJournal({ instanceId, actor,
    win: { ...win, sessionStorage, performance: { getEntriesByType: () => [{ type: 'reload' }] } } });
  const registry = new EditorRegistry({ api: f.api, bootstrap: f.bootstrap, journal, saveDelayMs: 30000, maxSaveDelayMs: 60000 });
  t.after(() => { registry.dispose(); journal.close(); });
  const editor = (await registry.initializeInline({ id: 't1' })).editors.reply;
  assert.equal(editor.draft.body, 'Friday at two');
  assert.equal(editor.conflict, null);
  const saved = await registry.sessionFor(editor).save();
  assert.equal(saved.status, 'committed');
  assert.notEqual(saved.operation_id, ticket.operationId);
  assert.equal(editor.draft.id, a.editor.draft.id);
  assert.equal((await f.state(ref)).draft.body, 'Friday at two');
  assert.equal(f.writes.includes('message.send'), false);
});
