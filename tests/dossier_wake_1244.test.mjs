import test from 'node:test';
import assert from 'node:assert/strict';
import { wakeAudience } from '../web/dossier-wake.mjs';

test('a new dossier keeps its recipient read while unrelated topic history changes', () => {
  const editor = { context: { topicId: 'topic' } };
  const reads = [];
  const scope = {
    enabled: true, revision: 1, rosterRevision: 'same readers',
    read: args => { reads.push(args); return Promise.resolve({ enabled: true }); },
  };
  const composer = { editor, callbacks: { dossierWakeScope: () => scope }, paintChoice() {} };

  wakeAudience(composer, editor, null, { body: 'First words' }, []);
  scope.revision++;
  wakeAudience(composer, editor, null, { body: 'More words' }, []);
  assert.equal(reads.length, 1);

  scope.rosterRevision = 'one more reader';
  wakeAudience(composer, editor, null, { body: 'More words' }, []);
  assert.equal(reads.length, 2);

  const reply = { body: 'A reply', reply_to: 'root' };
  wakeAudience(composer, editor, null, reply, []);
  scope.revision++;
  wakeAudience(composer, editor, null, reply, []);
  assert.deepEqual(reads.slice(2).map(read => read.reply_to), ['root', 'root']);
});
