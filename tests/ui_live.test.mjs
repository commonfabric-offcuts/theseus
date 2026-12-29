import test from 'node:test';
import assert from 'node:assert/strict';
import { Live, liveOffered, refreshesContent, refreshesReading, reloader } from '../web/live.mjs';
import { Api } from '../web/api.mjs';
import { Freshness } from '../web/freshness.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function clock() {
  let serial = 0;
  const jobs = new Map();
  return { jobs, setTimeout(fn, ms) { jobs.set(++serial, { fn, ms }); return serial; }, clearTimeout(id) { jobs.delete(id); },
    run() { const [[id, job]] = jobs; jobs.delete(id); job.fn(); return job.ms; } };
}
// A WebSocket the test drives: it opens, delivers messages, errors and closes.
function socket(url, protocols) {
  const s = { url, protocols, closed: false, onmessage: null, onclose: null, onerror: null,
    close() { s.closed = true; },
    send(value) { s.onmessage?.({ data: typeof value === 'string' ? value : JSON.stringify(value) }); },
    drop() { s.onclose?.({ code: 1006 }); },
    refuse() { s.onerror?.({}); s.onclose?.({ code: 1006 }); } };
  return s;
}
function fixture({ throws = 0, initialSeq = null, renewing } = {}) {
  const sockets = [], events = [], times = clock(), now = { ms: 0 };
  let refusals = throws;
  const live = new Live({ token: 'secret', initialSeq, origin: 'http://127.0.0.1:5192', timers: times, random: () => 0, now: () => now.ms, renewing,
    socket: (url, protocols) => { if (refusals-- > 0) throw Error('blocked'); const s = socket(url, protocols); sockets.push(s); return s; } });
  live.listen(event => events.push(event));
  return { live, sockets, events, times, now };
}

test('only the advertised version 2 WebSocket is used', () => {
  assert.equal(liveOffered({ transport: { live: { version: 2, path: '/api/live', protocol: 'theseus-live.v1' } } }), true);
  for (const transport of [undefined, {}, { live: { version: 1, path: '/api/live' } }, { live: { version: 2, path: '/api/live' } },
    { live: { version: 2, path: '/elsewhere', protocol: 'theseus-live.v1' } }]) {
    assert.equal(liveOffered({ transport }), false);
  }
});

test('a late first frame and a coalesced commit keep actual content and reading changes', () => {
  const { live, sockets, events } = fixture({ initialSeq: 5 });
  live.start();
  const frame = (seq, content, reading) => {
    sockets[0].send({ seq, browser_versions: { content, reading } });
    return [refreshesContent(events.at(-1)), refreshesReading(events.at(-1))];
  };
  assert.deepEqual(frame(6, 5, 0), [false, false], 'Exposures after bootstrap need no opening refresh.');
  assert.equal(live.contentCurrentAt(5), true);
  assert.deepEqual(frame(7, 5, 7), [false, true]);
  assert.deepEqual(frame(10, 8, 9), [true, true], 'The last commit can be an exposure after a reply and acknowledgment.');
  assert.equal(live.contentCurrentAt(5), false);
  assert.deepEqual(frame(11, 8, 9), [false, false]);
  sockets[0].send({ seq: 12 });
  assert.equal(refreshesContent(events.at(-1)), true, 'An older feed retains broad refresh.');
  const late = fixture({ initialSeq: 5 });
  late.live.start();
  late.sockets[0].send({ seq: 9, browser_versions: { content: 7, reading: 8 } });
  assert.equal(refreshesContent(late.events.at(-1)), true);
  assert.equal(refreshesReading(late.events.at(-1)), true);
  const upgraded = fixture({ initialSeq: 5 });
  upgraded.live.start();
  upgraded.sockets[0].send({ seq: 5 });
  assert.equal(refreshesContent(upgraded.events.at(-1)), false);
  upgraded.sockets[0].send({ seq: 6, browser_versions: { content: 5, reading: 0 } });
  assert.equal(refreshesContent(upgraded.events.at(-1)), false, 'The first stamped exposure covers no new content.');
});

const stamped = (seq, versions = {}) => ({ seq, browser_versions: { content: seq, reading: 1, for_you: 2, ...versions } });

test('1860 only the writing tab skips the exact save in either arrival order', async () => {
  for (const frameFirst of [true, false]) {
    const writer = fixture(), peer = fixture();
    for (const tab of [writer, peer]) { tab.live.start(); tab.sockets[0].send(stamped(8)); }
    const envelope = { kind: 'draft.save', operation_id: 'save', instance_id: 'test', target: { draft_id: 'draft' },
      expected: { draft_revision: 1 }, args: { source_ref: { kind: 'message', id: 'source' }, generation: 'g', body: 'new' } };
    const receipt = { kind: 'draft.save', operation_id: 'save', instance_id: 'test', status: 'committed', recorded: true,
      result: { draft_id: 'draft', generation: 'g', draft_revision: 2 } };
    const sendFrame = () => { for (const tab of [writer, peer]) tab.sockets[0].send({ ...stamped(9), health: { red: [], seq: 9 } }); };
    const api = new Api('fixture', async (_, options) => {
      assert.equal(options.headers['X-AIM-Draft-Echo'], '1');
      assert.deepEqual(JSON.parse(options.body), envelope);
      if (frameFirst) sendFrame();
      return { ok: true, json: async () => ({ ...receipt, reply_commit_seq: 9 }) };
    });
    api.live = writer.live;
    api.commandChecks = { run: async (_, send) => { const answer = await send(); assert.deepEqual(answer, receipt); return answer; } };
    assert.deepEqual(await api.command(envelope), receipt);
    if (!frameFirst) sendFrame();
    assert.equal(refreshesContent(writer.events.at(-1)), false);
    assert.equal(writer.events.at(-1).health.seq, 9);
    assert.equal(writer.times.jobs.size, 0);
    assert.equal(refreshesContent(peer.events.at(-1)), true);
    writer.sockets[0].send(stamped(10));
    assert.equal(refreshesContent(writer.events.at(-1)), true, 'the next edit still wakes the writer');
  }
});

test('1860 an old server or a nonmatching receipt cannot suppress another writer', async () => {
  const envelope = { kind: 'draft.save', operation_id: 'mine', instance_id: 'test', target: { draft_id: 'd' },
    expected: { draft_revision: 1 }, args: { source_ref: { kind: 'message', id: 'm' }, generation: 'g', body: 'text' } };
  const result = { draft_id: 'd', generation: 'g', draft_revision: 2 };
  for (const change of [{ reply_commit_seq: undefined }, { recorded: false }, { operation_id: 'theirs' },
    { instance_id: 'other' }, { status: 'rejected' }, { result: { ...result, generation: 'next' } },
    { result: { ...result, draft_id: 'foreign' } }, { result: { ...result, draft_revision: 3 } }]) {
    const { live, sockets, events } = fixture();
    live.start(); sockets[0].send(stamped(8));
    const api = new Api('fixture', async () => {
      sockets[0].send(stamped(9));
      return Response.json({ kind: 'draft.save', operation_id: 'mine', instance_id: 'test',
        status: 'committed', recorded: true, result, reply_commit_seq: 9, ...change });
    });
    api.live = live;
    const answer = await api.command(envelope);
    assert.equal(Object.hasOwn(answer, 'reply_commit_seq'), false);
    assert.equal(events.at(-1).seq, 9);
    assert.equal(refreshesContent(events.at(-1)), true);
  }
});

test('1860 no skipped refresh on gap, missing stamp, reading, notice or competing write', () => {
  for (const frame of [stamped(10), { seq: 9 }, stamped(9, { for_you: null }),
    stamped(9, { reading: 9 }), stamped(9, { for_you: 9 })]) {
    const { live, sockets, events } = fixture();
    live.start(); sockets[0].send(stamped(8));
    live.beginDraft()(frame.seq);
    sockets[0].send(frame);
    assert.equal(refreshesContent(events.at(-1)), true);
    if (frame.browser_versions?.reading === 9) assert.equal(refreshesReading(events.at(-1)), true);
  }
  for (const failure of ['gap', 'another save', 'unconfirmed', 'timeout', 'reconnect', 'resync', 'next frame']) {
    const { live, sockets, events, times } = fixture();
    live.start(); sockets[0].send(stamped(8));
    const confirm = live.beginDraft();
    sockets[0].send(stamped(9));
    assert.equal(events.at(-1).seq, 8);
    if (failure === 'gap') confirm(10);
    if (failure === 'another save') live.beginDraft();
    if (failure === 'unconfirmed') confirm();
    if (failure === 'timeout') assert.equal(times.run(), 150);
    if (failure === 'reconnect') { sockets[0].drop(); live.wake(); sockets[1].send(stamped(9)); }
    if (failure === 'resync') live.cancelDraft();
    if (failure === 'next frame') sockets[0].send(stamped(10));
    confirm(9);
    assert.deepEqual(events.filter(e => e.kind === 'commit' && e.seq === 9).map(refreshesContent), [true], failure);
    assert.equal(times.jobs.size, 0);
  }
});

test('1860 resync and a lost socket invalidate even a receipt that arrived first', async () => {
  for (const resync of [true, false]) {
    const { live, sockets, events } = fixture();
    live.start(); sockets[0].send(stamped(8));
    live.beginDraft()(9);
    if (resync) {
      const api = new Api('fixture', async () => ({ ok: true, json: async () => ({ error: { code: 'RESYNC_REQUIRED' } }) }));
      api.live = live;
      await api.view('changes', {}).catch(error => assert.equal(error.body?.error?.code, 'RESYNC_REQUIRED'));
    } else { sockets[0].drop(); live.wake(); }
    sockets.at(-1).send(stamped(9));
    assert.equal(refreshesContent(events.at(-1)), true);
  }
});

test('identical views share only an in-flight read, with independent cancellation and response objects', async () => {
  const requests = [];
  const api = new Api('fixture', (path, options) => new Promise(resolve => {
    requests.push({ path, options, finish: value => resolve({ ok: true, json: async () => value }) });
  }));
  const first = new AbortController(), second = new AbortController();
  const cancelled = api.view('topic', { b: [2, 1], a: 'x' }, { signal: first.signal });
  const left = api.view('topic', { a: 'x', b: [2, 1] }, { signal: second.signal });
  const right = api.view('topic', { a: 'x', b: [2, 1] });
  await tick();
  assert.equal(requests.length, 1);
  const refused = assert.rejects(cancelled, { name: 'AbortError' });
  first.abort();
  await refused;
  assert.equal(requests[0].options.signal.aborted, false);
  api.invalidateViews();
  const fresh = api.view('topic', { a: 'x', b: [2, 1] });
  await tick();
  assert.equal(requests.length, 2);
  requests[0].finish({ items: [{ revision: 1 }] });
  requests[1].finish({ items: [{ revision: 2 }] });
  (await left).items[0].revision = 9;
  assert.equal((await right).items[0].revision, 1);
  assert.equal((await fresh).items[0].revision, 2);
  const later = api.view('topic', { a: 'x', b: [2, 1] });
  await tick();
  assert.equal(requests.length, 3);
  requests[2].finish({ items: [{ revision: 3 }] });
  assert.equal((await later).items[0].revision, 3);
});

test('904 Live retains and forwards the reader-scoped outcome-list key without fabricating an old-server key', () => {
  const {live,sockets,events}=fixture();live.start();
  sockets[0].send({seq:1,outcomes:'first'});
  assert.equal(live.outcomes,'first');
  assert.equal(events.at(-1).outcomes,'first');
  sockets[0].send({seq:2,outcomes:'second'});
  assert.equal(events.at(-1).outcomes,'second');
  sockets[0].send({seq:3});
  assert.equal(events.at(-1).outcomes,undefined);
});

test('each new commit number is announced once, over the page origin, with the session token as a subprotocol', () => {
  const { live, sockets, events } = fixture();
  live.start();
  assert.equal(sockets[0].url, 'ws://127.0.0.1:5192/api/live');
  assert.deepEqual(sockets[0].protocols, ['theseus-live.v1', 'bearer.secret']);
  sockets[0].send({ seq: 4 });
  assert.equal(live.connected, true);
  sockets[0].send({ seq: 4 }); sockets[0].send({ seq: 5 }); sockets[0].send({ seq: 6 });
  assert.deepEqual(events, [{ kind: 'state', state: 'live', seq: 4 }, { kind: 'commit', seq: 4 }, { kind: 'commit', seq: 5 }, { kind: 'commit', seq: 6 }]);
  // What is red at a commit, when the server says it, goes with its number (docs/health.md).
  sockets[0].send({ seq: 7, health: { red: ['runner'], seq: 7 } });
  assert.deepEqual(events.slice(-1), [{ kind: 'commit', seq: 7, health: { red: ['runner'], seq: 7 } }]);
  const secure = new Live({ token: 't', origin: 'https://box.tail.ts.net', socket: url => ({ url }), timers: clock() });
  secure.start();
  assert.equal(secure.current.socket.url, 'wss://box.tail.ts.net/api/live');
});

test('a server that stops reconnects after a second; a feed that ended for another reason backs off', () => {
  const { live, sockets, events, times } = fixture();
  live.start();
  sockets[0].send({ seq: 1 }); sockets[0].send({ end: 'stopped' });
  assert.equal(live.connected, false);
  assert.equal(sockets[0].closed, true);
  assert.deepEqual(events.slice(-1), [{ kind: 'state', state: 'down', stopped: true }]);
  assert.equal(times.run(), 1000);
  sockets[1].send({ seq: 2 }); sockets[1].send({ end: 'database_moved' });
  assert.equal(times.run(), 1000);
  assert.deepEqual(events.filter(e => e.kind === 'commit').map(e => e.seq), [1, 2]);
});

test('an established browser retries a short gap every half second without redialing during renewal', () => {
  let pending = false;
  const { live, sockets, events, times, now } = fixture({ renewing: () => pending });
  live.start();
  sockets[0].refuse();
  assert.equal(times.run(), 1000, 'a cold page keeps its ordinary backoff');
  sockets[1].send({ seq: 1 }); sockets[1].send({ end: 'stopped' });
  assert.equal(times.run(), 500);
  sockets[2].refuse();
  assert.deepEqual(events.at(-1), { kind: 'refused' });
  pending = true;
  live.wake();
  assert.equal(times.run(), 500);
  assert.equal(sockets.length, 3, 'the same timer is held while the token is refreshed');
  pending = false;
  assert.equal(times.run(), 500);
  now.ms = 20000;
  sockets[3].refuse();
  assert.equal(times.run(), 1000, 'a longer gap returns to normal backoff');
  sockets[4].refuse();
  assert.equal(times.run(), 2000);
});

test('the short retry window does not reset on repeated one-frame connections', () => {
  const { live, sockets, times, now } = fixture({ renewing: () => false });
  live.start();
  for (const time of [0, 500, 20000, 21000]) {
    now.ms = time;
    sockets.at(-1).send({ seq: 1 }); sockets.at(-1).send({ end: 'database_moved' });
    assert.equal(times.run(), time < 20000 ? 500 : time === 20000 ? 1000 : 2000);
  }
  sockets.at(-1).send({ seq: 1 }); sockets.at(-1).send({ seq: 2 }); sockets.at(-1).drop();
  assert.equal(times.run(), 500, 'a feed that reaches a commit earns a new short window');
});

test('a broken feed is not asked in a loop: each delivered-then-ended socket waits longer', () => {
  const { live, sockets, times } = fixture();
  const waits = [];
  live.start();
  for (let n = 0; n < 3; n++) {
    sockets[n].send({ seq: 3 }); sockets[n].send({ end: 'unconfirmed' });
    waits.push(times.run());
  }
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test('refused sockets back off to at most thirty seconds; a socket that delivered resets that', () => {
  const { live, sockets, times } = fixture({ throws: 1 });
  const waits = [];
  live.start();
  waits.push(times.run());
  for (let n = 0; n < 6; n++) { sockets[n].refuse(); waits.push(times.run()); }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  sockets[6].send({ seq: 9 }); sockets[6].send({ seq: 10 }); sockets[6].drop();
  assert.equal(times.run(), 1000);
  // A socket that closes before any message is a refusal, even right after a clean one.
  sockets[7].drop();
  assert.equal(times.run(), 1000);
  sockets[8].drop();
  assert.equal(times.run(), 2000);
});

test('a feed that closes right after its first number backs off, as one that ends there does', () => {
  const { live, sockets, events, times } = fixture();
  const waits = [];
  live.start();
  for (let n = 0; n < 6; n++) { sockets[n].send({ seq: 5 }); sockets[n].drop(); waits.push(times.run()); }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000]);
  assert.deepEqual(events.filter(e => e.kind === 'commit').map(e => e.seq), [5], 'the same number announces no commit');
  sockets[6].send({ seq: 5 }); sockets[6].send({ seq: 6 }); sockets[6].drop();
  assert.equal(times.run(), 1000, 'a socket that announced a commit and then closed reconnects after a second');
});

test('a socket that stayed up through a quiet spell and then dropped had worked, so it reconnects after a second', () => {
  const { live, sockets, times, now } = fixture();
  live.start();
  for (let n = 0; n < 6; n++) { sockets[n].send({ seq: 5 }); sockets[n].drop(); times.run(); }
  // A quiet instance announces nothing after the first number; the socket is healthy.
  sockets[6].send({ seq: 5 }); now.ms += 30000; sockets[6].drop();
  assert.equal(times.run(), 1000, 'up as long as the longest wait, so it worked');
  const waits = [];
  for (const n of [7, 8]) { sockets[n].send({ seq: 5 }); now.ms += 29999; sockets[n].drop(); waits.push(times.run()); }
  assert.deepEqual(waits, [1000, 2000], 'a shorter life after only the first number still counts as failing');
});

test('an unreadable or unknown message closes the socket and backs off', () => {
  for (const bad of ['not json', { seq: -1 }, { hello: 1 }, { seq: 1.5 }]) {
    const { live, sockets, times } = fixture();
    live.start();
    sockets[0].send({ seq: 1 }); sockets[0].send(bad);
    assert.equal(live.connected, false, JSON.stringify(bad));
    assert.equal(sockets[0].closed, true, 'the dropped socket is closed, not left open');
    assert.equal(times.run(), 1000);
    sockets[1].send(bad);
    assert.equal(times.run(), 2000, 'a second bad socket waits longer');
  }
});

test('stop closes the socket and schedules nothing', () => {
  const { live, sockets, times } = fixture();
  live.start();
  sockets[0].send({ seq: 1 });
  live.stop();
  assert.equal(sockets[0].closed, true);
  assert.equal(times.jobs.size, 0);
  sockets[0].drop?.();
  live.wake();
  assert.equal(sockets.length, 1);
});

test('wake reconnects at once only while down, and never opens a second socket', () => {
  const { live, sockets, times } = fixture();
  live.start();
  live.wake();
  assert.equal(sockets.length, 1, 'a socket still connecting is not doubled');
  sockets[0].send({ seq: 1 });
  live.wake();
  assert.equal(sockets.length, 1);
  sockets[0].drop();
  live.wake();
  assert.equal(sockets.length, 2);
  assert.equal(times.jobs.size, 0);
  assert.equal(live.opened, 2);
});

// A restarted server refuses the page's old session: the socket ends before
// its first number, and the page hears it so it can renew the session. A
// socket that had numbers and then ended is a drop, not a refusal.
test('a socket that ends before its first number is announced as refused; one that ends after a number is not', () => {
  const { live, sockets, events, times } = fixture();
  live.start();
  sockets[0].refuse();
  assert.deepEqual(events, [{ kind: 'state', state: 'down' }, { kind: 'refused' }]);
  assert.equal(times.jobs.size, 1, 'it still tries again on its own');
  live.wake();
  assert.equal(sockets.length, 2, 'whoever renewed the session can try at once');
  events.length = 0;
  sockets[1].send({ seq: 3 }); sockets[1].drop();
  assert.deepEqual(events, [{ kind: 'state', state: 'live', seq: 3 }, { kind: 'commit', seq: 3 }, { kind: 'state', state: 'down' }]);
  live.stop();
  events.length = 0;
  sockets[1].refuse();
  assert.deepEqual(events, [], 'a stopped feed announces nothing');
});

// A socket can read 'live' after its connection is gone: a laptop that slept
// through a restart, a network that dropped before the browser noticed. When
// the page has reason to doubt it, it lets that socket go and opens another
// at once, under the session it holds now; until that one answers, the feed
// is down.
test('reopen lets the socket go, says the feed is down and opens another at once under the current session, whatever state it was in', () => {
  const { live, sockets, events, times } = fixture();
  live.start();
  sockets[0].send({ seq: 1 });
  events.length = 0;
  live.token = 'renewed';
  live.reopen();
  assert.equal(sockets[0].closed, true, 'the doubted socket is closed');
  assert.deepEqual([events, live.connected, sockets.length, sockets[1].protocols], [[{ kind: 'state', state: 'down' }], false, 2, ['theseus-live.v1', 'bearer.renewed']]);
  events.length = 0;
  sockets[0].send({ seq: 9 }); sockets[0].drop();
  assert.deepEqual(events, [], 'the socket let go of says nothing more');
  sockets[1].send({ seq: 1 });
  assert.deepEqual(events, [{ kind: 'state', state: 'live', seq: 1 }], 'the new socket answers: up again, with the number it came back with');
  // Down and waiting out a back-off: it does not wait.
  sockets[1].drop();
  assert.equal(times.jobs.size, 1);
  live.reopen();
  assert.deepEqual([sockets.length, times.jobs.size], [3, 0], 'opened at once, the back-off timer cleared');
  // Still connecting: the socket that has not answered is replaced too.
  live.reopen();
  assert.deepEqual([sockets[2].closed, sockets.length], [true, 4]);
  live.stop();
  live.reopen();
  assert.equal(sockets.length, 4, 'a stopped feed opens nothing');
});

// Freshness with a live stream: no timer while it is up, a pass on each commit, the timer again when it drops.
const authority = { authority_id: 'a1', authority_epoch: 'e1', continuity: 'initial' };
const admission = { version: 1, header: 'X-AIM-Read-Class', foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 }, background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } };
const bootstrap = { instance_id: 'i1', actor: 'person', authority, transport: { read_admission: admission } };
const scope = { kind: 'topic', id: 't1' };
const cursor = seq => ({ v: 1, kind: 'checkpoint', instance_id: 'i1', actor_id: 'person', authority_id: 'a1', authority_epoch: 'e1', scope, after_seq: seq });
const page = seq => ({ instance_id: 'i1', scope, baseline: false, items: [], has_more: false, continuation: null, checkpoint: cursor(seq), covered_versions: { topic: 1, notebook: 0 } });
function freshness(live, view) {
  const calls = [], times = clock();
  const f = new Freshness({ api: { view: async (name, args) => { calls.push(name); return view ? view(name, args) : page(0); } }, bootstrap, topicId: 't1', checkpoint: cursor(0),
    timers: times, random: () => 0, read: action => action({ readClass: 'background' }), binding: () => bootstrap,
    keys: () => [], refresh: async () => true, status: () => {}, yieldRead: async () => {}, live });
  return { f, calls, times };
}

test('while the stream is up a finished pass leaves no timer, and each request reads once', async () => {
  const { f, calls, times } = freshness({ connected: true });
  await f.start();
  assert.equal(times.jobs.size, 0);
  assert.deepEqual(calls, ['changes']);
  await f.request();
  assert.deepEqual(calls, ['changes', 'changes']);
  assert.equal(times.jobs.size, 0);
});

test('1907 a slow live pass reads again only on an actual request or disconnect', async () => {
  for (const event of ['none', 'commit', 'disconnect']) {
    const live = { connected: true };
    let release;
    const { f, calls, times } = freshness(live, () => calls.length === 1
      ? new Promise(resolve => { release = () => resolve(page(0)); }) : page(0));
    const pass = f.start();
    await tick();
    if (event === 'disconnect') live.connected = false;
    times.run();
    if (event === 'commit') f.request({ contentChanged: true });
    release();
    await pass;
    assert.deepEqual(calls, event === 'none' ? ['changes'] : ['changes', 'changes'], event);
    assert.equal(times.jobs.size, Number(!live.connected));
    f.dispose();
  }
});

test('without a stream, or with it down, a finished pass schedules the next', async () => {
  for (const live of [null, { connected: false }]) {
    const { f, times } = freshness(live);
    await f.start();
    assert.equal(times.jobs.size, 1);
    assert.equal([...times.jobs.values()][0].ms, 500);
  }
});

test('a failed pass keeps its retry timer even while the stream is up', async () => {
  let fail = true;
  const { f, times } = freshness({ connected: true }, () => {
    if (fail) { fail = false; throw Object.assign(Error('busy'), { status: 503, details: { error: { code: 'SERVER_BUSY', retryable: true } } }); }
    return page(0);
  });
  await f.start();
  assert.equal(times.jobs.size, 1);
  times.run(); await tick(); await tick();
  assert.equal(times.jobs.size, 0);
});

test('while the stream is up, a pass interrupted after a commit asked for it keeps its timer', async () => {
  let release;
  const { f, calls, times } = freshness({ connected: true }, name => name === 'changes' && calls.length === 1 ? new Promise(resolve => { release = () => resolve(page(0)); }) : page(0));
  const first = f.start();
  await tick();
  f.request();
  f.interrupt();
  release(); await first; await tick();
  assert.equal(times.jobs.size, 1, 'the interrupted pass leaves a timer');
  times.run(); await tick(); await tick();
  assert.equal(calls.filter(name => name === 'changes').length >= 2, true);
  assert.equal(times.jobs.size, 0, 'a settled pass leaves none');
});

test('while the stream is up, a resync whose re-read is busy keeps a retry timer', async () => {
  const busy = Object.assign(Error('busy'), { status: 503, details: { error: { code: 'SERVER_BUSY', retryable: true } } });
  const resync = Object.assign(Error('resync'), { status: 409, details: { error: { code: 'RESYNC_REQUIRED', retryable: false } } });
  let step = 0;
  const calls = [], times = clock();
  const f = new Freshness({ api: { view: async name => { calls.push(name); if (step++ === 0) throw resync; return page(0); }, bootstrap: async () => { calls.push('bootstrap'); throw busy; } },
    bootstrap, topicId: 't1', checkpoint: cursor(0), timers: times, random: () => 0, read: action => action({ readClass: 'background' }),
    binding: () => bootstrap, keys: () => [], refresh: async () => true, status: () => {}, yieldRead: async () => {}, live: { connected: true } });
  await f.start();
  assert.deepEqual(calls, ['changes', 'bootstrap']);
  assert.equal(times.jobs.size, 1, 'the promised retry is scheduled');
});

test('while the stream is up, work left dirty by an interruption keeps the timer', async () => {
  const { f, times } = freshness({ connected: true });
  await f.start();
  assert.equal(times.jobs.size, 0);
  f.invalidate('topic', 3);
  f.schedule();
  assert.equal(times.jobs.size, 1);
});

test('a commit during a list load asks for one more load, however many arrive', async () => {
  const releases = [];
  let loads = 0;
  const reload = reloader(() => { loads++; return new Promise(resolve => releases.push(resolve)); });
  const first = reload();
  assert.equal(loads, 1);
  assert.equal(reload(), first, 'an ask during a load joins it');
  reload(); reload();
  releases.shift()(); await tick();
  assert.equal(loads, 2, 'the asks made while it ran make exactly one more load');
  releases.shift()(); await first;
  assert.equal(loads, 2);
  reload();
  assert.equal(loads, 3, 'a later ask starts a new load');
  releases.shift()();
});

test('a socket that announced commits resets the back-off, so a later bad ending waits one second', () => {
  const { live, sockets, times } = fixture({ throws: 5 });
  live.start();
  for (let n = 0; n < 5; n++) times.run();
  for (let seq = 1; seq <= 100; seq++) sockets[0].send({ seq });
  sockets[0].send({ end: 'database_moved' });
  assert.equal(times.run(), 1000, 'the session worked, so the back-off starts again');
  sockets[1].send({ seq: 101 }); sockets[1].send({ end: 'unconfirmed' });
  assert.equal(times.run(), 2000, 'a socket that only gave its first number still counts as failing');
});

test('a load that fails does not cancel the one asked for during it, and the run settles as its last load', async () => {
  const releases = [];
  let loads = 0;
  const reload = reloader(() => { loads++; return new Promise((resolve, reject) => releases.push({ resolve, reject })); });
  const first = reload();
  reload();
  releases.shift().reject(Error('busy')); await tick();
  assert.equal(loads, 2, 'the ask made during the failed load still loads');
  releases.shift().resolve(); await first;
  const second = reload();
  releases.shift().reject(Error('offline'));
  await assert.rejects(second, /offline/);
});

test('an opening can hold optional views while the feed proceeds and drop them on retirement', async () => {
  const started = [];
  const api = new Api('fixture', async (_path, options) => {
    const { name } = JSON.parse(options.body);
    started.push(name);
    return { ok: true, json: async () => name };
  });
  for (const arrived of [true, false]) {
    const hold = api.holdOpeningReads();
    const marks = api.view('marks');
    const outcome = arrived ? marks : assert.rejects(marks, { name: 'AbortError' });
    assert.equal(await api.view('topic_opening'), 'topic_opening');
    assert.equal(started.at(-1), 'topic_opening');
    hold.finish(arrived);
    await outcome;
  }
  assert.deepEqual(started, ['topic_opening', 'marks', 'topic_opening']);
});

test('689 the topic opening goes ahead of the outcome, team and pipeline refreshes', async () => {
  const starts = [], refreshes = ['outcome_light', 'workspace_members', 'pipeline'];
  const api = new Api('fixture', async (_path, options) => {
    const { name } = JSON.parse(options.body);
    starts.push(name);
    return { ok: true, json: async () => name };
  });

  // These are the three already-owed reads on a returning topic. Preserve
  // their normal read classes while the authored link's new opening starts.
  for (const arrived of [true, false]) {
    const before = starts.length, hold = api.holdOpeningReads();
    const results = refreshes.map((name, index) => {
      const read = api.view(name, { workspace_id: 'fixture-workspace' }, {
        readClass: index < 2 ? 'background' : 'foreground',
      });
      return arrived ? read : read.then(() => null, error => error.name);
    });
    try {
      assert.equal(await api.view('topic_opening', { topic_id: 'next' }), 'topic_opening');
      assert.deepEqual(starts.slice(before), ['topic_opening']);
    } finally {
      hold.finish(arrived);
    }
    assert.deepEqual(await Promise.all(results), arrived ? refreshes : refreshes.map(() => 'AbortError'));
    assert.deepEqual(starts.slice(before), ['topic_opening', ...(arrived ? refreshes : [])]);
  }
});

test('cancelling a deferred opening view rejects it before the hold releases', async () => {
  const api = new Api('fixture', () => assert.fail('the held view must not dispatch'));
  const hold = api.holdOpeningReads(), controller = new AbortController();
  const done = assert.rejects(api.view('changes', {}, { signal: controller.signal }), { name: 'AbortError' });
  controller.abort();
  await done;
  hold.finish(true);
});

test('For you keeps its own version across unrelated activity but never trusts a lost or malformed signal', () => {
  const { live, sockets, events, times } = fixture({ initialSeq: 5 });
  live.start();
  const frame = (seq, for_you, reading = 0) => {
    sockets.at(-1).send({ seq, browser_versions: { content: seq, reading, for_you } });
    return events.at(-1);
  };
  frame(5, 5);
  const ticket = live.forYouVersion;
  assert.ok(ticket);
  const unrelated = frame(6, 5);
  assert.equal(refreshesContent(unrelated), true);
  assert.equal(unrelated.forYouChanged, false);
  assert.equal(live.forYouVersion, ticket);
  assert.equal(frame(9, 8).forYouChanged, true, 'a coalesced change survives a later unrelated commit');
  assert.notEqual(live.forYouVersion, ticket);
  for (const [i, value] of [undefined, null, '8', -1, 99].entries()) {
    assert.notEqual(frame(10 + i, value).forYouChanged, false);
    assert.equal(live.forYouVersion, null);
  }
  assert.notEqual(frame(15, 8).forYouChanged, false);
  const prior = live.forYouVersion;
  assert.equal(refreshesReading(frame(16, 8, 16)), true);
  assert.notEqual(live.forYouVersion, prior);
  const beforeReconnect = live.forYouVersion;
  sockets[0].drop();
  assert.equal(live.forYouVersion, null);
  times.run();
  frame(17, 8, 16);
  assert.notEqual(live.forYouVersion, beforeReconnect);
  assert.equal(refreshesContent(events.at(-2)), true);
});

test('1744 live preserves reader counters and Health observations across a same-sequence reconnect', () => {
  const { live, sockets, events } = fixture({ initialSeq: 21 });
  const message = { seq: 21, attention: { unread: 1, addressed: 1, after: 21, waiting_on_me: 0, waiting_outcomes: 0, addressed_marker: 'sent', waiting_marker: 'a' },
    health: { seq: 21, red: [], release: null }, browser_versions: { content: 21, reading: 0 } };
  live.start(); sockets[0].send(message);
  assert.deepEqual(events.at(-1).attention, message.attention);
  live.reopen(); sockets[1].send(message);
  assert.equal(events.at(-1).state, 'live');
  assert.equal(events.at(-1).initial, false);
  assert.deepEqual(events.at(-1).attention, message.attention);
  assert.deepEqual(events.at(-1).health, message.health);
  assert.equal(events.filter(e => e.kind === 'commit').length, 1);
  live.stop();
});
