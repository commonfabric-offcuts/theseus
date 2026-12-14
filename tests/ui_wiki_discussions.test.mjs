import assert from 'node:assert/strict';
import test from 'node:test';
import { WikiDiscussions } from '../web/wiki-discussions.mjs';
import { WikiPageFrame } from '../web/wiki-page-frame.mjs';

test('fold keeps the discussion if sending starts while the draft is being saved', async () => {
  const discussion = new WikiDiscussions({}, {});
  let allowKeep;
  const registry = { hasInFlightSend: false, hasUnprotectedWriting: false };
  const active = {
    status: {},
    writer: { registry, keep: () => new Promise(resolve => { allowKeep = resolve; }) },
  };
  let closed = false;
  discussion.active = active;
  discussion.close = () => { closed = true; };
  const folded = discussion.fold(false);
  registry.hasInFlightSend = registry.hasUnprotectedWriting = true;
  allowKeep();
  assert.equal(await folded, false);
  assert.equal(closed, false);
  assert.equal(discussion.active, active);
  assert.match(active.status.textContent, /until your writing/);
});

test('file badges deduplicate bounded batches within each topic and distinguish omissions from zero', async () => {
  const buttons = [], calls = [];
  const frame = {
    host: { querySelectorAll: () => buttons },
    active: () => true,
    button: () => {
      const attributes = new Map();
      return {
        dataset: {}, isConnected: true,
        getAttribute: name => attributes.get(name),
        setAttribute: (name, value) => attributes.set(name, value),
        toggleAttribute: (name, value) => attributes.set(name, value),
      };
    },
    view: async (name, args) => {
      calls.push([name, args]);
      const counts = Object.fromEntries(args.refs.filter(ref => ref !== 'file-50').map(ref =>
        [ref, args.topic_id === 't1' ? 0 : 2]));
      return { topic_id: args.topic_id, kind: args.kind, counts };
    },
  };
  const discussion = new WikiDiscussions(frame, {});
  const row = { append: button => buttons.push(button) };
  const add = (ref, topicId) => discussion.attach(row, { kind: 'file', ref, topicId, label: ref });
  const first = add('file-0', 't1');
  const duplicate = add('file-0', 't1');
  for (let index = 1; index < 50; index += 1) add(`file-${index}`, 't1');
  const omitted = add('file-50', 't1');
  const distinct = add('file-0', 't2');
  await discussion.fileCountsReady();
  assert.deepEqual(calls.map(([name, args]) => [name, args.topic_id, args.refs.length]), [
    ['knowledge_subject_counts', 't1', 50], ['knowledge_subject_counts', 't1', 1],
    ['knowledge_subject_counts', 't2', 1],
  ]);
  assert.equal(first.textContent, '💬');
  assert.equal(duplicate.hidden, false);
  assert.equal(omitted.hidden, true);
  assert.equal(distinct.textContent, '💬 2');
});

test('a file discussion does not open when its badge becomes unavailable during the previous fold', async () => {
  const frame = { active: () => true, node: () => assert.fail('An unavailable discussion should stay closed') };
  const discussion = new WikiDiscussions(frame, {});
  const button = { hidden: false, isConnected: true };
  let finishFold;
  discussion.fold = () => new Promise(resolve => { finishFold = resolve; });
  const opening = discussion.open({}, button, { kind: 'file', ref: 'file-1', topicId: 't1' });
  button.hidden = true;
  finishFold(true);
  await opening;
  assert.equal(discussion.active, undefined);
});

test('waiting for file badges follows a read superseded by a refresh', async () => {
  const discussion = new WikiDiscussions({}, {});
  let firstFinished, finalFinished, ready = false;
  discussion.fileCountsReading = new Promise(resolve => { firstFinished = resolve; });
  const waiting = discussion.fileCountsReady().then(() => { ready = true; });
  discussion.fileCountsReading = new Promise(resolve => { finalFinished = resolve; });
  firstFinished();
  await Promise.resolve();
  assert.equal(ready, false);
  discussion.fileCountsReading = null;
  finalFinished();
  await waiting;
  assert.equal(ready, true);
});

test('opening Proposed preserves a discussion whose draft cannot be saved', async () => {
  const frame = {
    proposals: {},
    discussions: { fold: async () => false },
    closePage: () => assert.fail('Proposed must not close an unprotected discussion'),
  };
  await WikiPageFrame.prototype.openProposed.call(frame);
});

test('a refresh keeps the selected discussion section beyond the loaded section page', async () => {
  const page = { id: 'page-1' };
  const frame = {
    page, pageId: page.id, wiki: { id: 'wiki-1' },
    pageAbort: new AbortController(), section: 'Later notes', sectionPages: 1,
    sections: ['About', 'Later notes'], sectionCursor: 'next',
    active: () => true, loadContents: async () => {},
    paintTabs: () => assert.fail('An incomplete page did not remove the selected section'),
    refreshOffer: async () => {},
    loadSection: async () => {},
  };
  await WikiPageFrame.prototype.refresh.call(frame, async () => ({
    page, items: [{ name: 'About' }], next_cursor: 'next',
  }));
  assert.equal(frame.section, 'Later notes');
  assert.deepEqual(frame.sections, ['About', 'Later notes']);
});

test('an older discussion read cannot reset a newer fact badge', async () => {
  let finishRead;
  const discussion = new WikiDiscussions({
    view: () => new Promise(resolve => { finishRead = resolve; }),
  }, {});
  const button = {
    getAttribute: () => '', setAttribute: () => {}, toggleAttribute: () => {},
  };
  const active = {
    subject: { ref: 'fact-1', kind: 'fact', topicId: 't1', label: 'Survey' },
    button, abort: new AbortController(), current: () => true, status: {},
    list: { replaceChildren: () => {}, prepend: () => {}, querySelector: () => null },
  };
  const loading = discussion.load(active);
  discussion.paintCount(button, 1, 'Survey');
  finishRead({ topic_id: 't1', kind: 'fact', ref: 'fact-1', items: [], thread_count: 0 });
  await loading;
  assert.equal(button.textContent, '💬 1');
  assert.equal(active.status.textContent, '');
});

test('a keeper change refreshes an Ask without replacing the discussion rows', async () => {
  const fact = { fact_id: 'question-1', answer_options: { inline: true } };
  const requests = [];
  const frame = {
    page: { id: 'page-1' }, section: 'About', wiki: { id: 'wiki-1', keeper: { id: 'keeper-2', name: 'New keeper' } },
    sectionList: { replaceChildren: () => assert.fail('A keeper change must not replace fact rows') },
    sectionSnapshot: JSON.stringify([[fact], null]),
    active: () => true,
    node: () => ({ setAttribute: () => {} }),
    discussions: { nextCountRead: () => 1, close: () => assert.fail('The discussion stays open') },
    updateFactDiscussion: (updated, countedAt) => requests.push([updated.fact_id, countedAt]),
    questionRows: new Map([[fact.fact_id, {
      update(updated, unlisted) {
        requests.push([updated.fact_id, frame.wiki.keeper.name, unlisted]);
      },
    }]]),
    card: {},
  };
  await WikiPageFrame.prototype.loadSection.call(frame, null, async () => ({
    page: frame.page, items: [{ ...fact, thread_count: 2 }], next_cursor: null,
  }));
  assert.deepEqual(requests, [['question-1', 1], ['question-1', 'New keeper', false]]);
});
