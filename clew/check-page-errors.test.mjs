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
  function replace(during, status = 200) {
    const document = request(page.url(), 'document');
    during?.();
    const response = respond(document, status);
    page.emit('framenavigated', main);
    return response;
  }
  page.reload = replace;
  return { page, visits, request, respond, replace,
    tick(ms) { time += ms; },
    error(error = split(view)) { page.emit('pageerror', error); },
    fail(row, errorText = 'cancelled') {
      row.failure = () => ({ errorText });
      page.emit('requestfailed', row);
    } };
}

test('a marked replacement covers duplicate rejections and reads begun while leaving', async () => {
  const { page, visits, request, replace, tick, error, fail } = fixture();
  const old = request(command);
  page.reload = () => replace(() => {
    tick(80); // The request-to-commit interval is not a fixed timer.
    fail(old);
    error(split(command));
    error(access(command));
    const late = request();
    error();
    fail(late);
    // WebKit can reject a fetch before sending it to the network.
    error(access(origin + '/api/other?token=private'));
  });
  await visits.reload();
  const trace = visits.trace();
  assert.deepEqual(trace.failures, []);
  assert.equal(trace.ignored.length, 4);
  assert.doesNotMatch(JSON.stringify(trace), /example|private|token/);
});

test('request and main-frame commit bound the exemption even in one clock tick', async () => {
  const { page, visits, request, fail, error, replace } = fixture();
  const read = request();
  page.reload = () => {
    error();
    const response = replace(() => {
      page.emit('framenavigated', {});
      fail(read);
      error();
    });
    error(); // The new document is already active, but reload has not resolved.
    return response;
  };
  await visits.reload();
  assert.equal(visits.failures().length, 2);
  assert.equal(visits.trace().ignored.length, 1);
});

test('a history event before replacement headers cannot commit the new document', async () => {
  const { page, visits, request, respond, tick, error } = fixture();
  page.reload = () => {
    const document = request(page.url(), 'document');
    page.emit('framenavigated', page.mainFrame()); // Outgoing page changed its history.
    error();
    tick(5);
    const response = respond(document, 200);
    error(); // Headers alone do not commit the replacement.
    page.emit('framenavigated', page.mainFrame());
    error();
    return response;
  };
  await visits.reload();
  const trace = visits.trace();
  assert.equal(trace.navigations[0].commit, 5);
  assert.equal(trace.ignored.length, 2);
  assert.equal(trace.failures.length, 1);
});

test('unmarked, failed, same-document and superseded navigations give no exemption', async () => {
  for (const which of ['unmarked', 'failed', 'uncommitted', 'same document', 'superseded', 'child']) {
    const { page, visits, request, respond, error, replace } = fixture();
    page.reload = () => {
      if (which === 'failed') return replace(error, 500);
      if (which === 'uncommitted') {
        const document = request(page.url(), 'document');
        error();
        return respond(document, 200);
      }
      if (which === 'same document') { error(); return null; }
      if (which === 'child') {
        const child = request(page.url(), 'document', () => ({}));
        error();
        return respond(child, 200);
      }
      if (which === 'superseded') {
        request(page.url(), 'document');
        error();
        return replace();
      }
      return replace(error);
    };
    if (which === 'unmarked') await page.reload();
    else await visits.reload();
    assert.equal(visits.failures().length, 1, which);
  }
});

test('only WebKit and the exact same-origin API rejection qualify', async () => {
  for (const which of ['chromium', 'port', 'protocol', 'path', 'lookalike', 'generic', 'frames', 'malformed']) {
    const { page, visits, request, fail, error, replace } = fixture(which === 'chromium' ? which : 'webkit');
    const url = ({ port: view.replace('1234', '1235'), protocol: view.replace('http:', 'https:'),
      path: origin + '/apiary/view', malformed: 'http://[/api/view' })[which] ?? view;
    if (which === 'frames') page.frames = () => [page.mainFrame(), {}];
    const row = request(url);
    page.reload = () => replace(() => {
      fail(row);
      error(({ generic: new TypeError('Load failed'), lookalike: new Error('extra ' + access(url).message) })[which] ?? access(url));
    });
    await visits.reload();
    assert.equal(visits.failures().length, 1, which);
    assert.doesNotMatch(JSON.stringify(visits.trace()), /example|private|token/);
  }
});

test('a refusal during replacement wins over cancellations, even when reported later', async () => {
  for (const status of [403, 500, null]) {
    const { page, request, respond, visits, replace, error, fail, tick } = fixture();
    const cancelled = request();
    let denied;
    page.reload = () => replace(() => {
      denied = request();
      fail(cancelled);
      error();
    });
    await visits.reload();
    tick(80);
    if (status) respond(denied, status);
    else fail(denied, 'access denied');
    const [failure] = visits.failures();
    assert.deepEqual(failure.requests.map(r => r.cancelled), [true, false]);
    assert.equal(failure.requests[1].status ?? null, status);
    assert.doesNotMatch(JSON.stringify(visits.trace()), /example|private|token|access denied/);
  }
});

test('a nearby refusal of a different request also prevents suppression', async () => {
  for (const url of [command, origin + '/files/report', 'https://example.org/api/view']) {
    const { page, visits, request, respond, replace, error } = fixture();
    page.reload = () => replace(() => {
      respond(request(url), 403);
      error();
    });
    await visits.reload();
    assert.equal(visits.failures()[0].requests[0].status, 403);
  }
});

test('a marked click follows the main document and ignores other responses', async () => {
  const { page, visits, request, respond, error } = fixture();
  const destination = origin + '/clew/?topic=next';
  page.waitForURL = url => assert.equal(url, destination);
  page.waitForResponse = match => new Promise(resolve => {
    page.on('response', response => { if (match(response)) resolve(response); });
  });
  const response = await visits.follow(destination, () => {
    respond(request(destination), 200);
    respond(request(destination, 'document', () => ({})), 200);
    const document = request(destination, 'document');
    error();
    respond(document, 200);
    page.emit('framenavigated', page.mainFrame());
    error();
  });
  assert.equal(response.request().resourceType(), 'document');
  assert.equal(visits.trace().ignored[0].document, 3);
  assert.equal(visits.failures().length, 1);
});

test('a streaming refusal vetoes the error until its body has finished and aged out', async () => {
  const { page, visits, request, tick, error, replace } = fixture();
  const denied = request();
  page.emit('response', { request: () => denied, status: () => 403 });
  tick(75);
  page.reload = () => replace(error);
  await visits.reload();
  assert.equal(visits.failures()[0].requests[0].status, 403);
  tick(80);
  page.emit('requestfinished', denied);
  assert.equal(visits.failures()[0].requests[0].status, 403);
  tick(60);
  await visits.reload();
  assert.equal(visits.failures().length, 1);
  assert.equal(visits.trace().ignored.length, 1);
});

test('a cancellation cannot excuse errors after a commit or on a later unmarked load', async () => {
  const { page, visits, request, replace, error, fail } = fixture();
  const old = request();
  page.reload = () => replace(() => { fail(old); error(); });
  await visits.reload();
  error();
  replace(error);
  await visits.reload();
  assert.equal(visits.trace().ignored.length, 2);
  assert.equal(visits.failures().length, 2);
});
