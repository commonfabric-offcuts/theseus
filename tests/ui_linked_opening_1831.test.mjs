import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { Shell } from '../web/in-place-navigation.mjs';

test('1831 a refused message on a delayed build stays unnamed on timeout, Send and reconnect', async () => {
  const doc = miniDocument(), shell = Object.create(Shell.prototype);
  doc.getElementById = doc.byId;
  doc.documentElement = doc.byId('html');
  doc.byId('outline').querySelectorAll = () => [];
  const build = Promise.withResolvers(), destination = Promise.withResolvers();
  const status = doc.byId('topic-switch-status'), warning = doc.byId('topic-reconnecting');
  const way = { keepSource: true, target: { kind: 'topic', id: 't', message: 'm', land: 'dossier' }, title: 'Private name' };
  let refused;
  Object.assign(shell, { doc, build: 'b', page: { refused: error => { refused = error; } },
    stay() {}, waitForBuild: () => build.promise, prepareOpening() {
      this.opening = { bootstrap: Promise.resolve({}), binding: {} };
      return destination.promise;
    } });
  const move = shell.checkMove(way);
  try {
    assert.equal(shell.pausesSend(), true);
    assert.equal(status.textContent, 'Opening topic…');
    shell.reconnectingTo(way);
    assert.doesNotMatch(warning.textContent, /Private name/);
    shell.reconnecting(false);
    destination.reject(Object.assign(Error('No readable source'), { code: 'FORBIDDEN' }));
    await new Promise(resolve => setTimeout(resolve, 525));
    assert.equal(status.hidden, false);
    assert.equal(status.textContent, 'Opening topic…');
    assert.equal(shell.pausesSend(), true);
    assert.equal(status.textContent, 'Opening topic…');
    // A queued move can reconnect before it has reached checkMove itself.
    shell.reconnectingTo({ go: way.target, title: 'Private name' });
    assert.equal(warning.hidden, false);
    assert.doesNotMatch(warning.textContent, /Private name/);
    shell.reconnecting(false);
    assert.doesNotMatch(warning.textContent, /Private name/);
  } finally {
    destination.reject(Object.assign(Error('No readable source'), { code: 'FORBIDDEN' }));
    build.resolve('b');
    await move;
  }
  assert.equal(refused?.code, 'FORBIDDEN');
  assert.equal(status.hidden, true);
});
