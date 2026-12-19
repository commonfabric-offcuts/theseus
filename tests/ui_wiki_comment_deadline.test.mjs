import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commentDeadline, readCommentFact, WikiCommentDeadline } from '../web/wiki-comment-deadline.mjs';

test('the comment date includes the entire displayed calendar day', () => {
  const fact = { date_ms: Date.UTC(2030, 0, 12) };
  assert.equal(commentDeadline(fact, new Date(2030, 0, 12, 23, 59).getTime()).title,
    'You can comment until January 12');
  assert.equal(commentDeadline(fact, new Date(2030, 0, 13, 0, 0).getTime()), null);
  assert.deepEqual(commentDeadline({ date_ms: null }), { title: 'No date to comment yet', expires: null });
  assert.equal(commentDeadline(null), null);
});

test('a section finds a current You can fact on the next page of the existing fact read', async () => {
  const scope = { wiki_id: 'wiki-1', page_id: 'page-1', section: 'Dates' };
  const answer = (items, next_cursor = null) => ({ page: { id: scope.page_id }, items, next_cursor });
  const retired = { fact_id: 'retired', kind: 'fact', state: 'retired', field: 'You can' };
  const question = { fact_id: 'question', kind: 'question', state: 'current', field: 'You can' };
  const current = { fact_id: 'current', kind: 'fact', state: 'current', field: 'YOU CAN', date_ms: null };
  const cursor = ['current', 'Dates', 42, 'retired'];
  const reads = [];
  assert.equal(await readCommentFact(scope, answer([retired, question], cursor), async args => {
    reads.push(args);
    return answer([current]);
  }, () => true), current);
  assert.deepEqual(reads, [{ ...scope, limit: 100, cursor }]);
  await assert.rejects(readCommentFact(scope, null, async () => answer([], cursor), () => true),
    /next comment facts/);
});

test('a new deadline read or unmount supersedes pending table facts without another lookup', async () => {
  const scope = { wiki_id: 'wiki', page_id: 'home', section: 'Sites' };
  const answer = id => ({ page: { id: 'home' }, items: [{ fact_id: id, field: 'You can', state: 'current' }] });
  const paints = [], reads = [];
  const deadline = new WikiCommentDeadline({
    node: () => ({ append() {} }), button: () => ({}),
    view: (name, args) => { reads.push(args); return answer('fallback'); },
    canPaintWikiList: async (_, current) => current(),
  }, { current: () => true, pressHost: () => null });
  deadline.paint = () => paints.push(deadline.fact?.fact_id);
  let finish;
  const pending = () => deadline.load(scope, new Promise(resolve => { finish = resolve; }));
  const old = pending();
  await deadline.load(scope, Promise.resolve(answer('new')));
  finish(answer('old'));
  await old;
  const leaving = pending();
  deadline.clear();
  finish(undefined);
  await leaving;
  assert.deepEqual(paints, ['new']);
  assert.deepEqual(reads, []);
});
