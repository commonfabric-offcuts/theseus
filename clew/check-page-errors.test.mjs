import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { watchPage } from './check-page-errors.mjs';

const origin = 'http://example.test:1234';
const view = origin + '/api/view?token=private';
const command = origin + '/api/command';
const access = url => new Error('Fetch API cannot load ' + url + ' due to access control checks.');
const split = url => Object.assign(new Error(url.slice('http:/'.length) + ' due to access control checks.'),
  { name: 'Fetch API cannot load http' });

// Replay WebKit events in either order, independent of the machine's load.
function fixture(engine = 'webkit') {
  let time = 0;
  const main = {};
  const page = Object.assign(new EventEmitter(), {
    context: () => ({ browser: () => ({ browserType: () => ({ name: () => engine }) }) }),
    url: () => origin + '/clew/?topic=private',
    mainFrame: () => main, frames: () => [main],
  });
  const visits = watchPage(page, () => time);
  function request(url = view, type = 'fetch', frame = page.mainFrame) {
    const row = { url: () => url, method: () => 'POST', resourceType: () => type,
      frame, serviceWorker: () => null };
    page.emit('request', row);
    return row;
  }
  function respond(row, status) {
    const response = { request: () => row, status: () => status, ok: () => status === 200 };
    page.emit('response', response);
    page.emit('requestfinished', row);
    return response;
  }
  page.reload = () => respond(request(page.url(), 'document'), 200);
  return { page, visits, request, respond,
    tick(ms) { time += ms; },
    error(error = split(view)) { page.emit('pageerror', error); },
    fail(row, errorText = 'cancelled') {
      row.failure = () => ({ errorText });
      page.emit('requestfailed', row);
    } };
}

test('only the cancelled command qualifies alongside two unexplained view errors', async () => {
  const { visits, request, respond, tick, error, fail } = fixture();
  respond(request(), 200);
  const row = request(command);
  tick(34);
  await visits.reload();
  tick(2);
  fail(row);
  tick(1);
  error(split(command));
  error(split(view));
  error(access(view));
  const trace = visits.trace();
  assert.deepEqual(trace.ignored.map(r => r.request.id), [2]);
  assert.deepEqual(visits.failures().map(f => f.requests[0].status), [200, 200]);
  assert.doesNotMatch(JSON.stringify(trace), /example|private|token/);
});

test('one exact cancellation can explain only one error even when pageerror comes first', async () => {
  const { request, visits, error, fail, tick } = fixture();
  const row = request();
  await visits.reload();
  tick(2);
  error(access(view));
  assert.equal(visits.failures().length, 1);
  tick(1);
  fail(row);
  assert.deepEqual(visits.failures(), []);
  error();
  assert.equal(visits.failures().length, 1);
  assert.equal(visits.trace().ignored.length, 1);
});

test('late, early, unmarked, failed and same-document navigations give no exemption', async () => {
  for (const when of ['late error', 'late failure', 'early', 'unmarked', 'failed', 'same document']) {
    const { page, request, respond, visits, tick, error, fail } = fixture();
    const row = request();
    if (when === 'early') { fail(row); tick(1); }
    if (when === 'failed') page.reload = () => respond(request(page.url(), 'document'), 500);
    if (when === 'same document') page.reload = () => null;
    if (when === 'unmarked') await page.reload();
    else await visits.reload();
    if (when === 'late failure') tick(51);
    if (when !== 'early') fail(row);
    if (when === 'late error') tick(51);
    error();
    assert.equal(visits.failures().length, 1, when);
  }
});

test('keep wrong engine, URL, frame, type, document and generic script errors', async () => {
  for (const which of ['chromium', 'port', 'query', 'path', 'cross-origin', 'child', 'unknown',
    'image', 'new document', 'generic', 'lookalike']) {
    const { visits, request, error, fail } = fixture(which === 'chromium' ? which : 'webkit');
    const url = which === 'cross-origin' ? view.replace('http:', 'https:') : view;
    const frame = { child: () => ({}), unknown: () => { throw new Error('no frame'); } }[which];
    if (which === 'new document') await visits.reload();
    const row = request(url, which === 'image' ? 'image' : 'fetch', frame);
    if (which !== 'new document') await visits.reload();
    fail(row);
    error(({ port: access(view.replace('1234', '1235')), query: access(view + '2'), path: access(command),
      generic: new TypeError('Load failed'), lookalike: new Error('extra ' + access(view).message) })[which] ?? access(url));
    assert.equal(visits.failures().length, 1, which);
  }
});

test('a refusal remains visible even alongside a cancellation of the same URL', async () => {
  for (const status of [403, null]) {
    const { request, respond, visits, error, fail } = fixture();
    const denied = request(), cancelled = request();
    await visits.reload();
    fail(cancelled);
    error();
    if (status) respond(denied, status);
    else fail(denied, 'access denied');
    const [failure] = visits.failures();
    assert.deepEqual(failure.requests.map(r => r.cancelled), [false, true]);
    assert.equal(failure.requests[0].status ?? null, status);
  }
});

test('a previous reload cannot excuse a later error or a new request', async () => {
  const { visits, request, tick, fail, error } = fixture();
  for (let i = 0; i < 20; i++) {
    const row = request();
    await visits.reload();
    tick(2);
    fail(row);
    tick(1);
    error();
    assert.deepEqual(visits.failures(), []);
    assert.equal(visits.trace().ignored.length, i + 1);
  }
  tick(51);
  error();
  assert.equal(visits.failures().length, 1);
});

test('a refusal with a streaming response already counts before its body finishes', async () => {
  const { page, visits, request, tick, fail, error } = fixture();
  const denied = request(), cancelled = request();
  await visits.reload();
  tick(2);
  page.emit('response', { request: () => denied, status: () => 403 });
  fail(cancelled);
  error();
  assert.equal(visits.failures()[0].requests[0].status, 403);
});

test('a cancellation belongs only to the document being replaced, even across rapid reloads', async () => {
  for (const delay of [10, 90]) {
    const { visits, request, tick, fail, error } = fixture();
    const old = request();
    await visits.reload();
    tick(delay);
    const outgoing = request(command);
    await visits.reload();
    tick(2);
    fail(old);
    error();
    fail(outgoing);
    error(access(command));
    assert.deepEqual(visits.trace().ignored.map(row => row.request.endpoint), ['/api/command']);
    assert.equal(visits.failures().length, 1);
  }
});

test('a streaming refusal still vetoes a matching error until its body has finished', async () => {
  const { page, visits, request, tick, fail, error } = fixture();
  const denied = request();
  page.emit('response', { request: () => denied, status: () => 403 });
  tick(75);
  const row = request();
  await visits.reload();
  fail(row);
  error();
  assert.equal(visits.failures()[0]?.requests[0].status, 403);
  tick(80);
  page.emit('requestfinished', denied);
  assert.equal(visits.failures()[0]?.requests[0].status, 403);
  tick(60);
  const next = request();
  await visits.reload();
  fail(next);
  error();
  assert.equal(visits.failures().length, 1);
  assert.equal(visits.trace().ignored.length, 1);
});

test('even a rapid document change separates an error and its cancellation', async () => {
  for (const cancelFirst of [true, false]) {
    const { visits, request, tick, fail, error } = fixture();
    const row = request();
    await visits.reload();
    if (cancelFirst) fail(row);
    else error();
    tick(5);
    await visits.reload();
    if (cancelFirst) error();
    else fail(row);
    assert.equal(visits.failures().length, 1);
  }
});
