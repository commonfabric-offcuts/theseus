import assert from 'node:assert/strict';
import test from 'node:test';
import { WikiProposed } from '../web/wiki-proposed.mjs';

const facts = (count, start = 0) => Array.from({ length: count },
  (_, i) => ({ fact_id: 'f' + (start + i), fact_revision: 2 }));
const rejected = { status: 'rejected', recorded: true, error: { code: 'FIELD_OCCUPIED', message: 'Field taken.' } };

function setup() {
  const sent = [], notices = [];
  const queue = Object.assign(Object.create(WikiProposed.prototype), {
    wikiId: 'w', pendingKey: 'w', pendingActions: new Map(), selected: new Map(),
    current: () => true, wikiCurrent: () => true, updateControls() {}, refreshes: 0,
    async changed() { this.refreshes++; },
    doc: { defaultView: { crypto } },
    envelope: command => ({ ...command, instance_id: 'instance' }),
    notice(words, undo, label) { notices.push({ words, undo, label }); },
    async send(request) {
      sent.push(request);
      const batch = request.args.facts ?? [];
      const result = { facts: batch.slice(1), moved: batch.slice(0, 1) };
      const { kind, operation_id, instance_id } = request;
      return { kind, operation_id, instance_id, status: 'committed', recorded: true, result,
        ...this.interrupt?.(sent.length) };
    },
  });
  return { queue, sent, notices };
}

test('a lost second record receipt retries the same operation, then Undo runs backwards and counts facts', async () => {
  const { queue, sent, notices } = setup();
  queue.interrupt = n => [2, 5].includes(n) ? { operation_id: 'unrelated' } : null;
  queue.start('record', facts(32));
  await queue.pendingActions.get('w')?.flight;
  assert.deepEqual(sent.map(r => r.args.facts.length), [25, 7]);
  assert.equal(notices.length, 0);
  await queue.save();
  assert.equal(sent[2].operation_id, sent[1].operation_id);
  assert.deepEqual(sent[0].args.facts.concat(sent[2].args.facts), facts(32));
  assert.equal(notices[0].words, 'Recorded 32 facts');
  await notices[0].undo();
  assert.deepEqual(sent.slice(3).map(r => r.target.operation_id), [sent[1].operation_id, sent[0].operation_id]);
  assert.equal(notices[1].words, 'Returned 7 facts to Proposed. Undo was not confirmed.');
  assert.equal(notices[1].label, 'Retry Undo');
  await notices[1].undo();
  assert.equal(sent[5].operation_id, sent[4].operation_id);
  assert.equal(notices[2].words, 'Returned 32 facts to Proposed');
});

test('record refusal stops before batch three and offers Undo only for committed facts', async () => {
  const { queue, sent, notices } = setup();
  queue.interrupt = n => n === 2 ? rejected : null;
  queue.start('record', facts(55));
  await queue.pendingActions.get('w')?.flight;
  assert.equal(queue.refreshes, 1);
  assert.equal(sent.length, 2);
  assert.match(queue.feedback, /Recorded 25 facts.*Field taken/);
  assert.equal(notices[0].words, queue.feedback);
  await notices[0].undo();
  assert.equal(sent.length, 3);
  assert.equal(sent[2].target.operation_id, sent[0].operation_id);
  assert.equal(notices[1].words, 'Returned 25 facts to Proposed');
});

test('a rejected earlier Undo reports the size of the successful later batches', async () => {
  const { queue, sent, notices } = setup();
  queue.interrupt = n => n === 6 ? rejected : null;
  queue.start('record', facts(57));
  await queue.pendingActions.get('w')?.flight;
  await notices[0].undo();
  assert.equal(sent.length, 6);
  assert.equal(notices[1].words, 'Returned 32 facts to Proposed. Field taken.');
  assert.equal(notices[1].undo, null);
});

function paged() {
  const fixture = setup();
  const { queue } = fixture;
  queue.tonight = true;
  queue.aside = {};
  queue.proposed = { count: 33, cursor: [42, 'f24'], groups: new Map([['g', { facts: facts(25) }]]) };
  return fixture;
}

test('whole-queue recording reads the same filter before writing and skips unavailable offers', async () => {
  const { queue, sent, notices } = paged();
  queue.read = async (name, args) => {
    assert.equal(sent.length, 0);
    assert.equal(name, 'knowledge_proposed');
    assert.deepEqual(args, { wiki_id: 'w', include_labels: true, tonight: true, cursor: [42, 'f24'], limit: 25 });
    const tail = facts(8, 25);
    tail[0].available = false;
    return { wiki_id: 'w', count: 33, groups: [{ facts: tail }], next_cursor: null };
  };
  await queue.recordQueue();
  await queue.pendingActions.get('w')?.flight;
  assert.deepEqual(sent.map(request => request.args.facts), [facts(25), facts(7, 26)]);
  assert.equal(notices[0].words, 'Recorded 32 facts');
});

test('an incomplete or changed tail refreshes the queue without recording a prefix', async () => {
  for (const page of [
    { count: 32, groups: [{ facts: facts(7, 25) }] },
    { count: 33, groups: [{ facts: facts(8, 24) }] },
    { count: 33, groups: [], next_cursor: [42, 'f24'] },
    { partial: true },
  ]) {
    const { queue, sent } = paged();
    let refreshes = 0;
    queue.load = target => { assert.equal(target, queue.proposed); refreshes++; };
    queue.read = async () => ({ wiki_id: 'w', ...page });
    await queue.recordQueue();
    assert.equal(refreshes, 1);
    assert.ok(queue.feedback);
    assert.equal(sent.length, 0);
    assert.equal(queue.pendingActions.size, 0);
  }
});

test('a second press and navigation during pagination cannot start any writes', async () => {
  const { queue, sent } = paged();
  const response = Promise.withResolvers();
  let reads = 0;
  queue.read = () => { reads++; return response.promise; };
  const pending = queue.recordQueue();
  await queue.recordQueue();
  assert.equal(reads, 1);
  queue.dispose();
  response.resolve({ wiki_id: 'w', count: 33, groups: [{ facts: facts(8, 25) }] });
  await pending;
  assert.equal(sent.length, 0);
});

test('freshness overlapping More preserves both pages before and after Select all', async () => {
  const { queue } = setup();
  queue.selectable = new Map();
  const state = queue.proposed = { cursor: 'tail', loadedPages: 1, requestedPages: 1, groups: new Map() };
  queue.countChanged = () => {};
  queue.paint = () => {};
  const held = Promise.withResolvers();
  const page = cursor => ({ count: 32, next_cursor: cursor ? null : 'tail',
    groups: [{ dossier_id: 'd', facts: cursor ? facts(7, 25) : facts(25) }] });
  queue.readPage = () => held.promise;
  const more = queue.load(state, false, true);
  queue.readPage = async cursor => page(cursor);
  await queue.load(state);
  held.resolve(page('tail'));
  await more;
  assert.equal(queue.selectable.size, 32);
  queue.toggleSelection();
  await queue.load(state);
  assert.equal(queue.selected.size, 32);
  assert.equal(state.cursor, null);
});

test('Record all keeps both Address offers together across a page boundary and undoes only the independent prefix', async () => {
  const { queue, sent, notices } = paged();
  queue.proposed.count = 26;
  const place = { page_id: 'person', section: 'About' };
  Object.assign(queue.proposed.groups.get('g').facts[24], place, { field: 'Address' });
  queue.readPage = async () => ({ count: 26, groups: [{ facts: [{ ...facts(1, 25)[0], ...place, field: 'address' }] }] });
  queue.interrupt = n => n === 2 ? rejected : null;
  await queue.recordQueue();
  await queue.pendingActions.get('w')?.flight;
  assert.deepEqual(sent.map(r => r.args.facts), [facts(24), facts(2, 24)]);
  assert.equal(notices[0].words, 'Recorded 24 facts. Field taken.');
  await notices[0].undo();
  assert.equal(sent[2].target.operation_id, sent[0].operation_id);
  assert.equal(sent.length, 3);
});

test('manual selection joins separated moves, their source fields and matching new-page offers transitively', async () => {
  const { queue, sent } = setup();
  const chosen = facts(29);
  const new_page = { name_key: 'rivera', kind: 'Person' };
  Object.assign(chosen[23], { page_id: 'home', field: 'Nº', section: 'About' });
  Object.assign(chosen[25], { page_id: 'work', field: 'Location',
    move: { fact_id: 'original', from: { page_id: 'home', field: 'nº' } } });
  Object.assign(chosen[27], { new_page, field: 'Straße', move: { fact_id: 'original' } });
  Object.assign(chosen[28], { new_page, field: 'STRASSE' });
  chosen[26].answers = { fact_id: 'original' };
  queue.selected = new Map(chosen.map(f => [f.fact_id, f]));
  queue.start('record');
  await queue.pendingActions.get('w')?.flight;
  assert.deepEqual(sent.map(r => r.args.facts), [facts(23), [23, 25, 26, 27, 28, 24].map(i => facts(1, i)[0])]);
});

test('two moves of the same original never land in separate requests', async () => {
  const { queue, sent } = setup();
  const chosen = facts(26);
  for (const fact of chosen.slice(24)) Object.assign(fact, { move: { fact_id: 'source' }, page_id: fact.fact_id, field: 'City' });
  queue.start('record', chosen);
  await queue.pendingActions.get('w')?.flight;
  assert.deepEqual(sent.map(r => r.args.facts), [facts(24), facts(2, 24)]);
});

test('an oversized uncertain group stops before any writes and preserves the selection', async () => {
  for (const move of [undefined, { fact_id: 'one-source' }]) {
    const { queue, sent, notices } = setup();
    const group = facts(26, 25).map(f => ({ ...f, move, page_id: 'p', field: 'Address', section: 'About', subject: f.fact_id }));
    queue.selected = new Map([...facts(25), ...group].map(f => [f.fact_id, f]));
    queue.start('record');
    await queue.pendingActions.get('w')?.flight;
    assert.match(queue.feedback, /Select a smaller group/);
    assert.equal(queue.selected.size, 51);
    assert.equal(sent.length, 0);
    assert.equal(notices.length, 0);
  }
});

test('large identical placements need a committed first batch before the remaining offers are sent', async () => {
  const chosen = facts(32).map(f => ({ ...f, page_id: 'p', field: 'Observation', section: 'Travel', subject: 'Sam' }));
  for (const refuse of [true, false]) {
    const { queue, sent } = setup();
    queue.interrupt = () => refuse ? rejected : null;
    queue.start('record', chosen);
    await queue.pendingActions.get('w')?.flight;
    assert.deepEqual(sent.map(r => r.args.facts), refuse ? [facts(25)] : [facts(25), facts(7, 25)]);
  }
});
