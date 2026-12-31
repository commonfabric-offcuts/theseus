import assert from 'node:assert/strict';
import test from 'node:test';
import { factDay, knowledgeData, visibleLinks, webAddress, wikiRows } from './src/knowledge-data.mjs';
import { additions } from './src/knowledge-write.mjs';

function context(api) {
  return { api, topicId: 'garden', workspaceId: 'w', signal: new AbortController().signal, bootstrap: {
    instance_id: 'test', actor: 'reader', authority: { authority_id: 'owner', authority_epoch: 1 },
    limits: { page_max: 10, media_name_utf8_bytes: 255, media_file_bytes: 4096 },
  } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const empty = { workspace_id: 'w', instance_id: 'test', topic_id: 'garden', items: [], next_cursor: null };

test('Wiki charts use literal progress and compare counts for unrelated or invalid values', () => {
  const rows = wikiRows({ name: 'Trees' }, [
    { subject: 'Apple', field: 'Owner', words: 'Mo' },
    { subject: 'Apple', field: 'Progress', value: '40%' },
    { subject: 'Oak', field: 'Humidity', words: '20%' },
    { field: 'Done', words: '220%' },
  ]);
  assert.deepEqual(rows.map(({ name, label, width }) => [name, label, width]),
    [['Apple', '40%', 40], ['Oak', '1 fact', 50], ['Trees', '1 fact', 50]]);
  assert.equal(rows[0].caption, 'Mo');
});

test('External links must be web addresses without credentials', () => {
  for (const url of ['file:///x', '/relative', 'javascript:void(0)', 'https://name:secret@example.org/'])
    assert.equal(webAddress(url), undefined);
  assert.equal(webAddress('https://example.org/flowers').hostname, 'example.org');
});

test('Each section pages on demand, keeps previous results on failure and retries the same window', async () => {
  const requests = [];
  const item = id => ({ owner_scope: { kind: 'topic', id: 'garden' }, id });
  const session = context({ async view(name, args) {
    if (name !== 'memory_items') return empty;
    requests.push(args);
    if (!args.cursor) return { ...empty, items: [item('a')], next_cursor: 'next' };
    if (requests.length === 2) return { ...empty, instance_id: 'elsewhere', items: [item('bad')] };
    return { ...empty, items: [item('a'), item('b')] };
  } });
  const { pages } = knowledgeData(session, () => true, () => {});
  await tick();
  assert.equal(requests.length, 1);
  pages.more();
  pages.more();
  await tick();
  assert.equal(pages.error, true);
  assert.deepEqual(pages.items.map(p => p.id), ['a']);
  pages.more();
  await tick();
  assert.equal(pages.error, false);
  assert.deepEqual(pages.items.map(p => p.id), ['a', 'b']);
  pages.more();
  assert.deepEqual(requests.map(a => a.cursor), [undefined, 'next', 'next']);
  assert(requests.every(a => a.limit <= 10 && a.owner_scope.id === 'garden'));
});

test('Closing the page retires queued reads and prevents late data from painting', async () => {
  let active = true, painted = 0, reads = 0;
  const session = context({ async view() { ++reads; await tick(); return empty; } });
  knowledgeData(session, () => active, () => ++painted);
  assert.equal(reads, 3);
  active = false;
  await tick();
  assert.equal(painted, 0);
  assert.equal(reads, 3);
});

test('An unconfirmed post can be retried only with its original operation in the same scope', async () => {
  const saved = [];
  const session = context({ async command(cmd) {
    saved.push(structuredClone(cmd));
    return { ...cmd, recorded: true, status: 'committed', instance_id: saved.length === 1 ? 'wrong' : 'test',
      result: { topic: { id: 'garden' }, message_id: 'added' } };
  } });
  const first = additions(session, () => true);
  const draft = { preset: { keeper: 'worker' }, values: { body: ' Has the garden been watered? ' } };
  await assert.rejects(first.submit('Ask', { keeper: 'worker', body: draft.values.body.trim() }, draft), /Unconfirmed/);
  assert.equal(saved[0].args.body, draft.values.body.trim());
  assert.equal(Object.hasOwn(saved[0], 'draft'), false);
  for (const other of [{ topicId: 'orchard' }, { bootstrap: { ...session.bootstrap, actor: 'elsewhere' } }])
    assert.equal(additions({ ...session, ...other }, () => true).pending(), undefined);
  const resumed = additions(session, () => true);
  assert.equal(resumed.pending().kind, 'Ask');
  assert.deepEqual(resumed.pending().draft, draft);
  await assert.rejects(resumed.submit('Page', {}), /earlier change/);
  await resumed.submit('Ask', {});
  assert.deepEqual(saved[0], saved[1]);
  assert.equal(first.pending(), undefined);
});

test('A failed local file read releases the topic for a new page after reopening', async () => {
  const sent = [];
  const session = context({ async command(cmd) {
    sent.push(cmd.kind);
    return { ...cmd, recorded: true, status: 'committed', result: { ...cmd.target, revision: 1 } };
  } });
  const file = new File(['map'], 'garden.txt');
  file.arrayBuffer = async () => { throw new DOMException('File unavailable.', 'NotReadableError'); };
  const first = additions(session, () => true);
  await assert.rejects(first.submit('File', { file }), { name: 'NotReadableError' });
  assert.deepEqual(sent, []);
  const resumed = additions(session, () => true);
  assert.equal(resumed.pending(), undefined);
  await resumed.submit('Page', { title: 'Map', body: 'Trees' });
  assert.deepEqual(sent, ['memory.create']);
});

test('A file locks during the read and reuses the entire begin request after a lost response', async () => {
  const sent = [];
  const session = context({ async command(cmd) {
    sent.push(structuredClone(cmd));
    if (sent.length === 1) throw Error('Lost response.');
    return { ...cmd, recorded: true, status: 'rejected' };
  } });
  const first = additions(session, () => true);
  const saving = first.submit('File', { file: new File(['map'], 'garden.txt') });
  await assert.rejects(first.submit('File', {}), /earlier change/);
  await assert.rejects(saving, /Lost response/);
  const resumed = additions(session, () => true);
  await assert.rejects(resumed.submit('Page', {}), /earlier change/);
  await assert.rejects(resumed.submit('File', {}), /refused/);
  assert.equal(sent[0].kind, 'media.begin');
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(resumed.pending(), undefined);
});

test('A recorded refusal releases the form, a changed authority cannot submit', async () => {
  let sent = 0;
  const session = context({ async command(cmd) {
    ++sent;
    return { ...cmd, recorded: true, status: 'rejected', error: { message: 'No longer available.' } };
  } });
  const writes = additions(session, () => true);
  await assert.rejects(writes.submit('Ask', { keeper: 'worker', body: 'Any news?' }), /No longer/);
  assert.equal(writes.pending(), undefined);
  session.bootstrap.authority.authority_epoch++;
  await assert.rejects(writes.submit('Wiki', { name: 'Garden' }), /changed/);
  assert.equal(sent, 1);
});

test('Outcome links rename or suppress matching previews, including equivalent URL spellings', () => {
  const url = 'https://example.org/', preview = { url }, renamed = { url, title: 'Dock', seq: 1, ms: 2 };
  const removed = { url: 'https://EXAMPLE.org', removed: true, seq: 2, ms: 2 };
  assert.deepEqual(visibleLinks([preview], [renamed]), [renamed]);
  assert.deepEqual(visibleLinks([preview], [removed, renamed]), []);
  assert.deepEqual(visibleLinks([preview], [renamed, removed]), []);
});

test('Reconfirming the reader releases queued sections without replaying completed ones', async () => {
  const reads = [];
  let active = true;
  const session = context({ async view(name) { reads.push(name); await tick(); return empty; } });
  const data = knowledgeData(session, () => active, () => {});
  active = false;
  await tick();
  await tick();
  assert.equal(reads.length, 3);
  active = true;
  data.resume();
  await tick();
  await tick();
  assert.deepEqual(reads, ['knowledge_wikis', 'memory_items', 'topic_files', 'workspace_links', 'topic_links']);
  assert.equal(data.links.busy, false);
  assert.equal(data.pages.error, true);
  data.pages.more();
  await tick();
  await tick();
  assert.equal(data.pages.error, false);
});

test('Fact days use the local calendar and only add a year for older dates', () => {
  const now = new Date(2026, 11, 31, 8).getTime();
  const day = n => factDay(new Date(2026, 11, n, 15).getTime(), now);
  assert.deepEqual([31, 30, 29, 24].map(day), ['Today', 'Yesterday', 'Tuesday', 'Dec 24']);
  assert.equal(factDay(new Date(2025, 11, 24).getTime(), now), 'Dec 24, 2025');
});
