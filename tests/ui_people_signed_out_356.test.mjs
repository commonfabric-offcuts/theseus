import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, AttemptError, sessionRefused } from '../web/api.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import { editorKey } from '../web/editor.mjs';
import { SessionRenewal } from '../web/session-renewal.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { changePeopleSession, readPeopleSessionMarker, waitForPeopleSession } from '../web/people-session-change.mjs';
import { guardPeopleHistory, guardPeopleIdentity, showPeopleSignedOut } from '../web/people-signed-out.mjs';

const signIn = '<meta name="theseus-sign-in" content="required">';
const token = '<meta name="aim-next-session" content="a-new-token">';
const bootstrap = { instance_id: 'fixture', actor: 'alice', person: { name: 'Alice' } };
const refused = () => new AttemptError('Sign in.', 401, { error: { code: 'PERSON_SESSION_REQUIRED' } });

test('recognize an actual signed-out page, preserve a same-person renewal, and refuse a changed person', async () => {
  for (const [html, newBootstrap, expected] of [[signIn, null, 'signed-out'], [token, { ...bootstrap, actor: 'bob' }, 'other-person'],
    [token, { ...bootstrap, instance_id: 'another' }, 'other-person'], [token, bootstrap, null], ['temporary proxy page', null, null]]) {
    const api = { token: 'old-token' }, signals = [];
    const renewal = new SessionRenewal({ api, bootstrap, makeApi: bearer => ({ bootstrap: async () => {
      if (bearer === 'old-token') throw refused();
      return newBootstrap;
    } }),
      fetcher: async () => new Response(html), unavailable: reason => signals.push(reason) });
    const result = await renewal.renew();
    if (newBootstrap === bootstrap) {
      assert.equal(result, 'renewed');
      assert.equal(api.token, 'a-new-token');
    } else {
      assert.equal(result, null);
      assert.equal(api.token, 'old-token');
    }
    assert.deepEqual(signals, expected ? [expected] : []);
  }
});

test('a local page keeps its existing renewal path', async () => {
  const reasons = [];
  const renewal = new SessionRenewal({ api: { token: 'original' }, bootstrap: { ...bootstrap, person: undefined },
    fetcher: async () => new Response(signIn), unavailable: reason => reasons.push(reason) });
  assert.equal(await renewal.renew(), null);
  assert.deepEqual(reasons, []);
});

test('a people return confirms the current bearer with one bootstrap and no page read', async () => {
  const requests = [];
  const fetcher = async (path, options) => {
    requests.push([path, options.headers.Authorization]);
    return new Response(JSON.stringify(bootstrap));
  };
  const api = new Api('current-bearer', fetcher);
  const renewal = new SessionRenewal({ api, bootstrap, makeApi: bearer => new Api(bearer, fetcher),
    fetcher: () => assert.fail('a current bearer does not need another page') });
  assert.equal(await renewal.renew(), 'current');
  assert.deepEqual(requests, [['/api/bootstrap', 'Bearer current-bearer']]);
});

test('a confirmed signed-out page dispatches no new private HTTP work', async () => {
  let sent = 0;
  const api = new Api('before', async () => { sent++; return new Response('{}'); });
  api.signedOut = true;
  const refuses = error => sessionRefused(error);
  await assert.rejects(api.view('topic', {}), refuses);
  await assert.rejects(api.command({ v: 1, operation_id: 'unused' }), refuses);
  await assert.rejects(api.upload({ v: 1 }, new Blob([])), refuses);
  await assert.rejects(api.media('fixture', {}, {}), refuses);
  assert.throws(() => api.openPdfPreview('fixture', {}, {}, {}), refuses);
  assert.equal(sent, 0);
});

test('parking keeps exact writing in the original actor’s journal and stops saves and held sends', async () => {
  const original = { instanceId: 'fixture', actor: 'alice', sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic' };
  const key = editorKey(original), otherKey = editorKey({ ...original, actor: 'bob' });
  const editor = { key, context: original, draft: { body: 'Unsent by Alice' }, localVersion: 1, submissions: [] };
  let cancel = 0, painted = 0;
  const kept = new Map(), registry = Object.assign(Object.create(EditorRegistry.prototype), {
    sessions: new Map([[key, { editor, attempts: [], resumeHeld() { assert.fail('A held send was resumed'); } }]]),
    cancelSave: () => { cancel++; }, changed: () => { painted++; },
    persistLocal: async current => kept.set(current.key, current.draft.body),
  });
  await registry.parkPeopleWriting();
  assert.equal(editor.peopleSignedOut, true);
  assert.equal(kept.get(key), 'Unsent by Alice');
  assert.equal(kept.has(otherKey), false);
  assert.equal(cancel, 1);
  assert.equal(painted, 1);
  assert.deepEqual(await registry.resumeHeld(), []);
  assert.equal(await registry.flush(editor), null);
});

test('the bar keeps writing before navigation and moves out of a modal when another person signs in', async () => {
  const nodes = new Map();
  function node() {
    return { children: [], dataset: {}, setAttribute() {}, addEventListener() {}, append(...args) { this.children.push(...args); },
      prepend(child) {
        if (child.parent) child.parent.children = child.parent.children.filter(value => value !== child);
        child.parent = this;
        nodes.set(child.id, child);
        this.children.unshift(child);
      } };
  }
  const body = node(), main = node(), modal = node(), top = node(), moves = [], events = new Map();
  nodes.set('main', main);
  let closed = 0;
  modal.close = top.close = () => { closed++; };
  let dialogs = [modal];
  top.matches = () => true;
  const doc = { body, getElementById: id => nodes.get(id),
    querySelectorAll: () => dialogs, createElement: node, addEventListener: (name, cb) => events.set(name, cb) };
  showPeopleSignedOut(doc, 'signed-out', () => moves.push('kept'), { search: '', replace: href => moves.push(href) });
  const bar = nodes.get('people-signed-out');
  assert.equal(bar.parent, modal);
  dialogs = [modal, top];
  events.get('toggle')({ target: top });
  assert.equal(bar.parent, top);
  assert.equal(bar.children[0].textContent, 'You’re signed out, so nothing new loads or sends. What you’ve written stays on this page.');
  await bar.children[1].onclick();
  assert.deepEqual(moves, ['kept', '/']);
  showPeopleSignedOut(doc, 'other-person', () => {}, {});
  assert.equal(body.dataset.peopleSession, 'other-person');
  assert.equal(bar.parent, main);
  assert.equal(closed, 2);
});

test('browser history conceals a cached page before reading the current actor again', () => {
  const events = new Map(), doc = { body: { dataset: {} } };
  let reloads = 0;
  const win = { addEventListener: (name, callback) => events.set(name, callback),
    location: { reload: () => { reloads++; } } };
  guardPeopleHistory(doc, win);
  events.get('pagehide')({ persisted: false });
  assert.equal(doc.body.dataset.peopleHistory, undefined);
  events.get('pagehide')({ persisted: true });
  assert.equal(doc.body.dataset.peopleHistory, 'suspended');
  events.get('pageshow')({ persisted: true });
  assert.equal(reloads, 1);
});

test('returning without readable session storage keeps the cover until the writer is confirmed', async () => {
  const doc = { title: 'Private outcome', visibilityState: 'hidden', body: { dataset: {} } };
  const api = new Api('a-new-token', () => assert.fail('the fenced page sent a read'));
  const checks = [], resumed = [];
  let identity, paused = 0;
  const renewal = new SessionRenewal({ api, bootstrap, personChange: () => identity.generation(),
    fetcher: () => assert.fail('requested the page without a session refusal'),
    makeApi: () => ({ bootstrap: () => new Promise((resolve, reject) => checks.push({ resolve, reject })) }) });
  identity = guardPeopleIdentity(doc, { api, renewal, pause: () => { paused++; },
    current: () => true, resumed: result => resumed.push(result) });

  await identity.check('hidden');
  assert.equal(doc.body.dataset.peopleChecking, undefined);
  assert.equal(doc.title, 'Private outcome');
  assert.equal(checks.length, 0);
  doc.visibilityState = 'visible';
  const offline = identity.check('visible');
  assert.equal(doc.body.dataset.peopleChecking, 'true');
  assert.equal(doc.title, 'Theseus');
  await Promise.resolve();
  const controller = new AbortController();
  const waiting = api.view('topic', {}, { signal: controller.signal });
  checks.shift().reject(new TypeError('Network unavailable.'));
  await offline;
  assert.equal(doc.body.dataset.peopleChecking, 'true');
  assert.equal(api.peopleChecking, true);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });

  const verified = identity.check('visible');
  await Promise.resolve();
  assert.equal(doc.body.dataset.peopleChecking, 'true', 'even an unchanged bearer needs the current writer');
  checks.shift().resolve(bootstrap);
  await verified;
  assert.equal(doc.body.dataset.peopleChecking, undefined);
  assert.equal(api.peopleChecking, false);
  assert.equal(doc.title, 'Private outcome');
  assert.equal(paused, 1);
  assert.deepEqual(resumed, ['current']);

  const focus = identity.check('visible');
  assert.equal(doc.body.dataset.peopleChecking, 'true', 'focus itself fences when no hide or storage event arrived');
  await Promise.resolve();
  checks.shift().reject(new TypeError('Network unavailable.'));
  await focus;
  assert.equal(doc.body.dataset.peopleChecking, 'true');
});

test('a confirmation begun on an ordinary return cannot uncover a pending account change', async () => {
  let marker = { value: 'original', pending: false, recheckAt: null };
  let confirmed = marker.value;
  const doc = { title: 'Private outcome', visibilityState: 'visible', body: { dataset: {} } };
  const api = { peopleChecking: false };
  const replies = [];
  const renewal = { renew: () => new Promise(resolve => replies.push(resolve)) };
  const identity = guardPeopleIdentity(doc, { api, renewal, pause() {}, current: () => true, resumed() {},
    readMarker: () => marker, confirmedMarker: () => confirmed, confirmMarker: value => { confirmed = value; } });
  const ordinary = identity.check('visible');
  assert.equal(doc.body.dataset.peopleChecking, undefined);
  assert.equal(api.peopleChecking, true);
  await Promise.resolve();
  marker = { value: 'started', pending: true, recheckAt: null };
  // The storage event has not reached the page when the earlier check answers.
  replies.shift()('current');
  await ordinary;
  assert.equal(doc.body.dataset.peopleChecking, 'true');
  assert.equal(confirmed, 'original');
  assert.equal(replies.length, 0);

  marker = { value: 'settled', pending: false, recheckAt: null };
  const settled = identity.check('marker');
  await Promise.resolve();
  replies.shift()('current');
  await settled;
  assert.equal(doc.body.dataset.peopleChecking, undefined);
  assert.equal(api.peopleChecking, false);
  assert.equal(confirmed, 'settled');
});

test('a passive retry can finish an interrupted return and stays passive across a marker change', async () => {
  let marker = { value: 'original', pending: false, recheckAt: null };
  let confirmed = marker.value;
  const doc = { title: 'People', visibilityState: 'visible', body: { dataset: {} } };
  const api = { peopleChecking: false };
  const requests = [], responses = [];
  const renewal = { renew: options => new Promise(resolve => { requests.push(options); responses.push(resolve); }) };
  const identity = guardPeopleIdentity(doc, { api, renewal, pause() {}, current: () => true,
    resumed: () => assert.fail('a passive check resumed foreground work'), readMarker: () => marker,
    confirmedMarker: () => confirmed, confirmMarker: value => { confirmed = value; } });
  const returned = identity.check('visible');
  await Promise.resolve();
  responses.shift()(null);
  await returned;
  assert.equal(api.peopleChecking, true);

  const options = { passiveSession: true, signal: new AbortController().signal };
  const retry = identity.check('passive', options);
  await Promise.resolve();
  marker = { ...marker, value: 'current' };
  responses.shift()('current');
  await Promise.resolve();
  await Promise.resolve();
  responses.shift()('current');
  assert.equal(await retry, 'current');
  assert.deepEqual(requests, [undefined, options, options]);
  assert.equal(api.peopleChecking, false);
  assert.equal(confirmed, 'current');
});

test('overlapping account changes keep independent pending markers even when one fails', async () => {
  const entries = new Map();
  let id = 0;
  const win = {
    crypto: { randomUUID: () => String(++id) },
    navigator: { locks: { request: async (key, handle) => handle({ name: key }) } },
    localStorage: {
      get length() { return entries.size; },
      key: index => [...entries.keys()][index],
      getItem: key => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: key => entries.delete(key),
    },
  };
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const signingIn = changePeopleSession(win, () => {
    assert.equal(readPeopleSessionMarker(win).pending, true);
    return first.promise;
  });
  const retrying = changePeopleSession(win, () => second.promise);
  first.reject(new Error('sign-in refused'));
  await assert.rejects(signingIn, /sign-in refused/);
  assert.equal(readPeopleSessionMarker(win).pending, true);
  second.resolve('signed in');
  assert.equal(await retrying, 'signed in');
  assert.deepEqual(readPeopleSessionMarker(win), { value: '4', pending: false, recheckAt: null });
});

test('an unowned account change neither writes a marker nor sends the request', async () => {
  const storage = { setItem: () => assert.fail('wrote a marker without a browser lock') };
  const refusedLocks = { request: async () => { throw new Error('lock refused'); } };
  for (const locks of [undefined, refusedLocks]) {
    await assert.rejects(changePeopleSession({ navigator: { locks }, localStorage: storage },
      () => assert.fail('sent an unowned account request')), { code: 'PEOPLE_SESSION_UNAVAILABLE' });
  }
});

test('an expired marker stays pending until its browser lock is free', async () => {
  const key = 'theseus-people-session-change:pending:stuck';
  const entries = new Map([[key, String(Date.now() - 1)]]);
  let held = true, callback, checks = 0;
  const win = {
    navigator: { locks: { request: async (name, options, acquired) => {
      assert.equal(name, key);
      assert.equal(options.ifAvailable, true);
      return acquired(held ? null : {});
    } } },
    setTimeout: action => { callback = action; },
    localStorage: {
      get length() { return entries.size; },
      key: index => [...entries.keys()][index],
      getItem: name => entries.get(name) ?? null,
      removeItem: name => entries.delete(name),
    },
  };
  for (const holding of [true, false]) {
    held = holding;
    assert.equal(readPeopleSessionMarker(win).pending, true);
    waitForPeopleSession(win, readPeopleSessionMarker(win), () => { checks++; });
    await callback();
    assert.equal(readPeopleSessionMarker(win).pending, holding);
  }
  assert.equal(checks, 2);
});

test('a new account change also conceals a page that had already signed out', async () => {
  let marker = { value: 'pending', pending: true, recheckAt: null };
  const doc = { title: 'Private outcome', visibilityState: 'visible', body: { dataset: { peopleSession: 'signed-out' } } };
  const api = { signedOut: true };
  const identity = guardPeopleIdentity(doc, { api, pause() {}, current: () => true,
    renewal: { renew: () => assert.fail('sent a read from a signed-out page') },
    readMarker: () => marker, confirmedMarker: () => 'original',
    parkSignedOut: () => {
      doc.body.dataset.peopleSession = 'other-person';
      delete doc.body.dataset.peopleChecking;
    } });
  await identity.check('visible');
  assert.equal(doc.body.dataset.peopleChecking, 'true');
  marker = { value: 'finished', pending: false, recheckAt: null };
  await identity.check('marker');
  assert.equal(doc.body.dataset.peopleSession, 'other-person');
});

test('a signed-out shell consumes rail choices, history and raw build checks without fetching', async () => {
  const doc = { body: { dataset: { peopleSession: 'signed-out' } } };
  const win = { location: { href: 'https://fixture.invalid/?topic=first',
    assign: () => assert.fail('navigated'), reload: () => assert.fail('reloaded') } };
  const shell = new Shell({ doc, win, build: 'test', served: () => assert.fail('fetched build') });
  let restored = null;
  shell.places = { popped: () => ({ from: 2, to: 1 }), restore: value => { restored = value; } };
  shell.placeOfRun = 2;
  assert.equal(shell.go({ kind: 'topic', id: 'elsewhere' }), true);
  assert.equal(await shell.open({ kind: 'topic', id: 'elsewhere' }), false);
  assert.equal(await shell.waitForBuild(), null);
  shell.leave('/?topic=elsewhere');
  await shell.popstate({ state: {} });
  assert.equal(restored, 2);
});

test('a move waiting for the build result cannot retire the signed-out page', async () => {
  let finish, started = 0;
  const doc = { body: { dataset: {} } };
  const shell = new Shell({ doc, build: 'test', served: () => { started++; return new Promise(resolve => { finish = resolve; }); } });
  shell.places = { restore() {}, push: () => assert.fail('navigated from the signed-out page') };
  shell.move = () => assert.fail('replaced the signed-out page');
  const pending = shell.checkMove({ target: { kind: 'topic', id: 'elsewhere' }, ready: 'true', still: () => true });
  assert.equal(started, 1);
  doc.body.dataset.peopleChecking = 'true';
  shell.pausePeopleMoves();
  delete doc.body.dataset.peopleChecking;
  finish('test');
  await pending;
  assert.equal(doc.body.dataset.ready, 'true');
});

test('an old sign-in page response cannot clear the fence raised by a newer account change', async () => {
  let respond, personCheck = 0;
  const reasons = [];
  const renewal = new SessionRenewal({ api: { token: 'old' }, bootstrap,
    makeApi: () => ({ bootstrap: async () => { throw refused(); } }),
    fetcher: () => new Promise(resolve => { respond = resolve; }),
    personChange: () => personCheck, unavailable: reason => reasons.push(reason) });
  const earlier = renewal.renew();
  await Promise.resolve();
  personCheck++;
  respond(new Response(signIn));
  assert.equal(await earlier, null);
  assert.deepEqual(reasons, []);
});

test('a pending private read cannot publish results after the account fence but a command keeps its receipt', async () => {
  const replies = new Map();
  const api = new Api('before', path => new Promise(resolve => replies.set(path, resolve)));
  const read = api.view('attention', {}, { readClass: 'background' });
  const command = api.request('/api/command', {});
  api.peopleChecking = true;
  replies.get('/api/view')(new Response('{"private":"earlier person"}'));
  replies.get('/api/command')(new Response('{"status":"committed"}'));
  assert.deepEqual(await command, { status: 'committed' });
  api.signedOut = true;
  api.peopleChecking = false;
  await assert.rejects(read, sessionRefused);
});

test('a quiet people-door confirmation releases queued private reads under the confirmed session', async () => {
  const tokens = [];
  const api = new Api('before', async (_, options) => {
    tokens.push(options.headers.Authorization);
    return new Response('{"ok":true}');
  });
  api.peopleChecking = true;
  const read = api.view('attention', {}, { readClass: 'background' });
  const controller = new AbortController();
  const cancelled = api.view('attention', {}, { readClass: 'background', signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.deepEqual(tokens, []);
  api.token = 'confirmed';
  api.peopleChecking = false;
  assert.deepEqual(await read, { ok: true });
  assert.deepEqual(tokens, ['Bearer confirmed']);
});

test('private reads already queued for the foreground lane give their slots to confirmation', { timeout: 1000 }, async () => {
  const sent = [];
  const first = [];
  const api = new Api('before', () => {
    sent.push(api.token);
    if (sent.length <= 4) return new Promise(resolve => first.push(resolve));
    return new Response('{"ok":true}');
  });
  const reads = Array.from({ length: 8 }, (_, id) => api.view('topic', { topic_id: `t-${id}` }));
  await new Promise(setImmediate);
  assert.deepEqual(sent, Array(4).fill('before'));
  api.peopleChecking = true;
  const confirmation = new Api('confirmed', async () => new Response(JSON.stringify(bootstrap))).bootstrap();
  first.forEach(resolve => resolve(new Response('{"ok":true}')));
  assert.deepEqual(await confirmation, bootstrap);
  assert.deepEqual(sent, Array(4).fill('before'));
  api.token = 'confirmed';
  api.peopleChecking = false;
  assert.deepEqual(await Promise.all(reads), Array.from({ length: 8 }, () => ({ ok: true })));
  assert.deepEqual(sent, [...Array(4).fill('before'), ...Array(4).fill('confirmed')]);
});

for (const kind of ['view', 'attachment']) {
  for (const timing of ['during', 'after']) {
    test(`an old-session ${kind} refusal ${timing} confirmation retries under the confirmed account`, async () => {
      const oldReply = Promise.withResolvers();
      const bytes = new TextEncoder().encode('Confirmed attachment bytes.');
      const digest = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
      const attachment = { id: 'fixture-image', name: 'fixture.png', content_type: 'image/png',
        size_bytes: bytes.length, sha256: digest, inline: true };
      const sent = [];
      const api = new Api('old', (_, options) => {
        sent.push(options.headers.Authorization);
        if (sent.length === 1) return oldReply.promise;
        if (kind === 'view') return new Response('{"confirmed":true}');
        const descriptor = { ...attachment, instance_id: 'fixture', media_id: attachment.id };
        return new Response(bytes, { headers: { 'X-AIM-Media': JSON.stringify(descriptor) } });
      });
      const refused = [];
      api.refused = error => refused.push(error.message);
      const read = kind === 'view' ? api.view('topic', {}, { readClass: 'background' }) : api.media('fixture', attachment);
      read.catch(() => {});
      assert.deepEqual(sent, ['Bearer old']);
      const refuseOld = () => oldReply.resolve(new Response(JSON.stringify({ error: { code: 'PERSON_SESSION_REQUIRED' } }), { status: 401 }));
      api.peopleChecking = true;
      if (timing === 'during') {
        refuseOld();
        await new Promise(setImmediate);
        assert.deepEqual(sent, ['Bearer old']);
      }
      api.token = 'confirmed';
      api.peopleChecking = false;
      if (timing === 'after') refuseOld();
      const answer = await read;
      if (kind === 'view') assert.deepEqual(answer, { confirmed: true });
      else assert.equal(await answer.blob.text(), 'Confirmed attachment bytes.');
      assert.deepEqual(sent, ['Bearer old', 'Bearer confirmed']);
      assert.deepEqual(refused, []);
    });
  }
}

test('a session notice conceals the retained rails between page runs', async () => {
  const doc = { title: 'Private outcome', visibilityState: 'visible', body: { dataset: {} } };
  let runs = 0, reloads = 0, timer;
  const entries = new Map([['theseus-people-session-change', 'original']]);
  const win = { setTimeout(action) { timer = action; }, clearTimeout() {},
    navigator: { locks: { request: async (key, options, callback) => callback(null) } }, localStorage: {
    get length() { return entries.size; },
    key: index => [...entries.keys()][index],
    getItem: key => entries.get(key) ?? null,
  }, location: { reload() {
    assert.equal(doc.body.dataset.peopleChecking, 'true');
    assert.equal(doc.title, 'Theseus');
    reloads++;
  } } };
  const shell = new Shell({ doc, win });
  shell.peopleMarker = 'original';
  shell.peopleSessionChanged();
  assert.equal(reloads, 0, 'local pages ignore people session notices');
  shell.watchPeopleSession(() => { runs++; });
  shell.peopleSessionChanged();
  assert.equal(runs, 1);
  assert.equal(reloads, 0);
  shell.peopleChanged = null;
  shell.peopleSessionChanged('hidden');
  shell.peopleSessionChanged('visible');
  assert.equal(doc.body.dataset.peopleChecking, undefined);
  assert.equal(reloads, 0, 'a normal return keeps the rails and the in-place move');
  entries.set('theseus-people-session-change:pending:next', String(Date.now() + 30_000));
  entries.set('theseus-people-session-change', 'next');
  shell.peopleSessionChanged('marker');
  assert.equal(doc.body.dataset.peopleChecking, 'true');
  assert.equal(reloads, 0);
  entries.set('theseus-people-session-change:pending:next', String(Date.now() - 1));
  await timer();
  assert.equal(doc.body.dataset.peopleChecking, 'true', 'the expired marker cannot uncover retained rails while held');
  assert.equal(reloads, 0);
  entries.delete('theseus-people-session-change:pending:next');
  entries.set('theseus-people-session-change', 'settled');
  shell.peopleSessionChanged('marker');
  assert.equal(reloads, 1);
});
