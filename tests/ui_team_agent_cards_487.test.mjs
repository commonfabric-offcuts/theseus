import assert from 'node:assert/strict';
import test from 'node:test';
import { cardActivity, cardDuration, TeamCardViews } from '../web/team-agent-cards.js';

test('Team cards use turn times, seat-state words and a local duration', () => {
  const turn = { state: 'working', since_ms: 100 };
  assert.deepEqual(cardActivity({ kind: 'hosted', now: turn }),
    { label: 'Busy', since: 100, busy: true });
  assert.deepEqual(cardActivity({ kind: 'hosted', seat_state: 'ending', now: turn }),
    { label: 'Ending seat' });
  assert.deepEqual(cardActivity({ kind: 'person', last_recorded_act: { recorded_ms: 200 } }),
    { label: 'Last wrote', since: 200 });
  assert.equal(cardDuration(0, 81 * 60_000), '1 h 21 min');
  assert.equal(cardDuration(0, 6 * 86_400_000), '6 days');
});

test('Team card reads batch visible agents and retry no sooner than a minute', async context => {
  let now = 100_000;
  context.mock.method(Date, 'now', () => now);
  const requests = [];
  const shown = [];
  const outputReads = [];
  const views = Object.assign(Object.create(TeamCardViews.prototype), {
    workspace: 'work',
    doc: { visibilityState: 'visible' },
    visible: new Set(['one', 'two']),
    nodes: new Map([['one', 'view-one'], ['two', 'view-two'], ['offscreen', 'view-offscreen']]),
    cache: new Map(),
    outputs: { async load(ids) { outputReads.push(ids); } },
    schedule() {},
    async read(name, args) {
      requests.push({ name, args });
      if (requests.length === 2) throw Error('Transient error');
      return { items: [...args.actor_ids, 'offscreen'].map(actor_id => ({ actor_id, topics: [] })) };
    },
    paintTopics(view) { shown.push(view); },
  });
  await views.readVisible();
  assert.deepEqual(requests, [{
    name: 'workspace_team_cards', args: { workspace_id: 'work', actor_ids: ['one', 'two'], allow_missing: true },
  }]);
  assert.deepEqual(shown, ['view-one', 'view-two']);
  assert.deepEqual(outputReads, [['one', 'two']]);
  now += 59_999;
  await views.readVisible();
  assert.equal(requests.length, 1);
  now += 1;
  await views.readVisible();
  assert.equal(requests.length, 2);
  assert.equal(views.cache.get('one').value.actor_id, 'one');
  await views.readVisible();
  assert.equal(requests.length, 2);
  views.doc.visibilityState = 'hidden';
  now += 60_000;
  await views.readVisible();
  assert.equal(requests.length, 2);
  assert.deepEqual(outputReads, [['one', 'two'], ['one', 'two']]);
});
