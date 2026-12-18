import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, AttemptError } from '../web/api.mjs';
import { CommandChecks, commandAction } from '../web/command-checks.mjs';
import { lineText, showLine } from '../web/lines.mjs';
import { RailMenuCommands } from '../web/rail-menu-commands.mjs';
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
