import assert from 'node:assert/strict';
import test from 'node:test';
import { OutcomeTags } from '../web/outcome-tags.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const tag = (name, count = 1) => ({ key: name.toLowerCase(), name, dossier_count: count });
const page = (items, next_cursor = null) => ({ items, next_cursor });
const oldCursor = [2, 'seed'], freshCursor = [3, 'seed'];
const keys = panel => [...panel.items.keys()];

function fixture() {
  const doc = miniDocument(), host = doc.byId('outcome-aside'), requests = [];
  host.ownerDocument = doc;
  const anchor = doc.createElement('section');
  host.append(anchor);
  const panel = new OutcomeTags({ host, anchor, current: () => true, open: () => {},
    read: cursor => new Promise((resolve, reject) => { requests.push({ cursor, resolve, reject }); }),
  });
  return { panel, requests, doc };
}

async function firstPage(panel, requests) {
  const initial = panel.load();
  requests.shift().resolve(page([tag('Seed')], oldCursor));
  await initial;
}

test('a live refresh carries a pending More tags press onto the refreshed cursor', async () => {
  const { panel, requests, doc } = fixture();
  await firstPage(panel, requests);
  panel.more.focus();
  const more = panel.load(true), stale = requests.shift();
  assert.deepEqual(stale.cursor, oldCursor);

  const refresh = panel.load(), first = requests.shift();
  assert.equal(first.cursor, null);
  first.resolve(page([tag('New first tag'), tag('Seed', 2)], freshCursor));
  await Promise.resolve();
  assert.equal(requests.length, 1, 'the single press still requests another page after refresh');
  const continuation = requests.shift();
  assert.deepEqual(continuation.cursor, freshCursor);
  continuation.resolve(page([tag('First additional tag'), tag('Last additional tag')]));
  assert.equal(await refresh, true);
  assert.deepEqual(keys(panel), ['new first tag', 'seed', 'first additional tag', 'last additional tag']);
  assert.equal(panel.items.get('seed').dossier_count, 2);
  assert.equal(doc.activeElement, panel.rows.get('first additional tag').button);
  assert.equal(panel.more.hidden, true);

  stale.resolve(page([tag('Stale tag')]));
  await more;
  assert.equal(panel.items.has('stale tag'), false);
});

test('a failed replacement continuation reports the failed press and allows More tags again', async () => {
  const { panel, requests, doc } = fixture();
  const names = Array.from({ length: 38 }, (_, index) => tag('Tag ' + String(index).padStart(2, '0')));
  const oldBoundary = [2, 'tag 09'], refreshedBoundary = [2, 'tag 10'], nextBoundary = [2, 'tag 34'];
  const initial = panel.load();
  requests.shift().resolve(page(names.slice(0, 10), oldBoundary));
  await initial;

  panel.more.focus();
  const more = panel.load(true), stale = requests.shift();
  assert.deepEqual(stale.cursor, oldBoundary);
  const refresh = panel.load();
  requests.shift().resolve(page(names.slice(1, 11), refreshedBoundary));
  await Promise.resolve();
  const replacement = requests.shift();
  assert.deepEqual(replacement.cursor, refreshedBoundary);
  replacement.reject(Error('Continuation unavailable'));
  assert.equal(await refresh, false);
  assert.match(panel.status.textContent, /Couldn’t load more tags/);
  assert.equal(panel.status.hidden, false);
  assert.equal(panel.more.getAttribute('aria-disabled'), null);

  const again = panel.load(true);
  const first = requests.shift();
  assert.equal(first.cursor, null, 'retry rebuilds after an incomplete refresh');
  first.resolve(page(names.slice(1, 11), refreshedBoundary));
  await Promise.resolve();
  const continuation = requests.shift();
  assert.deepEqual(continuation.cursor, refreshedBoundary);
  continuation.resolve(page(names.slice(11, 35), nextBoundary));
  assert.equal(await again, true);
  assert.deepEqual(keys(panel), names.slice(1, 35).map(item => item.key));
  assert.deepEqual(panel.cursor, nextBoundary);
  assert.equal(doc.activeElement, panel.rows.get('tag 11').button);
  assert.equal(panel.status.hidden, true);
  stale.resolve(page(names.slice(10, 34), [2, 'tag 33']));
  await more;
  assert.deepEqual(keys(panel), names.slice(1, 35).map(item => item.key));
});

test('a failed append without a refresh can retry from its existing cursor', async () => {
  const { panel, requests } = fixture();
  await firstPage(panel, requests);
  const more = panel.load(true);
  requests.shift().reject(Error('Continuation unavailable'));
  assert.equal(await more, false);
  const retry = panel.load(true), continuation = requests.shift();
  assert.deepEqual(continuation.cursor, oldCursor);
  continuation.resolve(page([tag('Added on retry')]));
  assert.equal(await retry, true);
  assert.deepEqual(keys(panel), ['seed', 'added on retry']);
});
