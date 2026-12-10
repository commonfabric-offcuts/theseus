import test from 'node:test';
import assert from 'node:assert/strict';
import { oldestCoverWait, placeTopicPeople, topicPeopleFit } from '../web/topic-header-bar.mjs';

test('desktop topic people start with waiting agents, then unread, then the reader last', () => {
  const people = ['rest', 'reader', 'later', 'unread', 'oldest', 'most'];
  const waiting = { most: { count: 3 }, oldest: { count: 1 }, later: { count: 1 }, reader: { count: 8 } };
  const oldest = new Map([['oldest', 1], ['later', 2]]);
  assert.deepEqual(placeTopicPeople(people, [], waiting, { unread: 2 }, oldest, 'reader', new Set()),
    ['most', 'oldest', 'later', 'unread', 'rest', 'reader']);
});

test('new waits move forward without changing the other pills’ relative order', () => {
  const previous = ['a', 'b', 'c', 'd', 'reader'];
  const people = ['d', 'c', 'reader', 'b', 'a'];
  const update = (waiting, promote) => placeTopicPeople(people, previous, waiting, { d: 3 }, new Map(), 'reader', new Set(promote));
  assert.deepEqual(update({ c: { count: 1 } }, []), previous);
  assert.deepEqual(update({ c: { count: 1 } }, ['c']), ['c', 'a', 'b', 'd', 'reader']);
  assert.deepEqual(update({}, []), previous);
});

test('the sum and unread mark on More count toward the single row’s width', () => {
  const widths = [52, 55, 63, 59];
  assert.equal(topicPeopleFit(widths, 247, () => 27), 4);
  assert.equal(topicPeopleFit(widths, 165, () => 34), 2);
  assert.equal(topicPeopleFit(widths, 155, index => index === 2 ? 49 : 29), 1);
  assert.equal(topicPeopleFit(widths, 50, () => 35), 0);
});

test('the aggregate uses loaded cover source times, with dossier order as the fallback', () => {
  const destinations = ['first-dossier', 'second-dossier'];
  const times = new Map([['first-dossier', 120], ['second-dossier', 110]]);
  assert.equal(oldestCoverWait(destinations, id => times.get(id)), 'second-dossier');
  times.delete('first-dossier');
  assert.equal(oldestCoverWait(destinations, id => times.get(id)), 'first-dossier');
});
