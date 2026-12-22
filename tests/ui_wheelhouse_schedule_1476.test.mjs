import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';

async function render({ cadence, canChange = true, readOnly = false, written = true,
  outcome = false, writer = 'r', pending = false, card = false }) {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const summary = new TopicWheelhouse({
    ...(outcome ? { workspaceId: 'park' } : { topicId: 'trail' }), bootstrap: { authority }, authority: () => authority,
    current: feed => outcome || feed, hold: paint => paint(), feedRows: async () => [],
    context: () => ({ readOnly, nameOf: () => 'Ranger' }),
    read: async () => ({
      topic_id: 'trail', workspace_id: 'park', asks: [], refresh: { pending },
      pulse: written ? { writer_id: 'r', written_ms: Date.now(), headline: 'The trail is open.' } : null,
      activity: { start_ms: 0, end_ms: 86400000, buckets: Array(24).fill(0), dossier_births_ms: [] },
      heartbeat: cadence && { cadence, can_change: canChange, writer_id: writer },
    }),
  });
  if (outcome) summary.show(host);
  else summary.showFeed(host);
  await new Promise(resolve => setImmediate(resolve));
  const line = host.querySelector(outcome ? '.wh-empty' : written ? '.wh-byline' : '.wh-first');
  assert.ok(line, host.text);
  const result = card ? host.querySelector('.wheelhouse') : line;
  summary.clear();
  return result;
}

for (const [cadence, label] of [['hand', 'By hand'], ['after_activity', 'After activity · hourly'],
  ['morning', 'Every morning']]) {
  test('topic schedule follows Refresh before and after the first summary for ' + cadence, async () => {
    for (const written of [false, true]) {
      const line = await render({ cadence, written });
      const chip = line.querySelector('button.wh-heartbeat');
      assert.ok(chip, line.text);
      assert.equal(chip.getAttribute('aria-label'), 'Summary updates · ' + label);
      assert.equal(chip.querySelector('.wh-heartbeat-label').text, label);
      const update = line.querySelector('.wh-update');
      const dive = line.querySelector('.wh-dive');
      assert.ok(dive);
      if (written) assert.deepEqual(line.children.slice(-4), [update, ' · ', chip, dive]);
      else {
        assert.deepEqual(line.children.slice(-3), [update.parent, chip.parent, dive]);
        for (const control of [update, chip]) {
          assert.ok(control.parent.classList.contains('wh-first-control'));
          assert.equal(control.parent.textContent, ' · ');
        }
      }
      const reader = await render({ cadence, written, canChange: false });
      assert.equal(reader.querySelector('.wh-heartbeat'), null);
      assert.equal(reader.querySelector('span.wh-cadence-label').text, label);
      assert.ok(reader.querySelector('.wh-update'));
    }
  });
}

test('read-only summaries omit both controls and missing schedules leave no separator', async () => {
  for (const written of [false, true]) {
    const archived = await render({ cadence: 'hand', readOnly: true, written });
    assert.equal(archived.querySelector('.wh-heartbeat, .wh-update, .wh-cadence-label'), null);
    assert.ok(archived.querySelector('button.wh-depth'));
    assert.doesNotMatch(archived.text, /By hand|·\s*$/);
    const noSchedule = await render({ written });
    const update = noSchedule.querySelector('.wh-update');
    assert.equal(noSchedule.children.at(-2), written ? update : update.parent);
    assert.equal(noSchedule.children.at(-1).text, ' · Dive deeper ›');
  }
});

test('an empty summary explains when no writer is available and keeps a pending request visible', async () => {
  const unavailable = "No writer available, so there's no summary yet.";
  for (const [cadence, words] of [['hand', 'Press ↻ for a first summary.'],
    ['morning', 'The first summary comes at 7 AM.'], ['after_activity', 'The first summary comes after new activity.']]) {
    for (const outcome of [true, false]) {
      const options = { cadence, outcome, written: false };
      const line = await render({ ...options, writer: null });
      assert.equal(outcome ? line.text : line.children[0].text, unavailable);
      const ready = await render(options);
      assert.equal(outcome ? ready.text : ready.children[0].text, outcome ? words : 'No summary of this topic yet');
      const writing = await render({ ...options, writer: null, pending: true });
      if (outcome) assert.equal(writing.text, 'Writing the first summary…');
      else {
        assert.equal(writing.children[0].text, 'No summary of this topic yet');
        assert.equal(writing.querySelector('.wh-update').getAttribute('aria-disabled'), 'true');
      }
    }
  }
  assert.equal((await render({ written: false, outcome: true })).text, 'The first summary comes after new activity.');
});

test('without a writer, keep the schedule, omit topic Start and disable outcome refresh', async () => {
  const options = { cadence: 'after_activity', written: false, writer: null, card: true };
  const topic = await render(options);
  assert.equal(topic.querySelector('.wh-update'), null);
  assert.ok(topic.querySelector('.wh-heartbeat'));
  assert.equal(topic.querySelectorAll('.wh-first-control').length, 1);
  const written = await render({ ...options, written: true });
  assert.equal(written.querySelector('.wh-update').disabled, true);
  assert.ok(written.querySelector('.wh-heartbeat'));
  const outcome = await render({ ...options, outcome: true });
  assert.ok(outcome.querySelector('.wh-heartbeat'));
  const update = outcome.querySelector('.wh-update');
  assert.equal(update.disabled, true);
  assert.equal(update.getAttribute('aria-disabled'), 'true');
  assert.equal(update.title, 'No writer available');
  const pending = await render({ ...options, outcome: true, pending: true });
  assert.equal(pending.querySelector('.wh-update').getAttribute('aria-label'), 'Waiting for a Wheelhouse update');
  const available = await render({ ...options, outcome: true, writer: 'r' });
  assert.equal(available.querySelector('.wh-update').getAttribute('aria-disabled'), 'false');
});
