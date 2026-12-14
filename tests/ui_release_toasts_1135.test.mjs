import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { Api } from '../web/api.mjs';
import { ReleaseToasts, releaseToastsFor, RELEASES_TOPIC } from '../web/release-toasts.mjs';
import { HealthLight } from '../web/health-light.mjs';
import { openLinksWith } from '../web/links.mjs';
import { parseRoute } from '../web/topic-navigation.mjs';

const commit = 'b'.repeat(40), dossier = 'm-' + 'c'.repeat(32);
const starting = (more = {}) => ({ phase: 'starting', number: 364, commit, started_ms: 1000, ...more });
const live = (more = {}) => starting({ phase: 'live', live_ms: 2000, ...more });
const answer = (release, commit_seq = 10, more = {}) => ({ instance_id: 'fixture', red: [], commit_seq, release, ...more });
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
    toast: () => doc.body.querySelector('.release-toast'),
  };
}

test('1131 one announced state per boundary while focus and writing stay in place', () => {
  let tries = 0;
  const f = fixture(() => tries++);
  const editor = f.doc.createElement('textarea'); editor.value = 'new writing'; f.doc.body.append(editor); editor.focus();
  f.owner.observe(answer(starting()));
  f.advance(2999); assert.equal(f.toast(), null);
  f.advance(3000); assert.equal(f.toast().children[0].text, 'Theseus is updating… Your writing is kept.');
  const notice = f.toast(), words = notice.children[0];
  f.advance(20000); assert.equal(words.text, 'Still updating. This one is taking longer than usual.');
  f.advance(60000); assert.equal(words.text, 'Can’t reach Theseus. Trying again by itself.');
  assert.equal(f.toast(), notice); assert.equal(f.pending.size, 0);
  notice.querySelector('button').onclick(); assert.equal(tries, 1);
  assert.equal(f.doc.activeElement, editor); assert.equal(editor.value, 'new writing');
});

test('1131 a short stop stays silent; an unannounced gap uses the reconnect words and fades', async () => {
  const f = fixture();
  f.owner.start(true, true);
  const ready = f.owner.gap.ready;
  f.advance(2000); f.owner.recovered();
  assert.equal(await ready, true); assert.equal(f.toast(), null);
  assert.equal(f.doc.documentElement.dataset.reconnecting, undefined);
  f.owner.start(false, true); f.advance(5000);
  assert.equal(f.toast().children[0].text, 'Reconnecting to Theseus…');
  f.owner.recovered(); assert.ok(f.toast().classList.contains('connection-toast-fade'));
  f.advance(5180); assert.equal(f.toast(), null); assert.equal(f.pending.size, 0);
});

test('1131 build confirmation offers Reload with the current guarded Releases link', t => {
  const f = fixture();
  let reloads = 0, prevented = 0;
  const opened = []; openLinksWith(route => opened.push(route)); t.after(() => openLinksWith(null));
  f.owner.observe(answer(starting())); f.owner.start(true, true); f.advance(3000);
  f.owner.offerReload(() => reloads++);
  f.owner.recovered();
  const toast = f.toast(), link = toast.querySelector('a'), buttons = toast.querySelectorAll('button');
  assert.equal(link.text, 'What changed');
  assert.equal(parseRoute(new URL(link.href, 'https://fixture')).id, RELEASES_TOPIC);
  f.owner.observe(answer(live({ dossier }), 11));
  assert.equal(parseRoute(new URL(link.href, 'https://fixture')).message, dossier);
  link.listeners.click({ button: 0, preventDefault() { prevented++; }, stopPropagation() {} });
  assert.equal(prevented, 1); assert.equal(opened[0].message, dossier);
  buttons[0].onclick(); assert.equal(reloads, 1);
  buttons[1].onclick(); assert.equal(f.toast(), null);
  f.owner.observe(answer(live({ dossier }), 12)); assert.equal(f.toast(), null);
});

test('1131 cold open is quiet and a delayed observation cannot replace the pending release', () => {
  const f = fixture();
  f.owner.observe(answer(live(), 10)); assert.equal(f.toast(), null);
  f.owner.observe(answer(starting({ number: 365, started_ms: 3000 }), 11));
  for (const a of [answer(live(), 12), answer(live({ number: 365, live_ms: 4000, started_ms: 3000 }), 10),
    answer(live({ number: 0 }), 13), answer(live({ dossier: '<a>' }), 14)])
    assert.equal(f.owner.observe(a), false);
  assert.equal(f.owner.release.phase, 'starting');
  f.advance(3000); assert.ok(f.toast());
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
  assert.equal(link.textContent, 'Health · needs attention'); assert.equal(reads, 2);
});

test('1131 closing the page releases the shared wait and stale observations stay quiet', async () => {
  const f = fixture();
  f.owner.start(false, true); const ready = f.owner.gap.ready;
  f.owner.dispose(); assert.equal(await ready, false);
  f.owner.observe(answer(starting(), 10)); f.advance(3000); assert.equal(f.toast(), null);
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
