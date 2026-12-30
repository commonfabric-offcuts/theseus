import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { SessionRenewal } from '../web/session-renewal.mjs';
import { Api } from '../web/api.mjs';
import { ReleaseToasts, releaseToastsFor } from '../web/release-toasts.mjs';
import { HealthLight } from '../web/health-light.mjs';

const commit = 'b'.repeat(40), build = 'e'.repeat(20), dossier = 'm-' + 'c'.repeat(32);
const starting = (more = {}) => ({ phase: 'starting', number: 364, commit, started_ms: 1000, ...more });
const live = (more = {}) => starting({ phase: 'live', live_ms: 2000, ...more });
const answer = (release, commit_seq = 10, more = {}) => ({ instance_id: 'fixture', red: [], commit_seq, release, ...more });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(retry) {
  const doc = miniDocument(); doc.body = doc.byId('body'); doc.documentElement = doc.byId('html');
  const pending = new Map();
  let now = 0, serial = 0;
  const timers = {
    setTimeout(run, wait) { const id = ++serial; pending.set(id, { run, when: now + wait }); return id; },
    clearTimeout(id) { pending.delete(id); },
  };
  const owner = new ReleaseToasts({ doc, instanceId: 'fixture', actor: 'person', now: () => now, timers, retry });
  return {
    doc, owner, pending,
    advance(time) {
      now = time;
      for (const [id, task] of [...pending]) if (task.when <= now) { pending.delete(id); task.run(); }
    },
    info: () => owner.info ?? null,
  };
}

test('1131 one announced state per boundary while focus and writing stay in place', () => {
  let tries = 0;
  const f = fixture(() => tries++);
  const editor = f.doc.createElement('textarea'); editor.value = 'new writing'; f.doc.body.append(editor); editor.focus();
  f.owner.observe(answer(starting()));
  f.advance(61000); assert.equal(f.info(), null); assert.equal(f.owner.gap, undefined);
  const panel = f.owner.panel;
  f.owner.start(true, true);
  f.advance(63999); assert.equal(panel.view.tone, 'good');
  f.advance(64000); assert.equal(panel.view.title, 'Theseus is updating');
  f.advance(81000); assert.equal(panel.view.title, 'Still updating');
  f.advance(121000); assert.equal(panel.view.title, 'Can’t reach Theseus');
  assert.equal(f.doc.body.querySelector('.release-toast'), null); assert.equal(f.pending.size, 0);
  assert.equal(f.doc.activeElement, editor); assert.equal(editor.value, 'new writing');
  panel.open(); panel.tryNow.onclick(); assert.equal(tries, 1);
  panel.close(); assert.equal(f.doc.activeElement, panel.dot);
});

test('1131 a short stop stays silent; an unannounced gap uses the reconnect words and fades', async () => {
  const f = fixture();
  f.owner.start(true, true);
  const ready = f.owner.gap.ready;
  f.advance(2000); f.owner.recovered();
  assert.equal(await ready, true); assert.equal(f.info(), null);
  assert.equal(f.doc.documentElement.dataset.reconnecting, undefined);
  f.owner.start(false, true); f.advance(5000);
  assert.equal(f.owner.panel.view.title, 'Reconnecting to Theseus');
  f.owner.recovered(); assert.equal(f.owner.panel.view.tone, 'good');
  f.advance(5180); assert.equal(f.info(), null); assert.equal(f.pending.size, 0);
});

test('1544 recovery offers only Reload and Dismiss, even after Health supplies the release dossier', async () => {
  const f = fixture();
  let served = answer(starting()), reads = 0, reloads = 0;
  const health = new HealthLight({ link: f.doc.createElement('a'), feed: () => 'live',
    observe: result => f.owner.observe(result), read: async () => { reads++; return served; } });
  await health.load();
  f.owner.start(true, true); f.advance(3000);
  assert.equal(f.owner.panel.view.title, 'Theseus is updating');
  f.owner.offerReload(() => reloads++);
  f.owner.recovered();
  const info = f.info(), buttons = info.querySelectorAll('button');
  assert.equal(info.children[0].textContent, 'Theseus updated');
  assert.equal(info.querySelectorAll('a').length, 0);
  served = answer(live({ dossier, build }), 11);
  await health.heard({ kind: 'commit', seq: 11, health: { seq: 11, red: [] } });
  assert.equal(reads, 1);
  await health.load(); // Return to view can still supply a release observation.
  assert.equal(reads, 2);
  assert.equal(f.owner.release.dossier, dossier);
  assert.equal(f.owner.observe(answer(live({ dossier, build: 'd'.repeat(20) }), 12)), false);
  assert.equal(f.owner.release.build, build);
  assert.equal(info.querySelectorAll('a').length, 0);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, 'Reload');
  buttons[0].onclick(); assert.equal(reloads, 1);
  f.owner.panel.open(); f.owner.panel.dismiss.onclick(); assert.equal(f.owner.panel.opened, false);
  f.owner.observe(answer(live({ dossier }), 13)); assert.equal(f.info(), info);
});

test('1544 a repeated offer keeps the buttons and latest action, and only marks the row after reconnect', () => {
  const f = fixture(), calls = [];
  f.owner.start(true, true); f.advance(3000);
  f.owner.offerReload(() => calls.push(1));
  const info = f.info(), button = info.querySelector('button');
  f.owner.offerReload(() => calls.push(2));
  assert.doesNotMatch(f.owner.panel.dot.title, /updated/);
  f.owner.recovered();
  assert.match(f.owner.panel.dot.title, /Theseus updated/);
  assert.equal(f.info(), info);
  assert.equal(info.querySelector('button'), button);
  assert.equal(info.querySelectorAll('a').length, 0);
  button.onclick(); assert.deepEqual(calls, [2]);
});

test('1135 initial already-live, repeated observations and reconnect do not replay historical phases', () => {
  const f = fixture();
  f.owner.observe(answer(live())); f.owner.observe(answer(live(), 11));
  f.owner.observe(answer(undefined, 12)); f.owner.observe(answer(live(), 13)); f.advance(5000);
  assert.equal(f.info(), null);
});

test('1135 absent initial object is quiet and a later live transition never fabricates Starting', () => {
  const f = fixture(); f.owner.observe(answer(undefined)); f.owner.observe(answer(live(), 11));
  assert.equal(f.owner.gap, undefined); assert.equal(f.info(), null);
});

test('1135 the same pending release survives an absent restarted-process sample and completes once', () => {
  const f = fixture(); f.owner.observe(answer(starting())); f.owner.start(false); const gap = f.owner.gap;
  f.owner.observe(answer(starting(), 11)); f.owner.observe(answer(undefined, 12));
  assert.equal(f.owner.gap, gap);
  f.owner.offerReload(() => {});
  f.owner.observe(answer(live(), 13)); assert.equal(f.owner.gap, gap);
  f.owner.recovered(); const completed = f.info();
  assert.equal(completed.querySelector('button').textContent, 'Reload');
  f.owner.observe(answer(live(), 14)); assert.equal(f.info(), completed);
});

test('1135 failed or restored-old state cannot become Live; a fresh retry can later complete', () => {
  const f = fixture();
  f.owner.observe(answer(starting())); f.owner.observe(answer(starting({ phase: 'failed', failed_ms: 2000 }), 11));
  assert.equal(f.owner.observe(answer(live({ number: 363, started_ms: 100, live_ms: 200 }), 12)), false);
  assert.equal(f.owner.observe(answer(live(), 13)), false);
  assert.equal(f.info(), null);
  f.owner.observe(answer(starting({ started_ms: 3000 }), 14)); f.owner.offerReload(() => {});
  f.owner.observe(answer(live({ started_ms: 3000, live_ms: 4000 }), 15));
  assert.ok(f.info().querySelector('button'));
});

test('1135 wrong-commit and older-sequence completion cannot complete the pending identity', () => {
  const f = fixture(); f.owner.observe(answer(starting(), 20)); f.owner.start(false); const gap = f.owner.gap;
  assert.equal(f.owner.observe(answer(live({ commit: 'a'.repeat(40) }), 21)), false);
  assert.equal(f.owner.observe(answer(live(), 19)), false);
  assert.equal(f.owner.gap, gap);
  assert.equal(f.owner.observe(answer(live(), 22)), true); assert.equal(f.owner.gap, gap);
});

test('1135 a newer target fences a late older deploy object even if the enclosing read is newer', () => {
  const f = fixture();
  f.owner.observe(answer(starting())); f.owner.observe(answer(starting({ number: 365, started_ms: 3000 }), 11));
  assert.equal(f.owner.observe(answer(live(), 12)), false);
  assert.equal(f.owner.release.number, 365);
});

test('1135 malformed, wrong-instance, recovering and unverified objects create no success', () => {
  for (const malformed of [answer(live(), 10, { instance_id: 'another' }), answer(live({ live_ms: null })),
    answer(starting({ number: 0 })), answer(live({ phase: 'recovering' })), answer(live({ dossier: '<a>' })),
    answer(live({ commit: 'wrong' })), answer(live({ commit: [commit] })), answer(live({ dossier: [dossier], build }))]) {
    const f = fixture(); f.owner.observe(answer(starting()));
    assert.equal(f.owner.observe({ ...malformed, commit_seq: 11 }), false);
    assert.equal(f.owner.release.phase, 'starting');
  }
});

test('1131 Health holds the last paint and uses the same background read', async () => {
  const f = fixture(); let state = 'live', served = answer(undefined), reads = 0;
  const link = f.doc.createElement('a');
  const health = new HealthLight({ link, feed: () => state, held: () => Boolean(f.owner.gap),
    observe: a => f.owner.observe(a), read: async () => { reads++; return served; } });
  await health.load(); assert.equal(link.textContent, 'Health');
  state = 'down'; f.owner.start(true, true); health.heard({ kind: 'state', state });
  assert.equal(link.textContent, 'Health'); assert.equal(reads, 1);
  f.owner.recovered(); state = 'live'; served = answer(live(), 11, { red: ['head'] });
  await health.heard({ kind: 'state', state, seq: 11, health: { seq: 11, red: ['head'] } });
  assert.equal(link.textContent, 'Health · needs attention'); assert.equal(reads, 1);
});

test('1131 closing the page releases the shared wait and stale observations stay quiet', async () => {
  const f = fixture();
  f.owner.start(false, true); const ready = f.owner.gap.ready;
  f.owner.dispose(); assert.equal(await ready, false);
  f.owner.observe(answer(starting(), 10)); f.advance(3000); assert.equal(f.info(), null);
});

test('1135 denied device storage retains in-memory once-only behavior and actor/instance isolation', () => {
  const f = fixture();
  f.doc.defaultView = { get sessionStorage() { throw Error('Storage is blocked.'); } };
  const current = releaseToastsFor(f.doc, 'fixture', 'person');
  assert.equal(releaseToastsFor(f.doc, 'fixture', 'person'), current);
  assert.notEqual(releaseToastsFor(f.doc, 'fixture', 'other'), current);
  assert.equal(current.disposed, true);
});

test('1131 a command that first got an empty 502 is replayed once with its saved envelope after renewal', async () => {
  const f = fixture(); const requests = [];
  const api = new Api('old', async (path, options) => {
    requests.push({ path, body: options.body, auth: options.headers.Authorization });
    if (requests.length === 1) { f.owner.start(false, true); return new Response('', { status: 502 }); }
    return Response.json({ status: 'committed' });
  });
  api.connectionGate = () => f.owner.gap?.ready;
  const envelope = { operation_id: 'same-id', args: { body: 'kept' } };
  const request = api.command(envelope);
  await tick(); assert.equal(requests.length, 1);
  envelope.args.body = 'newer';
  api.token = 'new'; f.owner.recovered();
  assert.equal((await request).status, 'committed');
  assert.deepEqual(requests, [
    { path: '/api/command', body: JSON.stringify({ operation_id: 'same-id', args: { body: 'kept' } }), auth: 'Bearer old' },
    { path: '/api/command', body: requests[0].body, auth: 'Bearer new' },
  ]);
});

test('1131 a press in the gap and an upload wait before sending; a closed page sends neither', async () => {
  const f = fixture(); f.owner.start(true, true);
  let requests = 0;
  const api = new Api('old', async () => { requests++; return Response.json({ status: 'committed' }); });
  api.connectionGate = () => f.owner.gap?.ready;
  const envelope = { operation_id: 'once' };
  const outcomes = Promise.allSettled([api.command(envelope), api.upload(envelope, new Blob(['file']))]);
  await tick(); assert.equal(requests, 0);
  f.owner.dispose();
  assert.deepEqual((await outcomes).map(result => result.status), ['rejected', 'rejected']);
  assert.equal(requests, 0);
});

test('1131 a queued action is cancelled if its owner leaves before recovery', async () => {
  const f = fixture(); f.owner.start(true, true);
  const api = new Api('old', async () => assert.fail('The retired action must never send.'));
  api.connectionGate = () => f.owner.gap?.ready;
  let current = true;
  const sending = api.command({ operation_id: 'retired' }, { whileBusy: () => current });
  await tick(); current = false; f.owner.recovered();
  await assert.rejects(sending, { name: 'AbortError' });
});

test('1131 the previous fade cannot dismiss a new-build offer', () => {
  const f = fixture();
  f.owner.start(false, true); f.advance(3000);
  f.owner.recovered();
  f.owner.offerReload(() => {});
  f.advance(3180);
  assert.equal(f.info().querySelector('button').textContent, 'Reload');
});

test('1135 a read failure and a read from before the live-feed floor deliver no release observation', async () => {
  const f = fixture(); let feed = 'live', served = answer(starting(), 5), failure = false;
  const health = new HealthLight({ link: f.doc.createElement('a'), feed: () => feed, observe: a => f.owner.observe(a), read: async () => { if (failure) throw Error('offline'); return served; } });
  await health.heard({ kind: 'state', state: 'live', seq: 8 }); assert.equal(f.info(), null);
  failure = true; await health.load(); assert.equal(f.info(), null);
  failure = false; served = answer(starting(), 9); feed = 'down'; await health.load(); assert.equal(f.info(), null);
});

test('1135 shared reads coalesce same-commit reconnect and preserve a later commit without a second poller', async () => {
  const f = fixture(), first = deferred(); let reads = 0;
  const health = new HealthLight({ link: f.doc.createElement('a'), feed: () => 'live', observe: a => f.owner.observe(a),
    read: () => ++reads === 1 ? first.promise : Promise.resolve(answer(live(), 11)) });
  const task = health.heard({ kind: 'state', state: 'live', seq: 10 });
  health.heard({ kind: 'commit', seq: 10 }); assert.equal(reads, 1);
  health.heard({ kind: 'commit', seq: 11 }); first.resolve(answer(starting(), 10)); await task;
  assert.equal(reads, 2); assert.equal(f.info(), null, 'an unread older Starting is not replayed after the newer floor');
  await tick(); assert.equal(reads, 2, 'settling starts no recurring poll');
});

test('1135 dismissal and disposal do not resurrect on dossier enrichment or a late shared read', async () => {
  const f = fixture(); f.owner.observe(answer(live())); f.owner.offerReload(() => {});
  f.owner.panel.open(); f.owner.panel.dismiss.onclick();
  f.owner.observe(answer(live({ dossier }), 11)); assert.equal(f.owner.panel.opened, false);
  const wait = deferred();
  const health = new HealthLight({ link: f.doc.createElement('a'), read: () => wait.promise, observe: a => f.owner.observe(a) });
  const running = health.load(); f.owner.dispose();
  wait.resolve(answer(starting({ number: 365, started_ms: 3000 }), 12)); await running;
  assert.equal(f.info(), null);
});


test('1131 only a read begun on the current side of the recovery fence can release waiting actions', async () => {
  const f = fixture(), earlier = deferred();
  let reads = 0;
  const api = new Api('fixture', async () => ++reads === 1 ? earlier.promise : Response.json(answer(undefined)));
  api.connectionGate = () => f.owner.gap?.ready;
  api.connectionAnswered = (_, connection) => { if (connection === api.connectionFence) f.owner.recovered(); };
  const buffered = api.view('health_light', {}, { readClass: 'background' });
  await tick();
  f.owner.start(true, true);
  api.connectionFence = {};
  const command = api.command({ operation_id: 'wait-for-proof' });
  earlier.resolve(Response.json(answer(undefined)));
  await buffered;
  assert.equal(reads, 1);
  assert.ok(f.owner.gap);
  await api.view('changes', {}, { readClass: 'background' });
  await command;
  assert.equal(reads, 3);
  assert.equal(f.owner.gap, null);
});


test('1131 callers joining a renewal share its original proof fence', async () => {
  const f = fixture(), earlier = deferred();
  const api = new Api('old');
  const bootstrap = { instance_id: 'fixture', actor: 'person' };
  let reads = 0;
  const html = () => new Response('<meta name="aim-next-session" content="new">');
  const renewal = new SessionRenewal({ api, bootstrap, fetcher: () => ++reads === 1 ? earlier.promise : html(),
    makeApi: () => ({ bootstrap: async () => bootstrap }) });
  api.connectionAnswered = (_, connection) => { if (connection === api.connectionFence) f.owner.recovered(); };
  const before = renewal.renew();
  f.owner.start(true, true);
  api.connectionFence = {};
  const join = renewal.renew();
  assert.equal(before, join);
  earlier.resolve(html());
  assert.equal(await join, 'renewed');
  assert.ok(f.owner.gap);
  assert.equal(await renewal.renew(), 'current');
  assert.equal(f.owner.gap, null);
});

test('1744 live release start, failure and recovery use the committed light alone', async () => {
  const f = fixture();
  let reads = 0;
  const seen = [];
  const health = new HealthLight({ link: f.doc.createElement('a'), instanceId: 'fixture', feed: () => 'live',
    observe: result => { seen.push(result.commit_seq); f.owner.observe(result); }, read: async () => { reads++; } });
  const frame = (seq, release, red = []) => ({ kind: 'commit', seq, health: { seq, release, red } });
  await health.heard(frame(10, null));
  await health.heard(frame(11, starting()));
  f.owner.start(true, true); f.advance(3000);
  assert.equal(f.owner.panel.view.title, 'Theseus is updating');
  await health.heard(frame(12, starting({ phase: 'failed', failed_ms: 2000 }), ['runner']));
  assert.equal(f.owner.release.phase, 'failed');
  assert.deepEqual(health.best.red, ['runner']);
  await health.heard(frame(13, starting({ started_ms: 3000 })));
  f.owner.offerReload(() => {});
  const latest = frame(14, live({ started_ms: 3000, live_ms: 4000, build, dossier }));
  await health.heard({ ...latest, kind: 'state', state: 'live' });
  await health.heard(latest);
  await health.heard(frame(12, starting()));
  f.owner.recovered();
  assert.equal(f.owner.release.phase, 'live');
  assert.equal(f.owner.release.build, build);
  assert.equal(f.info().children[0].textContent, 'Theseus updated');
  assert.deepEqual(seen, [10, 11, 12, 13, 14]);
  assert.equal(reads, 0);
});

test('1856 one quiet line follows the gap and its send guard without taking the keyboard', async () => {
  for (const planned of [false, true]) {
    const f = fixture(), field = f.doc.createElement('textarea');
    f.doc.body.append(field); field.focus();
    if (planned) f.owner.observe(answer(starting()));
    f.owner.start(true, true);
    const found = () => f.doc.body.querySelectorAll('.reconnect-status');
    const line = found()[0], ready = f.owner.gap.ready;
    const words = planned ? 'Theseus is restarting · your writing is kept' : 'Reconnecting · your writing is kept';
    assert.equal(found().length, 1);
    assert.equal(line.textContent, words);
    field.value = 'more writing';
    f.advance(59999); f.owner.start(false, true);
    assert.equal(line.textContent, words);
    f.advance(60000);
    assert.equal(line.textContent, words + ' · Taking longer than usual.');
    assert.equal(f.owner.sendHeld(), true);
    assert.equal(line.textContent, 'Sends when Theseus is back · Taking longer than usual.');
    assert.equal(found().length, 1);
    assert.equal(f.doc.activeElement, field);
    f.owner.recovered();
    assert.equal(await ready, true);
    assert.equal(found().length, 0);
    assert.equal(f.owner.sendHeld(), false);
    assert.equal(field.value, 'more writing');
    f.owner.start(false, true);
    assert.equal(found()[0].textContent, 'Reconnecting · your writing is kept');
    f.owner.dispose();
    assert.equal(found().length, 0);
  }
});

test('1856 a session refusal ends the gap and never opens a second hold', async () => {
  for (const code of ['SESSION_REQUIRED', 'PERSON_SESSION_REQUIRED']) {
    const f = fixture();
    f.owner.start(true, true);
    const ready = f.owner.gap.ready;
    const api = new Api('old', async () => Response.json({ error: { code } }, { status: 401 }));
    let misses = 0;
    api.connectionMissed = () => ++misses;
    api.refused = error => f.owner.sessionRefused(error, () => {});
    await assert.rejects(api.view('health_light', {}, { readClass: 'background' }), { status: 401 });
    assert.equal(misses, 0);
    assert.equal(f.owner.gap, null);
    assert.equal(await ready, false);
    assert.equal(f.doc.body.querySelector('.reconnect-status'), null);
    assert.equal(f.doc.body.querySelector('.session-action').querySelector('button').textContent,
      code === 'PERSON_SESSION_REQUIRED' ? 'Sign in' : 'Reload');
    f.owner.start(false);
    assert.equal(f.owner.gap, null);
    f.owner.recovered();
    assert.equal(f.doc.body.querySelector('.session-action'), null);
    f.owner.dispose();
  }
});

test('1856 only a new session reopens a refused foreground read, without holding the reconnect line', async () => {
  for (const renewed of [true, false]) {
    const f = fixture(), gate = deferred(), requests = [];
    const api = new Api('old', async (_, options) => {
      requests.push(options.headers.Authorization);
      return options.headers.Authorization === 'Bearer old'
        ? Response.json({ error: { code: 'SESSION_REQUIRED' } }, { status: 401 })
        : Response.json({ instance_id: 'fixture' });
    });
    api.refused = error => {
      f.owner.sessionRefused(error, () => {});
      return gate.promise;
    };
    api.connectionMissed = () => f.owner.start(false, true);
    const read = api.view('source', {});
    await tick();
    assert.equal(f.owner.gap, null);
    assert.ok(f.doc.body.querySelector('.session-action'));
    if (renewed) api.token = 'new';
    gate.resolve(true);
    if (renewed) assert.equal((await read).instance_id, 'fixture');
    else await assert.rejects(read, { status: 401 });
    assert.deepEqual(requests, renewed ? ['Bearer old', 'Bearer new'] : ['Bearer old']);
    f.owner.dispose();
  }
});
