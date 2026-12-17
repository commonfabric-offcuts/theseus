import assert from 'node:assert/strict';
import test from 'node:test';
import { WikiDiscussions } from '../web/wiki-discussions.mjs';
import { receiveDiscussionMarks } from '../web/discussion-mark.mjs';
import { WikiPageFrame } from '../web/wiki-page-frame.mjs';
import { WikiQuestionRow } from '../web/wiki-question-row.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('discussion defaults use readable answering agents and stay public for files, agents, or shared pages', () => {
  const wiki = { keeper: { id: 'keeper' }, workspace_id: 'wiki-outcome' };
  const discussions = new WikiDiscussions({ wiki }, {});
  const topic = { id: 'topic', workspace_id: wiki.workspace_id };
  const person = { actor: 'person', actor_kind: 'human' };
  const opening = { subject: { kind: 'fact' } };
  assert.equal(discussions.startingRecipient(opening, topic, person, {}), 'keeper');
  opening.messages = new Map([
    ['newer', { seq: 3, author_kind: 'agent', author_id: 'unreachable', reply_to: 'question' }],
    ['notice', { seq: 2, author_kind: 'agent', author_id: 'other' }],
    ['answer', { seq: 1, author_kind: 'agent', author_id: 'answerer', reply_to: 'question' }],
  ]);
  assert.equal(discussions.startingRecipient(opening, topic, person, {
    reach: id => ({ reachable: id !== 'unreachable' }),
  }), 'answerer');
  assert.equal(discussions.startingRecipient(opening, topic, { actor: 'agent', actor_kind: 'agent' }, {}), null);
  assert.equal(discussions.startingRecipient(opening, { ...topic, workspace_id: 'other-outcome' }, person, {}), null);
  assert.equal(discussions.startingRecipient({ subject: { kind: 'fact', workspaceId: 'other-outcome' } }, topic, person, {}), null);
  assert.equal(discussions.startingRecipient({ subject: { kind: 'file' } }, topic, person, {}), null);
  wiki.keeper = null;
  assert.equal(discussions.startingRecipient(opening, topic, person, {
    reach: id => ({ reachable: id !== 'unreachable' }),
  }), 'answerer');
  assert.equal(discussions.startingRecipient({ subject: opening.subject }, topic, person, {}), null);
});

test('discussion marks clear and page independently at each row revision', () => {
  const before = receiveDiscussionMarks(null, { unread_commit_seq: 14, unread_counts: { first: 1 } }, ['first']);
  const cleared = receiveDiscussionMarks(before, { unread_commit_seq: 16, unread_counts: {} }, ['first']);
  assert.deepEqual({ ...cleared.counts }, {});
  const earlier = receiveDiscussionMarks(cleared,
    { unread_commit_seq: 15, unread_counts: { first: 1, second: 2 } }, ['first', 'second']);
  assert.deepEqual({ ...earlier.counts }, { second: 2 });
});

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
    paintDiscussionMarksAfterPress: (_host, current, paint) => { if (current()) paint(); },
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
    search: { cancelOpen() {} },
    discussions: { fold: async () => false },
    closePage: () => assert.fail('Proposed must not close an unprotected discussion'),
  };
  await WikiPageFrame.prototype.openProposed.call(frame);
});

test('refreshing a waiting phone page does not replace a newer Wiki choice', async () => {
  const doc = miniDocument();
  const sections = Promise.withResolvers();
  const enteredRefresh = Promise.withResolvers();
  const refreshedSections = Promise.withResolvers();
  let serial = 0;
  const frame = Object.assign(Object.create(WikiPageFrame.prototype), {
    doc, pageBody: doc.byId('page'), contents: new Map(), wiki: { id: 'wiki-1' },
    search: { cancelOpen() {} },
    active: () => true, closePage() {}, closePhoneContents() {}, paintContents() {},
    loadContents: async () => {},
    view: () => sections.promise,
    beginWikiChoice() {
      const choice = ++serial;
      return () => choice === serial;
    },
  });
  const earlier = frame.openPage('earlier', true);
  frame.search.cancelOpen = () => assert.fail('Refreshing must keep a search that is opening another Wiki');
  frame.closePhoneContents = () => assert.fail('Refreshing must keep Contents open if the reader reopened it');
  const currentRefresh = frame.refresh(() => {
    enteredRefresh.resolve();
    return refreshedSections.promise;
  });
  await Promise.race([
    enteredRefresh.promise,
    currentRefresh.then(() => assert.fail('The current choice must retry its section read')),
  ]);
  assert.equal(serial, 1, 'a retry keeps the current choice');

  const newer = frame.beginWikiChoice();
  const staleRefresh = frame.refresh(() => assert.fail('A superseded page must not read its sections again'));

  sections.resolve({});
  refreshedSections.resolve({});
  assert.equal(await earlier, false);
  assert.equal(await currentRefresh, false);
  assert.equal(await staleRefresh, false);
  assert.equal(newer(), true);
});

test('a refresh keeps the selected discussion section beyond the loaded section page', async () => {
  const page = { id: 'page-1' };
  const frame = {
    page, pageId: page.id, wiki: { id: 'wiki-1' },
    pageAbort: new AbortController(), section: 'Later notes', sectionPages: 1,
    sections: ['About', 'Later notes'], sectionCursor: 'next',
    active: () => true, loadContents: async () => {}, refreshPage: WikiPageFrame.prototype.refreshPage,
    canPaintWikiList: () => assert.fail('An unchanged section list does not need to repaint'),
    paintTabs: () => assert.fail('An incomplete page did not remove the selected section'),
    paintDiscussionMarksAfterPress: () => {},
    footer: { read: async () => {} },
    pagePhotos: { available: false, read: async () => {} },
    refreshOffer: async () => {},
    loadSection: async () => {},
  };
  await WikiPageFrame.prototype.refresh.call(frame, async () => ({
    page, items: [{ name: 'About' }], next_cursor: 'next',
  }));
  assert.equal(frame.section, 'Later notes');
  assert.deepEqual(frame.sections, ['About', 'Later notes']);
});

test('a refresh keeps Photos selected if it became available while the page picture was updating', async () => {
  const page = { id: 'page-1' };
  const pictureRead = Promise.withResolvers();
  const pictureReady = Promise.withResolvers();
  const frame = {
    page, pageId: page.id, wiki: { id: 'wiki-1' },
    pageAbort: new AbortController(), section: 'About', sectionPages: 1, sections: ['About'],
    active: () => true,
    pagePhotos: { available: false, read: async () => {} },
    pagePicture: { update: () => { pictureRead.resolve(); return pictureReady.promise; } },
    paintDiscussionMarksAfterPress: () => {},
    footer: { read: async () => {} },
    refreshOffer: async () => {},
    defaultSection: () => 'About',
    closeFact: () => {},
    loadSection: async () => {},
  };
  const refresh = WikiPageFrame.prototype.refreshPage.call(frame, async () => ({
    page, items: [{ name: 'About' }], next_cursor: null,
  }));
  await pictureRead.promise;
  frame.pagePhotos.available = true;
  frame.section = 'Photos';
  pictureReady.resolve();
  await refresh;
  assert.equal(frame.section, 'Photos');
  assert.deepEqual(frame.sections, ['About']);
});

test('a discussion reports unread messages only when their cards intersect the visible document', async () => {
  let intersect, visibilityChanged, windowFocused;
  let focused = false, modal;
  const controls = [];
  const observed = new Set();
  class Observer {
    constructor(notify) { intersect = notify; }
    observe(node) { observed.add(node); }
    unobserve(node) { observed.delete(node); }
  }
  const doc = {
    defaultView: { IntersectionObserver: Observer, addEventListener: (_event, listener) => { windowFocused = listener; } },
    hasFocus: () => focused,
    visibilityState: 'hidden',
    addEventListener: (event, listener) => { if (event === 'visibilitychange') visibilityChanged = listener; },
    querySelector: () => modal,
  };
  const discussion = new WikiDiscussions({ doc }, {
    seen: (topic, item) => { controls.push([topic, item.id]); },
  });
  const messages = new Map([
    ['first', { id: 'first' }],
    ['later', { id: 'later', topic_id: 'moved-topic' }],
  ]);
  const cards = new Map([...messages.keys()].map(id => [id, { node: { isConnected: true } }]));
  const active = { subject: { topicId: 't1' }, messages, cards, current: () => true, abort: new AbortController() };
  const first = cards.get('first').node, later = cards.get('later').node;
  const entry = (target, visible) => ({ target, isIntersecting: visible, intersectionRatio: Number(visible) });

  discussion.observeSightings(active, new Set(messages.keys()), null);
  intersect([entry(first, true), entry(later, false)]);
  assert.deepEqual(controls, []);

  doc.visibilityState = 'visible';
  visibilityChanged();
  intersect([entry(first, true), entry(later, false)]);
  assert.deepEqual(controls, []);

  focused = true;
  windowFocused();
  modal = { contains: node => node === first };
  intersect([entry(first, true), entry(later, true)]);
  await Promise.resolve();
  assert.deepEqual(controls, [['t1', 'first']]);
  assert.deepEqual([...observed], [later]);

  modal = null;
  intersect([entry(later, true)]);
  await Promise.resolve();
  assert.deepEqual(controls, [['t1', 'first'], ['moved-topic', 'later']]);
  assert.equal(observed.size, 0);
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
    list: { children: [], insertBefore: () => {}, replaceChildren: () => {}, prepend: () => {}, querySelector: () => null },
  };
  const loading = discussion.load(active);
  discussion.paintCount(button, 1, 'Survey');
  finishRead({ topic_id: 't1', kind: 'fact', ref: 'fact-1', items: [], thread_count: 0 });
  await loading;
  assert.equal(button.textContent, '💬 1');
  assert.equal(active.status.textContent, '');
});

test('a live discussion refresh keeps loaded pages and renders only the verified replies in order', async () => {
  const doc = miniDocument();
  const list = doc.createElement('div');
  const subject = { ref: 'fact-1', kind: 'fact', topicId: 't1', label: 'Survey' };
  let newest = 4;
  const discussion = new WikiDiscussions({
    button: (label, onclick) => Object.assign(doc.createElement('button'), { textContent: label, onclick }),
    view: async (name, args) => {
      if (name === 'topic_messages') {
        return { items: [
          ...args.message_ids.map(id => ({ id, seq: Number(id), withheld: id === '2' })),
          { id: 'unverified', seq: 0 },
        ] };
      }
      const seq = args.cursor == null ? newest : args.cursor[0] - 1;
      return {
        topic_id: subject.topicId, kind: subject.kind, ref: subject.ref, thread_count: 1,
        items: [{ message_id: String(seq), seq }], next_cursor: seq > 1 ? [seq, String(seq)] : null,
      };
    },
  }, {
    message: item => Object.assign(doc.createElement('article'), { textContent: item.id }),
  });
  const active = {
    subject, button: doc.createElement('button'), abort: new AbortController(), current: () => true, status: {}, list,
  };
  discussion.active = active;
  await discussion.load(active);
  await discussion.load(active, [4, '4']);
  await discussion.load(active, [3, '3']);
  newest = 5;
  await discussion.refresh();
  assert.deepEqual([...list.querySelectorAll('article')].map(card => card.textContent), ['3', '4', '5']);
  assert.equal(active.button.textContent, '💬 1');
});

test('a fact discussion retries a named read when a dossier moves between the two reads', async () => {
  const doc = miniDocument();
  const list = doc.createElement('div');
  const reads = [];
  let destination = 't2';
  const discussion = new WikiDiscussions({
    view: async (name, args) => {
      if (name === 'knowledge_subject_messages') {
        reads.push('index');
        return {
          topic_id: 't1', kind: 'fact', ref: 'fact-1', thread_count: 2,
          items: [
            { message_id: 'moved', seq: 4, topic_id: destination },
            { message_id: 'local', seq: 3, topic_id: 't1' },
          ],
        };
      }
      reads.push(args.topic_id);
      if (args.topic_id === 't2') {
        destination = 't3';
        throw Object.assign(Error('Messages must be in the named topic'), { code: 'INVALID_ARGUMENT' });
      }
      return { items: args.message_ids.map(id => ({
        id, seq: id === 'moved' ? 4 : 3, topic_id: args.topic_id,
      })) };
    },
  }, {
    message: item => Object.assign(doc.createElement('article'), { textContent: item.id }),
  });
  const active = {
    subject: { ref: 'fact-1', kind: 'fact', topicId: 't1', label: 'Survey' },
    button: doc.createElement('button'), abort: new AbortController(), current: () => true, status: {}, list,
  };
  discussion.active = active;
  await discussion.load(active);
  assert.deepEqual(reads, ['index', 't2', 't1', 'index', 't3', 't1']);
  assert.deepEqual([...list.querySelectorAll('article')].map(card => card.textContent), ['local', 'moved']);
  assert.equal(active.button.textContent, '💬 2');
});

test('a live refresh leaves older messages behind More even when its boundary moves off the first page', async () => {
  const doc = miniDocument();
  const list = doc.createElement('div');
  let newest = 48;
  const removed = new Set();
  const readable = seq => ({ message_id: `m-${seq}`, seq });
  const expected = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => String(first + index));
  const discussion = new WikiDiscussions({
    button: (label, onclick) => Object.assign(doc.createElement('button'), { textContent: label, onclick }),
    view: async (name, args) => {
      if (name === 'topic_messages') {
        return { items: args.message_ids.map(id => ({ id, seq: Number(id.slice(2)) })) };
      }
      const start = args.cursor ? args.cursor[0] - 1 : newest;
      const items = Array.from({ length: start }, (_, index) => readable(start - index))
        .filter(item => !removed.has(item.seq)).slice(0, args.limit);
      const last = items.at(-1);
      return {
        topic_id: 't1', kind: 'fact', ref: 'fact-1', thread_count: 1, items,
        next_cursor: last.seq > 1 ? [last.seq, last.message_id] : null,
      };
    },
  }, {
    message: item => Object.assign(doc.createElement('article'), { textContent: String(item.seq) }),
  });
  const active = {
    subject: { ref: 'fact-1', kind: 'fact', topicId: 't1', label: 'Survey' },
    button: doc.createElement('button'), abort: new AbortController(), current: () => true, status: {}, list,
  };
  discussion.active = active;
  const shown = () => [...list.querySelectorAll('article')].map(card => card.textContent);
  await discussion.load(active);
  assert.deepEqual(shown(), expected(33, 48));
  for (const reply of [49, 50]) {
    newest = reply;
    await discussion.refresh();
    assert.deepEqual(shown(), expected(33, reply));
    assert.deepEqual(active.next, [33, 'm-33']);
  }
  removed.add(33);
  await discussion.refresh();
  assert.deepEqual(shown(), expected(34, 50));
  assert.deepEqual(active.next, [33, 'm-33']);
  await discussion.more(active);
  assert.deepEqual(shown(), [...expected(17, 32), ...expected(34, 50)]);
  assert.deepEqual(active.next, [17, 'm-17']);
});

test('More waits for a live refresh, then reads oversized replies in smaller named batches', async () => {
  const doc = miniDocument();
  const list = doc.createElement('div');
  let release, newest = 5;
  const reads = [];
  const discussion = new WikiDiscussions({
    button: (label, onclick) => Object.assign(doc.createElement('button'), { textContent: label, onclick }),
    view: async (name, args) => {
      if (name === 'topic_messages') {
        reads.push(args.message_ids);
        if (args.message_ids.length > 1) throw Object.assign(Error('Too large'), { code: 'VIEW_TOO_LARGE' });
        return { items: args.message_ids.map(id => ({ id, seq: Number(id) })) };
      }
      const seq = args.cursor == null ? newest : args.cursor[0] - 1;
      if (seq === 6) await new Promise(resolve => { release = resolve; });
      return {
        topic_id: 't1', kind: 'fact', ref: 'fact-1', thread_count: 1,
        items: [seq, seq - 1].map(value => ({ message_id: String(value), seq: value })),
        next_cursor: seq > 2 ? [seq - 1, String(seq - 1)] : null,
      };
    },
  }, {
    message: item => Object.assign(doc.createElement('article'), { textContent: item.id }),
  });
  const active = {
    subject: { ref: 'fact-1', kind: 'fact', topicId: 't1', label: 'Survey' },
    button: doc.createElement('button'), abort: new AbortController(), current: () => true, status: {}, list,
  };
  discussion.active = active;
  await discussion.load(active);
  assert.deepEqual(reads, [['5', '4'], ['5'], ['4']]);
  const firstMore = list.querySelector('button');
  newest = 6;
  const refresh = discussion.refresh();
  const more = discussion.more(active);
  assert.equal(firstMore.textContent, 'More messages');
  release();
  await Promise.all([refresh, more]);
  assert.deepEqual([...list.querySelectorAll('article')].map(card => card.textContent), ['2', '3', '4', '5', '6']);
});

test('the first unchanged question refresh leaves an open actions menu in place', () => {
  const frame = Object.assign(Object.create(WikiPageFrame.prototype), {
    doc: miniDocument(), wiki: { id: 'wiki-1' }, pageId: 'page-1',
    proposals: { pendingActions: new Map() },
  });
  const question = { fact_id: 'question-1', fact_revision: 1, answer_options: { inline: false, existing: true } };
  const row = new WikiQuestionRow(frame, question);
  const trigger = row.bar.querySelector('[aria-label="Question actions"]');
  let closes = 0;
  row.menu = { close: () => { closes += 1; } };

  row.update(question, false);
  assert.equal(closes, 0);
  assert.equal(row.bar.querySelector('[aria-label="Question actions"]'), trigger);

  row.update({ ...question, answer_options: { inline: true, existing: false } }, false);
  assert.equal(closes, 1, 'a changed action closes the old menu');
});

test('a page picture refresh waits for a press in the Documents below it', async () => {
  const picture = {};
  const documents = {};
  let held = true;
  let release;
  const frame = {
    pagePicture: { root: picture },
    documents: { root: documents },
    sectionList: { contains: () => false },
    proposals: { pressHold: {
      within: host => held && host === documents,
      over: () => new Promise(resolve => { release = resolve; }),
    } },
  };
  const painting = WikiPageFrame.prototype.canPaintWikiList.call(frame, picture, () => true);
  assert.equal(typeof release, 'function');
  held = false;
  release();
  assert.equal(await painting, true);
});

test('file discussion marks wait for a press elsewhere in the Documents grid', async () => {
  const markHost = {};
  const documents = {};
  let held = true;
  let painted = false;
  let release;
  const frame = {
    pageBody: { contains: host => host === markHost },
    documents: { root: documents },
    proposals: { pressHold: {
      within: host => held && host === documents,
      over: () => new Promise(resolve => { release = resolve; }),
    } },
  };
  WikiPageFrame.prototype.paintDiscussionMarksAfterPress.call(frame, markHost, () => true, () => { painted = true; });
  assert.equal(painted, false);
  held = false;
  release();
  await Promise.resolve();
  assert.equal(painted, true);
});
