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
  const { panel, requests } = fixture();
  await firstPage(panel, requests);
  const more = panel.load(true), stale = requests.shift();
  const refresh = panel.load();
  requests.shift().resolve(page([tag('Seed', 2)], freshCursor));
  await Promise.resolve();
  assert.equal(requests.length, 1);
  requests.shift().reject(Error('Continuation unavailable'));
  assert.equal(await refresh, false);
  assert.match(panel.status.textContent, /Couldn’t load more tags/);
  assert.equal(panel.status.hidden, false);
  assert.equal(panel.more.getAttribute('aria-disabled'), null);
  assert.deepEqual(keys(panel), ['seed']);

  const again = panel.load(true);
  requests.shift().resolve(page([tag('Added on retry')]));
  assert.equal(await again, true);
  assert.deepEqual(keys(panel), ['seed', 'added on retry']);
  assert.equal(panel.status.hidden, true);
  stale.resolve(page([tag('Stale tag')]));
  await more;
});
