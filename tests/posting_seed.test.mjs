import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fixtureControl } from './fixture_control.mjs';
import { pieceTopic, seedAsk, seedIncoming, seedMessage } from './posting_seed.mjs';
import { readingSeed } from './topic_reading_native.mjs';

const actor = 'fixture-person';
const request = { method: 'agent_message', operation_id: 'seed', body: 'A browser fixture.' };
const capture = data => data;

test('reading setup resolves aliases before choosing a basis and keeps the actual sender', async () => {
  const posts = [];
  const seed = readingSeed(data => {
    if (data.method === 'navigation_topics') return;
    posts.push(data);
    return { result: { message_id: 'posted-' + posts.length } };
  });
  const ids = await seed('reading-topic', [
    ['root', { sender: 'aim-core', join: true, body: 'Separate topic message.' }],
    ['mine', { sender: 'person', reply_to: 'root', body: 'My reply.' }],
    ['agent', { sender: 'aim-ux', reply_to: 'mine', body: 'An answer.' }],
  ]);
  assert.ok(posts[0].divergence_reason);
  assert.equal(posts[0].reply_without_quote, undefined);
  assert.equal(posts[1].reply_to, ids.root);
  assert.equal(posts[1].reply_without_quote, undefined);
  assert.equal(posts[2].reply_to, ids.mine);
  assert.ok(posts[2].reply_without_quote);
  assert.equal(posts[2].divergence_reason, undefined);
});

test('drafts default to replies, whole-topic posts use nested fields, explicit values survive', () => {
  assert.ok(seedMessage(capture, request).reply_without_quote);
  assert.ok(seedMessage(capture, { ...request, topic_id: 't1' }).reply_without_quote);
  const elsewhere = seedMessage(capture, { ...request, topic_id: 'elsewhere' });
  assert.ok(elsewhere.divergence_reason);
  assert.equal(elsewhere.reply_without_quote, undefined);
  const root = seedMessage(capture, { ...request, whole_topic: true });
  assert.ok(root.post_args.divergence_reason);
  assert.equal(root.divergence_reason, undefined);
  const post_args = { reply_to: 'm', reply_passage: { start: 0, end: 10 }, exchange: 'Review' };
  assert.deepEqual(seedMessage(capture, { ...request, whole_topic: true, post_args }).post_args, post_args);
  for (const fields of [
    { source: 'topic', divergence_reason: '' }, { reply_to: 'm', reply_without_quote: '' },
    { reply_passage: null, reply_without_quote: 'Conflicting fields.' }, { refusable: true },
    { unsent: true }, { sender: actor }, { sender: 'fixture-other-person' }, { sender: 'p-' + '1'.repeat(32) },
  ]) {
    const fixture = { ...request, ...fields };
    assert.deepEqual(seedMessage(capture, fixture), fixture);
  }
});

test('long samples keep their text and explicit reply, media stays on the draft path', () => {
  const sample = { ...request, body: 'text '.repeat(150), addressees: [actor], reply_to: 'm' };
  const sent = seedMessage(capture, sample);
  assert.equal(sent.body, sample.body);
  assert.equal(sent.post_args.reply_to, 'm');
  assert.ok(sent.post_args.long_reason && sent.post_args.reply_without_quote);
  const media = seedMessage(capture, { ...sample, attachments: [{ name: 'sample.txt', text: 'Example' }] });
  assert.equal(media.whole_topic, undefined);
  assert.equal(media.attachments[0].name, 'sample.txt');
  for (const field of ['exchange', 'no_exchange', 'continues', 'ask_wait', 'go_ahead', 'blocks', 'subjects']) {
    const draft = { ...sample, [field]: 'explicit' };
    assert.deepEqual(seedMessage(capture, draft), { ...draft, reply_without_quote: sent.post_args.reply_without_quote });
  }
});

test('a choice Ask names the recipient, root, options and default', () => {
  const ask = seedAsk(capture, { operation_id: 'ask', body: 'Which day?', reply_to: 'm' }, actor, ['Monday', 'Tuesday']);
  assert.equal(ask.post_args.intent, 'ask');
  assert.ok(ask.post_args.reply_without_quote);
  assert.deepEqual(ask.post_args.ask_wait, { root_id: 'm', cover_revision: 0, questions: [
    { actor_id: actor, text: 'Which day?', options: ['Monday', 'Tuesday'], default: 'Monday', reason: null }
  ] });
});

test('incoming messages precede Notebook records and retain separate ids across bursts', async () => {
  const sent = [];
  const control = data => {
    sent.push(data);
    return data.method === 'seed' ? { item_ids: ['item'], message_ids: [] } : { result: { message_id: data.operation_id } };
  };
  const batch = { method: 'seed', messages: 2, memory_items: 1, source: 'topic', topic_id: 'here' };
  const first = await seedIncoming(control, batch), second = await seedIncoming(control, batch);
  assert.equal(new Set([...first.message_ids, ...second.message_ids]).size, 4);
  assert.deepEqual(first.item_ids, ['item']);
  assert.ok(sent[0].divergence_reason && sent[1].divergence_reason);
  assert.equal(sent[1].body, 'Incoming fixture message 1');
  assert.deepEqual(sent[2], { method: 'seed', memory_items: 1, source: 'topic', topic_id: 'here' });
});

test('real Core refuses the four stale setups and accepts their replacements', async () => {
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness'],
    { cwd: new URL('..', import.meta.url) });
  const { control, exit, errors } = fixtureControl(child);
  try {
    const facts = await control({ method: 'ready' });
    const post = { ...request, topic_id: 't1', whole_topic: true };
    await assert.rejects(control({ ...post, operation_id: 'old-root' }), /DIVERGENCE_REASON_REQUIRED/);
    const root = await seedMessage(control, post);
    assert.equal(root.status, 'committed');
    const reply = { ...post, post_args: { reply_to: root.result.message_id } };
    await assert.rejects(control({ ...reply, operation_id: 'old-reply' }), /REPLY_PASSAGE_REQUIRED/);
    assert.equal((await seedMessage(control, { ...reply, operation_id: 'new-reply' })).status, 'committed');

    const ask = { ...post, body: 'Which day?' };
    await assert.rejects(control({ ...ask, operation_id: 'old-ask', post_args: {
      divergence_reason: 'Pick a separate meeting date.', intent: 'ask', addressees: [facts.actor],
    } }), /CHOICES_NEEDED/);
    assert.equal((await seedAsk(control, { ...ask, operation_id: 'new-ask' }, facts.actor, ['Monday', 'Tuesday'])).status, 'committed');

    const pipeline = (operation_id, kind, args) => control({ method: 'pipeline', operation_id, kind,
      target: { workspace_id: 'w1' }, args });
    await pipeline('enable', 'pipeline.configure', { enabled: true });
    await pipeline('stages', 'pipeline.stages_set', { stages: [{ stage_id: 'build', name: 'Build' }] });
    const { result: { number } } = await pipeline('add', 'pipeline.item_add',
      { title: 'Test piece', section: 'now', size: 'small', sources: [{ note: 'Fixture setup' }] });
    const start = (id, topic_id) => pipeline(id, 'pipeline.piece_start', { numbers: [number], topic_id, stage_id: 'build' });
    await assert.rejects(start('old-piece', 't1'), /PERSON_TOPIC/);
    const topic = await pieceTopic(control, facts, 'test-build', 'Build this piece');
    assert.equal((await start('new-piece', topic)).status, 'committed');
  } finally {
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
});
