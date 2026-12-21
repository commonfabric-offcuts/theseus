import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';

async function render({ cadence, canChange = true, readOnly = false, written = true }) {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const summary = new TopicWheelhouse({
    topicId: 'trail', bootstrap: { authority }, authority: () => authority,
    current: feed => feed, hold: paint => paint(), feedRows: async () => [],
    context: () => ({ readOnly, nameOf: () => 'Ranger' }),
    read: async () => ({
      topic_id: 'trail', asks: [],
      pulse: written ? { writer_id: 'r', written_ms: Date.now(), headline: 'The trail is open.' } : null,
      activity: { start_ms: 0, end_ms: 86400000, buckets: Array(24).fill(0), dossier_births_ms: [] },
      heartbeat: cadence && { cadence, can_change: canChange },
    }),
  });
  summary.showFeed(host);
  await new Promise(resolve => setImmediate(resolve));
  const line = host.querySelector(written ? '.wh-byline' : '.wh-first');
  assert.ok(line, host.text);
  summary.clear();
  return line;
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
      assert.deepEqual(line.children.slice(-4), [line.querySelector('.wh-update'), ' · ', chip, line.querySelector('.wh-dive')]);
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
    assert.equal(noSchedule.children.at(-2), noSchedule.querySelector('.wh-update'));
    assert.equal(noSchedule.children.at(-1).text, ' · Dive deeper ›');
  }
});
