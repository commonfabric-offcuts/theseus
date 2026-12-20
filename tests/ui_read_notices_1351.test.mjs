import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, AttemptError } from '../web/api.mjs';
import { ReadNotices, displayRead, displayView, failedRead } from '../web/read-notices.mjs';
import { Freshness } from '../web/freshness.mjs';
import { lineText } from '../web/lines.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { RailMenuCommands } from '../web/rail-menu-commands.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { WorkspaceLinks } from '../web/workspace-links.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function outage(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  return async (pass = tick) => {
    for (const delay of [750, 1500]) {
      t.mock.timers.tick(delay);
      await pass();
    }
  };
}
const wire = { error: { code: 'REQUEST_UNCONFIRMED', message: 'The request could not be confirmed; reconcile its operation.' } };
const lost = () => new AttemptError('unconfirmed', 500, wire);
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const bootstrap = { instance_id: 'i1', actor: 'me', authority: { authority_id: 'a', authority_epoch: 'e' },
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
function fixture(fetcher) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.defineProperties(create(tag), {
    ownerDocument: { value: doc }, parentElement: { get() { return this.parent; } },
  });
  doc.getElementById = id => doc.byId(id);
  const host = doc.byId('page-notices'), calls = [];
  const api = new Api('session', (url, options) => {
    const data = JSON.parse(options.body);
    calls.push({ url, data });
    return fetcher(data, calls.length);
  });
  const notices = api.readNotices = new ReadNotices(host, () => !api.signedOut);
  return { api, host, doc, calls, notices, row: () => [...notices.rows.values()][0] };
}

test('1351 read errors name the surface even when copied inline, and never expose the server explanation', async () => {
  const { api, notices } = fixture(() => response(wire, 500));
  for (const [name, subject] of [['topic', 'this topic'], ['workspace_topics', 'the sidebar'], ['topic_messages', 'the feed'],
    ['knowledge', 'Knowledge'], ['outcome_knowledge_pages', 'Knowledge'], ['for_you', 'For you'], ['topic_files', 'the files']]) {
    await assert.rejects(api.view(name), error => {
      assert.equal(error.message, 'Couldn’t refresh ' + subject + '.');
      assert.equal(error.details.error.message, error.message);
      assert.equal(lineText(error), error.message);
      return true;
    });
  }
  assert.equal(notices.rows.size, 0, 'only display readers offer a button');
});

for (const [query, subject] of [['workspace_links', 'the links'], ['topic_links_by_tag', 'the links'], ['topic_pages_by_tag', 'the Notebook']]) {
  test('1351 the rail retries only the failed second page of ' + query, async t => {
    const retryTwice = outage(t);
    const tagged = query !== 'workspace_links', tag = { name: 'Survey', key: 'survey' };
    let failures = 0, painted;
    const { api, calls, row, notices, host } = fixture(({ name, args }) => {
      const answer = { instance_id: 'i1', workspace_id: 'w', topic_id: 't', key: tag.key,
        items: [], linked: [], next_cursor: null };
      if (name === query) {
        if (!args.cursor) {
          answer.items = [{ id: 'page', seq: 42, title: 'Guide', url: 'https://example.org/', revision: 1, removed: false }];
          answer.next_cursor = 42;
        } else if (++failures <= 3) {
          return response(wire, 500);
        }
      }
      return response(answer);
    });
    t.after(() => notices.dispose());
    const rail = Object.assign(Object.create(ThingsRail.prototype), {
      handles: { api, bootstrap, workspaceId: 'w', topic: { id: 't' }, pickedTag: () => tagged ? tag : null,
        view: (name, args) => api.view(name, args) },
      serial: 0, host, holder: host, filesWant: 24, notebookWant: 20, knowledgeResources: !tagged,
      readingVisible: () => false, paint: data => { painted = data; }, paintReadStatus() {},
      readKnowledgeFileShelf: async () => ({ images: [], messages: [] }),
    });
    rail.links = Object.assign(Object.create(WorkspaceLinks.prototype), { rail });
    const loading = rail.load();
    await tick();
    assert.equal(failures, 1);
    await retryTwice();
    assert.equal(failures, 3);
    assert.equal(row()?.line.textContent, 'Couldn’t refresh ' + subject + '.');
    const page = calls.find(call => call.data.name === query && call.data.args.cursor === 42);
    const count = calls.length;
    await row().button.onclick();
    assert.equal(await loading, true);
    assert.deepEqual(calls.slice(count), [page]);
    assert.equal((query === 'topic_pages_by_tag' ? painted.notebook : painted.links.items)[0].title, 'Guide');
    assert.equal(notices.rows.size, 0);
    failures = 0;
    const stale = rail.load();
    await tick();
    assert.ok(row());
    rail.retireReads();
    assert.equal(notices.rows.size, 0, 'a new scope removes the previous retry immediately');
    assert.equal(await stale, true);
  });
}

test('1351 Try again shares one in-flight query and delivers the answer to the original renderer', async t => {
  const retryTwice = outage(t);
  const gate = Promise.withResolvers();
  const { api, calls, row, host, doc } = fixture((_, n) => n <= 3 ? response(wire, 500) : gate.promise);
  const args = { topic_id: 't', cursor: 77 };
  const result = displayView(api, 'topic_dossiers', args);
  await tick();
  await retryTwice();
  const { line, button } = row();
  assert.equal(line.textContent, 'Couldn’t refresh the feed.');
  assert.equal(button.textContent, 'Try again');
  assert.equal(host.children.length, 1);
  api.readNotices.place(doc.byId('reader-updates'));
  button.focus();
  const retry = button.onclick();
  await button.onclick();
  await tick();
  assert.equal(calls.length, 4);
  for (const call of calls) assert.deepEqual(call, { url: '/api/view', data: { name: 'topic_dossiers', args } });
  gate.resolve(response({ items: [3] }));
  await retry;
  assert.deepEqual(await result, { items: [3] });
  assert.equal(doc.byId('reader-updates').children.length, 0);
  assert.equal(doc.activeElement, doc.byId('source-body'));
});

test('1351 a new owner can retry the same list after abort or replacement of the first owner', async t => {
  const retryTwice = outage(t);
  const { api, row } = fixture();
  const controller = new AbortController();
  let first = true, count = 0;
  const a = displayRead(api, 'for_you', {}, async () => { throw lost(); }, { signal: controller.signal, whileBusy: () => first });
  await tick();
  first = false;
  const b = displayRead(api, 'for_you', {}, async () => { if (++count <= 3) throw lost(); return 'new'; });
  await tick();
  controller.abort();
  await assert.rejects(a, { name: 'AbortError' });
  await retryTwice();
  await row().button.onclick();
  assert.equal(await b, 'new');
  assert.equal(count, 4);
  assert.equal(row(), undefined);
});

test('1351 an overlapping successful display read clears just the matching query', async t => {
  const retryTwice = outage(t);
  const { api, row, notices, doc } = fixture();
  const get = (cursor, read = async () => { throw lost(); }) => displayRead(api, 'workspace_topics', { cursor }, read);
  const gate = Promise.withResolvers();
  const earlier = get(1, () => gate.promise), first = get(1), second = get(2);
  await tick();
  assert.equal(notices.rows.size, 2);
  gate.resolve('confirmed');
  assert.deepEqual(await Promise.all([earlier, first]), ['confirmed', 'confirmed']);
  assert.equal(notices.rows.size, 1);
  await retryTwice();
  const dismissed = row().line;
  dismissed.querySelector('.page-notice-close').onclick();
  notices.place(doc.byId('reader-updates'));
  assert.equal(dismissed.hidden, true);
  assert.equal(doc.byId('reader-updates').children.length, 0);
  await get(2, async () => 'recovered');
  assert.equal(await second, 'recovered');
  assert.equal(notices.rows.size, 0);
});

test('1351 authorization, cancellation, busy reads, command receipts and menu preflights never get a display retry', async () => {
  const { api, notices, calls } = fixture(() => response(wire, 500));
  for (const error of [new AttemptError('busy', 503, { error: { code: 'SERVER_BUSY' } }),
    new AttemptError('sign in', 401), new AttemptError('stale', 0, null, { cause: new DOMException('', 'AbortError') }),
    new Error('script')]) {
    await assert.rejects(displayRead(api, 'topic', {}, async () => { throw error; }), e => e === error);
  }
  assert.equal(failedRead(new AttemptError('malformed body', 200)), false);
  const shell = Object.assign(Object.create(Shell.prototype), { page: {}, route: () => null, listeners: [], inTurn: f => f() });
  shell.ready({ api, bootstrap, view: (name, args) => api.view(name, args) }, { deferNavigation: true });
  await assert.rejects(new RailMenuCommands().readTopic(shell.handles, 't', () => true));
  await assert.rejects(displayView(api, 'operation', { operation_id: 'original' }));
  assert.deepEqual(calls.map(c => [c.url, c.data.name]), [['/api/view', 'topic_messages'], ['/api/view', 'operation']]);
  assert.equal(notices.rows.size, 0);
});

function live(refresh) {
  const setup = fixture((data, n) => data.name === 'knowledge' && n < 6 ? response(wire, 500) : response({ instance_id: 'i1' }));
  const f = new Freshness({ api: setup.api, bootstrap, topicId: 't', checkpoint: {}, read: fn => fn(), refresh,
    timers: { setTimeout() { return 1; }, clearTimeout() {} }, yieldRead: async () => {} });
  f.invalidate('facts'); f.invalidate('other');
  return { ...setup, f, pass: () => f.request({ changes: false }) };
}
const load = async (key, version, read) => {
  if (key === 'other') return read('topic', {});
  await read('knowledge_wikis', {});
  await read('knowledge', { cursor: 45 });
  return true;
};

test('1351 a failed second live read leaves other resources free and repeats only its own page', async t => {
  const retryTwice = outage(t);
  const { pass, row, calls, f } = live(load);
  await pass();
  await retryTwice(pass);
  assert.equal(row().line.textContent, 'Couldn’t refresh Knowledge.');
  assert.deepEqual([...f.dirty.keys()], ['facts']);
  await row().button.onclick();
  await tick();
  assert.equal(row(), undefined);
  await pass();
  assert.equal(f.settled, true);
  assert.deepEqual(calls.map(c => c.data.name), ['knowledge_wikis', 'knowledge', 'topic', 'knowledge', 'knowledge', 'knowledge']);
  for (const call of calls.slice(3)) assert.deepEqual(calls[1], call);
});

test('1351 closing a notice stays quiet during automatic retries and still applies the recovered view', async t => {
  const retryTwice = outage(t);
  let applied = 0;
  const { pass, row, f, api } = live(async (...args) => { await load(...args); ++applied; });
  f.dirty.delete('other');
  await pass();
  await retryTwice(pass);
  row().line.querySelector('.page-notice-close').onclick();
  await pass();
  assert.equal(row().line.hidden, true);
  assert.equal(applied, 0);
  await pass();
  assert.equal(applied, 1);
  assert.equal(api.readNotices.rows.size, 0);
  assert.equal(f.settled, true);
});

test('1351 leaving the page retires suspended reads and makes stale buttons inert', async t => {
  const retryTwice = outage(t);
  const { pass, row, f, calls } = live(load);
  await pass();
  await retryTwice(pass);
  const { button } = row();
  f.dispose();
  await button.onclick();
  await tick();
  assert.equal(row(), undefined);
  assert.equal(calls.length, 5);
});

test('1351 a delayed child of a manual retry cannot overwrite a newer resource', async t => {
  const retryTwice = outage(t);
  const next = Promise.withResolvers(), painted = [];
  const { pass, row, f, api } = live(async (key, version, read, current) => {
    if (key === 'other') return read('topic', {});
    if (!version) {
      await load(key, version, read);
      await read('topic_files', {});
    }
    if (current()) painted.push(version);
    return true;
  });
  const view = api.view.bind(api);
  api.view = (name, ...args) => name === 'topic_files' ? next.promise : view(name, ...args);
  await pass();
  await retryTwice(pass);
  await row().button.onclick();
  await tick();
  f.invalidate('facts', 2);
  await pass();
  next.resolve({ instance_id: 'i1' });
  await tick();
  assert.deepEqual(painted, [2]);
  assert.equal(f.dirty.size, 0);
});

test('1351 closing Knowledge or stopping on a terminal error retires its pending retry', async t => {
  const retryTwice = outage(t);
  for (const terminal of [false, true]) {
    const { pass, row, f, calls } = live(async (key, ...args) => {
      if (terminal && key === 'other') throw new AttemptError('bad input', 400, { error: { code: 'INVALID_ARGUMENT' } });
      return load(key, ...args);
    });
    await pass();
    assert.equal(f.stopped, terminal);
    if (!terminal) {
      await retryTwice(pass);
      const { button } = row();
      f.forget('facts');
      await button.onclick();
    }
    assert.equal(row(), undefined);
    assert.equal(f.reads.size, 0);
    assert.equal(calls.length, terminal ? 2 : 5);
  }
});
