import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { heartbeatControl } from '../web/wheelhouse-heartbeat.mjs';
import { activityPlot } from '../web/wheelhouse-activity.mjs';
import { goAheadFor, readWheelhouse, TopicWheelhouse, workers } from '../web/wheelhouse.mjs';

const hour = 3_600_000, start = 10 * hour, end = start + 24 * hour;
const day = { start_ms: start, end_ms: end, dossier_births_ms: [start, end],
  buckets: [2, 4, ...Array(22).fill(0)], capped: true };

test('Wheelhouse plots elapsed hours, actual event instants and lower bounds on capped days', () => {
  const plot = activityPlot(day, [start - 1, start, start + hour, end, end + 1].map(since_ms => ({ since_ms })),
    [start - 1, start + 2 * hour, end + 1], end - hour);
  assert.equal(plot.messages, '6+');
  assert.equal(plot.births, '2+');
  assert.deepEqual(plot.ticks, [0, 480]);
  assert.deepEqual(plot.questions, [[0, 47], [20, 30.5], [480, 80]]);
  assert.deepEqual(plot.releases, [40]);
  assert.equal(plot.shade, 460);
  assert.deepEqual(plot.hours, [start, start + 6 * hour, start + 12 * hour, start + 18 * hour]);
});

test('a quiet day has a flat baseline, an unknown visit has no shade and an old visit shades the full day', () => {
  const flat = { ...day, buckets: Array(24).fill(0), dossier_births_ms: [], capped: false };
  const plot = activityPlot(flat, [], [], 0);
  assert.equal(plot.messages, '0');
  assert.equal(plot.last, 80);
  assert.doesNotMatch(plot.line, /NaN|Infinity/);
  assert.equal(plot.shade, 480);
  assert.equal(activityPlot(flat, [], [], start - 1).shade, 0);
  assert.throws(() => activityPlot({ ...flat, buckets: [] }, [], []));
});

test('At work requires recent observed work by an active participant, not a pending wait alone', () => {
  const agent = { actor_id: 'a', active: 1, enabled: true };
  const work = { by: 'a', observed: true, seen_ms: end - hour, waits: true };
  const members = [agent, { ...agent, actor_id: 'b' }];
  assert.deepEqual(workers({ work }, members, end), [agent]);
  assert.deepEqual(workers({ work }, members, end + 1), []);
  assert.deepEqual(workers({ work }, [{ ...agent, enabled: false }], end), []);
  assert.deepEqual(workers({ work: { ...work, observed: false } }, members, end), []);
});

const options = { topicId: 'trail', viewer: 'reader', current: () => true };
const answer = { topic_id: 'trail', activity: day, pulse: { revision: 1 }, asks: [
  { actor_id: 'reader', message_id: 'mine' }, { actor_id: 'other', message_id: 'theirs' },
  { actor_id: 'reader', message_id: 'hidden', withheld: true }] };

test('no summary, wrong topic and superseded reads do not fan out into message or release reads', async () => {
  const refresh = { pending: true, requested_ms: 127 };
  const heartbeat = { cadence: 'morning', revision: 2 };
  for (const [data, current, expected] of [[{ ...answer, pulse: null, refresh, heartbeat }, true, { pulse: null, refresh, heartbeat }],
    [{ ...answer, topic_id: 'elsewhere' }, true, null], [answer, false, null]]) {
    const result = await readWheelhouse({ ...options, current: () => current, read: async (name, args) => {
      assert.deepEqual([name, args], ['topic_pulse', { topic_id: 'trail' }]);
      return data;
    } });
    assert.deepEqual(result, expected);
  }
});

test('Course preserves Core order, titles and missing count without requesting dossier records', async () => {
  const course = Array.from({ length: 6 }, (_, i) => ({
    root_id: 'd-' + i, title: 'Trail ' + i, next: 'Print map ' + i,
    source: i < 2 ? 'wait' : 'next', waits_on: ['reader', 'other'][i] ?? null,
  }));
  for (const extra of [{ course, course_missing: 7 }, { course: [], course_missing: 1 }, {}]) {
    const calls = [];
    const result = await readWheelhouse({ ...options, read: async name => {
      calls.push(name);
      return name === 'topic_pulse' ? { ...answer, asks: [], ...extra } : { items: [] };
    } });
    assert.deepEqual(calls, ['topic_pulse', 'releases']);
    assert.deepEqual(result.course, extra.course?.slice(0, 5) ?? []);
    assert.equal(result.missing, extra.course_missing ?? 0);
  }
});

test('only the reader’s visible asks get named reads, and foreign or removed messages grant no controls', async () => {
  for (const change of [{}, { topic_id: 'elsewhere' }, { removal: {} }, { withdrawal: {} }, { withheld: true }, { id: 'theirs' }]) {
    const result = await readWheelhouse({ ...options, read: async (name, args) => {
      if (name === 'topic_pulse') return answer;
      if (name === 'releases') return { items: [{ deployed_ms: end }] };
      assert.deepEqual([name, args], ['topic_messages', { topic_id: 'trail', message_ids: ['mine'] }]);
      return { items: [{ id: 'mine', topic_id: 'trail', intent: 'ask', ...change }] };
    } });
    assert.deepEqual(result.asks.map(ask => ask.message_id), Object.keys(change).length ? ['hidden'] : ['mine', 'hidden']);
    assert.deepEqual([...result.messages.keys()], Object.keys(change).length ? [] : ['mine']);
    assert.deepEqual(result.deployments, [end]);
  }
});

test('leaving during a named read stops further work, including the deployment read', async () => {
  let current = true;
  const result = await readWheelhouse({ ...options, current: () => current, read: async name => {
    if (name === 'topic_pulse') return answer;
    assert.equal(name, 'topic_messages');
    current = false;
    return { items: [] };
  } });
  assert.equal(result, null);
});

test('an edit between the summary and message read cannot authorize an answer to changed words', () => {
  const item = { id: 'request', revision: 1, go_ahead: true, addressees: ['reader'],
    question: { state: 'waiting', waiting_on: ['reader'] } };
  const linked = { ask_id: item.id, actor_id: 'reader', revision: 1, go_ahead: true,
    text: 'Send the draft?', answer_revision: 2 };
  assert.equal(goAheadFor(item, linked, 'reader'), linked);
  assert.equal(goAheadFor(item, { ...linked, answer_revision: undefined }, 'reader'), null);
  assert.equal(goAheadFor(item, { ...linked, go_ahead_changed: true }, 'reader'), null);
  const revised = { ...item, revision: 2, body: 'Send the final report?' };
  assert.equal(goAheadFor(revised, { ...linked, go_ahead_changed: true }, 'reader'), null);
  assert.equal(goAheadFor(revised, undefined, 'reader', 'Send the draft?'), null);
  assert.equal(goAheadFor(item, undefined, 'someone-else', linked.text), null);
});

test('deployment reads page by deployment time and stop when the chart day ends', async () => {
  const cursors = [];
  const result = await readWheelhouse({ ...options, read: async (name, args) => {
    if (name === 'topic_pulse') return { ...answer, asks: [] };
    assert.equal(name, 'releases');
    cursors.push(args.cursor);
    return args.cursor ? { items: [{ deployed_ms: start }, { deployed_ms: start - 1 }], next_cursor: 9 }
      : { items: [{ deployed_ms: end }], next_cursor: 11 };
  } });
  assert.deepEqual(cursors, [undefined, 11]);
  assert.deepEqual(result.deployments, [end, start]);
  assert.equal(activityPlot(day, [], null).releasesKnown, false);
});

test('live changes reach an off-page Wheelhouse Ask and invalidate an in-flight read', () => {
  const card = new TopicWheelhouse({ topicId: 'trail', bootstrap: { instance_id: 'demo', actor: 'reader',
    authority: { authority_epoch: 1 } } });
  let refreshed = 0;
  card.refresh = () => ++refreshed;
  card.messageChanged('mine');
  card.visit = { askIds: new Set(['mine']) };
  card.messageChanged('elsewhere');
  assert.equal(refreshed, 0);
  card.messageChanged('mine');
  assert.equal(refreshed, 1);
  card.visit = { pending: true };
  card.messageChanged('just arriving');
  assert.equal(refreshed, 2);
});

test('Wheelhouse retries the captured revision and operation, and never requests from a stale or closed card', async () => {
  const authority = { authority_id: 'a', authority_epoch: 'one' };
  const attempts = [], errors = [];
  let readOnly = true;
  const card = new TopicWheelhouse({ ...options, bootstrap: { instance_id: 'demo', actor: 'reader', authority },
    context: () => ({ readOnly }), status: err => errors.push(err.message), authority: () => authority,
    command: async request => {
      attempts.push(structuredClone(request));
      if (attempts.length === 1) throw Error('Lost answer.');
      return { ...request, status: 'committed', recorded: true,
        result: { topic_id: 'trail', revision: request.expected.pulse_revision } };
    } });
  const button = { setAttribute() {} };
  await card.update(button, 0, () => true, authority);
  readOnly = false;
  await card.update(button, 0, () => false, authority);
  assert.equal(attempts.length, 0);
  const first = card.update(button, 0, () => true, authority);
  await card.update(button, 0, () => true, authority);
  await first;
  assert.equal(attempts.length, 1);
  assert.deepEqual(errors, ['Lost answer.']);
  await card.update(button, 0, () => true, authority);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0].kind, 'topic.pulse_refresh');
  assert.deepEqual(attempts[0].target, { topic_id: 'trail' });
  assert.deepEqual(attempts[0].expected, { pulse_revision: 0, authority });
  await card.update(button, 1, () => true, authority);
  assert.notEqual(attempts[2].operation_id, attempts[0].operation_id);
  assert.equal(attempts[2].expected.pulse_revision, 1);
});

test('a confirmed Wheelhouse refusal leaves the same revision available for a fresh attempt', async () => {
  const authority = { authority_id: 'a', authority_epoch: 'one' };
  const attempts = [], errors = [];
  const card = new TopicWheelhouse({ ...options, bootstrap: { instance_id: 'demo', actor: 'reader', authority },
    context: () => ({}), status: err => errors.push(err.message), authority: () => authority,
    command: async request => {
      attempts.push(request.operation_id);
      const error = { message: 'No writer is available.' };
      const receipt = { ...request, recorded: true, status: 'rejected', error };
      if (attempts.length === 1) throw Object.assign(Error(error.message), { details: receipt });
      return receipt;
    } });
  for (let i = 0; i < 3; i++) await card.update({ setAttribute() {} }, 1, () => true, authority);
  assert.equal(new Set(attempts).size, 3);
  assert.deepEqual(errors, Array(3).fill('No writer is available.'));
});

test('an unconfirmed Wheelhouse update can start afresh only from a card read under the new authority', async () => {
  const before = { authority_id: 'a', authority_epoch: 'one' };
  const after = { ...before, authority_epoch: 'two' };
  const attempts = [], errors = [];
  let active = before, reads = 0;
  const card = new TopicWheelhouse({ ...options, bootstrap: { instance_id: 'demo', actor: 'reader', authority: before },
    context: () => ({}), status: err => errors.push(err.message), authority: () => active,
    command: async request => {
      attempts.push(request);
      if (attempts.length === 1) throw Error('Lost answer.');
      return { ...request, status: 'committed', recorded: true, result: { topic_id: 'trail', revision: 1 } };
    } });
  card.refresh = () => { reads++; };
  const press = pin => card.update({ setAttribute() {} }, 1, options.current, pin);
  await press(before);
  active = after;
  await press(before);
  assert.equal(attempts.length, 1);
  assert.equal(reads, 2);
  await press(after);
  assert.deepEqual(errors, ['Lost answer.']);
  assert.deepEqual(attempts.map(request => request.expected.authority), [before, after]);
  assert.notEqual(attempts[0].operation_id, attempts[1].operation_id);
});

test('only a matching recorded Wheelhouse revision conflict silently rereads an overtaking summary', async () => {
  const authority = { authority_id: 'a', authority_epoch: 'one' };
  const attempts = [], errors = [];
  let reads = 0;
  const card = new TopicWheelhouse({ ...options, bootstrap: { instance_id: 'demo', actor: 'reader', authority },
    context: () => ({}), status: err => errors.push(err.message), authority: () => authority,
    command: async request => {
      attempts.push(request.operation_id);
      const error = { code: 'REVISION_CONFLICT', message: 'Writing changed.' };
      const receipt = { ...request, status: 'rejected', recorded: true, error };
      if (attempts.length === 1) throw Object.assign(Error(error.message), { details: receipt });
      if (attempts.length === 3) return { ...receipt, operation_id: 'another' };
      if (attempts.length === 4) return { ...receipt, recorded: false };
      return receipt;
    } });
  card.refresh = () => { reads++; };
  const press = () => card.update({ setAttribute() {} }, 1, options.current, authority);
  await press();
  await press();
  assert.equal(reads, 2);
  assert.deepEqual(errors, []);
  await press();
  await press();
  assert.deepEqual(errors, ['Writing changed.', 'Writing changed.']);
  assert.equal(new Set(attempts).size, 3);
  assert.equal(attempts[2], attempts[3]);
});

test('1300 a lost schedule response keeps the exact choice and operation until a matching receipt arrives', async () => {
  const authority = { authority_id: 'a', authority_epoch: 'one' };
  const attempts = [], errors = [];
  const card = new TopicWheelhouse({ ...options, bootstrap: { instance_id: 'demo', actor: 'reader', authority },
    context: () => ({}), status: err => errors.push(err.message), authority: () => authority,
    command: async request => {
      attempts.push(request);
      const receipt = { ...request, recorded: true, status: 'committed',
        result: { topic_id: 'trail', cadence: 'morning', revision: 8 } };
      if (attempts.length === 1) throw Error('offline');
      if (attempts.length === 2) receipt.result.topic_id = 'other';
      return receipt;
    } });
  const heartbeat = { revision: 7, cadence: 'hand', can_change: true };
  for (let i = 0; i < 4; ++i) await card.setCadence('morning', heartbeat, () => true, authority);
  assert.equal(attempts.length, 4);
  assert.deepEqual(attempts.slice(1, 3), [attempts[0], attempts[0]]);
  assert.notEqual(attempts[3].operation_id, attempts[0].operation_id);
  assert.deepEqual(attempts[0], { v: 1, instance_id: 'demo', operation_id: attempts[0].operation_id,
    kind: 'topic.pulse_cadence', args: { cadence: 'morning' }, target: { topic_id: 'trail' },
    expected: { cadence_revision: 7, authority } });
  assert.deepEqual(errors, ['offline', 'The Wheelhouse schedule was not confirmed.']);
});

test('1300 stale visits, concurrent choices and readers without permission cannot change the schedule', async () => {
  const authority = { authority_id: 'a', authority_epoch: 'one' };
  let readOnly = false, end;
  const attempts = [];
  const card = new TopicWheelhouse({ ...options, bootstrap: { instance_id: 'demo', actor: 'reader', authority },
    context: () => ({ readOnly }), status: () => {}, authority: () => authority,
    command: request => { attempts.push(request); return new Promise(resolve => { end = resolve; }); } });
  const heartbeat = { revision: 2, cadence: 'hand', can_change: true };
  const states = [];
  card.menu = { setSaving: saving => states.push(saving) };
  const save = (h = heartbeat, current = true, pin = authority) => card.setCadence('morning', h, () => current, pin);
  await save({ ...heartbeat, can_change: false });
  await save(heartbeat, false);
  await save(heartbeat, true, { ...authority, authority_epoch: 'old' });
  await save({ ...heartbeat, cadence: 'morning' });
  readOnly = true;
  await save();
  readOnly = false;
  assert.equal(attempts.length, 0);
  const first = save();
  assert.deepEqual(states, [true]);
  await save();
  assert.equal(attempts.length, 1);
  end({ ...attempts[0], status: 'rejected', recorded: true, error: { code: 'REVISION_CONFLICT' } });
  await first;
  assert.deepEqual(states, [true, false]);
  const again = save({ ...heartbeat, revision: 3 });
  assert.notEqual(attempts[0].operation_id, attempts[1].operation_id);
  assert.equal(attempts[1].expected.cadence_revision, 3);
  end({ ...attempts[1], status: 'committed', recorded: true,
    result: { topic_id: 'trail', cadence: 'morning', revision: 4 } });
  await again;
  assert.deepEqual(states, [true, false, true, false]);
});

test('Wheelhouse schedule names survive saving and restoring without native tooltips', () => {
  const doc = miniDocument(), top = doc.createElement('div');
  const node = (tag, className, textContent) => Object.assign(doc.createElement(tag), { className, textContent });
  const menu = heartbeatControl(node, doc, top, { cadence: 'after_activity' }, {});
  const chip = top.querySelector('.wh-heartbeat');
  for (const saving of [false, true, false]) {
    menu.setSaving(saving);
    assert.equal(chip.getAttribute('aria-label'), saving ? 'Saving Wheelhouse schedule…' : 'Wheelhouse updates · After activity · hourly');
    assert.equal(chip.title, '');
    assert.equal(chip.getAttribute('title'), null);
  }
});
