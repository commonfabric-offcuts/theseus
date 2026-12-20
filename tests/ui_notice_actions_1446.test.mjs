import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { noticeChange, noticeDisabled, noticeRetry, noticeTools } from '../web/notice-actions.mjs';

const rows = [
  { root_id: 'a', notice: { seq: 21, aside_revision: 3 } },
  { root_id: 'b', notice: { seq: 19, aside_revision: 0 } },
];

test('Dossier keeps the selected notice using its observed position revision', () => {
  assert.deepEqual(noticeChange('topic', [rows[1]], false, 'b'), {
    kind: 'stack.aside', target: { message_id: 'b' }, revision: 0, args: { through: 19, keep: true },
  });
});

test('Archive uses one guarded batch and both heading actions retain their full targets', () => {
  const targets = [{ message_id: 'a', through: 21, revision: 3 }, { message_id: 'b', through: 19, revision: 0 }];
  const archived = noticeChange('topic', [rows[0]], true, 'a');
  assert.deepEqual(archived, { kind: 'stack.batch', target: { topic_id: 'topic' },
    args: { act: 'stack.aside', targets: [targets[0]], clear_new: true, notices_only: true } });
  assert.deepEqual(noticeChange('topic', rows, true, null).args, { ...archived.args, targets });
  assert.deepEqual(noticeChange('topic', rows, false, null).args, { act: 'stack.clear_new',
    targets: [{ message_id: 'a', through: 21 }, { message_id: 'b', through: 19 }] });
});

test('repainting retains the two controls and only the original card can retry an uncertain action', () => {
  const doc = miniDocument(), calls = [];
  const page = { putAway: (...args) => calls.push(args) };
  const group = noticeTools(doc, page, 'b');
  const [dossier, archive] = group.children;
  assert.deepEqual(group.children.map(b => b.textContent), ['Dossier', 'Archive']);
  dossier.onclick();
  archive.onclick();
  assert.deepEqual(calls, [[false, 'b'], [true, 'b']]);
  page.action = { archive: true, root: 'b' };
  page.busy = true;
  assert.equal(noticeTools(doc, page, 'b', group).children[1], archive);
  assert.ok(archive.disabled && dossier.disabled && noticeDisabled(page, true, null));
  page.busy = false;
  noticeTools(doc, page, 'b', group);
  assert.ok(!archive.disabled && dossier.disabled);
  assert.ok(noticeDisabled(page, true, 'a') && noticeDisabled(page, true, null));
  page.action = { archive: false, root: null };
  assert.ok(noticeDisabled(page, false, 'b') && !noticeDisabled(page, false, null));
});

test('a promoted card cannot strand an unresolved request or turn a retry into a batch', () => {
  const doc = miniDocument(), calls = [];
  const page = { header: doc.createElement('header'), action: { root: 'a', archive: false },
    putAway: (...args) => calls.push(args) };
  Object.defineProperty(page.header, 'ownerDocument', { value: doc });
  noticeRetry(page, false);
  assert.equal(page.retry.textContent, 'Retry Dossier');
  page.retry.onclick();
  assert.deepEqual(calls, [[false, 'a']]);
  page.action = null;
  noticeRetry(page, false);
  assert.equal(page.header.children.length, 0);
});
