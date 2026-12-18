import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicSharedLinks, sharedLinkKey, sharedLinkTarget } from '../web/topic-shared-links.mjs';

const row = (seq, root, url = 'https://claude.ai/artifact/sketch' + seq) => ({
  message_id: 'm' + seq, root_id: root, seq, author_id: 'fixture-author', sent_ms: 1000,
  title: 'Fixture sketch ' + seq, position: 0, url, kind: 'ARTIFACT', topic_first: true,
});

test('1353 ordinary web links keep the whole ordered snapshot alongside pull requests and previews', async () => {
  const rows = [
    { ...row(3, 'a', 'https://github.com/example/thing/pull/5'), kind: 'PR' },
    { ...row(2, 'a', 'https://example.org/docs'), kind: 'WEB' },
    { ...row(1, 'b', 'https://example.org/preview/one'), kind: 'PREVIEW' },
  ];
  const shared = new TopicSharedLinks({ topicId: 't1', limit: 10, current: () => true,
    read: async () => ({ topic_id: 't1', items: rows, next_cursor: null }), changed() {} });
  assert.deepEqual(await shared.start(), rows);
  assert.deepEqual(shared.dossiers.get('a'), rows.slice(0, 2));
  assert.equal(shared.error, null);
  shared.read = async () => ({ topic_id: 't1', items: [{ ...rows[1], kind: 'UNRECOGNIZED' }], next_cursor: null });
  await assert.rejects(shared.readPages(() => true), /Could not confirm a shared link/);
});

test('656 the rail and all covers use one complete ordered snapshot through bounded pages', async () => {
  const reads = [], rendered = [], first = row(51, 'a'), older = row(25, 'b');
  const shared = new TopicSharedLinks({ topicId: 't1', limit: 1, current: () => true,
    read: async args => {
      reads.push(args);
      return { topic_id: 't1', items: args.cursor ? [older] : [first], next_cursor: args.cursor ? null : [51, 0] };
    }, changed: () => rendered.push(shared.rows) });
  assert.deepEqual(await shared.load(), []);
  assert.equal(reads.length, 0, 'the link read waits for the first card');
  const firstView = shared.start(), railView = shared.load();
  assert.equal(firstView, railView);
  assert.deepEqual(await railView, [first, older]);
  assert.deepEqual(shared.dossiers.get('a'), [first]);
  assert.deepEqual(shared.dossiers.get('b'), [older]);
  assert.deepEqual(reads.map(read => read.cursor ?? null), [null, [51, 0]]);
  assert.deepEqual(rendered, [[first, older]]);
});

test('656 a message change supersedes a held read and publishes only the refreshed result', async () => {
  let resolve, reads = 0;
  const stale = new Promise(done => { resolve = done; });
  const old = row(51, 'a'), revised = row(52, 'a'), seen = [];
  const answer = item => ({ topic_id: 't1', items: [item], next_cursor: null });
  const shared = new TopicSharedLinks({ topicId: 't1', limit: 2, current: () => true,
    read: async () => ++reads === 1 ? stale : answer(revised), changed: () => seen.push(shared.rows) });
  const firstRead = shared.start(), refresh = shared.refresh();
  resolve(answer(old));
  assert.deepEqual(await refresh, [revised]);
  assert.deepEqual(await firstRead, [revised]);
  assert.deepEqual(seen, [[revised]]);
});

test('656 a refused refresh removes previously visible data and a retry reads the current topic again', async () => {
  let denied = false;
  const first = row(1, 'a');
  const shared = new TopicSharedLinks({ topicId: 't1', limit: 1, current: () => true,
    read: async () => {
      if (denied) throw Object.assign(Error('Reader removed'), { code: 'FORBIDDEN' });
      return { topic_id: 't1', items: [first], next_cursor: null };
    }, changed: () => {} });
  assert.deepEqual(await shared.start(), [first]);
  denied = true;
  assert.deepEqual(await shared.refresh(), []);
  assert.equal(shared.error.kind, 'forbidden');
  assert.equal(shared.dossiers.size, 0);
  denied = false;
  assert.deepEqual(await shared.retry(), [first]);
  assert.equal(shared.error, null);
});

test('656 only a Core-confirmed PAGE route replaces the raw address and preserves a named revision', () => {
  globalThis.location = new URL('https://theseus.test/');
  const url = 'https://outside.test/work?topic=t1&page=p1&revision=4';
  assert.equal(sharedLinkTarget({ kind: 'PAGE', url }).href, url);
  assert.equal(sharedLinkTarget({ kind: 'PAGE', url }).route, null);
  const target = sharedLinkTarget({ kind: 'PAGE', url: '?topic=t1&page=p1&revision=4', page_target: '?topic=t1&page=p1&revision=4' });
  assert.equal(target.route.page, 'p1');
  assert.equal(String(target.route.revision), '4');
});

test('656 a payload PAGE and an equivalent share have one key, with its revision kept', () => {
  globalThis.location = new URL('https://theseus.test/');
  const payload = { url: '?topic=t1&page=p1&revision=2' };
  const shared = { url: 'https://theseus.test/?page=p1&revision=2&topic=t1',
    page_target: '?topic=t1&page=p1&revision=2' };
  assert.equal(sharedLinkKey(payload), sharedLinkKey(shared));
  assert.notEqual(sharedLinkKey(payload), sharedLinkKey({ url: '?page=p1&topic=t1&revision=1' }));
  assert.notEqual(sharedLinkKey(payload), sharedLinkKey({ url: 'https://outside.test/?page=p1&revision=2&topic=t1' }));
});

test('656 a withdrawn source and its titles disappear while the replacement read is held', async () => {
  const source = row(51, 'a'), retained = row(48, 'b');
  const coverTitle = { ...row(50, 'b'), title_source_id: source.message_id };
  const railTitle = { ...row(49, 'c'), topic_title_source_id: source.message_id };
  const old = [source, coverTitle, railTitle, retained];
  let resolve, reads = 0;
  const held = new Promise(done => { resolve = done; });
  const answer = items => ({ topic_id: 't1', items, next_cursor: null });
  const shared = new TopicSharedLinks({ topicId: 't1', limit: 5, current: () => true,
    read: async () => [answer(old), held, answer([retained])][reads++], changed: () => {} });
  assert.deepEqual(await shared.start(), old);
  const firstRefresh = shared.refresh();
  const afterRemoval = shared.sourceRemoved(source.message_id);
  assert.deepEqual(shared.rows, [retained]);
  assert.deepEqual(shared.dossiers.get('b'), [retained]);
  resolve(answer(old));
  assert.deepEqual(await firstRefresh, [retained]);
  assert.deepEqual(await afterRemoval, [retained]);
  assert.deepEqual(await shared.sourceRemoved('another-topic'), [retained]);
  assert.equal(reads, 3, 'an unrelated terminal change leaves the settled topic snapshot alone');
});
