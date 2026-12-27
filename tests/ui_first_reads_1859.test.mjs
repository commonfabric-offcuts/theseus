import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../web/api.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
const projections = [
  'actors', 'attention', 'changes', 'health_light', 'conversation', 'memory_items', 'workspace_members',
  'workspace_topics', 'workspace_counts', 'topic_open_dossiers', 'topic_open_dossiers_by_tag',
  'outline_star_pages', 'dossier_topic_tags', 'topic_dossier_counts', 'people', 'coming_up',
  'topic_links', 'for_you', 'colors', 'capabilities', 'topic_pulse', 'wakes', 'stars', 'topic_pins', 'topic_unread',
];
function fixture() {
  const sent = [];
  const api = new Api('session', async (path, init) => {
    const name = path === '/api/view' ? JSON.parse(init.body).name : path;
    sent.push(name);
    return Response.json({ name });
  });
  return { api, sent };
}

test('1859 optional rails and dossier pages yield to bootstrap, the opening and a direct transcript', async () => {
  const { api, sent } = fixture();
  const hold = api.holdOpeningReads();
  const views = projections.map((name, index) =>
    api.view(name, {}, { readClass: index % 2 ? 'foreground' : 'background' }));
  views.push(api.view('topic_messages', { topic_id: 'garden', dossier_id: 'shed' }));
  await turn();
  assert.deepEqual(sent, []);
  await Promise.all([api.bootstrap(), api.view('topic_opening'), api.view('topic_messages', { audience: 'all' })]);
  assert.deepEqual(sent.sort(), ['/api/bootstrap', 'topic_messages', 'topic_opening']);
  sent.length = 0;
  hold.finish(true);
  await Promise.all(views);
  assert.deepEqual(sent.sort(), [...projections, 'topic_messages'].sort());
});

test('1859 cancelling the old visit drops its pending rail reads even during a second hold', async () => {
  const { api, sent } = fixture();
  const source = api.holdOpeningReads();
  const read = api.view('topic_open_dossiers');
  const next = api.holdOpeningReads();
  source.finish(true);
  await turn();
  assert.deepEqual(sent, []);
  next.finish(false);
  await assert.rejects(read, { name: 'AbortError' });
  assert.deepEqual(sent, []);
});

test('1859 late work rechecks ownership and coalesces matching attention reads', async () => {
  const { api, sent } = fixture();
  const hold = api.holdOpeningReads();
  let current = true;
  const unused = api.view('workspace_counts', {}, { whileBusy: () => current });
  const attention = [api.view('attention'), api.view('attention')];
  current = false;
  hold.finish(true);
  await assert.rejects(unused, { name: 'AbortError' });
  await Promise.all(attention);
  assert.deepEqual(sent, ['attention']);
});

for (const [readClass, slots] of [['foreground', 4], ['background', 3]]) {
  test(`1859 a queued ${readClass} read rechecks the hold without taking a slot`, async () => {
    const sent = [], releases = [];
    const api = new Api('session', async (_path, init) => {
      const { name } = JSON.parse(init.body);
      sent.push(name);
      if (name === 'source') await new Promise(resolve => releases.push(resolve));
      return Response.json({ name });
    });
    const initial = Array.from({ length: slots }, (_, index) => api.view('source', { id: index }, { readClass }));
    await turn();
    assert.equal(releases.length, slots);
    const calendar = api.view('coming_up', {}, { readClass });
    const hold = api.holdOpeningReads();
    const opening = api.view('topic_opening', {}, { readClass });
    releases.shift()();
    try {
      await turn();
      assert.deepEqual(sent.slice(slots), ['topic_opening']);
    } finally {
      hold.finish(true);
      for (const release of releases) release();
      await Promise.all([...initial, calendar, opening]);
    }
    assert.equal(sent.at(-1), 'coming_up');
  });
}

test('1859 only background lookups wait for the paint when their foreground counterparts can authorize a landing', async () => {
  const { api, sent } = fixture();
  const hold = api.holdOpeningReads();
  const names = ['source', 'workspace', 'stack_positions', 'id_links', 'topic', 'reply_destination'];
  const optional = names.map(name => api.view(name, {}, { readClass: 'background' }));
  await Promise.all(names.map(name => api.view(name, {}, { readClass: 'foreground' })));
  assert.deepEqual(sent.sort(), [...names].sort());
  hold.finish(true);
  await Promise.all(optional);
  assert.deepEqual(sent.sort(), [...names, ...names].sort());
});

test('1859 visible thumbnails wait for paint but a requested attachment opens immediately', async () => {
  const { api, sent } = fixture();
  api.readMedia = async (_, attachment) => sent.push(attachment.id);
  const hold = api.holdOpeningReads();
  const thumb = api.media('instance', { id: 'preview' }, null, { readClass: 'background' });
  const gone = api.media('instance', { id: 'removed' }, null, { readClass: 'background', whileBusy: () => false });
  await api.media('instance', { id: 'opened' });
  assert.deepEqual(sent, ['opened']);
  hold.finish(true);
  await assert.rejects(gone, { name: 'AbortError' });
  await thumb;
  assert.deepEqual(sent, ['opened', 'preview']);
});

test('1859 a cancelled page never sends a queued thumbnail, even during an identity check', async () => {
  const { api, sent } = fixture();
  api.peopleChecking = true;
  const thumb = api.media('instance', { id: 'private' }, null, { readClass: 'background' });
  const hold = api.holdOpeningReads();
  api.peopleChecking = false;
  await turn();
  assert.deepEqual(sent, []);
  hold.finish(false);
  await assert.rejects(thumb, { name: 'AbortError' });
  assert.deepEqual(sent, []);
});

test('1859 cancelling before the identity check ends drops the thumbnail but keeps a direct open', async () => {
  const { api, sent } = fixture();
  api.readMedia = async (_, attachment) => sent.push(attachment.id);
  const hold = api.holdOpeningReads();
  api.peopleChecking = true;
  const thumb = api.media('instance', { id: 'stale' }, null, { readClass: 'background' });
  const direct = api.media('instance', { id: 'opened' });
  hold.finish(false);
  api.peopleChecking = false;
  await assert.rejects(thumb, { name: 'AbortError' });
  await direct;
  assert.deepEqual(sent, ['opened']);
});

test('1859 link names can reuse loaded outline rows, including folders and outcome conversations, only for their reader', async () => {
  const { OutlineRail } = await import('../web/outline-rail.mjs');
  const rail = (id, title) => ({ lists: [{ pages: { started: true, loaded: new Map([[id, { title }]]) } }], pages: {} });
  const folder = rail('filed', 'Ferns');
  const outcome = { id: 'w', item: { title: 'Garden', conversation_id: 'conversation' }, rail: rail('listed', 'Shifts'),
    folders: { rows: new Map([['row', { rail: folder }]]) } };
  const reader = { actor: 'jane', instance_id: 'here' };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    bootstrap: reader, sessionFenced: () => false, outcomes: new Map([['w', outcome]]), pages: { loaded: new Map([['w', outcome.item]]) },
  });
  assert.equal(outline.listedTopicName('conversation', reader), 'Garden');
  assert.equal(outline.listedTopicName('listed', reader), 'Shifts');
  assert.equal(outline.listedTopicName('filed', reader), 'Ferns');
  assert.equal(outline.listedTopicName('missing', reader), null);
  assert.equal(outline.listedTopicName('listed', { ...reader, actor: 'tom' }), null);
  assert.equal(outline.listedTopicName('filed', { ...reader, instance_id: 'there' }), null);
  folder.denied = true;
  assert.equal(outline.listedTopicName('filed', reader), null);
  outcome.rail.denied = true;
  assert.equal(outline.listedTopicName('conversation', reader), null);
  outcome.rail.denied = false;
  outline.sessionFenced = () => true;
  assert.equal(outline.listedTopicName('listed', reader), null);
});
