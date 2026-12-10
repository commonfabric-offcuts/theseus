import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';

test('a retained reply uses the returned dossier topic for the scoped tally', () => {
  const draft = { item: { root_id: 'waiting-root', topic_id: 'original' }, superseded: true };
  const scope = {
    topic: { id: 'original' },
    readRows: new Map([['waiting-root', 'destination']]),
    loaded: true,
    cursor: null,
    count: 1,
  };

  assert.deepEqual(ForYouWindow.prototype.scopeCounts.call(scope, [draft]), { here: '0', elsewhere: '1' });
  scope.readRows.clear();
  scope.count = 0;
  assert.deepEqual(ForYouWindow.prototype.scopeCounts.call(scope, [draft]), { here: '0', elsewhere: '0' });
  assert.equal(draft.item.topic_id, 'original', 'the editor keeps its original binding');
});
