import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, AttemptError } from '../web/api.mjs';
import { CommandChecks, commandAction } from '../web/command-checks.mjs';
import { lineText, showLine } from '../web/lines.mjs';
import { RailMenuCommands } from '../web/rail-menu-commands.mjs';
import { configureCoverRefresh, refreshRequest } from '../web/cover-refresh.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const wire = { code: 'REQUEST_UNCONFIRMED', message: 'The request could not be confirmed; reconcile its operation.' };
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const missing = () => response({ error: wire }, 500);
const request = (kind, operation_id = 'original') => ({ instance_id: 'home', operation_id, kind, args: { marked: true } });
const unknown = ({ instance_id, operation_id }) => ({ instance_id, operation_id, status: 'unknown', recorded: false });
const receipt = ({ instance_id, operation_id, kind }) =>
  ({ instance_id, operation_id, kind, status: 'committed', recorded: true, result: { changed: true } });

function fixture(fetcher) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => {
    const el = create(tag);
    let text = '';
    Object.defineProperties(el, {
      ownerDocument: { value: doc }, parentElement: { get() { return this.parent; } },
      textContent: { get() { return text; }, set(value) { this.replaceChildren(); text = value; } },
    });
    return el;
  };
  doc.getElementById = id => doc.byId(id);
  const host = doc.byId('page-notices'), calls = [], stale = { value: false };
  const api = new Api('session', (url, options) => {
    const data = JSON.parse(options.body);
    calls.push(data);
    return fetcher(data, calls.length);
  });
  api.commandChecks = new CommandChecks(api, host, () => !stale.value);
  return { api, host, calls, stale, doc };
}

test('1829 automatic reads check twice without mounting or retaining a notice, even beside a manual check', async () => {
  const manual = request('topic.read_through', 'rail'), auto = request('topic.read_through', 'seen');
  const { api, host, calls } = fixture(data => {
    if (data.kind || data.args.operation_id === 'seen') return missing();
    return response(receipt(manual));
  });
  const row = api.commandChecks.waiting(manual);
  const append = host.append.bind(host);
  host.append = () => assert.fail('no transient notice either');
  await assert.rejects(api.command(auto, { automaticRead: () => true }), error => error.checking);
  assert.deepEqual(calls, [auto, ...Array(2).fill({ name: 'operation', args: { operation_id: 'seen' } })]);
  assert.deepEqual([...api.commandChecks.pending.keys()], ['rail']);
  assert.equal(host.children[0], row.line);
  host.append = append;
  row.button.onclick();
  await row.reading;
  assert.equal(host.children.length, 0);
});

test('1829 the reconnect wait and saved replay of an automatic read both stay quiet', async () => {
  const auto = request('topic.read_through');
  const { api, host, calls } = fixture((data, n) => {
    if (n === 1) throw TypeError('interrupted');
    assert.equal(host.children.length, 0);
    return response(receipt(data));
  });
  let openings = 0;
  api.connectionGate = () => ++openings === 1 ? null : Promise.resolve(true);
  const result = await api.command(auto, { automaticRead: () => true });
  assert.deepEqual(result, receipt(auto));
  assert.deepEqual(calls, [auto, auto]);
  assert.equal(api.commandChecks.pending.size, 0);
});

test('1829 a changed reader cancels reconnect replay and busy retries remain bounded', async () => {
  const auto = request('topic.read_through');
  const interrupted = fixture(() => { throw TypeError('interrupted'); });
  let current = true;
  interrupted.api.connectionGate = () => interrupted.calls.length ? Promise.resolve().then(() => {
    current = false;
    return true;
  }) : null;
  await assert.rejects(interrupted.api.command(auto, { automaticRead: () => current }));
  assert.deepEqual(interrupted.calls, [auto]);
  assert.equal(interrupted.host.children.length, 0);
  const busy = fixture(() => response({ recorded: false, error: { code: 'SERVER_BUSY' } }));
  busy.api.pause = async () => assert.ok(busy.calls.length < 4);
  await busy.api.command(auto, { automaticRead: () => true });
  assert.equal(busy.calls.length, 4);
  assert.equal(busy.host.children.length, 0);
});

test('1829 silent recovery returns the recorded answer and retries only a current, scoped unknown once', async () => {
  const auto = request('topic.read_through');
  for (const mode of ['receipt', 'unknown', 'stale', 'foreign', 'lost']) {
    let current = true;
    const { api, host, calls } = fixture((data, n) => {
      if (n === 1 || n === 3 && mode === 'lost') return missing();
      if (mode === 'stale') current = false;
      if (n === 3 || mode === 'receipt') return response(receipt(auto));
      return response({ ...unknown(auto), ...(mode === 'foreign' && { instance_id: 'elsewhere' }) });
    });
    const result = api.command(auto, { automaticRead: () => current });
    if (mode === 'receipt' || mode === 'unknown') assert.deepEqual(await result, receipt(auto));
    else await assert.rejects(result);
    assert.equal(calls.length, mode === 'unknown' || mode === 'lost' ? 3 : 2, mode);
    if (calls.length === 3) assert.deepEqual(calls[2], auto);
    assert.equal(host.children.length, 0);
    assert.equal(api.commandChecks.pending.size, 0);
  }
});

test('1829 caller context cannot hide an unrelated explicit change', async () => {
  const star = request('message.star');
  const { api, host } = fixture(data => data.kind ? missing() : response(unknown(star)));
  await assert.rejects(api.command(star, { automaticRead: () => true }));
  assert.equal(host.querySelector('button').textContent, 'Check again');
});

test('1402 the connection gate never replays a journaled send behind the editor', async () => {
  const f = fixture(async () => { throw TypeError('Interrupted'); });
  const sending = request('message.send');
  let openings = 0;
  f.api.connectionGate = () => ++openings === 1 ? null : Promise.resolve();
  await assert.rejects(f.api.command(sending, { journaledSend: true }), AttemptError);
  assert.deepEqual(f.calls, [sending]);
  assert.equal(f.host.children.length, 0);
});

test('1338 the internal explanation never reaches an inline error, retained details or a page line', async () => {
  const api = new Api('session', missing);
  for (const call of [api.command(request('topic.update')), api.view('topic'), api.upload(request('media.publish'), new Blob())]) {
    await assert.rejects(call, error => {
      assert.equal(error.details.error.code, wire.code);
      assert.equal(error.message, error.details.error.message);
      assert.doesNotMatch(error.message, /REQUEST_UNCONFIRMED|reconcile/i);
      return true;
    });
  }
  assert.doesNotMatch(lineText([wire, new AttemptError(wire.message, 500, { error: wire })]), /reconcile/i);
});

test('1338 a lost reply gets its receipt back through the original caller and clicks share the read', async () => {
  const sending = request('message.send'), saved = receipt(sending);
  const gate = Promise.withResolvers(), read = Promise.withResolvers();
  const { api, host, calls } = fixture(data => {
    if (data.kind) throw new TypeError('offline');
    read.resolve();
    return gate.promise;
  });
  const published = api.command(sending);
  await read.promise;
  const button = host.querySelector('button');
  assert.equal(button.textContent, 'Check again');
  assert.match(host.text, /sending your reply.*checking/i);
  button.onclick(); button.onclick();
  gate.resolve(response(saved));
  assert.deepEqual(await published, saved);
  assert.deepEqual(calls, [sending, { name: 'operation', args: { operation_id: 'original' } }]);
  assert.equal(host.children.length, 0);
});

test('1338 an unconfirmed JSON command result uses the same check even with HTTP 200', async () => {
  const change = request('stack.name');
  const { api, host, calls } = fixture(data => data.kind ? response({ error: wire }) : response(receipt(change)));
  assert.deepEqual(await api.command(change), receipt(change));
  assert.equal(calls.length, 2);
  assert.equal(host.children.length, 0);
});

test('1338 dismissal releases the notice but not the editor’s in-flight receipt', async () => {
  const sending = request('message.send'), saved = receipt(sending);
  const gate = Promise.withResolvers(), read = Promise.withResolvers();
  const { api, host } = fixture(data => {
    if (data.kind) return missing();
    read.resolve();
    return gate.promise;
  });
  const published = api.command(sending);
  await read.promise;
  host.querySelector('.page-notice-close').onclick();
  assert.equal(api.commandChecks.pending.size, 0);
  assert.equal(host.children.length, 0);
  gate.resolve(response(saved));
  assert.deepEqual(await published, saved);
});

test('1338 closing Check again during the third read still delivers the refusal once', async () => {
  const change = request('message.refresh'), checked = [];
  const saved = { ...receipt(change), status: 'rejected', error: { code: 'REVISION_CONFLICT' } };
  const gate = Promise.withResolvers(), read = Promise.withResolvers();
  const { api, host, calls } = fixture((data, index) => {
    if (index <= 3) return missing();
    read.resolve();
    return gate.promise;
  });
  await assert.rejects(api.command(change, { onChecked: answer => checked.push(answer) }));
  host.querySelector('button').onclick();
  await read.promise;
  host.querySelector('.page-notice-close').onclick();
  gate.resolve(response(saved));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(checked, [saved]);
  assert.equal(host.children.length, 0);
  assert.equal(calls.length, 4);
});

test('1338 operator posts ask only under the saved principal, outcome and exact request', async () => {
  const sending = { ...request('message.post'), v: 1, args: { body: 'Olá!' }, target: { topic_id: 't' },
    expected: { authority: { authority_id: 'a', authority_epoch: 'e' } }, for_actor: 'owner', for_workspace: 'outcome' };
  const { api, host, calls } = fixture(data => data.kind ? missing() : response(unknown(sending)));
  await assert.rejects(api.command(sending));
  assert.deepEqual(calls[1], { name: 'operation', args: { operation_id: 'original', for_actor: 'owner',
    for_workspace: 'outcome', expected_fingerprint: '7bd4ef9123a5e1825a68f677f0f03e4bc6fb4aa7b668c59be20621195e0686b5' } });
  api.commandChecks.observe('original', receipt(sending));
  assert.equal(host.children.length, 1);
  api.commandChecks.observe('original', receipt(sending), sending);
  assert.equal(host.children.length, 0);
});

test('1338 checking from a modal Reader retires a saved rail boundary before the next Mark all read', async () => {
  const rail = new RailMenuCommands();
  let original, last = 1;
  const { api, host, doc, calls } = fixture(data => {
    if (data.kind && last === 1) { original ??= data; return missing(); }
    if (data.kind) return response(receipt(data));
    return response(last === 1 ? unknown(original) : receipt(original));
  });
  const handles = { api, bootstrap: { instance_id: 'home', actor: 'person', authority: {} },
    view: async () => ({ instance_id: 'home', items: [{ topic_id: 't', seq: last }] }) };
  const read = () => rail.readTopic(handles, 't', () => true);
  // Let the saved mark and its one allowed replay both lose their answers.
  await assert.rejects(read());
  const button = host.querySelector('button'), reader = doc.byId('reader-updates');
  api.commandChecks.place(reader);
  assert.equal(reader.querySelector('button'), button);
  assert.equal(host.children.length, 0);
  last = 2;
  button.focus();
  button.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reader.children.length, 0);
  assert.equal(doc.activeElement, doc.byId('source-body'));
  assert.equal(rail.pending.size, 0);
  assert.equal(await read(), true);
  assert.equal(original.args.seq, 1);
  assert.equal(calls.at(-1).args.seq, 2);
  assert.notEqual(calls.at(-1).operation_id, original.operation_id);
});

for (const type of ['message', 'cover']) for (const outcome of ['refused', 'coalesced']) {
  test(`1338 Check again settles a ${outcome} ${type} update before a fresh ask`, async t => {
    const writes = [], kept = new Map();
    const refresh = { state: 'pending', operation_id: 'previous', observed_revision: 1 };
    let reads = 0, changes = 0, paints = 0;
    const { api, doc, host } = fixture(data => {
      if (data.kind) {
        writes.push(data);
        return writes.length === 1 ? missing() : response({ ...receipt(data), status: 'rejected',
          error: { code: 'REVISION_CONFLICT', message: 'Reopen this item.' } });
      }
      if (++reads <= 2) return missing();
      return response(outcome === 'refused'
        ? { ...receipt(writes[0]), status: 'rejected', error: { code: 'REVISION_CONFLICT', message: 'Read it again.' } }
        : { ...receipt(writes[0]), result: { refresh, refresh_revision: 1, coalesced: true } });
    });
    doc.defaultView = { localStorage: { getItem: key => kept.get(key) ?? null,
      setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key) } };
    doc.querySelectorAll = () => [];
    configureCoverRefresh(() => ({ api, bootstrap: { instance_id: 'home', actor: 'reader',
      authority: { authority_id: 'a', authority_epoch: 'e' } },
      changed: () => changes++, paintWindowUpdate: () => paints++ }));
    t.after(() => configureCoverRefresh(null));
    const target = { id: type + '-' + outcome, type, revision: 1, refresh_revision: 0 };
    const first = refreshRequest(doc, target);
    await first.send();
    assert.equal(reads, 2);
    assert.match(first.state().error, /not confirmed/);
    assert.equal(kept.size, 1);
    const before = paints;
    host.querySelector('button').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 3);
    assert.equal(writes.length, 1);
    assert.equal(kept.size, 0);
    assert.equal(first.state().error, outcome === 'refused' ? 'Read it again.' : '');
    assert.equal(Boolean(first.state().pending), outcome === 'coalesced');
    assert.ok(paints > before);
    assert.equal(changes, 2);
    const next = refreshRequest(doc, { ...target, revision: 2, refresh_revision: 2,
      refresh: outcome === 'coalesced' ? { ...refresh, state: 'completed' } : null });
    await next.send();
    assert.equal(writes.length, 2);
    assert.notEqual(writes[1].operation_id, writes[0].operation_id);
    assert.equal(writes[1].expected[type + '_revision'], 2);
  });
}

test('1338 a late update check cannot retire a replacement in memory or another tab', async t => {
  const { doc } = fixture(missing), kept = new Map(), attempts = [];
  doc.defaultView = { localStorage: { getItem: key => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key) } };
  doc.querySelectorAll = () => [];
  const api = { async command(request, { onChecked }) {
    attempts.push({ request, onChecked });
    throw Error('Interrupted');
  } };
  configureCoverRefresh(() => ({ api, bootstrap: { instance_id: 'home', actor: 'reader',
    authority: { authority_id: 'a', authority_epoch: 'e' } }, changed() {} }));
  t.after(() => configureCoverRefresh(null));
  const target = { id: 'replaced', type: 'message', revision: 1 };
  const first = refreshRequest(doc, target);
  await first.send();
  const refuse = ({ request, onChecked }) => onChecked({ ...receipt(request), status: 'rejected',
    error: { code: 'REVISION_CONFLICT', message: 'Read it again.' } });
  const other = JSON.stringify({ operation_id: 'another-tab' });
  kept.set(first.key, other);
  refuse(attempts[0]);
  assert.equal(kept.get(first.key), other);
  kept.clear();
  const next = refreshRequest(doc, { ...target, revision: 2 });
  await next.send();
  refuse(attempts[0]);
  assert.equal(JSON.parse(kept.get(next.key)).operation_id, attempts[1].request.operation_id);
  assert.match(next.state().error, /not confirmed/);
});

test('1338 only the exact recorded answer settles the action, without publishing unknown writing', async () => {
  const sending = request('message.post'), saved = receipt(sending);
  const { api, host, calls, doc } = fixture(data => data.kind ? missing() : response(unknown(sending)));
  const other = doc.createElement('div');
  host.append(other);
  showLine(other, 'A new version is ready.');
  await assert.rejects(api.command(sending), error => {
    showLine(other, error);
    return error.checking;
  });
  assert.equal(calls.length, 2);
  for (const wrong of [{ instance_id: 'another' }, { kind: 'message.send' }, { operation_id: 'later' },
    { recorded: false }, { status: 'retryable' }, { result: null }, { error: wire }]) {
    api.commandChecks.observe('original', { ...saved, ...wrong });
    assert.match(host.text, /posting your message/);
  }
  api.commandChecks.observe('original', saved);
  assert.equal(host.children.length, 1);
  assert.equal(other.textContent, 'A new version is ready.');
});

test('1338 an unknown mark retries the saved snapshot once, never a mutated or retired request', async () => {
  for (const variant of ['current', 'retired', 'mismatch', 'aborted', 'error', 'extra']) {
    const mark = request('message.mark'), original = structuredClone(mark);
    const abort = new AbortController();
    const { api, host, calls, stale } = fixture((data, n) => {
      if (n === 1) return missing();
      if (n === 2) {
        mark.args.marked = false;
        if (variant === 'retired') stale.value = true;
        if (variant === 'aborted') abort.abort();
        return response({ ...unknown(mark), ...(variant === 'mismatch' && { operation_id: 'other' }),
          ...(variant === 'error' && { error: wire }), ...(variant === 'extra' && { kind: 'message.send' }) });
      }
      return response(receipt(data));
    });
    const saving = api.command(mark, { signal: abort.signal });
    if (variant === 'current') {
      assert.deepEqual(await saving, receipt(original));
      assert.deepEqual(calls[2], original);
      assert.equal(host.children.length, 0);
    } else {
      await assert.rejects(saving);
      assert.equal(calls.length, 2, variant);
    }
  }
});

test('1338 concurrent owners retain their buttons independently and a rejection replaces only its own notice', async () => {
  const { api, host, calls } = fixture(missing);
  const a = request('folder.rename', 'a'), b = request('stack.trash', 'b');
  let checks = 0;
  await assert.rejects(api.command(a, { checkAgain: () => checks++ }));
  await assert.rejects(api.command(b, { checkAgain: () => assert.fail('unrelated') }));
  assert.equal(host.children.length, 2);
  host.children[0].querySelector('button').onclick();
  assert.equal(checks, 1);
  assert.equal(calls.length, 2);
  api.commandChecks.observe('a', { ...a, status: 'rejected', recorded: true, error: { code: 'REVISION_CONFLICT' } });
  assert.match(host.children[0].text, /couldn’t finish renaming the folder.*changed/i);
  assert.doesNotMatch(host.children[0].text, /Check again/);
  assert.match(host.children[1].text, /Check again/);
  api.commandChecks.observe('b', receipt(b));
  assert.equal(host.children.length, 1);
});

test('1338 busy, refused, cancelled and background diagnostics do not start a check', async () => {
  const { api, host, calls } = fixture((data, n) => n === 1 ? response({ error: { code: 'SERVER_BUSY' } }, 503)
    : n === 2 ? response({ error: { code: 'FORBIDDEN' } }, 403) : missing());
  for (const kind of ['stack.name', 'topic.update', 'performance.record', 'message.deal'])
    await assert.rejects(api.command(request(kind)));
  await assert.rejects(api.command(request('message.post'), { signal: AbortSignal.abort() }));
  assert.equal(host.children.length, 0);
  assert.equal(calls.length, 4);
});

test('1338 notices distinguish actions without exposing message bodies, IDs or wire command names', () => {
  for (const [kind, args, words] of [
    ['message.fold', { folded: true }, /folding/], ['message.fold', { folded: false }, /unfolding/],
    ['stack.aside', { keep: true }, /docking/], ['stack.clear_new', {}, /docking/],
    ['stack.aside', { through: 1 }, /archiving/], ['stack.trash', { trashed: true }, /Trash/],
    ['stack.name', {}, /renaming/], ['message.star', { starred: true }, /starring/],
    ['topic.update', { title: 'secret' }, /renaming the topic/], ['topic.update', { archived: true }, /archiving/],
    ['outcome.end_set', { state: 'completed' }, /completing/], ['workspace.update', { title: 'secret' }, /renaming the outcome/],
    ['folder.place', { mode: 'move' }, /moving/], ['topic.read_through', {}, /read/],
    ['message.mark', { marked: true }, /unread/], ['message.post', {}, /posting/],
  ]) {
    const label = commandAction({ kind, args: { ...args, body: 'secret' }, operation_id: 'secret' });
    assert.match(label, words);
    assert.ok(!label.includes(kind) && !label.includes('secret'));
  }
});

test('1856 a lost draft answer waits silently then checks the original operation once', async () => {
  for (const mode of ['saved', 'unknown', 'no answer', 'closed', 'retired']) {
    const change = request('draft.save'), gate = Promise.withResolvers();
    const f = fixture((data, n) => {
      if (n === 1 || mode === 'no answer') throw TypeError('offline');
      return response(mode === 'unknown' ? unknown(change) : receipt(change));
    });
    let waiting = false;
    f.api.connectionMissed = () => { waiting = true; };
    f.api.connectionGate = () => waiting && gate.promise;
    const save = f.api.command(change);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.host.children.length, 0, mode);
    assert.equal(f.api.commandChecks.pending.size, 1);
    assert.deepEqual(f.calls, [change]);
    if (mode === 'retired') f.stale.value = true;
    waiting = false;
    if (mode === 'no answer') f.api.connectionMissed = () => {};
    gate.resolve(mode !== 'closed');
    if (mode === 'saved') assert.deepEqual(await save, receipt(change));
    else await assert.rejects(save);
    const checked = !['closed', 'retired'].includes(mode);
    const warned = mode === 'unknown';
    assert.equal(f.host.children.length, Number(warned), mode);
    assert.equal(f.api.commandChecks.pending.size, Number(warned), mode);
    if (warned) assert.match(f.host.children[0].textContent, /Couldn’t confirm saving your draft/);
    assert.deepEqual(f.calls, checked ? [change, { name: 'operation', args: { operation_id: 'original' } }] : [change]);
  }
});

test('1856 a Theseus unconfirmed answer still gets its normal notice during a gap', async () => {
  const change = request('draft.save');
  const f = fixture((data, n) => n === 1 ? missing() : response(receipt(change)));
  f.api.connectionGate = () => f.calls.length && Promise.resolve(true);
  let shown = false;
  const append = f.host.append.bind(f.host);
  f.host.append = el => { shown = true; append(el); };
  assert.deepEqual(await f.api.command(change), receipt(change));
  assert.ok(shown);
});

test('1856 a session refusal before dispatch or at the held lookup never adds Check again', async () => {
  for (const queued of [true, false]) {
    const gate = Promise.withResolvers(), change = request('draft.save');
    const f = fixture(data => {
      if (data.kind) throw TypeError('offline');
      return response({ error: { code: 'SESSION_REQUIRED' } }, 401);
    });
    let waiting = queued;
    f.api.connectionGate = () => waiting && gate.promise;
    f.api.connectionMissed = () => { waiting = true; };
    const save = f.api.command(change);
    await new Promise(resolve => setImmediate(resolve));
    waiting = false;
    gate.resolve(!queued);
    await assert.rejects(save);
    assert.equal(f.host.children.length, 0);
    assert.equal(f.api.commandChecks.pending.size, 0);
    assert.equal(f.calls.length, queued ? 0 : 2);
  }
});

test('1856 an interrupted idempotent retry checks the second gap once without a third delivery', async () => {
  const change = request('message.star'), gates = [Promise.withResolvers(), Promise.withResolvers()];
  let waiting, n = 0;
  const f = fixture((data, index) => {
    if (data.kind) throw TypeError('offline');
    return response(index === 2 ? unknown(change) : receipt(change));
  });
  f.api.connectionGate = () => waiting;
  f.api.connectionMissed = () => { waiting = gates[n++].promise; };
  const pending = f.api.command(change);
  for (const gate of gates) {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(waiting, gate.promise);
    assert.equal(f.host.children.length, 0);
    waiting = null;
    gate.resolve(true);
  }
  assert.deepEqual(await pending, receipt(change));
  const read = { name: 'operation', args: { operation_id: change.operation_id } };
  assert.deepEqual(f.calls, [change, read, change, read]);
  assert.equal(f.api.commandChecks.pending.size, 0);
  assert.equal(f.host.children.length, 0);
});

for (const mode of ['recover', 'refuse', 'cancel', 'unknown', 'confirmed elsewhere']) {
  test(`1856 a second gap during a held receipt lookup stays quiet through ${mode}`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
    const change = request('draft.save'), abort = new AbortController();
    const read = { name: 'operation', args: { operation_id: change.operation_id } };
    let gate, settled = false;
    const f = fixture((data, n) => {
      if (n <= 2) throw TypeError('interrupted');
      return response(mode === 'unknown' ? unknown(change) : receipt(change));
    });
    f.api.connectionMissed = () => { gate = Promise.withResolvers(); };
    f.api.connectionGate = () => gate?.promise;
    const resume = allowed => { const prior = gate; gate = null; prior.resolve(allowed); };
    const turn = () => new Promise(resolve => setImmediate(resolve));
    const saving = f.api.command(change, { signal: abort.signal }).finally(() => { settled = true; });
    saving.catch(() => {});
    await turn();
    assert.deepEqual(f.calls, [change]);
    resume(true);
    await turn();
    assert.deepEqual(f.calls, [change, read]);
    assert.ok(gate);
    assert.equal(f.host.children.length, 0);
    if (mode === 'refuse') resume(false);
    else if (mode === 'cancel') abort.abort();
    else t.mock.timers.tick(61000);
    await turn();
    assert.equal(f.host.children.length, 0);
    assert.deepEqual(f.calls, [change, read]);
    if (mode === 'refuse' || mode === 'cancel') {
      assert.ok(settled);
      await assert.rejects(saving);
      if (gate) resume(true);
      await turn();
      assert.deepEqual(f.calls, [change, read]);
      assert.equal(f.api.commandChecks.pending.size, 0);
      return;
    }
    assert.equal(settled, false);
    assert.equal(f.api.commandChecks.pending.size, 1);
    if (mode === 'confirmed elsewhere') {
      // The editor can learn the committed receipt through its own recovery.
      await f.api.view('operation', read.args, { readClass: 'background' });
      assert.equal(f.api.commandChecks.pending.size, 0);
      assert.equal(f.host.children.length, 0);
    }
    resume(true);
    if (mode === 'unknown') await assert.rejects(saving);
    else assert.deepEqual(await saving, receipt(change));
    assert.deepEqual(f.calls, [change, read, read]);
    assert.equal(f.api.commandChecks.pending.size, Number(mode === 'unknown'));
    assert.equal(f.host.children.length, Number(mode === 'unknown'));
    if (mode === 'unknown') assert.match(f.host.children[0].textContent, /Check again/);
  });
}

for (const intervening of [false, true]) {
  test('1864 a reconnect hides the check until the original receipt arrives, intervening read = ' + intervening, async () => {
    const change = request('draft.save'), back = Promise.withResolvers(), dropped = Promise.withResolvers();
    const f = fixture(async data => {
      if (data.kind) { await dropped.promise; throw TypeError('lost save'); }
      if (data.name !== 'operation') return response({ instance_id: 'home' });
      if (intervening && !held && !returned) throw TypeError('lost check');
      return response(receipt(change));
    });
    let held = false, returned = false;
    f.api.connectionMissed = () => { held = true; };
    f.api.connectionGate = () => held && back.promise;
    const save = f.api.command(change, { retryPrivateSave: true });
    await new Promise(resolve => setImmediate(resolve));
    if (intervening) await f.api.view('topic', { topic_id: 'garden' });
    dropped.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(held);
    assert.equal(f.host.children.length, 0);
    assert.equal(f.api.commandChecks.pending.size, 1);
    held = false; returned = true; back.resolve(true);
    assert.deepEqual(await save, receipt(change));
    assert.deepEqual(f.calls.map(d => d.kind || d.name), intervening ?
      ['draft.save', 'topic', 'operation', 'operation'] : ['draft.save', 'operation']);
    assert.equal(f.host.children.length, 0);
    assert.equal(f.api.commandChecks.pending.size, 0);
  });
}

test('1864 the gap can begin during the short wait, before a second receipt check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const change = request('draft.save'), gate = Promise.withResolvers();
  let held = false;
  const f = fixture((data, n) => n <= 2 ? missing() : response(receipt(change)));
  f.api.connectionGate = () => held && gate.promise;
  const save = f.api.command(change);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.host.children.length, 1);
  held = true;
  t.mock.timers.tick(1200);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.host.children.length, 0);
  assert.equal(f.calls.length, 2);
  held = false; gate.resolve(true);
  assert.deepEqual(await save, receipt(change));
  assert.equal(f.calls.length, 3);
});

test('1864 repeated editor attempts, cancelled checks and refusal leave no orphaned line', async () => {
  const change = request('draft.save');
  let gate, mode;
  const f = fixture(data => {
    if (data.kind) throw TypeError('offline');
    if (mode === '401') return response({ error: { code: 'SESSION_REQUIRED' } }, 401);
    if (mode === 'conflict') return response({ ...receipt(change), status: 'rejected', error: { code: 'REVISION_CONFLICT' } });
    return response(unknown(change));
  });
  f.api.connectionMissed = () => { gate = Promise.withResolvers(); };
  f.api.connectionGate = () => gate?.promise;
  for (const outcome of [...Array(17).fill('unknown'), 'closed', '401', 'conflict']) {
    mode = outcome;
    const row = f.api.commandChecks.waiting(change);
    assert.equal(f.api.commandChecks.waiting(change).line, row.line);
    assert.equal(f.host.children.length, 1);
    const save = f.api.command(change, { retryPrivateSave: f.calls.length % 4 === 0 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.host.children.length, 0);
    gate.resolve(mode !== 'closed'); gate = null;
    if (mode === 'conflict') {
      assert.equal((await save).status, 'rejected');
      assert.equal(f.host.children.length, 1);
      assert.match(row.line.textContent, /changed on another tab/);
    } else {
      await assert.rejects(save, error => mode !== 'unknown' || error.checkedUnknown);
      assert.equal(f.host.children.length, 0, mode);
    }
    assert.equal(f.api.commandChecks.pending.size, 0);
  }
});

test('1864 an unheld private save hands its visible check to the editor even after its last retry', async () => {
  const change = request('draft.save');
  const f = fixture(data => data.kind ? missing() : response(unknown(change)));
  for (const retryPrivateSave of [true, false]) {
    const row = f.api.commandChecks.waiting(change);
    assert.equal(f.host.children.length, 1);
    await assert.rejects(f.api.command(change, { retryPrivateSave }), error => error.checking && !error.checkedUnknown);
    assert.equal(row.line.parentElement, null);
    assert.equal(f.host.children.length, 0);
    assert.equal(f.api.commandChecks.pending.size, 0);
  }
});

test('1864 idle and manual private checks both yield to a later gap without losing their receipt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const kind of ['draft.save', 'note.save']) {
    const change = request(kind), reading = Promise.withResolvers();
    let gate;
    const f = fixture((data, n) => n === 4 ? reading.promise : n === 5 ? response(receipt(change)) : missing());
    f.api.connectionGate = () => gate?.promise;
    const save = assert.rejects(f.api.command(change));
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1200);
    await save;
    const checks = f.api.commandChecks, row = checks.pending.get(change.operation_id);
    assert.equal(f.calls.length, 3);
    assert.equal(f.host.children[0], row.line);
    for (const manual of [false, true]) {
      if (manual) {
        row.button.onclick();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.calls.length, 4);
      }
      gate = Promise.withResolvers();
      checks.hold();
      assert.equal(f.host.children.length, 0);
      if (manual) {
        reading.resolve(missing());
        await row.reading;
        assert.equal(f.host.children.length, 0);
      }
      gate.resolve(true); gate = null;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.host.children.length, 1);
      assert.equal(f.host.children[0], row.line);
    }
    row.button.onclick();
    await row.reading;
    assert.equal(f.host.children.length, 0);
    assert.equal(checks.pending.size, 0);
    assert.equal(f.calls.filter(data => data.kind).length, 1);
  }
});

test('1864 failed reads give the journal no permission to resend and leave no competing private check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(() => missing());
  const save = assert.rejects(f.api.command(request('note.save'), { retryPrivateSave: true }),
    error => error.checking && !error.checkedUnknown);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1200);
  await save;
  assert.equal(f.calls.length, 3);
  assert.equal(f.api.commandChecks.pending.size, 0);
  assert.equal(f.host.children.length, 0);
});

test('1989 a journaled Notebook revision checks quietly, alongside an unrelated notice', async () => {
  const edit = request('memory.revise'), other = request('memory.star', 'other');
  let answer = unknown(edit);
  const {api, host, calls} = fixture(data => data.kind ? missing() : response(answer));
  const line = api.commandChecks.waiting(other).line;
  host.append = () => assert.fail('no transient global notice for the journaled save');
  await assert.rejects(api.command(edit, {notebookSave:true}), error => error.checkedUnknown === true);
  assert.deepEqual(calls, [edit, {name:'operation', args:{operation_id:edit.operation_id}}]);
  answer = receipt(edit);
  assert.deepEqual(await api.command(edit, {notebookSave:true}), answer);
  assert.deepEqual([...api.commandChecks.pending.keys()], ['other']);
  assert.deepEqual(host.children, [line]);
});

test('1989 an ordinary Notebook command still owns a global check without a writer', async () => {
  const edit = request('memory.revise');
  const {api, host} = fixture(data => data.kind ? missing() : response(unknown(edit)));
  await assert.rejects(api.command(edit), error => error.checking);
  assert.equal(host.children.length, 1);
  assert.equal(api.commandChecks.pending.get(edit.operation_id).button.textContent, 'Check again');
});

test('1877 the journaled edit checks its receipt beside an unrelated notice without sending twice', async () => {
  const edit = request('message.edit'), other = request('message.star', 'other');
  const { api, host, calls } = fixture(data => data.kind ? missing() : response(unknown(edit)));
  const line = api.commandChecks.waiting(other).line;
  host.append = () => assert.fail('the editor already owns recovery');
  await assert.rejects(api.command(edit, { messageEditSave: true }), error => error.checkedUnknown === true);
  assert.deepEqual(calls, [edit, { name: 'operation', args: { operation_id: edit.operation_id } }]);
  assert.deepEqual([...api.commandChecks.pending.keys()], ['other']);
  assert.deepEqual(host.children, [line]);
});

test('1877 the edit writer receives a recovered receipt and ordinary edits retain their global check', async () => {
  const edit = request('message.edit'), answer = receipt(edit);
  const { api, host, calls } = fixture(data => data.kind ? missing() : response(answer));
  assert.deepEqual(await api.command(edit, { messageEditSave: true }), answer);
  assert.deepEqual(calls, [edit, { name: 'operation', args: { operation_id: edit.operation_id } }]);
  assert.equal(host.children.length, 0);
  assert.equal(api.commandChecks.pending.size, 0);
  const ordinary = request('message.edit', 'ordinary');
  const f = fixture(data => data.kind ? missing() : response(unknown(ordinary)));
  await assert.rejects(f.api.command(ordinary), error => error.checking);
  assert.equal(f.host.children.length, 1);
  assert.equal(f.api.commandChecks.pending.get(ordinary.operation_id).button.textContent, 'Check again');
});
