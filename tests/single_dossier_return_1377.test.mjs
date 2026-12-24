import test from 'node:test';
import assert from 'node:assert/strict';
import { StackFeed } from '../web/stack-feed.mjs';
import { startAnswerFeedback, finishAnswerFeedback } from '../web/answer-feedback.mjs';
import { SingleDossierView } from '../web/single-dossier.mjs';

function fixture() {
  const record = { stack_position: {
    root_id: 'saved', below: false, aside_revision: 2, at: { messages: 8 },
  } };
  const view = new SingleDossierView({ dossierRecord: () => record });
  return { record, view };
}

test('a cached selection is checked again after a member refill or a change of root', () => {
  const { record, view } = fixture();
  assert.ok(view.canCenter('saved'));
  record.stack_position.below = true;
  assert.equal(view.canCenter('saved'), false);
  record.stack_position.starred = ['saved'];
  assert.equal(view.canCenter('saved'), false, 'kept is still archived on return');
  assert.ok(view.canCenter('saved', true), 'an explicit choice can still inspect a kept row');
  record.stack_position.trashed = true;
  assert.equal(view.canCenter('saved', true), false);
  record.stack_position = { root_id: 'moved', below: false };
  assert.equal(view.canCenter('saved'), false);
});

test('Archive and Trash receipts outrank older reads and a new reply can reopen an archive', () => {
  const { record, view } = fixture();
  record.acts = { aside: 8, aside_revision: 3 };
  assert.equal(view.canCenter('saved'), false);
  record.stack_position.at.messages = 9;
  assert.ok(view.canCenter('saved'));
  record.stack_position.below = true;
  record.stack_position.aside_revision = 3;
  record.acts = { aside: null, aside_revision: 4 };
  assert.ok(view.canCenter('saved'), 'Undo can arrive first');
  record.acts = { trashed: true, trash_revision: 1 };
  assert.equal(view.canCenter('saved', true), false);
  record.stack_position = { ...record.stack_position, below: false, trashed: false, trash_revision: 3 };
  assert.ok(view.canCenter('saved'));
});

test('restoration falls through a stale saved row and stale next row once each', async () => {
  let rows = [{ root_id: 'kept', kept: true }, { root_id: 'saved' }, { root_id: 'gone' }];
  const opened = [], saved = { root: 'saved', cardTop: 200 };
  const view = new SingleDossierView({
    dock: { fullRows: () => rows },
    open: async (root, options) => {
      opened.push([root, options.savedPlace, options.focus]);
      if (root === 'gone') rows = [...rows, { root_id: 'fresh' }];
      return root === 'fresh';
    },
  });
  view.workflow = { next: rows => rows.find(row => !row.kept)?.root_id };
  await view.restore(rows, { still: () => true, explicit: 'kept', saved });
  assert.deepEqual(opened, [['saved', saved, undefined], ['gone', undefined, false], ['fresh', undefined, false]]);
  opened.length = 0;
  await view.restore(rows, { still: () => !opened.length, explicit: 'gone', saved });
  assert.deepEqual(opened, [['gone', undefined, undefined]], 'a later navigation cancels fallback');
});

test('a closing answer owns the center during sending and feedback even without a projected section', () => {
  const doc = { defaultView: { setTimeout, clearTimeout } };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    doc, viewer: 'reader', centerChoice: { root: 'current', askId: 'question', revision: 1 },
  });
  const answer = startAnswerFeedback(doc, 'question', 'reader', 1, 0);
  assert.ok(feed.holdingDoneChoice('current'));
  assert.equal(feed.holdingDoneChoice('other'), false);
  finishAnswerFeedback(answer, 'saved', 'reply');
  // A choice owns the center up to its receipt, with no saved pause.
  assert.equal(answer.showingSaved, undefined);
  assert.equal(answer.endHold, undefined);
  assert.equal(feed.holdingDoneChoice('current'), false);
  finishAnswerFeedback(answer, 'clear');
});
