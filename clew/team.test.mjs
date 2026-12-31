import test from 'node:test';
import assert from 'node:assert/strict';
import { activityPage, fillAgentLines, teamHeading, teamRows } from './src/team-activity.mjs';
import { membershipChanges } from './src/team-change.mjs';

const now = new Date(2026, 2, 9, 12).getTime();
const person = (actor_id, kind = 'human') => ({ actor_id, kind, epoch: 1 });
const header = { topic: { id: 't', version: 9, reader_manages: true, asks: [
  { actor_id: 'me', by: 'bot' }, { actor_id: 'other', by: 'me' }, { actor_id: 'me', by: 'other', withheld: true },
] }, participants: [person('other'), person('bot', 'agent'), person('me')] };
const item = (seq, author_id, extra = {}) => ({ seq, author_id, id: 'id' + seq, topic_id: 't',
  sent_ms: now - 100 + seq, body: '**Line ' + seq + '**', ...extra });
const page = (items, next_cursor = null) => ({ topic_id: 't', relevant_versions: { topic: 9 },
  newest_seq: 10, membership_revision: 1, items, next_cursor });
const partial = () => activityPage(header, page([item(4,'other'), item(5,'me'), item(6,'bot', { whisper: true }),
  item(7,'bot', { removal: {} }), item(8,'bot', { withheld: true }), item(9,'bot', { withdrawal: {} })], 4), null, now);

test('topic activity puts you first, never infers a zero or counts inaccessible lines', () => {
  const rows = teamRows(header, partial(), 'me');
  assert.equal(teamHeading(rows), '2 people and 1 agent');
  assert.equal(teamHeading(rows.filter(r => r.name !== 'other')), 'You and 1 agent');
  assert.deepEqual(rows.map(r => [r.name, r.line?.text, r.today, r.asks]), [
    ['You', 'Line 5', '1+ here today', false], ['other', 'Line 4', '1+ here today', false], ['bot', undefined, '', true],
  ]);
});

test('a supplementary topic excerpt never leaks other topics or double counts an older page', () => {
  const state = partial();
  const cards = topic_id => ({items: [{ actor_id: 'bot', latest: [{ topic_id, message_id: 'id3',
    sent_ms: now - 97, excerpt: 'Line 3' }] }]});
  fillAgentLines(state, cards('elsewhere'), 't', ['bot']);
  assert.equal(state.rows.get('bot').line, undefined);
  fillAgentLines(state, cards('t'), 't', ['bot']);
  assert.equal(teamRows(header, state, 'me')[2].today, '1+ here today');
  const older = activityPage(header, page([item(1, 'other', { sent_ms: now - 86400000 }), item(2, 'bot'), item(3,'bot')]), state, now);
  assert.deepEqual(teamRows(header, older, 'me').map(row => row.today), ['1 here today', '1 here today', '2 here today']);
});

test('reject a crossed cursor, stale page, changed membership, wrong topic or calendar rollover', () => {
  const old = partial(), next = page([item(3, 'bot')]);
  for (const bad of [page([item(4,'bot')]), { ...next, next_cursor: 2 }, { ...next, newest_seq: 11 },
    { ...next, relevant_versions: { topic: 10 } }, { ...next, membership_revision: 2 }, page([item(3, 'bot', { topic_id: 'w' })])])
    assert.throws(() => activityPage(header, bad, old, now));
  assert.throws(() => activityPage(header, next, old, now + 86400000));
});

const bootstrap = { instance_id: 'test', actor: 'me', authority: { authority_id: 'a', authority_epoch: 1 } };
const changes = api => membershipChanges({ api, bootstrap, topicId: 't', signal: new AbortController().signal });
const committed = request => ({ instance_id: 'test', operation_id: request.operation_id, kind: request.kind,
  recorded: true, status: 'committed', result: { topic_id: 't', ...request.args, epoch: 3, version: 10 } });

test('check a lost receipt across visits using its original identity and revision', async () => {
  let saved;
  const api = { command: async request => {
    if (!saved) { saved = request; throw Error('lost'); }
    assert.deepEqual(request, saved);
    return committed(saved);
  }, view: async (name, args) => {
    assert.equal(name, 'operation');
    assert.equal(args.operation_id, saved.operation_id);
    return committed(saved);
  } };
  await assert.rejects(changes(api).change(header, 'new', true));
  assert.equal(saved.expected.topic_revision, 9);
  await assert.rejects(changes(api).change(header, 'someone', true));
  const result = await changes(api).change(header, 'new', true);
  assert.equal(result.epoch, 3);
  assert.equal(changes(api).outstanding(), undefined);
});

test('Undo is fenced by management, same epoch and current topic revision', async () => {
  let sent = 0;
  const api = { command: async request => {
    sent++;
    assert.equal(request.expected.topic_revision, 9);
    assert.deepEqual(request.args, { actor_id: 'bot', present: false });
    return committed(request);
  } };
  const action = changes(api);
  await assert.rejects(action.change(header, 'bot', true));
  await assert.rejects(action.change(header, 'bot', false, 0));
  await assert.rejects(action.change({ ...header, topic: { ...header.topic, reader_manages: false } }, 'bot', false, 1));
  assert.equal(sent, 0);
  await action.change(header, 'bot', false, 1);
  assert.equal(sent, 1);
});

test('rejected membership operations release only their own change, never a stale Undo', async () => {
  const requests = [];
  const api = { command: async request => {
    requests.push(request);
    if (requests.length === 1) return { ...committed(request), status: 'rejected', result: null,
      error: { code: 'REVISION_CONFLICT' } };
    if (requests.length === 2) return { ...committed(request), operation_id: 'not-the-request' };
    return committed(request);
  }, view: async () => null };
  const action = changes(api);
  await assert.rejects(action.change(header, 'new', true), /team changed/);
  assert.equal(action.outstanding(), undefined);
  await assert.rejects(action.change(header, 'new', true), /Missing receipt/);
  assert.notEqual(requests[0].operation_id, requests[1].operation_id);
  assert.deepEqual(action.outstanding(), { actor_id: 'new', present: true });
  await action.change(header, 'new', true);
  assert.deepEqual(requests[2], requests[1]);
  assert.equal(action.outstanding(), undefined);
});

test('private and withdrawn excerpts never affect the latest line or daily total', () => {
  const state = activityPage(header, page([item(1, 'bot'), item(2, 'bot', { private_to: 'me' }),
    item(3, 'bot', { withdrawal: { reason: 'retracted' } }), item(4, 'bot', { removal: { kind: 'unsent' } }),
    item(5, 'other', { whisper: true }), item(6, 'bot', { withheld: true })]), null, now);
  assert.equal(state.last, now - 99);
  const rows = teamRows(header, state, 'me');
  assert.equal(rows[1].today, '1 here today');
  assert.equal(rows[1].line.id, 'id1');
  assert.equal(rows[2].line, undefined);
  assert.equal(rows[2].today, '0 here today');
});
