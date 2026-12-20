import test from 'node:test';
import assert from 'node:assert/strict';
import { StackFeed } from '../web/stack-feed.mjs';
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

test('the last notice retains the same Archive retry outside the group until settlement', () => {
  const doc = miniDocument(), calls = [], outside = doc.createElement('div');
  const page = { header: doc.createElement('header'), action: { root: 'a', archive: true },
    putAway: (...args) => calls.push(args) };
  Object.defineProperty(page.header, 'ownerDocument', { value: doc });
  noticeRetry(page, false);
  const retry = page.retry;
  noticeRetry(page, false, outside);
  assert.equal(page.header.children.length, 0);
  assert.equal(outside.children[0], retry);
  retry.onclick();
  assert.deepEqual(calls, [[true, 'a']]);
  page.action = null;
  noticeRetry(page, false);
  assert.equal(outside.children.length, 0);
});

test('an unresolved card archive guards only that star through repaints and receipt checks', async () => {
  const doc = miniDocument(), calls = [], byline = doc.createElement('div');
  const star = doc.createElement('span');
  star.className = 'card-star';
  byline.append(star);
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    headerStars: new Set(),
    entryFor: id => id === 'a' ? byline : null, cardAct: id => calls.push(id),
  });
  const archive = { action: { root: 'a', archive: true }, requests: new Map() };
  feed.setNoticeArchive({ action: { root: null, archive: true } }, true);
  feed.setNoticeArchive({ action: { root: 'b', archive: false } }, true);
  feed.setNoticeArchive(archive, true);
  assert.equal(star.getAttribute('aria-disabled'), 'true');
  feed.noticePage = null;
  assert.equal(feed.archivingNotice, archive);
  feed.setNoticeArchive(archive, true);
  feed.setNoticeArchive({ ...archive }, false);
  const replacement = doc.createElement('span');
  feed.paintStarAvailability(replacement, 'a');
  assert.equal(replacement.getAttribute('aria-disabled'), 'true');
  feed.star({ id: 'a' });
  feed.unstar({ message_id: 'a' });
  await feed.starDossier({ id: 'a', head: { id: 'a' }, replies: [] });
  feed.star({ id: 'b' });
  assert.deepEqual(calls, ['b']);
  feed.setNoticeArchive(archive, false);
  assert.equal(star.getAttribute('aria-disabled'), null);
  feed.star({ id: 'a' });
  assert.deepEqual(calls, ['b', 'a']);
});
