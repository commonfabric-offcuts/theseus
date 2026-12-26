import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../web/api.mjs';
import { Places, Shell } from '../web/in-place-navigation.mjs';
import { readTopicOpening } from '../web/topic-opening.mjs';

const topic_id = 't-' + 'a'.repeat(32);
const busy = { error: { code: 'DATABASE_BUSY', message: 'Busy' } };
const ok = { instance_id: 'one', topic: { id: topic_id } };
const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
const opening = (signal, whileBusy = () => true) => ({ retryBusy: 'opening', signal, whileBusy });
const read = (api, options) => api.view('topic', { topic_id }, options);
const bootstrap = { instance_id: 'one', actor: 'reader', authority: { authority_id: 'one', authority_epoch: 'e' },
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };

test('1850 only database contention among typed refusals falls back to ordinary reads', async () => {
  for (const status of [200, 503]) {
    for (const code of ['DATABASE_BUSY', 'FORBIDDEN', 'SESSION_EXPIRED', 'INVALID_BINDING', 'BUILD_MISMATCH', 'NOT_FOUND']) {
      let calls = 0;
      const api = new Api('test', async () => { calls++; return response({ error: { code } }, status); });
      const attempt = readTopicOpening(api, bootstrap, topic_id);
      if (code === 'DATABASE_BUSY') assert.equal(await attempt, null);
      else await assert.rejects(attempt, error => error.details?.error?.code === code);
      assert.equal(calls, 1);
    }
  }
});

for (const status of [200, 503]) test('1850 shared readers stop after three busy waits at HTTP ' + status, async () => {
  let calls = 0;
  const waits = [];
  const api = new Api('test', async () => {
    assert.ok(++calls <= 5);
    return response(busy, status);
  }, async ms => waits.push(ms));
  const values = await Promise.allSettled([read(api, opening()), read(api, opening())]);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [250, 750, 1500]);
  for (const result of values) assert.deepEqual(status === 200 ? result.value : result.reason.details, busy);
  assert.equal(api.viewsInFlight.size, 0);
});

for (const first of [false, true]) test('1850 plain and bounded flights stay separate, bounded first=' + first, async () => {
  let calls = 0;
  const api = new Api('test', async () => response(++calls <= 2 ? busy : ok), async () => {});
  const answers = await Promise.all([first, !first].map(bounded => read(api, bounded ? opening() : undefined)));
  assert.equal(calls, 3);
  assert.deepEqual(answers, first ? [ok, busy] : [busy, ok]);
});

for (const stop of ['abort one', 'abort both', 'stale one', 'stale both']) test('1850 shared retry ownership, ' + stop, async () => {
  let calls = 0;
  const current = [true, true], readers = [new AbortController(), new AbortController()];
  const api = new Api('test', async () => response(++calls === 1 ? busy : ok), async () => {
    for (const i of stop.endsWith('both') ? [0, 1] : [0]) {
      if (stop.startsWith('abort')) readers[i].abort();
      else current[i] = false;
    }
  });
  const results = await Promise.allSettled(readers.map(({ signal }, i) => read(api, opening(signal, () => current[i]))));
  assert.equal(calls, stop.endsWith('both') ? 1 : 2);
  for (const [i, result] of results.entries()) {
    if (i === 0 || stop.endsWith('both')) assert.equal(result.reason?.name, 'AbortError');
    else assert.deepEqual(result.value, ok);
  }
  assert.equal(api.viewsInFlight.size, 0);
});

test('1850 busy followed by forbidden never retries the refusal', async () => {
  for (const status of [200, 403]) {
    let calls = 0;
    const forbidden = { error: { code: 'FORBIDDEN' } };
    const api = new Api('test', async () => ++calls === 1 ? response(busy) : response(forbidden, status), async () => {});
    const result = api.view('topic_dossiers', { topic_id }, opening());
    if (status === 200) assert.deepEqual(await result, forbidden);
    else await assert.rejects(result, error => error.details?.error?.code === 'FORBIDDEN');
    assert.equal(calls, 2);
  }
});

test('1850 an already superseded reader cannot reject a new shared flight', async () => {
  let calls = 0;
  const api = new Api('test', async () => { calls++; return response(ok); });
  const stale = read(api, opening(undefined, () => false));
  const live = read(api, opening());
  await assert.rejects(stale, { name: 'AbortError' });
  assert.deepEqual(await live, ok);
  assert.equal(calls, 1);
});

test('1850 a lost session after busy returns immediately to the session owner', async () => {
  let calls = 0, refusals = 0;
  const waits = [];
  const api = new Api('test', async () => ++calls === 1 ? response(busy) :
    response({ error: { code: 'PERSON_SESSION_REQUIRED', message: 'Session ended.' } }, 401), async ms => waits.push(ms));
  api.refused = () => { refusals++; };
  api.connectionGate = () => refusals && Promise.resolve(true);
  await assert.rejects(read(api, opening()), error => error.status === 401 && error.details.error.code === 'PERSON_SESSION_REQUIRED');
  assert.equal(refusals, 1);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [250]);
});

function refusedArrival() {
  const shell = new Shell(), traversals = [], refused = [];
  const arrival = {}, history = { state: { aimPlace: 8 }, go: offset => traversals.push(offset) };
  Object.assign(shell, {
    places: new Places(history), placeOfRun: 8, inPlaceRun: true, arrivalWasPushed: true, page: arrival,
    topicPreview: { panel: {}, close() { this.panel = null; } },
    route: () => ({ kind:'topic', id:'source' }),
  });
  let confirm;
  const source = { started: new Promise(resolve => { confirm = resolve; }), refused: why => refused.push(why) };
  shell.move = async () => { shell.runs++; shell.page = source; };
  return { shell, arrival, traversals, source, confirm, refused };
}

test('1850 only the active pushed visit can return to its source after a refusal', () => {
  for (const guard of [{ handles:{} }, { owed:{go:{}} }, { doc:{body:{dataset:{peopleSession:'ended'}}} }, { leaving:true },
    { arrivalWasPushed:false }, { placeOfRun:6 }, { page:{} }, { inPlaceRun:false }, { topicPreview:null }]) {
    const { shell, arrival, traversals } = refusedArrival();
    Object.assign(shell, guard);
    assert.equal(shell.returnFromRefusedTopic(arrival, Error('Denied')),false);
    assert.deepEqual(traversals,[]);
  }
});

for (const owner of ['source','other','signed out']) test('1850 refusal notice belongs to the restored page, ' + owner, async () => {
  const { shell, arrival, traversals, source, confirm, refused } = refusedArrival();
  const error = Error('This topic is unavailable.');
  assert.equal(shell.returnFromRefusedTopic(arrival,error),true);
  assert.equal(shell.returnFromRefusedTopic(arrival,error),false);
  assert.deepEqual(traversals,[-1]);
  const restoring = shell.popstate({state:{aimPlace:7}});
  await Promise.resolve();
  assert.equal(shell.page,source);
  assert.equal(shell.places.index,7);
  assert.equal(shell.topicPreview.panel,null);
  assert.deepEqual(refused,[]);
  if (owner === 'other') shell.page = {};
  if (owner === 'signed out') shell.doc = {body:{dataset:{peopleSession:'ended'}}};
  confirm(true);
  await restoring;
  assert.deepEqual(refused,owner === 'source' ? [error] : []);
});
