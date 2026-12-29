// Topic reading, stacks, conversations and participation.
import { wheelSwipe } from '../web/message-fold-swipe.mjs';
import assert from 'node:assert/strict';
import { Freshness } from '../web/freshness.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { RecoveryCleanup } from '../web/cleanup.mjs';
import { AGENT_PALETTE } from '../web/author-colors.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import { Reader as RealReader } from '../web/reader.mjs';
import { configureCoverAnswers } from '../web/cover-answers.mjs';
import { coverSheet } from '../web/dossier-cover.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TeamPage, followTeamCommits } from '../web/team-page.mjs';
import { MentionPick } from '../web/mention-pick.mjs';
import { entries } from '../web/reply-stacks.mjs';
import { Api as RealApi, AttemptError } from '../web/api.mjs';
import {
  TODAY, commit, defer, drain, entryIn, fixture, fixtureActorNames, focusIn, listed,
  mountOutcomeOutline, nameIn, outcomeCardTitles, outcomeCards, pickerApi, readReceipt, settle,
  showComposer, singleEntry, stream, test, walk, webSource, withFixtureResources,
} from './ui_inline_wiring.mjs';

// Item 859 put Team in the shared header. This fixture does not parse HTML;
// read that shipped placement as well as the app's live middle-page order.
const assertOutcomeTeamHeader = f => {
  const html = webSource('index.html'), header = html.match(/<header class="topic-header">([\s\S]*?)<\/header>/);
  assert.ok(header, 'the shared topic header exists');
  assert.match(header[1], /<section id="outcome-team" class="topic-people"[^>]*>[\s\S]*?id="team-people"[\s\S]*?<\/section>/);
  assert.ok(header.index < html.indexOf('id="outcome-page"'), 'Team in the header precedes the outcome middle');
  assert.equal(f.get('outcome-team').hidden, false, 'the outcome Team is shown');
  assert.equal(f.get('outcome-page').contains(f.get('outcome-team')), false, 'initialization keeps Team in the header');
};

async function readingPage() {
  const f = fixture(); Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize(); await settle();
  const ranges = () => f.calls.filter(c => c.kind === 'topic.read_through').map(c => [c.envelope.args.from_seq, c.envelope.args.seq]);
  const card = seq => f.observers[0].targets.find(target => target.dataset.seq === seq);
  return { f, ranges, card };
}

// 858: server-side fixture records, consumed through the real page command
// queue and position reader. These are separate from visit-only presentation.
const levelPosition858 = root => ({ root_id: root, through: null, below: false, aside_revision: 0,
  name: null, name_revision: 0, level: null, level_revision: 0, at: { acts: 0, messages: 0 } });
function savedLevels858(f, views = f.views) {
  const records = new Map(); let clock = 0;
  const current = position => {
    if (!records.has(position.root_id)) records.set(position.root_id,
      { level: position.level ?? null, level_revision: position.level_revision ?? 0 });
    return records.get(position.root_id);
  };
  for (const item of views.messages.values()) if (item.stack_position) current(item.stack_position);
  for (const method of ['ownAct', 'learnPositions', 'readPositions']) views[method] ??= TopicViews.prototype[method];
  const command = f.api.command, view = f.api.view;
  f.api.command = async envelope => {
    if (envelope.kind !== 'stack.level') return command(envelope);
    f.calls.push({ kind: envelope.kind, envelope });
    const position = [...views.messages.values()].find(item => item.stack_position?.root_id === envelope.target.message_id)?.stack_position;
    assert.ok(position, 'the fixture supplies the canonical root, even when unloaded');
    const record = current(position);
    assert.equal(envelope.expected.level_revision, record.level_revision, 'each queued act uses the last Core receipt');
    assert.equal(envelope.expected.authority.authority_id, 'a1');
    assert.equal(envelope.expected.authority.authority_epoch, 'e1');
    const changed = record.level !== envelope.args.level;
    record.level = envelope.args.level; if (changed) record.level_revision++;
    const before = clock; if (changed) clock++;
    return { instance_id: 'fixture', operation_id: envelope.operation_id, recorded: true, status: 'committed',
      result: { message_id: envelope.target.message_id, topic_id: 't1', ...record, changed, acts_before: before, acts_version: clock } };
  };
  f.api.view = async (name, args, options) => {
    if (name !== 'stack_positions') return view(name, args, options);
    f.calls.push({ name, args });
    return { instance_id: 'fixture', topic_id: 't1', items: args.message_ids.flatMap(id => {
      const position = views.messages.get(id)?.stack_position;
      return position ? [{ message_id: id, stack_position: { ...position, ...current(position), at: { ...position.at, acts: clock } } }] : [];
    }) };
  };
  return records;
}

// Item 857 starts ordinary dossiers open. A check about a folded dossier
// makes that choice through the actual chevron before checking its behavior.
const foldDossier = (f, id) => {
  const folder = entryIn(f, id)?.closest('.reply-stack');
  assert.equal(folder?.dataset.fold, 'open', `${id} starts open before the explicit fold`);
  const toggle = folder.children.find(node => node.classList?.contains('stack-toggle'));
  toggle.onclick();
  assert.equal(folder.dataset.fold, 'folded', `${id} takes the explicit folded choice`);
};

test('843 actual dossier chevron clears its session marks on collapse, preserves them on expand and leaves other dossiers alone', async () => {
  const { f } = await readingPage();
  // This fixture supplies the browser microtask primitive used by clearVisitNew.
  f.runObservation('globalThis.queueMicrotask = fn => Promise.resolve().then(fn)');
  const items = [
    { id: 'm1', seq: 1, body: 'Head' },
    { id: 'm2', seq: 2, body: 'Reply', reply_to: 'm1' },
    { id: 'm3', seq: 3, body: 'Newest reply', reply_to: 'm1' },
    { id: 'm4', seq: 4, body: 'Unrelated dossier' },
  ].map(item => ({ ...item, author_id: 'agent-a', topic_id: 't1', unread: true, acts: { folded: false, fold_revision: 0, aside: null, aside_revision: 0, name: null, name_revision: 0 },
    stack_position: levelPosition858(item.id === 'm4' ? 'm4' : 'm1') }));
  for (const item of items) f.views.messages.set(item.id, item);
  const saved = savedLevels858(f);
  // The new preference and its acts watermark may change; every other fact stays.
  const unchangedFacts = () => JSON.stringify(items.map(({ acts, stack_position, ...item }) => ({ ...item,
    acts: Object.fromEntries(Object.entries(acts).filter(([key]) => !['level', 'level_revision'].includes(key))),
    position: { ...Object.fromEntries(Object.entries(stack_position).filter(([key]) => !['level', 'level_revision', 'at'].includes(key))),
      at: Object.fromEntries(Object.entries(stack_position.at).filter(([key]) => key !== 'acts')) } })));
  const stored = unchangedFacts(), commands = f.calls.filter(c => c.kind && c.kind !== 'stack.level').length;
  // An already-folded dossier receives these arrivals. Seeding the earlier
  // choice avoids handling these very messages in a setup collapse (843).
  f.runObservation("stackState(document.getElementById('messages')).levels.set('m1', 'folded')");
  f.runObservation('visitNew.arrive([...views.messages.values()])');
  f.paintViews('messages'); await settle();
  const marks = () => [...f.runObservation('visitNew.arrivals')].sort();
  const walk = node => (node.children ?? []).filter(e => e && typeof e === 'object').flatMap(e => [e, ...walk(e)]);
  const chevron = () => walk(f.get('messages')).find(e => e.classList?.contains('stack-toggle') && e.closest('.reply-stack')?.dataset.stack === 'm1');
  assert.deepEqual(marks(), ['m1', 'm2', 'm3', 'm4']);
  assert.equal(chevron().dataset.state, 'folded');
  chevron().onclick(); await settle();
  assert.equal(chevron().dataset.state, 'open');
  assert.deepEqual(marks(), ['m1', 'm2', 'm3', 'm4'], 'expansion is not handling the messages');
  chevron().onclick(); await settle();
  assert.equal(chevron().dataset.state, 'folded');
  assert.deepEqual(marks(), ['m4'], 'collapse handles the loaded dossier, not just its head');
  f.runObservation('stackFeed.undo()'); await settle();
  assert.equal(chevron().dataset.state, 'open');
  f.runObservation('visitNew.arrive([...views.messages.values()]); paintMessageUpdates()');
  assert.deepEqual(marks(), ['m4'], 'Undo or a repeated live page cannot resurrect handled marks');
  f.runObservation("visitNew.arrive([{id:'later',author_id:'agent-a',unread:true}])");
  assert.deepEqual(marks(), ['later', 'm4'], 'later arrivals still become new');
  assert.equal(unchangedFacts(), stored, 'message/read/fold and other dossier facts remain untouched');
  assert.equal(f.calls.filter(c => c.kind && c.kind !== 'stack.level').length, commands, 'no unrelated Core act is added');
  assert.deepEqual(f.calls.filter(c => c.kind === 'stack.level').map(c =>
    [c.envelope.target.message_id, c.envelope.args.level, c.envelope.expected.level_revision]),
    [['m1', 'open', 0], ['m1', 'folded', 1], ['m1', 'open', 2]], '858 saves expansion, collapse and Undo on the canonical root');
  assert.deepEqual(saved.get('m1'), { level: 'open', level_revision: 3 });
  assert.deepEqual(saved.get('m4'), { level: null, level_revision: 0 }, 'the unrelated dossier keeps its own preference');
});
test('858 cached dossier data without a canonical level fence cannot manufacture a saved choice', async () => {
  for (const position of [null, (() => { const p = levelPosition858('m1'); delete p.level_revision; return p; })()]) {
    const { f } = await readingPage();
    for (const [id, seq, reply_to] of [['m1', 1, null], ['m2', 2, 'm1']]) {
      f.views.messages.set(id, { id, seq, reply_to, topic_id: 't1', author_id: 'agent-a', body: id, unread: false,
        acts: { folded: false, fold_revision: 0 }, ...(position ? { stack_position: position } : {}) });
    }
    f.paintViews('messages'); await settle();
    const folder = entryIn(f, 'm1').closest('.reply-stack');
    folder.children.find(node => node.classList?.contains('stack-toggle')).onclick(); await settle();
    assert.equal(folder.dataset.fold, 'open', 'the unfenced choice is not left looking saved');
    assert.deepEqual(f.calls.filter(call => call.kind === 'stack.level'), [], 'neither a guessed root nor a guessed revision is written');
    assert.match(f.runObservation('stackFeed.said.textContent'), /Read this dossier again/);
    for (const item of f.views.messages.values()) assert.deepEqual([item.unread, item.acts.folded, item.acts.fold_revision], [false, false, 0]);
  }
});
const messages = (from, through) => Array.from({ length: through - from + 1 }, (_, i) => ({ id: 'm' + (from + i), seq: from + i, author_id: 'agent-a', body: 'Body ' + (from + i), topic_id: 't1' }));
const page = (from, through, next) => ({ instance_id: 'fixture', items: messages(from, through), next_cursor: next, relevant_versions: { topic: 1 } });

test('a page that leaves a gap in the loaded messages never reads across it', async () => {
  const { f, ranges, card } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  views.messagesPage(page(22, 31, 22), { initial: true }); await settle();
  // #32..#41 arrive, then #42..#71, and a newest page is loaded on its own
  // (a page that neither continues nor overlaps what was loaded), so #32..#41
  // are not loaded.
  const pages = [page(32, 41, 32), page(20, 31, 20)];
  const view = f.api.view;
  f.api.view = async (name, args) => {
    if (name === 'topic_messages') { f.calls.push({ name, args }); return pages.shift(); }
    if (name === 'memory_items') return { instance_id: 'fixture', items: [], next_cursor: null, relevant_versions: { notebook: 1 } };
    return view(name, args);
  };
  views.messagesPage(page(42, 71, 42), { initial: true, cursor: views.olderCursor }); await settle();
  assert.equal(views.messages.has('m35'), false, 'the gap is real: #35 was never loaded');
  const shown = seqs => f.observers[0].callback(seqs.map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })));
  shown([30, 31, 42, 43]); await settle(); await settle();
  assert.deepEqual(ranges().sort((a, b) => a[0] - b[0]), [[30, 31], [42, 43]], 'each side of the gap is its own range; #32..#41 stay pending');
  // An older page continues the newest run. Until a page overlaps what was
  // loaded before, nothing shows the two runs meet: #31 and #32 side by side
  // on screen are two ranges. Once a page overlaps both, the screen from #30
  // to #43 (with #32..#41 loaded between them, they show too) is one range.
  await f.loadOlderMessages(); await settle();
  assert.equal(views.messages.has('m35'), true);
  shown([31, 32]); await settle(); await settle();
  assert.deepEqual(ranges().slice(2), [[32, 32]], 'the runs have not met: #32 is reported apart from #31');
  await f.loadOlderMessages(); await settle();
  shown(Array.from({ length: 14 }, (_, i) => 30 + i)); await settle(); await settle();
  assert.deepEqual(ranges().at(-1), [30, 43], 'once a page overlaps both, the cards on screen are one range');
});

test('nothing is read while the version review covers the page; closing it reads once', async () => {
  const { f, ranges, card } = await readingPage();
  for (let seq = 20; seq <= 25; seq++) f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: 'agent-a', body: 'Body', topic_id: 't1' });
  f.paintViews('messages'); await settle();
  const review = f.get('version-review');
  review.open = true;
  f.observers[0].callback([24, 25].map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })));
  for (const handler of f.events.filter(e => e[0] === 'window-handler' && e[1] === 'focus')) handler[2]();
  await settle();
  assert.deepEqual(ranges(), [], 'the cards under the review are not read');
  review.open = false; review.handlers.close(); await settle();
  assert.deepEqual(ranges(), [[24, 25]], 'closing the review reads what it covered, once');
  review.handlers.close(); await settle();
  assert.deepEqual(ranges(), [[24, 25]]);
});

// The New line holds for what the page read on screen until the reader acts on
// it (TopicViews.held): opens a message at or above it in the Reader, replies,
// or presses Mark read. What counts is what the page saw before the act, not
// when its report goes out: ReadThrough sends one report per topic at a time,
// a microtask after it is asked, so a report can leave after an act. The page
// here is real (noteRead, ReadThrough, TopicViews); only Core is held, each
// receipt answered by the check.
test('an act on what the New line marks releases every card read on screen before it, whenever its report goes out; the Reader\'s own report never holds the line', async () => {
  const start = async () => {
    const { f, card } = await readingPage();
    const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', reader: 'fixture-person', paint: kind => f.paintViews(kind), invalidate() {} });
    f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
    const sends = [];
    f.api.command = envelope => {
      assert.equal(envelope.kind, 'topic.read_through');
      const answer = defer();
      sends.push({ range: [envelope.args.from_seq, envelope.args.seq], settles: n => answer.resolve(readReceipt(envelope, n)) });
      return answer.promise;
    };
    // #20..#26 loaded; #22 is the oldest unread, so the line is under it.
    views.messagesPage({ ...page(20, 26, null), oldest_unread: { seq: 22, id: 'm22' }, commit_seq: 5 }, { initial: true }); await settle();
    const show = (seqs, hidden = []) => f.observers[0].callback([...seqs.map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })),
      ...hidden.map(seq => ({ target: card(seq), isIntersecting: false, intersectionRatio: 0, intersectionRect: { height: 0 }, rootBounds: { height: 600 } }))]);
    const reader = seq => { f.registry.current = { source: { source_ref: { kind: 'message', id: 'm' + seq }, topic_id: 't1', seq, author: 'agent-a' }, editors: {}, mode: 'reply' }; show([]); };
    // Core then says nothing is unread, at a later commit.
    const allRead = async () => { await views.readUnread(async () => ({ instance_id: 'fixture', topic_id: 't1', oldest_unread: null, commit_seq: 50 })); return views.held; };
    return { f, views, sends, show, reader, allRead };
  };
  const sent = sends => sends.map(s => s.range);

  // Opened in the Reader one by one, down to the line, each its own report: the
  // first screen's cards were acted on, and the Reader's reports hold nothing.
  {
    const { sends, show, reader, allRead } = await start();
    show([25, 26]); await settle();
    sends[0].settles(2); await settle();
    for (const seq of [26, 25, 24, 23, 22]) {
      const before = sends.length;
      reader(seq); await settle();
      if (sends.length > before) sends.at(-1).settles(1);
      await settle();
    }
    assert.deepEqual(sent(sends), [[25, 26], [24, 24], [23, 23], [22, 22]], 'the first screen, then each message the Reader showed that was not reported yet');
    assert.equal(await allRead(), false, 'every message at or above the line opened in the Reader: the line fades');
  }

  // The Reader is open when a message arrives and the faded line comes back
  // under it; the Reader then shows it. Its report goes out after the open,
  // while it is unread: an open, never a range read on screen.
  {
    const { views, sends, reader, allRead } = await start();
    assert.equal(await allRead(), false, 'read elsewhere, the line has faded');
    views.messagesPage({ ...page(27, 27, null), items: [{ id: 'm27', seq: 27, author_id: 'agent-a', body: 'Arrives', topic_id: 't1' }] }, { live: true, cursor: 26 });
    await views.readUnread(async () => ({ instance_id: 'fixture', topic_id: 't1', oldest_unread: { seq: 27, id: 'm27' }, commit_seq: 60 }));
    assert.deepEqual([views.line?.seq, views.held], [27, true], 'the line comes back under the message that arrived');
    reader(27); await settle();
    assert.deepEqual(sent(sends).at(-1), [27, 27], 'the Reader reports it read');
    sends.at(-1).settles(1); await settle();
    await views.readUnread(async () => ({ instance_id: 'fixture', topic_id: 't1', oldest_unread: null, commit_seq: 70 }));
    assert.equal(views.held, false, 'shown in the Reader, the line fades once nothing is unread');
  }

  // Cards read on screen while another report is in flight wait in
  // ReadThrough, and go out after the act: they were read before it, so they
  // hold nothing. Without an act they hold the line, so the check can fail.
  for (const act of ['none', 'open', 'reply', 'mark read']) {
    const { views, sends, show, reader, allRead } = await start();
    show([25, 26]); await settle();
    show([22, 23, 24]); await settle();
    assert.deepEqual(sent(sends), [[25, 26]], act + ': the second range waits behind the first');
    if (act === 'open') reader(26);
    if (act === 'reply') views.messagesPage({ ...page(27, 27, null), items: [{ id: 'm27', seq: 27, author_id: 'fixture-person', body: 'A reply', topic_id: 't1' }] }, { live: true, cursor: 26 });
    if (act === 'mark read') views.placeAfresh();
    await settle();
    sends[0].settles(2); await settle();
    assert.deepEqual(sent(sends), [[25, 26], [22, 26]], act + ': the waiting range goes out after the act');
    sends[1].settles(3); await settle();
    assert.equal(await allRead(), act === 'none', act === 'none' ? 'read on screen with no act, the line holds' : act + ': read on screen before the act, the line fades once nothing is unread');
  }

  // Read in two pieces before the act, one in flight and one waiting, and on
  // screen together after it: nothing in the range is new, so it holds nothing.
  for (const act of ['none', 'reply', 'mark read']) {
    const { views, sends, show, allRead } = await start();
    show([25, 26]); await settle();
    show([22, 23, 24], [25, 26]); await settle();
    if (act === 'reply') views.messagesPage({ ...page(27, 27, null), items: [{ id: 'm27', seq: 27, author_id: 'fixture-person', body: 'A reply', topic_id: 't1' }] }, { live: true, cursor: 26 });
    if (act === 'mark read') views.placeAfresh();
    show([25, 26]); await settle();
    sends[0].settles(2); await settle();
    sends[1].settles(3); await settle();
    assert.deepEqual(sent(sends), [[25, 26], [22, 24]], act + ': each piece once, and nothing again');
    assert.equal(await allRead(), act === 'none', act === 'none' ? 'read on screen with no act, the line holds' : act + ': seen again after the act, cards read before it hold nothing');
  }
});

// A report whose answer is lost after Core recorded it (the connection drops,
// a phone puts the page in the background, the server restarts): the page
// cannot tell it from a report Core never saw, so its cards keep holding the
// line, which reading on screen never fades. The page here is real (noteRead,
// ReadThrough, TopicViews); Core records the report and the answer is lost.
test('a report whose answer is lost after Core recorded it keeps the New line until the reader acts', async () => {
  for (const act of ['none', 'open']) {
    const { f, card } = await readingPage();
    const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', reader: 'fixture-person', paint: kind => f.paintViews(kind), invalidate() {} });
    f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
    const recorded = [];
    f.api.command = async envelope => {
      assert.equal(envelope.kind, 'topic.read_through');
      recorded.push([envelope.args.from_seq, envelope.args.seq]);
      throw new AttemptError('Connection interrupted. Confirmation is unknown; your writing is kept.');
    };
    views.messagesPage({ ...page(20, 21, null), oldest_unread: { seq: 20, id: 'm20' }, commit_seq: 5 }, { initial: true }); await settle();
    f.observers[0].callback([20, 21].map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })));
    await settle(); await settle();
    assert.deepEqual(recorded, [[20, 21]], act + ': Core recorded the first screen; its answer was lost');
    if (act === 'open') { f.registry.current = { source: { source_ref: { kind: 'message', id: 'm21' }, topic_id: 't1', seq: 21, author: 'agent-a' }, editors: {}, mode: 'reply' }; f.observers[0].callback([]); await settle(); }
    // Core then says nothing is unread, at a later commit.
    await views.readUnread(async () => ({ instance_id: 'fixture', topic_id: 't1', oldest_unread: null, commit_seq: 50 }));
    assert.equal(views.held, act === 'none', act === 'none' ? 'read on screen and recorded, its answer lost: the line still holds' : 'opened in the Reader, the line fades');
  }
});

// What is drawn above the messages after they paint, in their column
// (docs/agents.md): the marks line, and on a conversation page its Show row
// and header, which land with the conversation's read. Each would push the
// cards down, so no card is read on screen until each has had its first
// answer, read or refused; then the cards on screen are. The outcome rail is
// never above them (beside the topic, or in the phone's drawer), so a read of
// the rail, held, holds no card back. Each read is held in turn, alone.
test('no card is read on screen until every fill drawn above the messages has had its first answer, read or refused, and a fill of the rail holds none back', async t => {
  const fills = [
    { fill: 'the marks line', page: 'topic', holds: name => name === 'marks', above: true },
    { fill: 'conversation reply metadata', page: 'conversation', holds: name => name === 'conversation', above: false },
    { fill: 'the topics rail', page: 'topic', holds: name => name === 'workspace_topics', above: false },
    { fill: 'the conversation row', page: 'topic', holds: name => name === 'conversation', above: false },
    { fill: 'the Pipeline row', page: 'topic', holds: name => name === 'pipeline_row', above: false },
    { fill: '← Outcomes with its light', page: 'topic', holds: (name, args) => name === 'attention' && args.workspace_id === 'w1', above: false },
    { fill: 'the conversation page\'s topics rail', page: 'conversation', holds: name => name === 'workspace_topics', above: false },
  ];
  for (const { fill, page: kind, holds, above } of fills) {
    for (const answer of ['read', 'refused']) await t.test(`${fill}, ${answer}`, withFixtureResources(async () => {
      const label = `${fill} on a ${kind} page, ${answer}`;
      const f = fixture('https://fixture/?topic=t1', { history: { state: null, replaceState() {} } }); Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
      if (kind === 'conversation') f.topic.kind = 'conversation';
      f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
      Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
      const view = f.api.view, held = [];
      f.api.view = (name, args, options) => {
        if (!holds(name, args ?? {}) || held.length) return view(name, args, options);
        const release = defer(); held.push(release);
        return release.promise.then(() => { if (answer === 'refused') throw new AttemptError('Refused.', 503); return view(name, args, options); });
      };
      const ranges = () => f.calls.filter(c => c.kind === 'topic.read_through').map(c => [c.envelope.args.from_seq, c.envelope.args.seq]);
      await f.initialize(); await settle();
      assert.equal(held.length, 1, label + ': the page asked for it once, and it is held');
      assert.equal(f.document.body.classList.contains('conversation-page'), false, label + ': every topic uses the ordinary page');
      for (let seq = 20; seq <= 22; seq++) f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: 'agent-a', body: 'Body ' + seq, topic_id: 't1' });
      f.views.newest = 22; f.paintViews('messages'); await settle();
      const card = seq => f.observers[0].targets.find(target => target.dataset.seq === seq);
      f.observers[0].callback([21, 22].map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })));
      for (const handler of f.events.filter(e => e[0] === 'window-handler' && e[1] === 'focus')) handler[2]();
      await settle(); await settle();
      assert.deepEqual(ranges(), above ? [] : [[21, 22]], above ? label + ': while it is unanswered, no card on screen is read'
        : label + ': it is not above the messages, so the cards on screen are read while it is unanswered');
      held[0].resolve(); await settle(); await settle(); await settle();
      assert.deepEqual(ranges(), [[21, 22]], label + ': once it has its answer, the cards on screen are read, once');
    }));
  }
});

// A model of IntersectionObserver for vertical scrolling: an entry is queued
// when a target's threshold index or isIntersecting changes, and an edge-
// adjacent (zero-area) intersection counts as intersecting.
function viewport(observers, height, boxes) {
  const known = new Map();
  return top => {
    for (const observer of observers) {
      const [above, , below] = (observer.options.rootMargin ?? '0% 0px 0% 0px').split(' ').map(value => parseFloat(value) / 100 * height);
      const rootTop = top - above, rootBottom = top + height + below, thresholds = [observer.options.threshold].flat();
      const entries = [];
      for (const target of observer.targets) {
        const box = boxes.get(Number(target.dataset.seq));
        const from = Math.max(box.top, rootTop), to = Math.min(box.top + box.height, rootBottom);
        const isIntersecting = from <= to, ratio = isIntersecting ? (to - from) / box.height : 0;
        const index = thresholds.findIndex(value => value > ratio), state = (index < 0 ? thresholds.length : index) + ':' + isIntersecting;
        const key = `${observer.options.rootMargin}|${target.dataset.seq}`;
        if (known.get(key) === state) continue;
        known.set(key, state);
        entries.push({ target, isIntersecting, intersectionRatio: ratio, intersectionRect: { height: Math.max(0, to - from) }, rootBounds: { height: rootBottom - rootTop } });
      }
      if (entries.length) observer.callback(entries);
    }
  };
}

test('a card taller than four viewports is read when the person scrolls through it', async () => {
  const { f, ranges } = await readingPage();
  for (const seq of [30, 31, 32]) f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: 'agent-a', body: 'Body', topic_id: 't1' });
  f.paintViews('messages'); await settle();
  // #30 fills the top of the viewport; #31 below it is five viewports tall.
  const scroll = viewport(f.observers, 600, new Map([[30, { top: 0, height: 400 }], [31, { top: 400, height: 3000 }], [32, { top: 3400, height: 100 }]]));
  const reads = [];
  for (let top = 0; top <= 2600; top += 50) {
    scroll(top); await settle(); await settle();
    reads.push([top, ranges().some(([from, through]) => from <= 31 && 31 <= through)]);
  }
  assert.deepEqual(ranges()[0], [30, 30], 'the short card on screen at the start is read alone');
  // It covers half the 600-pixel viewport once scrolled 100 pixels.
  assert.deepEqual(reads.filter(([top]) => top <= 100), [[0, false], [50, false], [100, true]], 'the tall card is read once it covers half the viewport, not before');
});

test('a message sent by name opens where it can even when the page never started', async () => {
  const f = fixture();
  // No initialize: the page's start failed, so it has no navigation of its own.
  await f.openSent({ id: 'd1', topic_readable: true, topic: { id: 't9', title: 'Plans' } });
  await f.openSent({ id: 'd2', topic_readable: false, topic: { id: 't8', title: 'Lost' } });
  assert.deepEqual(f.events.filter(event => event[0] === 'navigate').map(event => event[1]), ['?topic=t9', '/']);
});
// A person in the topic's people: one pill, at the bottom of the page.
const isPill = node => String(node.className ?? '').split(' ').includes('person-pill');
// "+ Add" opens the filter; Return in it adds the name typed (or the one name it still offers).
const add = async (host, id) => {
  const opener = walk(host).find(node => node.textContent === '+ Add');
  if (opener['aria-expanded'] !== 'true') opener.onclick();
  const input = walk(host).find(node => node.className === 'people-add').children.find(node => node.tagName === 'INPUT');
  input.value = id;
  input.onkeydown({ key: 'Enter', isComposing: false, repeat: false, preventDefault() {}, stopPropagation() {} });
  await drain();
};
const addToTopic = async (host, id) => {
  const opener = walk(host).find(node => node.classList?.contains('topic-empty-seat'));
  if (opener['aria-expanded'] !== 'true') opener.onclick();
  const chip = walk(host).find(node => node.dataset?.id === id);
  assert.ok(chip, `the team offers ${id}`);
  await chip.onclick();
  await drain();
};
const removeButton = (host, id) => walk(host).find(node => node['aria-label'] === `Remove ${id}`);
// Envelopes come from the page's realm; compare them as data.
const sentOf = (f, kind, field) => JSON.parse(JSON.stringify(f.calls.filter(call => call.kind === kind).map(call => [call.envelope.expected[field], call.envelope.args])));

test('a topic\'s manager adds team members and removes participants, and the composer offers the team and participants', async () => {
  const f = fixture('https://fixture/?topic=t1', { setTimeout: () => 1, clearTimeout() {} });
  pickerApi(f);
  await f.initialize();
  await drain();
  assert.deepEqual(f.get('directory-names').children.map(option => [option.value, option.label, option.dataset.actorId]), [['Tony', 'human', 'tony']]);
  assert.deepEqual(f.get('addressable-names').children.map(option => [option.value, option.label, option.dataset.actorId]),
    [['Fixture', 'human', 'fixture-person'], ['Ally', 'agent', 'ally'], ['fable', 'agent', 'fable']], 'team entries, which carry names, come first');
  await addToTopic(f.get('participants'), 'ally');
  assert.equal(walk(f.get('participants')).some(node => node.dataset?.id === 'tony'), false);
  assert.equal(walk(f.get('participants')).some(node => node.tagName === 'INPUT'), false);
  f.pickers.topic.version += 1; // A commit on another device has yet to reach the page.
  await removeButton(f.get('participants'), 'fable').onclick();
  assert.deepEqual(sentOf(f, 'participation.set', 'topic_revision'),
    [[3, { actor_id: 'ally', present: true }], [4, { actor_id: 'fable', present: false }], [5, { actor_id: 'fable', present: false }]],
    'a remove starts with the add receipt version and retries once after another device moves it on');
  assert.deepEqual(f.pickers.participants.map(row => row.actor_id), ['fixture-person', 'ally']);
  assert.ok(f.events.some(([kind]) => kind === 'request'), 'a change asks for fresh views');
  assert.equal(walk(f.get('participants')).find(node => node.className === 'notice').hidden, true);
});

test('a conflict that persists is said plainly, and a disabled person is not offered to the composer', async () => {
  const f = fixture();
  pickerApi(f);
  f.pickers.members[1].enabled = false;
  f.pickers.participants[1].enabled = false;
  f.pickers.members.push({ actor_id: 'tony', kind: 'human', name: 'Tony', enabled: true });
  await f.initialize();
  await drain();
  assert.deepEqual(f.get('addressable-names').children.map(option => option.dataset.actorId), ['fixture-person', 'tony']);
  const command = f.api.command;
  f.api.command = async envelope => { f.pickers.topic.version += 1; return command(envelope); };
  await addToTopic(f.get('participants'), 'tony');
  assert.equal(walk(f.get('participants')).find(node => node.className === 'notice').textContent, 'Someone else changed this at the same moment. Try again.');
  assert.equal(sentOf(f, 'participation.set', 'topic_revision').length, 2, 'one more send, never a loop');
});

test('a creator can add and remove topic participants, and another reader can add', async () => {
  const creator = fixture();
  pickerApi(creator, { topic: { owner_id: 'tony', creator_id: 'fixture-person' } });
  await creator.initialize();
  const opener = walk(creator.get('participants')).find(node => node['aria-label'] === 'Add to this topic');
  assert.ok(opener, 'its manager is offered Add to this topic');
  assert.equal(opener.getAttribute('aria-label'), 'Add to this topic');
  assert.equal(removeButton(creator.get('participants'), 'fable'), undefined);
  opener.onclick();
  assert.equal(opener['aria-label'], 'Done');
  assert.equal(opener.getAttribute('aria-label'), 'Done');
  assert.ok(removeButton(creator.get('participants'), 'fable'));
  opener.onclick();
  assert.equal(opener['aria-label'], 'Add to this topic');

  const f = fixture();
  pickerApi(f, { topic: { owner_id: 'tony', creator_id: 'tony' } });
  await f.initialize();
  const nodes = walk(f.get('participants'));
  assert.deepEqual([nodes.find(node => node.className === 'people-add topic-add-row').hidden, nodes.some(node => node.textContent === '×'), nodes.some(node => node.classList?.contains('topic-empty-seat'))], [true, false, true]);
  // A pill's words, as the DOM's textContent gives them: the name is a span inside it, an agent's a button.
  assert.deepEqual(nodes.filter(isPill).map(node => node.children.map(child => child.textContent ?? child).join('')), ['fixture-person', 'fable']);
});

test('the directory and the team behind the composer are read again when someone starts naming', async () => {
  const f = fixture();
  pickerApi(f);
  await f.initialize();
  await drain();
  f.pickers.actors.push({ id: 'newcomer', kind: 'agent', name: 'Newcomer' });
  focusIn(f, 'directory-names');
  await drain();
  assert.deepEqual(f.get('directory-names').children.map(option => option.value), ['Tony', 'Newcomer']);
  f.pickers.actors.push({ id: 'second', kind: 'agent', name: 'Second' });
  focusIn(f, 'directory-names');
  await drain();
  assert.equal(f.get('directory-names').children.length, 3, 'each focus reads again');
  f.pickers.members = f.pickers.members.filter(row => row.actor_id !== 'ally');
  focusIn(f, 'addressable-names');
  await drain();
  assert.deepEqual(f.get('addressable-names').children.map(option => option.dataset.actorId), ['fixture-person', 'fable'], 'someone removed from the team is no longer offered');
});

test('a team read on focus that fails keeps the team the page had; one refused for want of permission drops it', async () => {
  const f = fixture();
  pickerApi(f);
  await f.initialize();
  await drain();
  showComposer(f);
  const offered = () => f.get('addressable-names').children.map(option => option.dataset.actorId);
  const mark = name => {
    nameIn(f, 'inline-recipient-input', name);
    return f.get('inline-recipient-chips').children.find(node => node.dataset.name === name).className;
  };
  assert.deepEqual([offered(), mark('stranger')], [['fixture-person', 'ally', 'fable'], 'chip unreachable']);
  // A busy server sheds the background read just as the person starts naming.
  f.pickers.membersRefused = true;
  focusIn(f, 'addressable-names');
  await drain();
  assert.deepEqual(offered(), ['fixture-person', 'ally', 'fable'], 'a busy read is not an empty team');
  assert.equal(mark('outsider'), 'chip unreachable', 'reach is still known');
  const view = f.api.view;
  f.api.view = async (name, args) => name === 'workspace_members' ? { error: { code: 'FORBIDDEN', message: 'No permission for this workspace' } } : view(name, args);
  focusIn(f, 'addressable-names');
  await drain();
  assert.deepEqual([offered(), mark('elsewhere')], [['fixture-person', 'fable'], 'chip'], 'a reader no longer allowed to list the team is offered no team and marks nobody');
});

test('an outcome\'s owner changes its team on the outcome page; the owner cannot be removed there', async () => {
  const f = fixture('https://fixture/?workspace=w1');
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.live = stream(); f.useLive(f.live);
  pickerApi(f);
  await f.initialize();
  const team = f.get('team-people');
  assert.equal(f.get('outcome-team').hidden, false);
  assert.deepEqual(walk(team).filter(node => node.textContent === '×').map(node => node['aria-label']), ['Remove Ally']);
  await add(team, 'tony');
  await drain();
  // Someone's message elsewhere in the outcome moves its revision on.
  f.pickers.workspace.version += 1;
  await removeButton(team, 'Ally').onclick();
  await drain();
  assert.deepEqual(sentOf(f, 'workspace.member_set', 'workspace_revision'),
    [[5, { actor_id: 'tony', present: true }], [6, { actor_id: 'ally', present: false }], [7, { actor_id: 'ally', present: false }]]);
  assert.deepEqual(f.pickers.members.map(row => row.actor_id), ['fixture-person', 'tony']);
  const people = () => walk(team).filter(node => node.classList?.contains('person-pill')).map(node => node.children[0].textContent);
  assert.deepEqual(people(), ['Fixture', 'Tony'], 'the shared participant pills show the reread team');

  // A team that cannot be read keeps the chips it had and says so.
  f.pickers.membersRefused = true;
  await commit(f.live, 2);
  assert.deepEqual(people(), ['Fixture', 'Tony']);
  assert.match(walk(team).find(node => node.className === 'notice').textContent, /^The team could not be read/);

  // Someone else's commit: the page rereads the outcome, so its revision and team stay current.
  const live = { listeners: [], listen(fn) { this.listeners.push(fn); } };
  const watched = fixture('https://fixture/?workspace=w1');
  watched.inject({ api: watched.api, bootstrap: watched.bootstrap });
  pickerApi(watched);
  watched.useLive(live);
  await watched.initialize();
  const reads = () => watched.calls.filter(call => call.name === 'workspace_members').length;
  const before = reads();
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 9 });
  await drain();
  assert.equal(reads(), before + 1, 'a commit rereads the team');

  const other = fixture('https://fixture/?workspace=w1');
  other.inject({ api: other.api, bootstrap: other.bootstrap });
  pickerApi(other, { workspace: { owner_id: 'tony' } });
  await other.initialize();
  assert.equal(walk(other.get('team-people')).find(node => node.className === 'people-add').hidden, true);
  assert.equal(walk(other.get('team-people')).some(node => node.textContent === '+ Add'), false,
    'a member has no management opener after the coordinator picker moves to the cards');
  assert.equal(other.get('team-heading').href, '?team=w1', 'a member can reach the team cards from the outcome');
  assert.equal(other.runObservation('teamInvite.opener.hidden'), true, 'Invite keeps its existing rights');
  assert.deepEqual([f.get('outcome-purpose').hidden, other.get('outcome-purpose').hidden], [false, true], 'its owner sets the purpose in place; a member reads it');

  // Its coordinator organises it beside the owner, so they set the purpose too.
  const coordinator = fixture('https://fixture/?workspace=w1');
  coordinator.inject({ api: coordinator.api, bootstrap: coordinator.bootstrap });
  pickerApi(coordinator, { workspace: { owner_id: 'tony', coordinator_id: 'fixture-person' } });
  await coordinator.initialize();
  assert.equal(coordinator.get('outcome-purpose').hidden, false, 'the coordinator sets the purpose in place');
  assert.equal(walk(other.get('team-people')).some(node => node.textContent === '×'), false, 'a member who is not the owner only sees the team');
});

test('an outcome that becomes unavailable stops showing its team', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream();
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  pickerApi(f);
  await f.initialize();
  assert.equal(f.get('outcome-team').hidden, false);
  const view = f.api.view;
  f.api.view = async (name, args) => name === 'workspace' ? { error: { code: 'FORBIDDEN', message: 'No permission for this workspace' } } : view(name, args);
  await commit(live, 2);
  assert.equal(f.get('topic-title').textContent, 'Outcome unavailable');
  assert.equal(f.get('outcome-team').hidden, true);
});

// Every element under a node; text children are skipped.
const deep = node => node.children.flatMap(child => typeof child === 'object' ? [child, ...deep(child)] : []);

// Where a topic stands, wired into the page: a tapped chip saves at once at
// the topic's current version, a commit asks for fresh views, and a fresh
// topic view repaints the panel.
test('a topic page says where it stands, saves a tapped state or person fenced on where it stands, and repaints from fresh data', async () => {
  const f = fixture();
  pickerApi(f);
  await f.initialize();
  const panel = f.get('topic-state');
  const all = () => deep(panel), find = predicate => all().find(predicate);
  const classes = node => String(node.className ?? '').split(' ');
  // The four state chips, by the one that is lit.
  const lit = () => all().filter(node => node.dataset?.state && node['aria-pressed'] === 'true').map(node => node.textContent);
  const chip = words => find(node => classes(node).includes('choice-chip') && node.textContent === words);
  const notice = () => find(node => classes(node).includes('notice'));
  assert.equal(panel.hidden, false);
  assert.deepEqual(lit(), ['Active'], 'the state that holds is the lit chip');
  assert.equal(find(node => node.textContent === 'Save'), undefined, 'there is no Save to press');
  const requests = () => f.events.filter(([kind]) => kind === 'request').length, before = requests();
  await chip('Ready for review').onclick();
  // Envelopes come from the page's realm; compare them as data.
  const sent = () => JSON.parse(JSON.stringify(f.calls.filter(call => call.kind === 'topic.update').map(call => [call.envelope.target, call.envelope.expected.topic_fields, call.envelope.args])));
  const stands = (state, waiting_on = []) => ({ state, waiting_on });
  assert.deepEqual(sent(), [[{ topic_id: 't1' }, stands('active'), { state: 'review', keep_note: true }]], 'one tap, one change, fenced on where it stands');
  assert.deepEqual([f.pickers.topic.state, f.pickers.topic.version], ['review', 4], 'Core took the change');
  assert.deepEqual([notice()?.hidden, notice()?.textContent, classes(notice()).includes('quiet')], [false, 'Saved', true], 'a quiet Saved, not a refusal');
  assert.deepEqual(lit(), ['Ready for review'], 'Core\'s answer is painted before any fresh read');
  assert.equal(requests(), before + 1, 'a committed change asks for fresh views');
  // The next change is fenced on what the first one made; Waiting then
  // offers the topic's people, the reader first as you.
  await chip('Waiting').onclick();
  assert.deepEqual(sent()[1], [{ topic_id: 't1' }, stands('review'), { state: 'waiting', keep_note: true }]);
  const people = find(node => classes(node).includes('people-chips'));
  assert.deepEqual([people.parent.hidden, people.children.map(node => node.textContent)], [false, ['you', 'fable']]);
  await chip('fable').onclick();
  assert.deepEqual(sent()[2], [{ topic_id: 't1' }, stands('waiting'), { state: 'waiting', waiting_on: ['fable'], keep_note: true }]);
  assert.deepEqual([f.pickers.topic.version, chip('fable')['aria-pressed'], chip('you')['aria-pressed']], [6, 'true', 'false']);
  Object.assign(f.views, { topic: { ...f.views.topic, version: 7, state: 'done', state_note: 'Shipped', waiting_on: [] }, messages: new Map() });
  f.paintViews('topic');
  assert.deepEqual(lit(), ['Done'], 'a fresh topic view repaints the panel');
  assert.equal(find(node => node.id === 'topic-state-note')?.value, 'Shipped');
  assert.equal(people.parent.hidden, true, 'a done topic offers nobody to wait on');
});

// A tap whose answer was lost goes again when the browser is back online, as
// the same command: the same operation id, so Core runs it at most once.
// Closing acts require real durable storage; item1000's native Core/IDB checks
// own their recovery. This adapter checks the unchanged non-closing state path.
for (const [how, back] of [['online', f => { for (const [, name, handler] of f.events.filter(([kind]) => kind === 'window-handler')) if (name === 'online') handler(); }],
  ['on the live feed', f => f.live.emit({ kind: 'state', state: 'live' })]]) {
  test(`a topic page sends a lost non-closing state tap again when it is back ${how}, as the same operation`, async () => {
    const f = fixture();
    f.live = stream(); f.useLive(f.live);
    pickerApi(f);
    await f.initialize();
    const panel = f.get('topic-state');
    const chip = words => deep(panel).find(node => String(node.className ?? '').split(' ').includes('choice-chip') && node.textContent === words);
    const core = f.api.command, envelopes = [];
    let offline = true;
    f.api.command = async envelope => { envelopes.push(JSON.parse(JSON.stringify(envelope))); if (offline && envelope.kind === 'topic.update') throw Error('Connection interrupted.'); return core(envelope); };
    await chip('Ready for review').onclick();
    assert.deepEqual([envelopes.length, f.pickers.topic.state ?? 'active'], [1, 'active'], 'lost: Core never saw it');
    offline = false;
    back(f);
    await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
    assert.equal(envelopes.length, 2, 'sent again once');
    assert.deepEqual(envelopes[1], envelopes[0], 'the same envelope, operation id and all');
    assert.equal(f.pickers.topic.state, 'review');
  });
}

// Item 86: every outcome's questions are listed on the Outcomes home only; an
// outcome's own page says its questions once, in "Where it stands".
const waitingPage = async (href, waiting) => {
  const f = fixture(href);
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  pickerApi(f);
  const view = f.api.view;
  f.api.view = async (name, args, options) => name === 'attention'
    ? { instance_id: 'fixture', unread: 0, addressed: 0, latest_addressed: [], waiting_on_me: waiting().length, latest_waiting: waiting() }
    : view(name, args, options);
  const live = { listeners: [], listen(fn) { this.listeners.push(fn); } };
  f.useLive(live);
  await f.initialize();
  return { f, live };
};

test('an outcome page does not list what waits on the reader, even as attention answers come', async () => {
  const waiting = [{ id: 't7', title: 'First', title_truncated: false, note: '', state_by: 'fable', state_ms: null, workspace: { id: 'w2', title: 'Pitch deck', title_truncated: false } }];
  const { f, live } = await waitingPage('https://fixture/?workspace=w1', () => waiting);
  const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(setImmediate); };
  await settle();
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 9 });
  await settle();
  assert.equal(waiting.length, 1, 'something waits on the reader');
  assert.deepEqual(f.get('waiting-on-you').children, [], 'the Waiting on you box is not painted on an outcome page');
});

test('the Outcomes home lists what waits on the reader, and follows each new attention answer', async () => {
  let now = 0;
  const f = fixture('https://fixture/', { performance: { now: () => now } });
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  pickerApi(f);
  let waiting = [{ id: 't7', title: 'First', title_truncated: false, note: '', state_by: 'fable', state_ms: null }];
  const view = f.api.view;
  f.api.view = async (name, args, options) => name === 'attention'
    ? { instance_id: 'fixture', unread: 0, addressed: 0, latest_addressed: [], waiting_on_me: waiting.length, latest_waiting: waiting }
    : view(name, args, options);
  const live = { listeners: [], listen(fn) { this.listeners.push(fn); } };
  f.useLive(live);
  await f.initialize();
  const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(setImmediate); };
  await settle();
  const titles = () => deep(f.get('waiting-on-you')).filter(node => node.href?.startsWith('?topic=')).map(node => node.textContent);
  waiting = [{ id: 't8', title: 'Second', title_truncated: false, note: 'Pick one', state_by: 'fable', state_ms: null }, ...waiting];
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 9 });
  await settle();
  assert.deepEqual(titles(), ['Second', 'First'], 'a commit brings the new list');
  assert.equal(f.get('waiting-on-you').hidden, false);
  now += 1000;
  waiting = [];
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 10 });
  await settle();
  assert.equal(f.get('waiting-on-you').hidden, true, 'nothing waits, so nothing is listed');
});
const outcomesPage = (f, held) => {
  const answers = [];
  f.api.view = async (name, args) => {
    f.calls.push({ name, args });
    if (name === 'workspaces') { const next = answers.shift(); return typeof next === 'function' ? next() : next; }
    if (name === 'workspace') return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Outcome', owner_id: 'fixture-person', version: 1 } };
    return { instance_id: 'fixture', items: [], next_cursor: null };
  };
  const row = id => ({ id, owner_id: 'o', title: id, title_truncated: false, version: 1 });
  return { answers, page: ids => ({ instance_id: 'fixture', items: ids.map(row), next_cursor: null }), reads: () => f.calls.filter(call => call.name === 'workspaces').length };
};

test('a commit while the outcomes page reads its first list is read after that read', async () => {
  const f = fixture('https://fixture/?'), live = stream(), o = outcomesPage(f);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  let release; o.answers.push(() => new Promise(resolve => release = resolve), o.page(['a', 'b']));
  const started = f.initialize(); await drain();
  assert.equal(o.reads(), 1);
  live.emit({ kind: 'commit', seq: 6 });
  release(o.page(['a'])); await started; await drain();
  assert.equal(o.reads(), 2, 'the commit asked for a read after the first');
  assert.deepEqual([...f.owners().outcomeRail.pages.items.map(item => item.id)], ['a', 'b']);
});

test('a commit while a reload reads the outcomes is read after it, and a failed reload is read again when the stream returns', async () => {
  const f = fixture('https://fixture/?'), live = stream(), o = outcomesPage(f);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  o.answers.push(o.page(['a'])); await f.initialize(); await drain();
  let release; o.answers.push(() => new Promise(resolve => release = resolve), o.page(['a', 'b']));
  live.emit({ kind: 'commit', seq: 6 }); await drain();
  live.emit({ kind: 'commit', seq: 7 });
  release(o.page(['a'])); await drain();
  assert.equal(o.reads(), 3);
  assert.deepEqual([...f.owners().outcomeRail.pages.items.map(item => item.id)], ['a', 'b']);
  o.answers.push(() => Promise.reject(Object.assign(Error('This read could not enter its bounded lane.'), { status: 503 })));
  live.emit({ kind: 'commit', seq: 8 }); await drain();
  assert.equal(f.get('retry-workspaces').hidden, false);
  live.emit({ kind: 'state', state: 'down' }); await drain();
  assert.equal(o.reads(), 4, 'the stream going down reads nothing');
  o.answers.push(o.page(['a', 'b', 'c']));
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(o.reads(), 5, 'the stream coming back reads the list again');
  assert.deepEqual([...f.owners().outcomeRail.pages.items.map(item => item.id)], ['a', 'b', 'c']);
  assert.equal(f.get('retry-workspaces').hidden, true);
});

// The shell's single outcome-list answer also serves the body's Also waiting.
// The main column does not show the old outcomes list.
test('on an outcome page a commit refreshes the shared outline and republishes its cards beside the other outcome reads', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream(), outline = mountOutcomeOutline(f);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  const view = f.api.view;
  let title = 'Before the commit';
  f.api.view = async (name, args, options) => {
    if (name === 'workspace') { f.calls.push({ name, args }); return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Outcome', owner_id: 'fixture-person', version: 1 } }; }
    if (name === 'workspaces') { f.calls.push({ name, args }); return { instance_id: 'fixture', items: [{ id: 'w1', title: 'Outcome', title_truncated: false, owner_id: 'fixture-person', version: 1 }], next_cursor: null }; }
    if (name === 'workspace_topics') {
      f.calls.push({ name, args });
      return { instance_id: 'fixture', items: [{ ...f.topic, title, list_position: 1, activity_ms: 1, home: null, aliases: [] }],
        next_cursor: null, conversation_topic: null, folders: [] };
    }
    return view(name, args, options);
  };
  await f.initialize(); await drain();
  const count = name => f.calls.filter(call => call.name === name).length;
  const before = { workspaces: count('workspaces'), workspace: count('workspace'), topics: count('workspace_topics') };
  assert.equal(before.topics, 1, 'a folded outline needs only the outcome home’s top-level cards read');
  assert.deepEqual(outcomeCardTitles(f), ['Before the commit']);
  title = 'After the commit';
  live.emit({ kind: 'commit', seq: 9 }); await drain();
  assert.deepEqual({ workspaces: count('workspaces'), workspace: count('workspace'), topics: count('workspace_topics') },
    { workspaces: before.workspaces + 1, workspace: before.workspace + 1, topics: before.topics + 1 });
  assert.ok(f.calls.filter(call => call.name === 'workspace_topics').every(call => call.args.scope === 'root' && !call.args.folder_id));
  assert.equal(outline.cardRail.pages.items[0].title, title);
  assert.deepEqual(outcomeCardTitles(f), ['After the commit'], 'the outline republishes its new state to the cards');
  assert.equal(f.get('rail').hidden, false, 'the outcome page keeps the shared rail');
  assert.equal(f.get('outcome-navigation').hidden, true, 'and shows no list of outcomes');
  f.document.visibilityState = 'hidden';
  live.emit({ kind: 'commit', seq: 10 }); await drain();
  assert.deepEqual([count('workspaces'), count('workspace_topics')], [before.workspaces + 1, before.topics + 1], 'a hidden page waits');
});

// The outcome page with the light and the Also-waiting line together. The
// light counts every wait on the reader; the line names only outcomes the
// reader can list. waits: outcome ids with a wait on the reader; listed: the
// outcome rows the reader can list, each { id, asks }.
const lightAndLine = async (waits, listed) => {
  const f = fixture('https://fixture/?workspace=w5'), live = stream();
  mountOutcomeOutline(f);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  const state = { waits, listed, failing: null };
  const lit = asks => asks ? { light: 'waiting', label: 'Waiting on you', short: { kind: 'asks', count: asks }, unreadable: false }
    : { light: 'quiet', label: 'Quiet', short: { kind: 'since', ms: 1 }, unreadable: false };
  f.api.view = async (name, args) => {
    f.calls.push({ name, args });
    if (name === 'unfollowed_outcomes') return { instance_id: 'fixture', outcomes: [], stand_ins: {}, unfollow_revision: 0 };
    if (name === 'attention') return { instance_id: 'fixture', unread: 0, addressed: 0, latest_addressed: [], waiting_on_me: 0, latest_waiting: [],
      waiting_outcomes: { count: state.waits.length, here: state.waits.includes(args?.workspace_id) } };
    if (name === 'workspaces') {
      if (state.failing) throw state.failing;
      return { instance_id: 'fixture', next_cursor: null, items: state.listed.map(({ id, asks }) => ({ id, owner_id: 'o', title: 'Outcome ' + id, title_truncated: false, version: 1, light: lit(asks) })) };
    }
    if (name === 'workspace') return { instance_id: 'fixture', workspace: { id: 'w5', title: 'Five', owner_id: 'fixture-person', version: 1 } };
    return { instance_id: 'fixture', items: [], next_cursor: null };
  };
  await f.initialize(); await drain(); await drain();
  const words = f.get('elsewhere-words'), also = f.get('also-waiting');
  // Seen: on the page, with nothing between it and the outcome page hidden.
  const seen = node => { for (let at = node; at; at = at.parent) { if (at.hidden) return false; if (at === f.get('outcome-page')) return true; } return false; };
  const textOf = node => typeof node === 'string' ? node : (node.textContent || '') + (node.children ?? []).map(textOf).join('');
  return { f, live, state, words, also, seen, textOf };
};

test('on an outcome page a wait in an outcome the reader is not on the team of is said in words beside "← Outcomes"', async () => {
  // agent-b reads w5; the wait is in w6, whose team they are not on, so their outcomes are w1 and w5.
  const { words, also, f } = await lightAndLine(['w6'], [{ id: 'w1' }, { id: 'w5' }]);
  assert.equal(f.get('outcome-light').hidden, false, 'the light is lit');
  assert.equal(also.hidden, true, 'the Also-waiting line cannot name w6');
  assert.equal(words.hidden, false, 'so the light says it in words');
  assert.equal(words.textContent, '1 other outcome is waiting on you');
});

test('on an outcome page the light keeps its words unseen only while the Also-waiting line names every outcome it counts', async () => {
  const { words, also, live, state, textOf } = await lightAndLine(['w2'], [{ id: 'w2', asks: 1 }, { id: 'w5' }]);
  assert.equal(also.hidden, false); assert.equal(textOf(also), 'Also waiting on you: 1 in Outcome w2 ›');
  assert.equal(words.hidden, true, 'the line names it: the light without its words');
  // A second wait, in an outcome the reader cannot list.
  state.waits = ['w2', 'w9'];
  live.emit({ kind: 'commit', seq: 5 }); await drain(); await drain();
  assert.equal(words.hidden, false, 'the line names one of two: the words say both');
  assert.equal(words.textContent, '2 other outcomes are waiting on you');
});

test('on an outcome page a failed read of the outcome list says so with Retry where the person sees it, and its stale line goes', async () => {
  const { f, words, also, live, state, seen, textOf } = await lightAndLine(['w2'], [{ id: 'w2', asks: 1 }, { id: 'w5' }]);
  assert.equal(also.hidden, false); assert.equal(words.hidden, true);
  const notice = f.get('outcomes-status'), retry = f.get('retry-workspaces');
  assert.equal(seen(notice) && !notice.hidden, false, 'no notice while the list reads');
  // The next read fails, and the wait in w2 has been answered meanwhile.
  state.failing = Object.assign(Error('This read could not enter its bounded lane.'), { status: 503 });
  live.emit({ kind: 'commit', seq: 6 }); await drain(); await drain();
  assert.equal(also.hidden, true, 'the line from the last rows is not shown as if fresh');
  assert.equal(seen(notice), true, 'the failure is said on the outcome page, not in the hidden rail');
  assert.match(notice.textContent, /could not enter its bounded lane/);
  assert.equal(seen(retry), true, 'with Retry beside it');
  assert.equal(words.hidden, false, 'and the light, read apart from the list, says what waits in words');
  // Retry reads the list again.
  state.failing = null;
  await retry.onclick(); await drain();
  assert.equal(notice.hidden, true); assert.equal(retry.hidden, true);
  assert.equal(also.hidden, false); assert.equal(textOf(also), 'Also waiting on you: 1 in Outcome w2 ›');
  assert.equal(words.hidden, true);
});

test('the page starts its attention from the bootstrap\'s number', async () => {
  const f = fixture('https://fixture/?'), o = outcomesPage(f);
  o.answers.push(o.page([]));
  f.bootstrap.attention = { after: 41 };
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  await f.initialize();
  assert.equal(f.owners().attention.after, 41);
});

test('835 removes Sent to you by name without marking any delivery read', async () => {
  const f = fixture('https://fixture/?'), o = outcomesPage(f), view = f.api.view;
  o.answers.push(o.page([]));
  const lost = { id: 'd1', seq: 3, topic_readable: false, topic: { id: 't9', title: 'Lost', title_truncated: false }, message: { author_id: 'tony', body: 'Hi' } };
  f.api.view = async (name, args) => name === 'attention' ? (f.calls.push({ name }), { instance_id: 'fixture', unread: 1, addressed: 1, latest_addressed: [lost] }) : view(name, args);
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  await f.initialize(); await drain();
  const nodes = host => host.children.filter(child => typeof child === 'object').flatMap(child => [child, ...nodes(child)]);
  assert.equal(nodes(f.get('sent-to-you')).length,0,'835 removes the play-by-play wall even when there are addressed messages');
  assert.equal(f.calls.filter(call=>call.kind==='delivery.ack').length,0,'hiding the wall acknowledges nothing');
});

// A topic page whose server keeps the read lanes apart, with the real recovery
// cleanup and the real freshness pass on a clock the test runs.
function partitionedTopic() {
  const jobs = new Map(); let serial = 0;
  const clock = { jobs, setTimeout(fn, ms) { jobs.set(++serial, { fn, ms }); return serial; }, clearTimeout(id) { jobs.delete(id); } };
  const binding = { instance_id: 'fixture', actor_id: 'fixture-person', authority_id: 'a', authority_epoch: 'e' };
  const scope = { kind: 'topic', id: 't1' };
  const cursor = seq => ({ v: 1, kind: 'checkpoint', ...binding, scope, after_seq: seq });
  const f = fixture('https://fixture/?topic=t1', {
    initialViews: async () => cursor(1),
    Freshness: class extends Freshness { constructor(options) { super({ ...options, timers: clock, yieldRead: async () => {} }); } } });
  f.bootstrap.authority = { authority_id: 'a', authority_epoch: 'e' }; f.registry.runtime.current = f.bootstrap.authority;
  f.bootstrap.transport = { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 }, background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } };
  const cleanup = new RecoveryCleanup({ api: f.api, bootstrap: f.bootstrap, journal: {}, runtime: { readTimeoutMs: 5000 }, changed() {} });
  f.registry.cleanup = cleanup;
  const live = stream(); live.connected = true; f.useLive(live);
  // rails: a promise the rails' reads wait on; changes: one the next changes read waits on.
  const held = { rails: null, changes: null }, signals = []; let seq = 1;
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name === 'changes') {
      f.calls.push({ name }); signals.push(options?.signal);
      const wait = held.changes; held.changes = null; if (wait) await wait;
      return { instance_id: 'fixture', scope, baseline: false, items: [], has_more: false, continuation: null,
        checkpoint: cursor(++seq), covered_versions: { topic: 1, notebook: 1 } };
    }
    if (['workspaces', 'workspace_topics'].includes(name) && held.rails) { f.calls.push({ name }); await held.rails; return { instance_id: 'fixture', items: [], next_cursor: null }; }
    return view(name, args, options);
  };
  return { f, live, jobs, held, signals, changes: () => f.calls.filter(call => call.name === 'changes').length };
}

test('a commit on a topic page reads its changes at once, beside the rails it reloads, with no timer', async () => {
  const { f, live, jobs, held, changes } = partitionedTopic();
  await f.initialize(); await drain();
  const before = changes();
  assert.ok(before >= 1, 'the page read its changes when it started');
  const rails = defer(); held.rails = rails.promise;
  live.emit({ kind: 'commit', seq: 7 }); await drain();
  assert.equal(changes(), before + 1, 'the commit\'s changes are read while the rails still read');
  assert.equal(jobs.size, 0, 'no timer waits to read them');
  held.rails = null; rails.resolve(); await drain();
  f.owners().freshness.dispose();
});

test('a commit\'s rail reload leaves a freshness pass already reading alone', async () => {
  const { f, live, held, signals } = partitionedTopic();
  await f.initialize(); await drain();
  const reading = defer(); held.changes = reading.promise;
  live.emit({ kind: 'commit', seq: 7 }); await drain();
  const signal = signals.at(-1);
  live.emit({ kind: 'commit', seq: 8 }); await drain();
  assert.equal(signal?.aborted, false, 'the next commit\'s rail reload does not stop the pass reading');
  reading.resolve(); await drain();
  f.owners().freshness.dispose();
});

// The stream's return rereads a page's lists only when a reload could not read
// them: anything saved while it was down changes its first number, which comes
// as a commit. A topic's page lists no outcome Notebook (item 464); its own
// Notebook is read with the topic's changes.
// Outcome topic failures belong to the shell outline, exercised below; the
// outcome body's reconnect still owes its own failed workspace read.
for (const [route, lists] of [['?', ['workspaces']], ['?workspace=w1', ['workspace']], ['?topic=t1', ['workspace_topics']]]) {
  test(`the stream coming back rereads the lists on ${route} only after a reload that failed`, async () => {
    const f = fixture('https://fixture/' + route), live = stream(), failing = new Set();
    if (route !== '?topic=t1') f.inject({ api: f.api, bootstrap: f.bootstrap });
    f.useLive(live);
    const view = f.api.view;
    f.api.view = async (name, args, options) => {
      if (name === 'workspace' && route === '?workspace=w1') { f.calls.push({ name }); if (failing.has(name)) throw Object.assign(Error('busy'), { status: 503 }); return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Outcome', owner_id: 'fixture-person', version: 1 } }; }
      if (failing.has(name)) { f.calls.push({ name }); throw Object.assign(Error('This read could not enter its bounded lane.'), { status: 503 }); }
      return view(name, args, options);
    };
    await f.initialize(); await drain();
    const count = () => f.calls.filter(call => lists.includes(call.name)).length;
    const reconnect = async () => { live.emit({ kind: 'state', state: 'down' }); live.emit({ kind: 'state', state: 'live' }); await drain(); };
    let before = count();
    await reconnect();
    assert.equal(count(), before, 'nothing was owed, so the return reads nothing');
    for (const name of lists) {
      failing.add(name); live.emit({ kind: 'commit', seq: 20 }); await drain(); failing.delete(name);
      before = count(); await reconnect();
      assert.ok(count() > before, `a failed ${name} read is read again when the stream returns`);
      before = count(); await reconnect();
      assert.equal(count(), before, `once ${name} is read, the next return reads nothing`);
    }
  });
}

test('847 the outline republishes failed topic reads, reconnect recovery and Retry to the outcome cards', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream(), outline = mountOutcomeOutline(f);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  const view = f.api.view, opened = [];
  let failure = null, title = 'Before disconnection', unreadCount = 2;
  outline.open = (target, label) => opened.push({ target, label });
  f.api.view = async (name, args, options) => {
    if (name === 'workspace') { f.calls.push({ name, args }); return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Outcome', owner_id: 'fixture-person', version: 1 } }; }
    if (name === 'workspace_topics') {
      f.calls.push({ name, args }); if (failure) throw failure;
      return { instance_id: 'fixture', items: [{ ...f.topic, title, unread: unreadCount,
        asks: [{ actor_id: 'fixture-person', message_id: 'q1' }], list_position: 1, activity_ms: 1 }], next_cursor: null };
    }
    return view(name, args, options);
  };
  await f.initialize(); await drain();
  const cardsHost = () => f.get('topic-navigation').children.find(node => node.className === 'outcome-topic-cards');
  const notice = () => cardsHost().children.find(node => node.className === 'notice');
  const retry = () => cardsHost().children.find(node => node.textContent === 'Retry topics');
  const reads = () => f.calls.filter(call => call.name === 'workspace_topics').length;
  assert.deepEqual(outcomeCardTitles(f), ['Before disconnection']);
  failure = Object.assign(Error('This read could not enter its bounded lane.'), { status: 503 });
  await commit(live, 20);
  assert.deepEqual(outcomeCardTitles(f), ['Before disconnection'], 'a transient failure keeps the readable card');
  assert.equal(notice().hidden, false); assert.match(notice().textContent, /bounded lane/);
  assert.equal(retry().hidden, false, 'the cards expose the outline retry');
  failure = null; title = 'Recovered on reconnect'; const before = reads();
  live.emit({ kind: 'state', state: 'down' }); live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(reads(), before + 1, 'the outline rereads on reconnect');
  assert.deepEqual(outcomeCardTitles(f), ['Recovered on reconnect'], 'reconnect republishes the recovered cards');
  assert.equal(notice().hidden, true); assert.equal(retry().hidden, true);
  failure = Object.assign(Error('Busy again'), { status: 503 }); await commit(live, 21);
  assert.equal(retry().hidden, false);
  failure = null; title = 'Recovered by Retry'; await retry().onclick(); await drain();
  assert.deepEqual(outcomeCardTitles(f), ['Recovered by Retry']);
  assert.equal(notice().hidden, true); assert.equal(retry().hidden, true);
  const card = outcomeCards(f)[0], unread = walk(card).find(node => node.classList?.contains('unread-count'));
  assert.ok(unread, 'the actual card carries its unread count');
  assert.equal(unread.dataset.lands, 'unread');
  card.onclick({ button: 0, target: card, preventDefault() {} });
  card.onclick({ button: 0, target: unread, preventDefault() {} });
  unreadCount = 0; await commit(live, 22);
  const readCard = outcomeCards(f)[0];
  readCard.onclick({ button: 0, target: readCard, preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(opened.map(row => row.target))), [
    { kind: 'topic', id: 't1', at: 'unread' },
    { kind: 'topic', id: 't1', at: 'unread' },
    { kind: 'topic', id: 't1', message: 'q1', land: 'waiting' },
  ], 'the card and badge open at oldest unread, then the card opens the question once read');
});

test('a New line read that failed after a commit is read again when the stream returns, and only then', async () => {
  const f = fixture('https://fixture/?topic=t1'), live = stream();
  f.useLive(live);
  let failing = false, reads = 0;
  // The page's own read, as TopicViews.readUnread makes it: a failure rejects.
  f.views.readUnread = async read => { await read('topic_unread', { topic_id: 't1' }); return true; };
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name !== 'topic_unread') return view(name, args, options);
    reads++;
    if (failing) throw Object.assign(Error('This read could not enter its bounded lane.'), { status: 503 });
    return { instance_id: 'fixture', topic_id: 't1', oldest_unread: null, commit_seq: 1 };
  };
  await f.initialize(); await drain();
  const reconnect = async () => { live.emit({ kind: 'state', state: 'down' }); live.emit({ kind: 'state', state: 'live' }); await drain(); };
  live.emit({ kind: 'commit', seq: 20 }); await drain();
  let before = reads;
  assert.ok(before > 0, 'a commit reads where the line is');
  await reconnect();
  assert.equal(reads, before, 'nothing was owed, so the return reads nothing');
  failing = true; live.emit({ kind: 'commit', seq: 21 }); await drain(); failing = false;
  before = reads; await reconnect();
  assert.equal(reads, before + 1, 'the failed read is owed, and the return reads it again');
  before = reads; await reconnect();
  assert.equal(reads, before, 'once read, the next return reads nothing');
});

// The new outcome page shows the outcome list beside the writing.
for (const route of ['?new=outcome&intent=i1']) {
  test(`the outcome list beside ${route} is read again after each commit`, async () => {
    const f = fixture('https://fixture/' + route, {
      openIntentJournal: async () => ({ close() {} }),
      OutcomeCreation: class { constructor() { this.row = { phase: 'draft' }; } async load() {} leave() {} },
      CreateOutcomeView: class { run(action) { return Promise.resolve().then(action); } } });
    const live = stream(), o = outcomesPage(f);
    f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
    o.answers.push(o.page(['w1']), o.page(['w1', 'w2']));
    await f.initialize(); await drain();
    assert.equal(f.get('body').dataset.ready, 'true');
    assert.equal(o.reads(), 1);
    live.emit({ kind: 'commit', seq: 9 }); await drain();
    assert.equal(o.reads(), 2, 'a commit reads the outcome list again');
    assert.deepEqual([...f.owners().outcomeRail.pages.items.map(item => item.id)], ['w1', 'w2']);
    f.document.visibilityState = 'hidden';
    live.emit({ kind: 'commit', seq: 10 }); await drain();
    assert.equal(o.reads(), 2, 'a hidden page waits');
  });
}

// Beside a new topic the rail shows only its outcome: its topics, read again
// after each commit with the opening itself. It lists no Notebook (item 464).
test('the rail beside a new topic shows its outcome, and each commit reads it and the opening once, never the list of outcomes or the outcome Notebook', async () => {
  const f = fixture('https://fixture/?workspace=w1&opening=o1&opening_topic=t9'), live = stream();
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  f.api.view = async (name, args) => { f.calls.push({ name, args });
    return name === 'workspace' ? { instance_id: 'fixture', workspace: { id: 'w1', title: 'Real outcome' } } : { instance_id: 'fixture', items: [], next_cursor: null }; };
  await f.initialize(); await drain();
  const count = name => f.calls.filter(call => call.name === name).length, follows = () => f.events.filter(e => e[0] === 'opening-follow').length;
  assert.equal(f.get('body').dataset.ready, 'true');
  assert.deepEqual([count('workspace_topics'), count('memory_items'), follows()], [1, 0, 1], 'the first read');
  assert.equal(f.get('outcome-navigation').hidden, true, 'no list of outcomes in the rail');
  assert.equal(f.get('rail')['aria-label'], 'This outcome');
  await commit(live, 2);
  assert.deepEqual([count('workspace_topics'), count('memory_items'), follows()], [2, 0, 2], 'a commit reads the rail and the opening again');
  assert.equal(count('workspaces'), 0, 'and never the list of outcomes');
});

test('attention is read again when the stream comes back, and not when it goes down', async () => {
  const f = fixture('https://fixture/?'), live = stream(), o = outcomesPage(f), view = f.api.view;
  o.answers.push(o.page([]));
  let unread = 0;
  f.api.view = async (name, args) => name === 'attention'
    ? (f.calls.push({ name }), { instance_id: 'fixture', unread, addressed: 0, latest_addressed: [] }) : view(name, args);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  await f.initialize(); await drain();
  const reads = () => f.calls.filter(call => call.name === 'attention').length, before = reads();
  unread = 2;
  live.emit({ kind: 'state', state: 'down' }); await drain();
  assert.equal(reads(), before, 'the stream going down reads nothing');
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(reads(), before + 1, 'the stream coming back reads attention');
  assert.equal(f.owners().attention.unread, 2);
});

test('clicking an agent\'s name on its card opens Agents and setup color changes still recolor its cards', async () => {
  const opened = [];
  const cards = defer();
  let agentCard;
  const f = fixture(undefined, {
    openColorPicker: options => { opened.push(options); return {}; },
    loadTeamCardViews: () => cards.promise,
    WindowAgentCard: class {
      constructor(options) { this.options = options; agentCard = this; }
      anchor() { return this.options.anchor(); }
      paint() {}
      close() { this.options.onClose(); }
    },
  });
  const view = f.api.view;
  f.api.view = async (name, args, options) => name === 'workspace_members'
    ? { instance_id: 'fixture', items: [{ actor_id: 'fable', kind: 'agent', enabled: true }], next_cursor: null }
    : view(name, args, options);
  Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  fixtureActorNames(f, [['fable', 'agent'], ['fixture-person', 'human'], ['dan', 'human']]);
  await f.initialize(); await settle();
  const add = (seq, author_id, author_kind) => f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id, author_kind, body: 'Body', topic_id: 't1' });
  add(1, 'fable', 'agent'); add(2, 'fixture-person', 'human'); add(3, 'fable', 'agent'); add(4, 'dan', 'human');
  f.paintViews('messages');
  const card = id => entryIn(f, id);
  const name = id => card(id).children.find(node => node.className === 'message-author').children[0];
  const opens = () => f.calls.filter(c => c.name === 'source' || c.name === 'editor_state').length;
  const before = opens();
  await card('m3').onclick({ target: name('m3') }); await settle();
  assert.equal(agentCard.options.agent, 'fable');
  assert.equal(agentCard.anchor(), name('m3'), 'the agent card opens at the byline');
  const openAgent = agentCard.options.topicAgents.openAgent({ actor_id: 'fable' }, { opener: agentCard.anchor() });
  await settle();
  assert.equal(f.get('topic-team-link')['aria-expanded'], 'true', 'the Agents pane opened');
  assert.equal(f.runObservation('topicAgents.opener'), name('m3'));
  assert.equal(opened.length, 0, 'opening Agents leaves setup closed');
  assert.equal(opens(), before, 'the message was not opened');
  f.runObservation('closeTopicAgents(false)');
  cards.resolve({});
  await openAgent;
  await f.pickColor('fable', name('m3'), card('m3'));
  assert.equal(opened.length, 1, 'the setup color control opens the picker');
  assert.deepEqual([opened[0].anchor, opened[0].agent, opened[0].own, opened[0].chosen, opened[0].palette], [name('m3'), 'fable', 'green', null, AGENT_PALETTE]);
  assert.equal(opened[0].back, card('m3'), 'closing it gives the focus to the card, which can hold it');
  // Choosing goes to Core, and every card of that agent changes.
  card('m1').classList.add('stack-head-card');
  card('m1').classList.add('lit');
  f.api.command = async envelope => { f.calls.push({ kind: envelope.kind, envelope }); return { status: 'committed', recorded: true, result: { actor_id: 'fable', color: 'rose', color_revision: 1 } }; };
  assert.equal((await opened[0].choose('rose')).status, 'committed');
  const sent = f.calls.find(c => c.kind === 'color.set').envelope;
  assert.deepEqual([sent.target, sent.args, sent.expected.color_revision], [{ actor_id: 'fable' }, { color: 'rose' }, 0]);
  assert.deepEqual(['m1', 'm2', 'm3', 'm4'].map(id => card(id).className),
    ['message-card agent-card stack-head-card lit agent-rose', 'message-card own-message', 'message-card agent-card agent-rose', 'message-card']);
  await card('m2').onclick({ target: name('m2') });
  assert.equal(opened.length, 1, 'your own name opens no picker');
  await card('m4').onclick({ target: name('m4') });
  assert.deepEqual([opened.length, opened[1]?.agent, opened[1]?.own, opened[1]?.resetLabel],
    [2, 'dan', null, 'No color']);
});

test('the reader\'s agent colors are read with the page, in the foreground, so the first cards wear them', async () => {
  const f = fixture();
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  const classes = [], view = f.api.view;
  f.api.view = async (name, args, options) => { if (name === 'colors') classes.push(options?.readClass); return view(name, args, options); };
  await f.initialize(); await settle();
  assert.deepEqual(classes, ['foreground'], 'not in the background lane, which turns a busy start away');
});

test('the topic participants’ names target their Team cards and retain their pill colors', async () => {
  const opened = [];
  const f = fixture(undefined, { openColorPicker: options => { opened.push(options); return {}; } });
  pickerApi(f);
  f.pickers.members.push({ actor_id: 'fable', kind: 'agent', enabled: true });
  Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize(); await settle();
  Object.assign(f.views, { topic: f.topic, participants: [{ actor_id: 'dan', kind: 'human' }, { actor_id: 'fable', kind: 'agent' }, { actor_id: 'fixture-person', kind: 'human' }] });
  f.paintViews('topic');
  const row = f.get('participants').children[0].children;
  assert.equal(row.at(-1).id, 'topic-team-link');
  const chips = row.filter(isPill);
  const names = chips.map(chip => chip.children[0]);
  assert.deepEqual(names.map(n => n.textContent), ['dan', 'fable', 'fixture-person']);
  assert.deepEqual(names.map(name => name.type), ['button', 'button', 'button']);
  assert.deepEqual(names.map(name => name.dataset.topicTeam), [undefined, 'fable', 'fixture-person']);
  assert.equal(typeof names[1].oncontextmenu, 'function', 'the agent pill offers setup');
  // Each person is one pill in their colour: an agent's as the reader sees it,
  // the reader's own black, another person's the plain one.
  assert.deepEqual(chips.map(chip => chip.className), [
    'person-pill', 'person-pill agent-pill agent-green', 'person-pill own-pill',
  ], 'only the agent pill can opt out of its agent color');
  assert.equal(names[0]['aria-haspopup'], 'dialog');
  assert.ok(names.slice(1).every(name => name['aria-haspopup'] == null && typeof name.onclick === 'function'));
  assert.deepEqual(opened, []);
  f.paintViews('topic');
  const repainted = f.get('participants').children[0].children.filter(isPill).map(chip => chip.children[0]);
  for (const [index, name] of names.entries()) assert.equal(repainted[index], name);
});

test('a message between others is one quiet line that opens and folds its card; one for the person stays a card', async () => {
  const f = fixture();
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize();
  f.views.participants = ['aim-core', 'aim-ux', 'warp'].map(actor_id => ({ actor_id, name: actor_id, kind: 'agent' }));
  const me = f.bootstrap.actor, say = (id, seq, more) => f.views.messages.set(id, { id, seq, author_id: 'aim-core', author_kind: 'agent', body: 'Body', topic_id: 't1', addressees: [], ...more });
  say('m1', 1, { addressees: ['aim-ux', 'warp'], body: '\n  the wake check fails on\nthe second line' });
  say('m2', 2, { addressees: [me] });
  say('m3', 3);
  say('m4', 4, { addressees: ['aim-ux'], reply_to: 'm5', reply_to_author: me });
  say('m5', 5, { author_id: me, author_kind: 'human', addressees: ['aim-ux'] });
  say('m6', 6, { author_id: 'dan', author_kind: 'human', addressees: ['aim-ux', me] });
  say('m7', 7, { addressees: ['aim-ux'], reply_to: 'm6', reply_to_author: 'dan' });
  f.paintViews('messages');
  const entry = id => entryIn(f, id);
  const text = node => typeof node === 'string' ? node : node.textContent || node.children.map(text).join('');
  assert.deepEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'].map(id => entry(id).className.split(' ')[0]),
    ['message-fold', 'message-card', 'message-card', 'message-card', 'message-card', 'message-card', 'message-fold'],
    'to the person, to everyone, a reply to the person, their own, and one naming them stay cards');
  const fold = entry('m1'), [line, card] = fold.children;
  assert.deepEqual([fold.dataset.seq, line.type, line.className, text(line)], [1, 'button', 'fold-line', 'aim-core to aim-ux, warp: the wake check fails on']);
  assert.deepEqual([card.className.split(' ')[0], card.dataset.id, card.hidden, line['aria-expanded'], line['aria-controls']], ['message-card', 'm1', true, 'false', card.id]);
  line.onclick();
  assert.deepEqual([card.hidden, line['aria-expanded']], [false, 'true'], 'pressed, it opens the card below it');
  line.onclick();
  assert.deepEqual([card.hidden, line['aria-expanded']], [true, 'false'], 'pressed again, it folds it away');
  assert.equal(f.observers[0].targets.includes(fold), true, 'the fold is what is seen on screen');
  f.paintViews('messages');
  assert.equal(entries(f.get('messages')).filter(child => child.dataset.id === 'm1').length, 1, 'a repaint keeps one fold');
});

test('a late team and directory update rename both sides of an existing fold in place', async () => {
  const f = fixture();
  pickerApi(f);
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize(); await drain();
  const author = 'p-' + '1'.repeat(32), recipient = 'p-' + '2'.repeat(32);
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: author, author_kind: 'human',
    body: 'See you soon.', topic_id: 't1', addressees: [recipient] });
  f.paintViews('messages');
  const entry = entryIn(f, 'm1'), [line, card] = entry.children;
  const text = node => typeof node === 'string' ? node : node.textContent || node.children.map(text).join('');
  assert.equal(text(line), 'Person to Person: See you soon.');
  line.onclick();
  f.pickers.members.push({ actor_id: author, kind: 'human', name: 'Lee', enabled: true },
    { actor_id: recipient, kind: 'human', name: 'Sam', enabled: true });
  await f.runObservation('refreshMembers()');
  assert.equal(text(line), 'Lee to Sam: See you soon.');
  for (const name of ['Alex', 'Jo']) {
    f.pickers.actors = [{ id: author, kind: 'human', name: 'Leslie' }, { id: recipient, kind: 'human', name }];
    await f.runObservation('refreshDirectory(true)');
    assert.equal(text(line), 'Leslie to ' + name + ': See you soon.');
    assert.equal(entryIn(f, 'm1'), entry);
    assert.equal(card.hidden, false);
  }
});

// Core settles a message between others only for a person; for an agent it is
// work it is woken for, unread until handled, so a page an agent reads folds nothing.
test('an agent reading the page sees a message between others as a card, since it is still unread for the agent', async () => {
  const f = fixture();
  f.bootstrap.actor_kind = 'agent';
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize();
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: 'aim-core', author_kind: 'agent', body: 'Body', topic_id: 't1', addressees: ['aim-ux'] });
  f.paintViews('messages');
  const entry = entryIn(f, 'm1');
  assert.equal(entry.className.split(' ')[0], 'message-card', 'not folded for an agent');
});

test('a folded message the person marked unread carries the pill on its line, the New line under it, and older-below opens it', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const between = (from, through) => messages(from, through).map(item => ({ ...item, addressees: item.seq === 5 ? ['agent-b'] : [] }));
  const at = (from, through, next) => ({ instance_id: 'fixture', items: between(from, through), next_cursor: next, relevant_versions: { topic: 1 }, oldest_unread: { seq: 5, id: 'm5' }, commit_seq: 1 });
  views.messagesPage(at(10, 19, 10), { initial: true }); await settle();
  const marker = listed(f).at(-1);
  const pages = [at(1, 9, null)], view = f.api.view;
  f.api.view = async (name, args) => name === 'topic_messages' ? pages.shift() : view(name, args);
  await marker.onclick(); await settle();
  const order = () => listed(f).map(child => child.dataset.line ?? Number(child.dataset.seq)).join(' ');
  assert.equal(order().split(' ').slice(-7).join(' '), '6 5 new 4 3 2 1', 'the New line sits just below the fold');
  const fold = entryIn(f, 'm5'), [line, card] = fold.children;
  assert.equal(fold.className, 'message-fold');
  assert.deepEqual([card.hidden, line['aria-expanded'], f.document.activeElement], [false, 'true', card], 'older-below opened the fold and focused its card');
  const pills = node => typeof node === 'string' ? 0 : (node.className === 'unread-mark' ? 1 : 0) + node.children.reduce((n, child) => n + pills(child), 0);
  assert.equal(pills(line), 0);
  f.owners().marks.learn('m5', 1, { topicId: 't1', seq: 5 });
  assert.equal(pills(line), 1, 'marked unread: the pill on its line');
  f.owners().marks.learn('m5', 2, { topicId: 't1', seq: 5 });
  assert.equal(pills(line), 0, 'cleared: no pill');
});

test('the New line is drawn under the card of the message it holds, moves with it, and goes', async () => {
  const { f } = await readingPage();
  for (let seq = 20; seq <= 25; seq++) f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: 'agent-a', body: 'Body', topic_id: 't1' });
  const order = () => listed(f).map(child => child.dataset.line ?? Number(child.dataset.seq)).join(' ');
  f.views.line = { seq: 22, id: 'm22' }; f.paintViews('messages');
  assert.equal(order(), '25 24 23 22 new 21 20');
  f.views.messages.set('m26', { id: 'm26', seq: 26, author_id: 'agent-a', body: 'Body', topic_id: 't1' });
  f.views.line = { seq: 24, id: 'm24' }; f.paintViews('messages');
  assert.equal(order(), '26 25 24 new 23 22 21 20', 'it moves with the message it holds; a new card goes above it');
  f.views.messages.set('m19', { id: 'm19', seq: 19, author_id: 'agent-a', body: 'Body', topic_id: 't1' });
  f.paintViews('messages');
  assert.equal(order(), '26 25 24 new 23 22 21 20 19', 'an older card loaded by More goes below it');
  f.views.line = null; f.paintViews('messages');
  assert.equal(order(), '26 25 24 23 22 21 20 19', 'no message held: no line');
  // The line says when its message was sent, from what the server gave.
  f.views.line = { seq: 22, id: 'm22', sent_ms: new Date(2026, 10, 5, 4, 40).getTime() }; f.paintViews('messages');
  const line = f.get('messages').children.find(child => child.dataset.line === 'new');
  const text = node => typeof node === 'string' ? node : node.textContent || node.children.map(text).join('');
  assert.equal(text(line), 'New above · 4:40 AM');
});

test('the New line for a message further back sits at the bottom, and pressing it loads down to that message', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const at = (from, through, next) => ({ ...page(from, through, next), oldest_unread: { seq: 5, id: 'm5' }, commit_seq: 1 });
  views.messagesPage(at(20, 29, 20), { initial: true }); await settle();
  const order = () => listed(f).map(child => child.dataset.line ?? Number(child.dataset.seq)).join(' ');
  assert.equal(order(), '29 28 27 26 25 24 23 22 21 20 older', 'the line waits at the bottom of what is loaded');
  const marker = listed(f).at(-1);
  const text = node => typeof node === 'string' ? node : node.textContent || node.children.map(text).join('');
  assert.equal(text(marker), 'More new below', 'a line without a time says none');
  //1045 removes the redundant control; the New line retains its own destination.
  assert.equal(f.get('more-messages').onclick, undefined, 'the retired control has no handler');
  f.paintViews('memory');
  assert.equal(f.get('more-messages').onclick, undefined, 'painting the Notebook wires no retired control');
  const pages = [at(10, 19, 10), at(1, 9, null)], reads = [];
  const view = f.api.view;
  f.api.view = async (name, args) => {
    if (name === 'topic_messages') { reads.push(args.cursor); return pages.shift(); }
    return view(name, args);
  };
  await marker.onclick(); await settle();
  assert.deepEqual(reads, [20, 10], 'it read older pages until the message was loaded, and no further');
  assert.equal(order().split(' ').slice(-7).join(' '), '6 5 new 4 3 2 1', 'loaded: the line is in its true place');
  assert.equal(f.get('messages').children.filter(child => child.dataset.line).length, 1, 'one line');
  assert.equal(f.document.activeElement?.dataset.seq, 5, 'the message it was for has the focus');
});

test('once the New line is in its place, the older cursor remains available', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const at = (from, through, next) => ({ ...page(from, through, next), oldest_unread: { seq: 15, id: 'm15' }, commit_seq: 1 });
  views.messagesPage(at(20, 29, 20), { initial: true }); await settle();
  assert.equal(views.olderCursor, 20);
  const view = f.api.view;
  f.api.view = async (name, args) => name === 'topic_messages' ? at(10, 19, 10) : view(name, args);
  await listed(f).at(-1).onclick(); await settle();
  assert.equal(f.get('messages').children.find(child => child.dataset.line)?.dataset.line, 'new', 'the line is in its place');
  assert.equal(views.olderCursor, 10, 'older pages remain available to1045 scroll admission');
});

// "More new below" promises unread messages further back. Once they are read
// elsewhere it fades where it is, inert; marked unread again, the line holds
// once more.1045 admission retains the older cursor in either state.
test('the older-below line fades once read elsewhere and the older cursor remains', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  views.messagesPage({ ...page(20, 29, 20), oldest_unread: { seq: 5, id: 'm5' }, commit_seq: 1 }, { initial: true }); await settle();
  const marker = listed(f).at(-1);
  assert.deepEqual([marker.dataset.line, marker.inert, views.olderCursor], ['older', false, 20], 'the line waits at the bottom with its older cursor');
  const unread = async (oldest, at) => { await views.readUnread(async () => ({ instance_id: 'fixture', topic_id: 't1', oldest_unread: oldest, commit_seq: at })); await settle(); };
  await unread(null, 2);
  assert.equal(listed(f).at(-1), marker, 'read elsewhere, the line stays in its place');
  assert.deepEqual([marker.className, marker.inert], ['new-line new-line-older new-line-read', true], 'faded and inert');
  assert.equal(views.olderCursor, 20, 'reading elsewhere preserves the older cursor');
  f.paintViews('memory');
  assert.equal(views.olderCursor, 20, 'painting the Notebook preserves the older cursor');
  await unread({ seq: 5, id: 'm5' }, 3);
  assert.deepEqual([marker.className, marker.inert, views.olderCursor], ['new-line new-line-older', false, 20], 'marked unread again: the line holds with its older cursor');
});

test('with nothing older left to load, no line promises older messages below', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  views.messagesPage({ ...page(20, 29, null), oldest_unread: { seq: 5, id: 'm5' }, commit_seq: 1 }, { initial: true }); await settle();
  const order = () => listed(f).map(child => child.dataset.line ?? Number(child.dataset.seq)).join(' ');
  assert.equal(order(), '29 28 27 26 25 24 23 22 21 20', 'no line: there is nothing it could load');
});

test('pressing the older-below line while the page may not read stops at once and reads nothing', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  views.messagesPage({ ...page(20, 29, 20), oldest_unread: { seq: 5, id: 'm5' }, commit_seq: 1 }, { initial: true }); await settle();
  const reads = [], view = f.api.view;
  f.api.view = async (name, args) => { if (name === 'topic_messages') reads.push(args.cursor); return view(name, args); };
  // The runtime changed: the page asks for a review before it reads again.
  f.registry.runtime.current = { authority_id: 'other', authority_epoch: 'e2' };
  await listed(f).at(-1).onclick(); await settle();
  assert.deepEqual(reads, [], 'nothing was read');
  assert.equal(listed(f).at(-1).dataset.line, 'older', 'the line still waits at the bottom');
});

test('during a visit the New line holds as the person reads, fades once nothing above it is unread, moves to show more, and only Mark read places it afresh, the card being read held still', async () => {
  const scrolls = [];
  const f = fixture(undefined, { window: { scrollY: 0, addEventListener() {}, scrollBy: (x, y) => { const delta = typeof x === 'object' ? x.top : y; if (delta) scrolls.push(delta); }, matchMedia: () => ({ matches: false, addEventListener() {} }) }, innerHeight: 800 });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  const live = stream(); f.useLive(live);
  await f.initialize(); await settle();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  // Children are laid out from where the list starts: a card is 100px, the line 30px.
  let listTop = 0;
  const list = f.get('messages'), cards = () => list.children.filter(child => child.dataset.seq);
  f.document.querySelectorAll = () => cards();
  // The first message entry, on its own or in a reply stack (app.mjs MESSAGE_ENTRIES): here every card is on its own.
  f.document.querySelector = selector => selector.startsWith('#messages > [data-id]') ? cards()[0] ?? null : selector.startsWith('meta') ? { content: 'fixture-session' } : f.get(selector.slice(1));
  const layout = () => { for (const child of list.children) child.getBoundingClientRect = () => {
    let top = listTop; for (const before of list.children.slice(0, list.children.indexOf(child))) top += before.dataset.line ? 30 : 100;
    return { top, bottom: top + (child.dataset.line ? 30 : 90) }; }; };
  views.messagesPage({ ...page(20, 26, null), oldest_unread: { seq: 22, id: 'm22' }, commit_seq: 5 }, { initial: true }); await settle(); layout();
  const order = () => listed(f).map(child => child.dataset.line ?? Number(child.dataset.seq)).join(' ');
  assert.equal(order(), '26 25 24 23 22 new 21 20', 'placed from the server when the topic opens');
  // The person is reading #21, just below the line; #22 and #23 were read on screen.
  listTop = -500;
  f.runObservation('window.scrollY = 500');
  const reads = [], view = f.api.view;
  let answer = { oldest_unread: { seq: 24, id: 'm24' }, commit_seq: 7 };
  f.api.view = async (name, args) => { if (name === 'topic_unread') { reads.push(args); return { instance_id: 'fixture', topic_id: 't1', ...answer }; } return view(name, args); };
  live.emit({ kind: 'commit', seq: 7 }); for (let n = 0; n < 5; n++) await settle(); layout();
  assert.deepEqual(reads, [{ topic_id: 't1' }], 'the reload a commit sets off reads where the oldest unread message is');
  assert.equal(order(), '26 25 24 23 22 new 21 20', 'reading during the visit leaves the line where it was');
  assert.deepEqual(scrolls, []);
  // Marked unread elsewhere, further back: the line moves down to show it.
  answer = { oldest_unread: { seq: 20, id: 'm20' }, commit_seq: 8 };
  live.emit({ kind: 'commit', seq: 8 }); for (let n = 0; n < 5; n++) await settle();
  assert.equal(order(), '26 25 24 23 22 21 20 new', 'a mark further back moves the line down');
  assert.deepEqual(scrolls, [-30], 'the card being read is held where it was');
  // Pressed in the Reader on message seq: the mark it had, and the one Core records.
  const press = async (seq, from, to) => {
    const id = 'm' + seq;
    f.registry.current = { source: { source_ref: { kind: 'message', id }, topic_id: 't1', seq }, mark: { marked: from % 2 === 1, mark_revision: from } };
    f.owners().marks.learn(id, from, { topicId: 't1', seq });
    f.api.command = async envelope => ({ recorded: true, status: 'committed', operation_id: envelope.operation_id,
      result: { message_id: id, topic_id: 't1', seq, marked: to % 2 === 1, mark_revision: to, changed: true } });
    await f.toggleMark(); for (let n = 0; n < 5; n++) await settle();
  };
  // A commit reads the line again but never places it afresh: #24 is newer than the line, which holds.
  answer = { oldest_unread: { seq: 24, id: 'm24' }, commit_seq: 9 };
  live.emit({ kind: 'commit', seq: 9 }); for (let n = 0; n < 5; n++) await settle();
  assert.equal(reads.length, 3, 'the commit reads it');
  assert.equal(order(), '26 25 24 23 22 21 20 new', 'and leaves the line where it was');
  // The person's own Mark read in the Reader places it afresh, under the oldest unread message.
  await press(23, 1, 2);
  assert.equal(order(), '26 25 24 new 23 22 21 20', 'Mark read places the line afresh, under the oldest unread message');
  assert.deepEqual(scrolls.filter(Boolean), [-30, 30], 'the card being read still holds still');
  // The line as drawn: shown, or faded where it is and inert.
  const line = () => list.children.find(child => child.dataset.line);
  const faded = () => [line().className.split(' ').includes('new-line-read'), line().inert];
  assert.deepEqual(faded(), [false, false], 'holding an unread message, it shows');
  // Read meanwhile, nothing at or above the line is unread: it fades where it is, with no Refresh.
  answer = { oldest_unread: null, commit_seq: 10 };
  live.emit({ kind: 'commit', seq: 10 }); for (let n = 0; n < 5; n++) await settle();
  assert.equal(order(), '26 25 24 new 23 22 21 20', 'everything read: the line stays in its place');
  assert.deepEqual(faded(), [true, true], 'and fades, inert');
  // Faded, the line is gone for the person: Mark unread on a message newer
  // than where it was brings it just below that message, shown again.
  answer = { oldest_unread: { seq: 26, id: 'm26' }, commit_seq: 11 };
  await press(26, 0, 1);
  assert.equal(order(), '26 new 25 24 23 22 21 20', 'faded, a mark above where it was brings the line just below the message');
  assert.deepEqual(faded(), [false, false], 'shown again');
  // An arrival above a line that shows is shown as new there: the line holds it.
  answer = { oldest_unread: { seq: 26, id: 'm26' }, commit_seq: 12 };
  live.emit({ kind: 'commit', seq: 12 }); for (let n = 0; n < 5; n++) await settle();
  assert.deepEqual([order(), faded()], ['26 new 25 24 23 22 21 20', [false, false]], 'still unread: it holds');
  answer = { oldest_unread: null, commit_seq: 13 };
  await press(26, 1, 2);
  assert.equal(order(), '26 new 25 24 23 22 21 20', 'an explicit Mark read with nothing unread leaves the line where it is');
  assert.deepEqual(faded(), [true, true], 'to fade');
  // Mark read whose read of the line fails: the stream's return reads it and places the line afresh.
  answer = { oldest_unread: { seq: 20, id: 'm20' }, commit_seq: 14 };
  live.emit({ kind: 'commit', seq: 14 }); for (let n = 0; n < 5; n++) await settle();
  answer = { oldest_unread: null, commit_seq: 15 };
  live.emit({ kind: 'commit', seq: 15 }); for (let n = 0; n < 5; n++) await settle();
  assert.deepEqual([order(), faded()], ['26 25 24 23 22 21 20 new', [true, true]], 'marked further back, then read: the line fades where it is');
  answer = { oldest_unread: { seq: 22, id: 'm22' }, commit_seq: 16 };
  live.emit({ kind: 'commit', seq: 16 }); for (let n = 0; n < 5; n++) await settle();
  answer = { oldest_unread: { seq: 24, id: 'm24' }, commit_seq: 17 };
  live.emit({ kind: 'commit', seq: 17 }); for (let n = 0; n < 5; n++) await settle();
  assert.deepEqual([order(), faded()], ['26 25 24 23 22 new 21 20', [false, false]], 'faded, a mark brings it under that message; read on to #24, it holds there');
  f.api.view = async (name, args) => { if (name === 'topic_unread') throw Error('offline'); return view(name, args); };
  await press(22, 1, 2);
  assert.equal(order(), '26 25 24 23 22 new 21 20', 'the read failed: the line is where it was');
  f.api.view = async (name, args) => { if (name === 'topic_unread') return { instance_id: 'fixture', topic_id: 't1', oldest_unread: { seq: 24, id: 'm24' }, commit_seq: 18 }; return view(name, args); };
  live.emit({ kind: 'state', state: 'down' }); live.emit({ kind: 'state', state: 'live' }); for (let n = 0; n < 5; n++) await settle();
  assert.equal(order(), '26 25 24 new 23 22 21 20', 'the stream returns: the read is made again and the line placed afresh');
  // A read that fails leaves the line where it was, and the reload is owed.
  f.api.view = async (name, args) => { if (name === 'topic_unread') throw Error('offline'); return view(name, args); };
  live.emit({ kind: 'commit', seq: 19 }); for (let n = 0; n < 5; n++) await settle();
  assert.equal(order(), '26 25 24 new 23 22 21 20');
});

test('785 a document-top arrival waits behind New above; below the header its displacement is absorbed', async () => {
  for (const startY of [0, 570]) {
    const scrolls = [];
    const win = { scrollY: startY, addEventListener() {}, removeEventListener() {},
      scrollBy({ top }) { this.scrollY += top; if (top) scrolls.push(top); },
      matchMedia: () => ({ matches: false, addEventListener() {} }) };
    const f = fixture(undefined, { window: win, innerHeight: 800 });
    f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
    Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
    await f.initialize(); await settle();
    const header = f.document.createElement('header');
    header.className = 'topic-header';
    f.get('main').append(header);
    const list = f.get('messages'), cards = () => entries(list), visible = () => cards().filter(card => !card.hidden);
    const proto = Object.getPrototypeOf(list), originalRect = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function() {
      if (!this.dataset.id && this !== list) return originalRect.call(this);
      const top = this.hidden ? 0 : 120 + (this === list ? 0 : visible().indexOf(this) * 100) - win.scrollY;
      const height = this.hidden ? 0 : this === list ? visible().length * 100 : 90;
      return { top, bottom: top + height, height, left: 0, right: 300, width: 300 };
    };
    f.document.querySelectorAll = () => visible();
    const add = seq => f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: 'agent-a', body: 'Body', topic_id: 't1', unread: true });
    for (let seq = 20; seq <= 25; seq++) add(seq);
    f.paintViews('messages'); scrolls.length = 0;
    const held = visible().find(card => card.getBoundingClientRect().bottom > 0), before = held.getBoundingClientRect().top;
    add(26);
    f.runObservation("visitNew.arrive([views.messages.get('m26')]); arrivalsForFeed = new Set(['m26'])");
    f.paintViews('messages');
    assert.equal(held.getBoundingClientRect().top, before, 'same visible card keeps its position');
    assert.equal(entryIn(f, 'm26').isConnected, true);
    assert.equal(entryIn(f, 'm26').hidden, startY === 0);
    assert.equal(f.runObservation("stackState($('messages')).waiting.has('m26')"), startY === 0);
    assert.deepEqual(scrolls, startY === 0 ? [] : [100]);
  }
});

test('an agent\'s card in the topic log carries its color, and the person\'s own keeps its black', async () => {
  const { f } = await readingPage();
  const add = (seq, author_id, author_kind) => f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id, author_kind, body: 'Body', topic_id: 't1' });
  add(1, 'fable', 'agent'); add(2, 'fixture-person', 'human'); add(3, 'dan', 'human'); add(4, 'warp', 'agent');
  f.paintViews('messages');
  const classes = Object.fromEntries(listed(f).map(card => [card.dataset.id, card.className]));
  assert.deepEqual(classes, { m4: 'message-card agent-card agent-cyan', m3: 'message-card', m2: 'message-card own-message', m1: 'message-card agent-card agent-green' });
});

// Item 465: the page's New message composer at rest sits among the messages, just above More: under the last
// message shown above it, never at the list's top and never among the dossiers put aside.
test('the New message composer rests just above More, under the last message shown above it', async () => {
  const { f } = await readingPage();
  const add = seq => f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: 'agent-a', author_kind: 'agent', body: 'Body ' + seq, topic_id: 't1' });
  add(1); add(2); add(3);
  f.paintViews('messages');
  const order = () => f.get('messages').children.map(singleEntry).map(child => child === f.get('new-message-sheet') ? 'composer' : child.className === 'stack-controls' ? 'More' : child.dataset.id);
  assert.deepEqual(order(), ['m3', 'm2', 'm1', 'composer'], 'under the last message, with nothing below More');
  // m2 put below More: the composer stays above More, under m1.
  f.views.messages.get('m2').stack_position = { root_id: 'm2', through: 2, aside_revision: 1, below: true, at: { messages: 2, acts: 1 } };
  f.paintViews('acts');
  assert.deepEqual(order(), ['m3', 'm1', 'composer', 'More', 'm2'], 'between the last message above More and the More line');
  assert.equal(f.get('messages').querySelector(':scope > .stack-controls > .stack-more').textContent, 'Archived (1)');
});

test('your own message keeps its own style when it arrives live and when More loads it, among agents\' colors', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const item = (seq, author_id) => ({ id: 'm' + seq, seq, author_id, author_kind: author_id === 'fixture-person' ? 'human' : 'agent', body: 'Body ' + seq, topic_id: 't1' });
  const page = (items, next, version) => ({ instance_id: 'fixture', items, next_cursor: next, relevant_versions: { topic: version } });
  views.messagesPage(page([29, 30, 31].map(seq => item(seq, 'fable')), 29, 1), { initial: true }); await settle();
  views.messagesPage(page([item(32, 'fixture-person'), item(33, 'warp')], null, 2), { live: true, cursor: views.newest }); await settle();
  views.messagesPage(page([item(27, 'aim-lead'), item(28, 'fixture-person')], null, 2), { cursor: views.olderCursor }); await settle();
  const classes = Object.fromEntries(listed(f).map(card => [card.dataset.id, card.className]));
  assert.deepEqual(classes, { m33: 'message-card agent-card agent-cyan', m32: 'message-card own-message', m31: 'message-card agent-card agent-green',
    m30: 'message-card agent-card agent-green', m29: 'message-card agent-card agent-green', m28: 'message-card own-message', m27: 'message-card agent-card agent-blue' });
});

// Item 550's limits: a topic whose messages all answer its opening message, above the page, is one dossier, one
// stack. More messages fills that stack: the older messages it loads show at the stack's end, where the button was,
// newest first and whole, under the head the stack had; a message of the reader's own, live or loaded, never heads it
// and keeps its own style.
test('More messages shows the older messages of the dossier it fills where its button was, under the head it had, the reader\'s own their own', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const at = { root_id: 'm1', through: null, below: false, aside_revision: 0, name: null, name_revision: 0, at: { acts: 1, messages: 0 } };
  const item = (seq, author_id = 'fable') => ({ id: 'm' + seq, seq, author_id, author_kind: author_id === 'fixture-person' ? 'human' : 'agent', body: 'Body ' + seq, topic_id: 't1', reply_to: 'm1', stack_position: at });
  const page = (items, next, version) => ({ instance_id: 'fixture', items, next_cursor: next, relevant_versions: { topic: version } });
  views.messagesPage(page([40, 41, 42, 43].map(seq => item(seq)), 40, 1), { initial: true }); await settle();
  views.messagesPage(page([item(44, 'fixture-person')], null, 2), { live: true, cursor: views.newest }); await settle();
  const view = f.api.view;
  // The page More reads reaches the dossier's first message, m1, which then heads nothing and gathers nothing.
  const first = { id: 'm1', seq: 1, author_id: 'fable', author_kind: 'agent', body: 'Where shall we meet?', topic_id: 't1', stack_position: at };
  f.api.view = async (name, args) => name === 'topic_messages' ? page([first, item(36), item(37, 'fixture-person'), item(38)], null, 2)
    : name === 'memory_items' ? { instance_id: 'fixture', items: [], next_cursor: null, relevant_versions: { notebook: 1 } } : view(name, args);
  const drawn = () => entries(f.get('messages')).map(entry => [entry.dataset.id, entry.className, !entry.hidden]);
  const before = drawn();
  assert.deepEqual(before.map(([id]) => id), ['m40', 'm41', 'm42', 'm43', 'm44'], 'one stack, its head m40');
  await f.loadOlderMessages(); await settle(); await settle();
  assert.deepEqual(drawn(), [...before, ['m38', 'message-card agent-card agent-green message-header-foldable', true], ['m37', 'message-card own-message message-header-foldable', true], ['m36', 'message-card agent-card agent-green message-header-foldable', true],
    ['m1', 'message-card agent-card agent-green message-header-foldable', true]],
    'the stack keeps its head and what it showed, then the older messages, newest first, each shown, the reader\'s own its own');
  assert.equal(drawn().find(([id]) => id === 'm44')[1], 'message-card own-message message-header-foldable', 'the reader\'s own live message is a reply, never the head');
  // Where the button was: the filled cards a run of whole cards, none overlapping another or covering the face above
  // it, which keeps the place it had (stack-look.css, data-stack-filled); the faces above still overlap as a stack's do,
  // the head m40 among them, which shows whole though the stack is folded (its first message is not loaded, fix round B2).
  const faces = Object.fromEntries(entries(f.get('messages')).map(entry => [entry.dataset.id, [entry.dataset.stackFilled, entry.dataset.stackOverlap, entry.dataset.stackCovered]]));
  assert.deepEqual(faces, { m40: ['false', 'false', 'true'], m41: ['false', 'true', 'true'], m42: ['false', 'true', 'true'], m43: ['false', 'true', 'true'], m44: ['false', 'true', 'false'],
    m38: ['true', 'false', 'false'], m37: ['true', 'false', 'false'], m36: ['true', 'false', 'false'], m1: ['true', 'false', 'false'] });
});

// Item 799, shipped b8d449218cb01c42e003e76bc588637f3c99f252, replaced the apart branch:
// More-loaded replies stay inside their existing dossier, keeping its head and existing order.
// Here m36 is a separate dossier below m37..m41; older replies join that higher dossier.
test('More keeps older replies inside their existing dossier with its head retained through both presses (799 b8d44921)', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const at = root => ({ root_id: root, through: null, below: false, aside_revision: 0, name: null, name_revision: 0, at: { acts: 1, messages: 0 } });
  const item = (seq, root, reply_to = null) => ({ id: 'm' + seq, seq, author_id: 'fable', author_kind: 'agent', body: 'Body ' + seq, topic_id: 't1',
    ...(reply_to ? { reply_to } : {}), stack_position: at(root) });
  const run = (from, through, make) => Array.from({ length: through - from + 1 }, (_, n) => make(from + n));
  const page = (items, next, version) => ({ instance_id: 'fixture', items, next_cursor: next, relevant_versions: { topic: version } });
  // m2..m35 answer m1, older than the page; m36 is a message of its own; m37..m41 answer m1; m42..m65 are messages of their own.
  views.messagesPage(page([item(36, 'm36'), ...run(37, 41, seq => item(seq, 'm1', 'm1')), ...run(42, 65, seq => item(seq, 'm' + seq))], 36, 1), { initial: true }); await settle();
  const view = f.api.view;
  f.api.view = async (name, args) => name === 'topic_messages' ? page(run(6, 35, seq => item(seq, 'm1', 'm1')), 6, 1)
    : name === 'memory_items' ? { instance_id: 'fixture', items: [], next_cursor: null, relevant_versions: { notebook: 1 } } : view(name, args);
  const drawn = () => entries(f.get('messages')).map(entry => [entry.dataset.id, !entry.hidden]);
  const stackOf = id => entryIn(f, id)?.closest('.reply-stack')?.dataset.stack ?? null;
  const before = drawn();
  assert.deepEqual([before.at(-1), stackOf('m41'), ['m37', 'm38', 'm39', 'm40', 'm41'].map(stackOf)], [['m36', true], 'm37', Array(5).fill('m37')],
    'm36 is the last card above More, and the dossier\'s five replies are one stack higher up, headed by m37');
  await f.loadOlderMessages(); await settle(); await settle();
  assert.deepEqual(drawn(), [...before.slice(0, -1), ...run(6, 35, seq => ['m' + (41 - seq), true]), before.at(-1)],
    'existing cards keep their relative order and visibility; older replies stay in their dossier before m36');
  assert.deepEqual([['m37', 'm38', 'm39', 'm40', 'm41'].map(stackOf), run(6, 35, seq => stackOf('m' + seq)).filter(Boolean)], [Array(5).fill('m37'), Array(30).fill('m37')],
    'the higher dossier retains m37 as its head and owns every older reply');
  // The separate m36 dossier remains last. A second More press adds the next older replies
  // to the same higher dossier, after its previous older page, without changing its head.
  const shown = drawn();
  assert.deepEqual(shown.at(-1), ['m36', true], 'the separate m36 dossier stays last above More');
  f.api.view = async (name, args) => name === 'topic_messages' ? page(run(2, 5, seq => item(seq, 'm1', 'm1')), null, 1)
    : name === 'memory_items' ? { instance_id: 'fixture', items: [], next_cursor: null, relevant_versions: { notebook: 1 } } : view(name, args);
  await f.loadOlderMessages(); await settle(); await settle();
  assert.deepEqual(drawn(), [...shown.slice(0, -1), ['m5', true], ['m4', true], ['m3', true], ['m2', true], shown.at(-1)],
    'pressed again: older replies remain together in their dossier before m36, newest first and shown');
  assert.deepEqual([['m37', 'm38', 'm39', 'm40', 'm41'].map(stackOf), run(2, 35, seq => stackOf('m' + seq)).filter(Boolean)], [Array(5).fill('m37'), Array(34).fill('m37')],
    'pressed again, the higher dossier still keeps its head and owns all of its older replies');
});

// Item 803, shipped cdfeae10cff085a744c7ab48d570c8c43890d806, frames every admitted message.
// A nonempty cover has one sheet even for a lone reply; More and root arrival duplicate no cover pills.
test('B3 More keeps one cover sheet per dossier with no duplicate pills through root arrival (803 cdfeae10)', async () => {
  for (const folder of [false, true]) for (const state of ['empty', 'stands', 'waiting', 'proposed', 'thumb', 'word']) {
    const { f } = await readingPage();
    f.document.createElementNS = (_ns, tag) => f.document.createElement(tag);
    const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
    f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
    const cover = state === 'empty' ? null : { stands: 'Answered', owner: 'fixture-person', by: 'fable', at_ms: 1,
      waiting: state === 'waiting' || state === 'proposed' ? [{ text: 'Launch?', default: 'Friday' }] : [],
      payload: ['proposed', 'thumb', 'word'].includes(state) ? { text: 'Ready', message_id: 'm1', seq: 1, kind: 'answer',
        done: state === 'proposed' ? null : { how: state, by: 'fixture-person', at_ms: 1700000000000 } } : null };
    const item = (seq, root = 'm1') => ({ id: 'm' + seq, seq, author_id: 'fable', author_kind: 'agent', body: 'Body ' + seq, topic_id: 't1',
      reply_to: seq === Number(root.slice(1)) ? null : root, acts: { cover: seq === 1 ? cover : null, cover_revision: seq === 1 ? 1 : 0 },
      stack_position: { root_id: root, cover: root === 'm1' ? cover : null, cover_revision: 1, through: null, below: false, aside_revision: 0, at: { acts: 1, messages: 7 } } });
    const page = (items, next) => ({ instance_id: 'fixture', items, next_cursor: next, relevant_versions: { topic: 1 } });
    views.messagesPage(page([item(4, 'm4'), item(5), ...(folder ? [item(6)] : []), item(7, 'm7')], 4), { initial: true }); await settle();
    const walk = node => (node.children ?? []).filter(e => e && typeof e === 'object').flatMap(e => [e, ...walk(e)]);
    const descendants = () => walk(f.get('messages'));
    const pills = () => descendants().filter(e => e.classList?.contains('row-pills'));
    const sheets = () => descendants().filter(e => e.classList?.contains('dossier-cover'));
    const checkOrder = () => {
      for (const sheet of sheets()) {
        const siblings = sheet.parentElement.children;
        const card = siblings.find(e => e.dataset?.id);
        assert.ok(card && siblings.indexOf(sheet) < siblings.indexOf(card), '783 cover precedes the first message, including a lone reply');
      }
    };
    assert.equal(pills().length, 0, `${folder}/${state}: a lone reply is framed and uses its cover sheet`);
    assert.equal(sheets().length, cover ? 1 : 0);
    checkOrder();
    const view = f.api.view;
    for (const [items, next] of [[[item(2), item(3)], 2], [[item(1)], null]]) {
      f.api.view = async (name, args) => name === 'topic_messages' ? page(items, next)
        : name === 'memory_items' ? { instance_id: 'fixture', items: [], next_cursor: null, relevant_versions: { notebook: 1 } } : view(name, args);
      await f.loadOlderMessages(); await settle(); await settle();
      assert.equal(pills().length, 0, `${folder}/${state}: More never duplicates the dossier cover as pills`);
      assert.equal(sheets().length, cover ? 1 : 0, 'the original sheet stays');
      checkOrder();
      for (const older of [1, 2, 3]) {
        const entry = entryIn(f, 'm' + older);
        if (entry) assert.equal(walk(entry).some(e => e.classList?.contains('row-pills')), false, 'a reply or arriving root has no duplicate cover pills');
      }
    }
  }
});

// Item 550, its fix round's B2: in a stack gathered under a first message the page has not loaded (m1), the message
// at its head is a reply, a card of its own before 550, and its words show, as each reply kept in view shows, while
// the stack is folded: unread or read. The negative: a stack headed by its own first message (m40) folds it to its
// tab, as before.
const unreadDisclosureOf = stack => stack.children.find(node => node.classList.contains('stack-replies'))
  ?.children.find(node => node.classList.contains('stack-unread-disclosure'));

test('folded, a stack gathered under a first message not loaded shows its head\'s words, unread or read; a first message heading its stack folds to its tab and unread replies show in place', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  const at = root => levelPosition858(root);
  const item = (seq, root, extra = {}) => ({ id: 'm' + seq, seq, author_id: 'fable', author_kind: 'agent', body: 'Body ' + seq, topic_id: 't1', stack_position: at(root), ...extra });
  // m2..m5 answer m1, above the page, all unread; m20..m22 answer m10, above the page, all read; m40 heads its own reply m41.
  const items = [...[2, 3, 4, 5].map(seq => item(seq, 'm1', { reply_to: 'm1', unread: true })), ...[20, 21, 22].map(seq => item(seq, 'm10', { reply_to: 'm10' })),
    item(40, 'm40'), item(41, 'm40', { reply_to: 'm40' })];
  views.messagesPage({ instance_id: 'fixture', items, next_cursor: null, relevant_versions: { topic: 1 } }, { initial: true }); await settle();
  savedLevels858(f, views);
  for (const id of ['m2', 'm20', 'm40']) foldDossier(f, id);
  await settle();
  const section = id => entryIn(f, id)?.closest('.reply-stack') ?? null;
  const look = id => [section(id)?.dataset.stack, section(id)?.dataset.fold, section(id)?.dataset.headOpen];
  assert.deepEqual([look('m2'), look('m20'), look('m40')], [['m2', 'folded', 'true'], ['m20', 'folded', 'true'], ['m40', 'folded', 'false']],
    'folded, each gathered stack shows its head\'s card whole, unread or read; the stack headed by its own first message shows its tab alone');
  const gatheredReplies = () => [2, 3, 4, 5].map(seq => entryIn(f, 'm' + seq).hidden);
  assert.deepEqual(gatheredReplies(), [false, false, false, false], 'the loaded head and each unread reply show');
  assert.equal(unreadDisclosureOf(section('m2')), undefined);
  // A press on the head's words does what it does on any card (opens the Reader), as it did on that reply's own card
  // before 550; a press on its tab opens the dossier. The negative: a head folded to its tab opens the dossier wherever
  // it is pressed.
  const part = (id, name) => entryIn(f, id).children.find(child => String(child.className).split(' ').includes(name));
  const press = async (id, name) => { await entryIn(f, id).onclick({ target: part(id, name), button: 0, preventDefault() {} }); await settle(); };
  await press('m2', 'message-preview');
  assert.deepEqual(look('m2')[1], 'folded', 'the head\'s words are the card\'s, not the tab\'s');
  await press('m40', 'message-preview');
  assert.equal(look('m40')[1], 'open', 'a head folded to its tab opens its dossier wherever it is pressed');
  await press('m2', 'stack-head');
  assert.deepEqual([look('m2'), look('m40')], [['m2', 'open', 'true'], ['m40', 'open', 'true']], 'the tab opens the gathered dossier, its head still whole');
});

// Item 550's limit on the Reader's title (item 561): under a source it names the dossier, by its name, else its first
// message's line, never by the oldest reply the page holds; where the page's stacks cannot say (that first message not
// loaded, or the topic's updates paused), the dossier Core read with the source says. A dossier of that one message
// keeps the topic's name.
test('the Reader\'s title names the dossier by its name, else its first message\'s line, never the oldest loaded reply, the topic paused or not', async () => {
  const { f } = await readingPage();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  const wire = extra => f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh, ...extra });
  wire({});
  const at = name => ({ root_id: 'm1', through: null, below: false, aside_revision: 0, name, name_revision: name ? 1 : 0, at: { acts: 1, messages: 0 } });
  const item = (seq, name = null) => ({ id: 'm' + seq, seq, author_id: 'fable', author_kind: 'agent', body: 'Reply line ' + seq, topic_id: 't1', reply_to: 'm1', stack_position: at(name) });
  views.messagesPage({ instance_id: 'fixture', items: [40, 41, 42].map(seq => item(seq)), next_cursor: 40, relevant_versions: { topic: 1 } }, { initial: true }); await settle();
  const core = { root_id: 'm1', name: null, first: { body: 'Where shall the club meet?\nThe hall or the boathouse.', attachments: [] }, alone: false };
  const source = (id, dossier = core) => ({ source_ref: { kind: 'message', id }, topic_id: 't1', dossier });
  assert.equal(f.readerDossierName(source('m41')), 'Where shall the club meet?', 'the first message\'s line, as Core read it, not "Reply line 40"');
  wire({ topicUnavailable: true });
  assert.equal(f.readerDossierName(source('m41')), 'Where shall the club meet?', 'the same while the topic\'s updates are paused');
  assert.equal(f.readerDossierName(source('m41', { ...core, name: { text: 'Club hall', by: 'fable' } })), 'Club hall', 'paused, the name Core read');
  wire({ topicUnavailable: false });
  // A name on the page's positions shows at once, over what Core read with the source.
  views.messagesPage({ instance_id: 'fixture', items: [item(43, { text: 'Hall plan', by: 'fable', at_ms: 1 })], next_cursor: null, relevant_versions: { topic: 2 } }, { live: true, cursor: views.newest }); await settle();
  assert.equal(f.readerDossierName(source('m41')), 'Hall plan');
  // The negatives: a dossier of one message alone keeps the topic's name, and so does a message read without a
  // dossier (sent by name from a topic the reader does not read).
  const lone = { id: 'm50', seq: 50, author_id: 'fable', author_kind: 'agent', body: 'On its own', topic_id: 't1', stack_position: { ...at(null), root_id: 'm50' } };
  views.messagesPage({ instance_id: 'fixture', items: [lone], next_cursor: null, relevant_versions: { topic: 3 } }, { live: true, cursor: views.newest }); await settle();
  assert.equal(f.readerDossierName(source('m50', { root_id: 'm50', name: null, first: { body: 'On its own', attachments: [] }, alone: true })), null);
  assert.equal(f.readerDossierName(source('m50', null)), null);
});

test('a Notebook page shown in the Reader is read at the revision shown; a message is not, and a refused read is said', async () => {
  const { f } = await readingPage();
  const answers = [];
  f.api.command = async envelope => { f.calls.push({ kind: envelope.kind, envelope }); return answers.shift() ?? { status: 'committed', recorded: true, result: { previous_revision: 0 } }; };
  Object.assign(f.reader, { show() {}, paintPending() {}, paintRecipients() {} });
  Object.assign(f.views, { revisions: { observe() {}, offer: () => null } });
  f.registry.neighbors = async () => null;
  const shown = (source_ref, extra = {}) => {
    const presentation = { surface: 'reader', mode: 'reply', source: { source_ref, title: 'Page', body: 'Words', attachments: [], topic_id: 't1', author: 'agent-a', ...extra },
      editors: { reply: { key: 'r', context: { kind: 'reply', topicId: 't1', sourceRef: source_ref }, submissions: [] }, note: { key: 'n', context: { kind: 'note' }, submissions: [] } } };
    f.registry.current = presentation; return presentation;
  };
  const reads = () => JSON.parse(JSON.stringify(f.calls.filter(c => c.kind === 'memory.read').map(c => [c.envelope.target, c.envelope.args, c.envelope.expected])));
  f.registry.options.present(shown({ kind: 'memory', id: 'p1', revision: 3 })); await settle(); await settle();
  assert.deepEqual(reads(), [[{ item_id: 'p1' }, { revision: 3 }, { authority: { authority_id: 'a1', authority_epoch: 'e1' } }]]);
  f.registry.options.present(shown({ kind: 'message', id: 'm1' })); await settle(); await settle();
  assert.equal(reads().length, 1, 'a message is read through its topic, not here');
  f.registry.options.present(Object.assign(shown({ kind: 'memory', id: 'p1', revision: 3 }), { sourceUnavailable: true })); await settle(); await settle();
  assert.equal(reads().length, 1, 'an unavailable page is not read');
  answers.push({ status: 'rejected', recorded: true, error: { code: 'FORBIDDEN', message: 'No readable Notebook revision' } });
  f.registry.options.present(shown({ kind: 'memory', id: 'p2', revision: 1 })); await settle(); await settle();
  assert.equal(reads().length, 2);
  assert.ok(f.events.some(e => e[0] === 'reader-notice' && /No readable Notebook revision.*may still show as changed/.test(e[1])), 'the refusal is said in the Reader');
});

test('a Notebook page read at an older revision shows what changed since then; one never read, or read as it stands, shows nothing', async () => {
  const { f } = await readingPage();
  const answers = [], shown = [];
  f.api.command = async envelope => { f.calls.push({ kind: envelope.kind, envelope }); return answers.shift(); };
  const view = f.api.view;
  let whileReading = () => {};
  f.api.view = async (name, args) => name === 'source' ? (f.calls.push({ name, args }), whileReading(), { instance_id: 'fixture', source_ref: args, body: `Revision ${args.revision} words.` }) : view(name, args);
  Object.assign(f.reader, { show() {}, paintPending() {}, paintRecipients() {}, showChanges: (...args) => shown.push(args) });
  Object.assign(f.views, { revisions: { observe() {}, offer: () => null } });
  f.registry.neighbors = async () => null;
  const open = async (previous, revision = 3, id = 'p1') => {
    answers.push({ status: 'committed', recorded: true, result: { previous_revision: previous } });
    const source_ref = { kind: 'memory', id, revision };
    f.registry.current = { surface: 'reader', mode: 'reply', source: { source_ref, title: 'Page', body: 'Revision 3 words, now longer.', attachments: [], topic_id: 't1' },
      editors: { reply: { key: 'r', context: { kind: 'reply', topicId: 't1', sourceRef: source_ref }, submissions: [] }, note: { key: 'n', context: { kind: 'note' }, submissions: [] } } };
    f.registry.options.present(f.registry.current); for (let n = 0; n < 4; n++) await settle();
  };
  await open(1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.filter(c => c.name === 'source').map(c => c.args))), [{ kind: 'memory', id: 'p1', revision: 1 }], 'the revision read before is read');
  assert.deepEqual(shown, [[1, 'Revision 1 words.', 'Revision 3 words, now longer.']]);
  for (const previous of [0, 3]) await open(previous, 3, 'p2');
  assert.equal(shown.length, 1, 'nothing to compare for a page never read or read as it stands');
  assert.equal(f.calls.filter(c => c.name === 'source').length, 1);
  // Shown again, though Core now has it read, the page shows the same changes.
  await open(3);
  assert.deepEqual(shown, [[1, 'Revision 1 words.', 'Revision 3 words, now longer.'], [1, 'Revision 1 words.', 'Revision 3 words, now longer.']]);
  shown.length = 1;
  // The Reader moved on while the earlier revision was read: nothing is drawn over what it shows now.
  whileReading = () => { f.registry.current = { ...f.registry.current, source: { ...f.registry.current.source } }; };
  await open(2);
  assert.equal(f.calls.filter(c => c.name === 'source').length, 3, 'the earlier revision was asked for');
  assert.equal(shown.length, 1, 'a Reader showing something else is left alone');
});

test('on an outcome page its Notebook pages precede its topics and read again with them on each commit', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream(), o = outcomesPage(f);
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  o.answers.push(o.page(['w1']), o.page(['w1']));
  await f.initialize(); await drain();
  assertOutcomeTeamHeader(f);
  const page = f.get('outcome-page').children.map(child => child.id);
  assert.deepEqual(page.slice(page.indexOf('team-invite'), page.indexOf('topic-navigation') + 1),
    ['team-invite', 'outcome-references', 'page-here', 'topic-navigation'], 'below Team, its invitation, Notebook and the open page precede the topic cards');
  assert.ok(f.get('topic-navigation').children.some(node => node.className === 'outcome-topic-cards'));
  const pages = () => JSON.parse(JSON.stringify(f.calls.filter(call => call.name === 'memory_items').map(call => call.args.owner_scope)));
  assert.deepEqual(pages(), [{ kind: 'workspace', id: 'w1' }]);
  live.emit({ kind: 'commit', seq: 9 }); await drain();
  assert.equal(pages().length, 2, 'a commit reads the pages again, so a light goes out or comes on');
});

test('an outcome that becomes unavailable stops showing its Notebook pages and the page open in place, and shows them again on recovery', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream();
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.useLive(live);
  let failure = null;
  const item = { id: 'p1', seq: 1, title: 'Release plan', revision: 2, read_revision: 1, owner_scope: { kind: 'workspace', id: 'w1' }, source_ref: { kind: 'memory', id: 'p1', revision: 2 } };
  f.api.view = async name => {
    if (name === 'workspace') { if (failure) throw failure; return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Real outcome', purpose: 'Purpose' } }; }
    return { instance_id: 'fixture', items: name === 'memory_items' ? [item] : name === 'workspace_topics' ? [f.topic] : [], next_cursor: null };
  };
  await f.initialize();
  assert.equal(f.get('outcome-references').hidden, false);
  f.get('page-here').hidden = false;
  failure = Object.assign(Error('Access denied'), { code: 'FORBIDDEN' });
  await commit(live, 2);
  assert.equal(f.get('outcome-references').hidden, true, 'a denied outcome lists no pages');
  assert.equal(f.get('page-here').hidden, true, 'and shows none open');
  failure = null; await commit(live, 3);
  assert.equal(f.get('outcome-references').hidden, false, 'recovery lists them again');
});

test('a cached topic Notebook page keeps its read revision across commits without a bottom-feed card', async () => {
  const f = fixture(), live = stream(); Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.useLive(live);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  const scope = { kind: 'topic', id: 't1' };
  const page = (revision, read_revision) => ({ id: 'n1', seq: 1, owner_scope: scope, revision, read_revision, title: 'Plan', body: 'Words',
    source_ref: { kind: 'memory', id: 'n1', revision } });
  let shown = page(3, 1);
  const view = f.api.view;
  f.api.view = async (name, args) => name === 'memory_items' && args.owner_scope?.kind === 'topic'
    ? (f.calls.push({ name, args }), { instance_id: 'fixture', items: [shown], next_cursor: null, relevant_versions: { notebook: 3 } }) : view(name, args);
  await f.initialize(); await drain();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  views.memoryPage({ instance_id: 'fixture', items: [shown], next_cursor: null, relevant_versions: { notebook: 3 } }, { initial: true });
  const state = () => [views.memory.get('n1').revision, views.memory.get('n1').read_revision];
  assert.deepEqual(state(), [3, 1]);
  assert.equal(f.get('memory-items').children.length, 0, 'the right rail owns the visible page list');
  const asked = () => f.calls.filter(call => call.name === 'memory_items' && call.args.owner_scope?.kind === 'topic').length;
  const before = asked();
  shown = page(3, 3);
  live.emit({ kind: 'commit', seq: 9 }); await drain();
  assert.equal(asked(), before + 1, 'a commit reads the topic Notebook\'s read state again');
  assert.deepEqual(state(), [3, 3], 'read, the cache records that revision');
  shown = page(4, 3);
  live.emit({ kind: 'commit', seq: 10 }); await drain();
  assert.deepEqual(state(), [4, 3], 'revised again, the cache retains the read revision');
  assert.equal(f.get('memory-items').children.length, 0, 'commits do not recreate bottom-feed pages');
});

test('once the topic is denied, or the runtime changed, a commit reads none of its Notebook\'s read state and puts nothing in the page status', async () => {
  const f = fixture(), live = stream(); Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  Object.assign(f.registry.runtime, { current: { ...f.bootstrap.authority } });
  f.useLive(live);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  const scope = { kind: 'topic', id: 't1' };
  const page = { id: 'n1', seq: 1, owner_scope: scope, revision: 3, read_revision: 1, title: 'Plan', body: 'Words', source_ref: { kind: 'memory', id: 'n1', revision: 3 } };
  let denied = false;
  const view = f.api.view, notebook = (name, args) => name === 'memory_items' && args.owner_scope?.kind === 'topic';
  f.api.view = async (name, args) => {
    if (!notebook(name, args)) return view(name, args);
    f.calls.push({ name, args });
    return denied ? { instance_id: 'fixture', error: { code: 'FORBIDDEN', message: 'No readable topic' } }
      : { instance_id: 'fixture', items: [page], next_cursor: null, relevant_versions: { notebook: 3 } };
  };
  await f.initialize(); await drain();
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => f.paintViews(kind), invalidate() {} });
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.owners().inline, topic: f.topic, views, freshness: f.fresh });
  views.memoryPage({ instance_id: 'fixture', items: [page], next_cursor: null, relevant_versions: { notebook: 3 } }, { initial: true });
  const asked = () => f.calls.filter(call => notebook(call.name, call.args)).length;
  live.emit({ kind: 'commit', seq: 9 }); await drain();
  const before = asked();
  assert.ok(before > 0, 'an available topic\'s Notebook is read on a commit');
  const runtime = f.registry.runtime.current;
  f.registry.runtime.current = { ...runtime, authority_epoch: 'e2' };
  live.emit({ kind: 'commit', seq: 10 }); await drain();
  assert.equal(asked(), before, 'while the runtime changed, nothing of the Notebook is read');
  f.registry.runtime.current = runtime;
  live.emit({ state: 'live' }); await drain();
  assert.equal(asked(), before + 1, 'the read stays owed and is made once the stream is back');
  denied = true;
  await f.checkAvailability(async name => name === 'topic' ? { instance_id: 'fixture', topic: f.topic } : f.state(), () => true);
  f.get('app-status').textContent = ''; f.get('app-status').hidden = true;
  live.emit({ kind: 'commit', seq: 11 }); await drain();
  assert.equal(f.get('app-status').textContent, '', 'a denied topic\'s refusal is not said in the page status at every commit');
  assert.equal(f.get('app-status').hidden, true);
  assert.equal(asked(), before + 1, 'for its Notebook is not read');
});

test('a Notebook page counts as read only once the person can see it: shown in a background or unfocused tab, it is read when the tab comes forward', async () => {
  const { f } = await readingPage();
  f.api.command = async envelope => { f.calls.push({ kind: envelope.kind, envelope }); return { status: 'committed', recorded: true, result: { previous_revision: 0 } }; };
  Object.assign(f.reader, { show() {}, paintPending() {}, paintRecipients() {} });
  Object.assign(f.views, { revisions: { observe() {}, offer: () => null } });
  f.registry.neighbors = async () => null;
  const shown = (id, revision) => {
    const source_ref = { kind: 'memory', id, revision };
    const presentation = { surface: 'reader', mode: 'reply', source: { source_ref, title: 'Page', body: 'Words', attachments: [], topic_id: 't1', author: 'agent-a' },
      editors: { reply: { key: 'r', context: { kind: 'reply', topicId: 't1', sourceRef: source_ref }, submissions: [] }, note: { key: 'n', context: { kind: 'note' }, submissions: [] } } };
    f.registry.current = presentation; f.registry.options.present(presentation);
  };
  const reads = () => f.calls.filter(c => c.kind === 'memory.read').map(c => [c.envelope.target.item_id, c.envelope.args.revision]);
  const fire = (kind, name) => { for (const event of f.events.filter(e => e[0] === kind && e[1] === name)) event[2]({}); };
  f.document.focused = false;
  shown('p1', 2); await settle(); await settle();
  assert.deepEqual(reads(), [], 'restored in a tab without focus, the page is not yet read');
  f.document.focused = true; fire('window-handler', 'focus'); await settle(); await settle();
  assert.deepEqual(reads(), [['p1', 2]], 'focus reads it');
  fire('window-handler', 'focus'); await settle();
  assert.deepEqual(reads(), [['p1', 2]], 'once');
  f.document.visibilityState = 'hidden';
  shown('p2', 1); await settle(); await settle();
  assert.deepEqual(reads(), [['p1', 2]], 'a hidden tab reads nothing');
  shown('p3', 4); await settle();
  f.document.visibilityState = 'visible'; fire('document-handler', 'visibilitychange'); await settle(); await settle();
  assert.deepEqual(reads(), [['p1', 2], ['p3', 4]], 'coming forward reads the page shown then, not one shown before it');
  f.document.focused = false;
  shown('p4', 1); await settle();
  f.registry.current = null;
  f.document.focused = true; fire('window-handler', 'focus'); await settle(); await settle();
  assert.deepEqual(reads(), [['p1', 2], ['p3', 4]], 'a page the Reader closed before the tab came forward was never seen, so it is not read');
});

// An agent whose wakes are not getting through says so after its name, in the
// topic's participants and in its outcome's team, from the wakes view; a commit
// reads the wakes again with everything else, and the words go when it is off.
const wakesApi = (f, quiet, more = () => ({ runner: { live: true } })) => {
  const view = f.api.view;
  f.api.view = async (name, args) => {
    if (name !== 'wakes') return view(name, args);
    f.calls.push({ name, args });
    return { instance_id: 'fixture', quiet: quiet(), ...more() };
  };
};
const chipWords = host => walk(host).filter(node => node.className === 'chip' || isPill(node)).map(node => node.textContent + node.children.map(child => child.textContent ?? child).join(''));

test('a participant whose wakes stopped says so on its name until a commit shows it answering', async () => {
  const live = { listeners: [], listen(fn) { this.listeners.push(fn); } };
  const f = fixture();
  pickerApi(f, { topic: { owner_id: 'tony', creator_id: 'tony' } });
  let quiet = [{ actor_id: 'fable', waiting: 2, since_ms: Date.UTC(2026, 10, 5, 4, 23), why: 'not_answering' }];
  wakesApi(f, () => quiet);
  f.useLive(live);
  await f.initialize();
  await drain();
  const [person, agent] = chipWords(f.get('participants'));
  assert.equal(person, 'fixture-person');
  assert.match(agent, /^fable · not answering since \d+:\d\d [AP]M \w+ \w+ \d+ · 2 waiting$/);
  quiet = [];
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 9 });
  await drain();
  assert.deepEqual(chipWords(f.get('participants')), ['fixture-person', 'fable']);
});

test('an outcome\'s team says wakes are paused on each agent with work while no runner sends them', async () => {
  const f = fixture('https://fixture/?workspace=w1');
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  pickerApi(f, { workspace: { owner_id: 'tony' } });
  wakesApi(f, () => [{ actor_id: 'ally', waiting: 4, why: 'wakes_paused' }]);
  await f.initialize();
  await drain();
  assert.deepEqual(chipWords(f.get('team-people')), ['Fixture', 'Ally · wakes paused · 4 waiting']);
});

test('while wakes are not going out, the page says so once, and the words go when a commit shows them going out again', async () => {
  const live = { listeners: [], listen(fn) { this.listeners.push(fn); } };
  const f = fixture();
  pickerApi(f, { topic: { owner_id: 'tony', creator_id: 'tony' } });
  let more = { runner: { live: false, state: 'exited', reason: 'killed', since_ms: Date.UTC(2026, 10, 5, 4, 23) }, notice: { waiting_agents: 2 } };
  wakesApi(f, () => [], () => more);
  f.useLive(live);
  await f.initialize();
  await drain();
  const notice = f.get('wakes-status');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /^Wakes are not going out: the agent runner was killed at \d+:\d\d [AP]M .+\. 2 agents have work waiting\.$/);
  more = { runner: { live: true } };
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 9 });
  await drain();
  assert.equal(notice.hidden, true);
  assert.equal(notice.textContent, '');
});

test('the outcomes page an owner lands on says so too, and reads the wakes again on each commit', async () => {
  const live = { listeners: [], listen(fn) { this.listeners.push(fn); } };
  const f = fixture('https://fixture/');
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  let more = { runner: { live: false, state: 'stopped', since_ms: Date.UTC(2026, 10, 5, 4, 23) }, notice: { waiting_agents: 1 } };
  wakesApi(f, () => [], () => more);
  f.useLive(live);
  await f.initialize();
  await drain();
  assert.match(f.get('wakes-status').textContent, /^Wakes are not going out: the agent runner was stopped at .+\. 1 agent has work waiting\.$/);
  more = { runner: { live: true } };
  for (const listener of live.listeners) listener({ kind: 'commit', seq: 9 });
  await drain();
  assert.equal(f.get('wakes-status').hidden, true);
});

// The topic subtitle shows its note. Topic settings follows the topic's access.
// Keep the case name used by the release comparison.
test('a topic page shows its note under the title, never the old hint, and its gear goes with the topic', async () => {
  const HINT = 'Open a message to read, quote, reply, or keep a private note.';
  const f = fixture();
  Object.assign(f.topic, { state: 'active', state_note: 'Ongoing: each release and what comes next', waiting_on: [], version: 1 });
  const dialog = f.get('topic-settings');
  Object.assign(dialog, { open: false, showModal() { this.open = true; }, close() { this.open = false; } });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize();
  const subtitle = f.get('topic-description'), menu = f.get('topic-menu');
  const words = () => subtitle.children.map(node => typeof node === 'string' ? node : node.textContent).join('');
  assert.equal(f.get('topic-title').textContent, 'Fixture');
  assert.deepEqual([words(), subtitle.hidden, menu.hidden], ['Each release and what comes next', false, false]);
  assert.notEqual(subtitle.textContent, HINT, 'the hint is not written when the topic opens');
  // A fresh view of the topic repaints the subtitle, and never writes the hint.
  Object.assign(f.views, { topic: { ...f.topic, version: 2, state: 'done' }, participants: [] });
  f.paintViews('topic');
  assert.equal(words(), 'Done Ongoing: each release and what comes next');
  assert.notEqual(subtitle.textContent, HINT, 'nor when the topic is painted again');
  // A read that left before that version, landing late, does not take the subtitle back.
  Object.assign(f.views, { topic: { ...f.topic, version: 1, state: 'active' }, participants: [] });
  f.paintViews('topic');
  assert.equal(words(), 'Done Ongoing: each release and what comes next', 'the subtitle keeps the newest topic seen');
  assert.equal(f.runTopicMenuAction(f.topic, 'settings', menu), true);
  assert.equal(dialog.open, true);
  await f.checkAvailability(async name => name === 'topic' ? { instance_id: 'fixture', topic: f.topic } : f.state(), () => true);
  assert.deepEqual([menu.hidden, dialog.open, f.get('topic-title').textContent], [true, false, 'Topic unavailable']);
  // Conversations don't have the topic overflow.
  Object.assign(f.views, { topic: { ...f.topic, version: 3, kind: 'conversation' }, participants: [] });
  f.paintViews('topic');
  assert.equal(menu.hidden, true);
});

// A start that fails was recovered by the Refresh button; now it says why with
// a button that reloads the page, which runs start again from nothing.
test('a start that fails says why with Reload this page, and a start that succeeds offers nothing', async () => {
  const f = fixture('https://fixture/?');
  assert.equal(await f.begin(async () => { throw Error('This page needs a session from the Theseus server.'); }), false);
  const status = f.get('app-status'), reload = status.children.find(child => child.id === 'start-reload');
  assert.equal(status.hidden, false); assert.equal(status.textContent, 'This page needs a session from the Theseus server.');
  assert.ok(reload, 'a button to start again'); assert.equal(reload.textContent, 'Reload this page'); assert.equal(reload.type, 'button');
  reload.onclick(); assert.deepEqual(f.events.filter(e => e[0] === 'reload'), [['reload']]);
  const g = fixture('https://fixture/?');
  assert.equal(await g.begin(async () => {}), true);
  assert.equal(g.get('app-status').children.some(child => child.id === 'start-reload'), false);
});

// The Outcomes home and the new outcome page keep the list of outcomes; only
// pages inside an outcome show that outcome alone.
for (const route of ['?', '?new=outcome&intent=i1']) {
  test(`the list of outcomes stays on ${route}, with its heading and New outcome`, async () => {
    const f = fixture('https://fixture/' + route, {
      openIntentJournal: async () => ({ close() {} }),
      OutcomeCreation: class { constructor() { this.row = { phase: 'draft' }; } async load() {} leave() {} },
      CreateOutcomeView: class { run(action) { return Promise.resolve().then(action); } } });
    const o = outcomesPage(f); o.answers.push(o.page(['w1']), o.page(['w1']));
    f.inject({ api: f.api, bootstrap: f.bootstrap });
    await f.initialize(); await drain();
    assert.equal(f.get('outcome-navigation').hidden, false, 'the outcomes list shows');
    assert.equal(f.get('new-outcome').disabled, false, 'New outcome is offered');
    assert.equal(f.get('rail')['aria-label'], undefined, 'the rail is not narrowed to one outcome');
    assert.equal(o.reads(), 1, 'the list is read');
  });
}

test('844 outcome home keeps the brand and navigation in the visible side rail', async () => {
  const f = fixture('https://fixture/?workspace=w1');
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  f.api.view = async name => name === 'workspace' ? { instance_id: 'fixture', workspace: { id: 'w1', title: 'Real outcome', purpose: '' } } : { instance_id: 'fixture', items: [], next_cursor: null };
  await f.initialize(); await drain();
  assert.deepEqual(f.get('rail').children.slice(0, 2).map(child => child.id), ['brand', 'page-notices']);
  assert.equal(f.get('rail').hidden, false);
  assert.ok(!f.get('main').children.includes(f.get('brand')));
  let opened = false; await f.get('outcomes-home').onclick({ button: 0, preventDefault() { opened = true; } });
  assert.equal(opened, true, '"← Outcomes" opens the Outcomes home');
});

test('cards inside a reply stack count as read on screen, and a range breaks at a message the stack moved away', async () => {
  const { f, ranges, card } = await readingPage();
  const msgs = messages(20, 25); msgs[5].reply_to = 'm21';
  for (const m of msgs) f.views.messages.set(m.id, m);
  f.views.newest = 25; f.paintViews('messages'); await settle();
  const list = f.get('messages');
  const stack = list.children.find(c => String(c.className).includes('reply-stack'));
  assert.ok(stack, 'a stack formed');
  assert.ok(!list.children.includes(card(21)) && !list.children.includes(card(25)), 'm21 and m25 sit inside the stack');
  f.observers[0].callback([21, 24, 25].map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })));
  await settle(); await settle();
  assert.deepEqual(ranges().sort((a, b) => a[0] - b[0]), [[21, 21], [24, 25]]);
});

// The outcome's conversation (docs/conversation.md) is a topic page, and its
// replies stack under what they answer as in any topic (docs/topic-reading.md,
// "Reply stacks"). The page here is the real app on a conversation: the topic
// is of kind conversation, the conversation's view says who answers and what
// waits, and each message carries its item. The tags, "Asks you" and the About
// line are painted by outcome-conversation.mjs, whose own checks
// (ui_conversation.test.mjs) and the browser's (conversation_native.mjs) read
// their words; here each painter records the card it was given and the link it
// follows, so these checks read what the page hands them for a stacked message.
async function conversationPage(list, { waits = [], href = 'https://fixture/?topic=t1', folded = [], legacyPositions = false } = {}) {
  const painted = { tags: new Map(), asks: new Map(), about: new Map() }, renames=[];
  const f = fixture(href, { history: { state: null, replaceState(_state,_title,url) {renames.push(url);} },
    paintConversationItem: (card, item, open) => {
      if (item.item) painted.tags.set(card.dataset.id, { card, item, open });
    },
    paintAsksYou: (author, item, shownWaits, reader) => painted.asks.set(item.id, (shownWaits ?? []).some(wait => wait.on === reader && wait.ask_message_id === item.id)),
    paintAbout: (card, item, _reader, open) => painted.about.set(card.dataset.id, { item, open }) });
  Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.topic.kind = 'conversation';
  f.topic.outcome_title = 'Workspace';
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  const opens = [];
  f.registry.open = async (ref, options) => {
    opens.push([ref.id, options.opener?.dataset?.id ?? null]);
    const presentation = { token: f.registry.generation, source: { instance_id: 'fixture', source_ref: ref }, editors: {} };
    f.registry.current = presentation;
    Object.assign(f.reader, { dialog: { open: true }, presentation, source: presentation.source });
    return presentation;
  };
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  for (const message of list) f.views.messages.set(message.id, { topic_id: 't1', sent_ms: null, reply_to: null, unread: false, item: null, ...message });
  f.views.newest = Math.max(...list.map(message => message.seq));
  // 858: Core's saved choice arrives before a link/address is handled. A
  // legacy response deliberately lacks that authority and retains only a
  // temporary visit view, for its separate layout/reheading coverage.
  if (folded.length && !legacyPositions) {
    const source = new Map(list.map(message => [message.id, message]));
    const rootOf = message => {
      if (message.stack_position) return message.stack_position.root_id;
      let at = message;
      while (at.reply_to && source.has(at.reply_to)) at = source.get(at.reply_to);
      return at.reply_to ?? at.id;
    };
    const roots = new Set(folded.map(id => rootOf(source.get(id))));
    for (const message of f.views.messages.values()) {
      const root = rootOf(message), level = roots.has(root) ? 'folded' : null, revision = roots.has(root) ? 1 : 0;
      message.stack_position = { ...levelPosition858(root), ...message.stack_position, level, level_revision: revision };
      if (message.id === root) message.acts = { ...message.acts, level, level_revision: revision };
    }
  }
  f.views.messagesPage = () => {
    if (legacyPositions) for (const id of folded) f.runObservation(`stackState(document.getElementById('messages')).levels.set(${JSON.stringify(id)}, 'folded')`);
    f.paintViews('messages');
  };
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name === 'conversation') return { instance_id: 'fixture', conversation: { topic_id: 't1', version: 1, coordinator: { actor_id: 'agent-a' },
      new_items: list.filter(message => message.item?.state === 'new').length, unread: 0, addressed: false, waits, work: null, replaced: [], live: true } };
    if (name === 'topic_messages') return { instance_id: 'fixture', items: [...f.views.messages.values()], next_cursor: null };
    return view(name, args, options);
  };
  await f.initialize(); for (let n = 0; n < 6; n++) await settle();
  assert.equal(f.document.body.classList.contains('conversation-page'), false, 'the conversation uses the ordinary topic page');
  const stackOf = id => { const folder = entryIn(f, id)?.closest('.reply-stack'); return folder?.dataset.single === 'true' ? null : folder ?? null; };
  return { f, painted, opens, stackOf, renames };
}
// One item answered, asked back about, and replied to, beside a new item of its own:
// m1 the person's item, answered by the coordinator's m2 and asked back about in m4 (which waits on them);
// dan's m3, a reply to m2, is an item nothing has settled; the coordinator's m5 is the newest reply; m6 stands alone.
const ANSWERED = { state: 'settled', takes: [{ kind: 'answer', ref: 'm2', actor_id: 'agent-a', at_ms: TODAY, part: false }] };
const conversationMessages = () => [
  { id: 'm1', seq: 1, author_id: 'fixture-person', body: 'Where does the launch stand?', item: ANSWERED },
  { id: 'm2', seq: 2, author_id: 'agent-a', body: 'On track for Friday.', reply_to: 'm1' },
  { id: 'm3', seq: 3, author_id: 'dan', body: 'And the press kit?', reply_to: 'm2', item: { state: 'new', takes: [] } },
  { id: 'm4', seq: 4, author_id: 'agent-a', body: '@fixture-person which Friday?', reply_to: 'm1', intent: 'ask', addressees: ['fixture-person'] },
  { id: 'm5', seq: 5, author_id: 'agent-a', body: 'Noted.', reply_to: 'm2' },
  { id: 'm6', seq: 6, author_id: 'dan', body: 'A new question.', item: { state: 'new', takes: [] } },
];
const ASKED = [{ ask_message_id: 'm4', on: 'fixture-person', by: 'agent-a', since_ms: TODAY, item_id: 'm1', excerpt: 'which Friday?' }];

test('a covered dossier keeps its first sheet above every message through an edit and a cover rewrite', async () => {
  const list = conversationMessages();
  list[0].acts = { cover: { stands: 'Ready for Friday', waiting: [], payload: null, owner: 'fixture-person' }, cover_revision: 1 };
  const { f, stackOf, opens } = await conversationPage(list);
  const parts = () => stackOf('m1').children;
  const checkParts = stands => {
    const [cover, head, toggle, tools, replies] = parts();
    assert.equal(head.dataset.id, 'm1');
    assert.equal(cover.className, 'dossier-cover');
    const standingWords = cover.querySelector(':scope > .cover-heading > .cover-stands');
    assert.equal(standingWords.textContent || standingWords.children[0].textContent, stands);
    assert.equal(toggle.className, 'stack-toggle');
    assert.equal(tools.className, 'stack-tools');
    assert.deepEqual(tools.children.map(button => button.dataset.tool ?? button.getAttribute('aria-label')),
      ['reply', 'archive', 'menu', 'keep']);
    assert.equal(replies.className, 'stack-replies');
    assert.equal(stackOf('m1').dataset.covered, 'true');
  };
  checkParts('Ready for Friday');
  const original = parts()[0];
  f.views.messages.set('m1', { ...f.views.messages.get('m1'), body: 'The launch now stands at Saturday.', revision: 2 });
  f.paintViews('messages'); await settle();
  checkParts('Ready for Friday');
  assert.equal(parts()[0], original, 'an edit keeps the existing cover sheet');
  const root = f.views.messages.get('m1');
  f.views.messages.set('m1', { ...root, acts: { ...root.acts, cover: { ...root.acts.cover, stands: 'Ready for Saturday' }, cover_revision: 2 } });
  f.paintViews('messages'); await settle();
  checkParts('Ready for Saturday');
  const ask = parts()[0].querySelector('.cover-ask-field');
  let focused = false;
  ask.focus = () => { focused = true; };
  parts()[3].children[0].onclick();
  assert.equal(focused, true, 'Reply focuses the saved cover’s Ask field');
});

test('on the conversation page replies stack under the message they answer, as in any topic, and its own marks reach every stacked message while closed replies are disclosed', async () => {
  const { f, painted, stackOf } = await conversationPage(conversationMessages(), { waits: ASKED, folded: ['m1'] });
  assert.ok(stackOf('m2'), 'a reply on the conversation page is in a reply stack');
  const stack = stackOf('m1');
  assert.deepEqual(['m2', 'm3', 'm4', 'm5'].map(id => stackOf(id) === stack), [true, true, true, true], 'every reply up the chain, in the one stack of the message they answer');
  assert.deepEqual(listed(f).map(child => child.dataset.id ?? 'stack'), ['m6', 'stack'], 'the stack sits where its newest message would, below the newer item on its own');
  // The title bar's glyphs (item 473) sit between the chevron and the replies.
  const [head, toggle, tools, replies] = stack.children;
  assert.equal(tools.className, 'stack-tools');
  assert.deepEqual([head.dataset.id, replies.children.map(child => child.dataset.id ?? child.className)], ['m1', ['m2', 'm3', 'm4', 'm5']],
    'the message on top, its replies under it oldest first, as a chat reads, with folded replies kept in their positions');
  assert.deepEqual(['m5', 'm4', 'm3', 'm2'].map(id => entryIn(f, id).hidden), [false, true, true, true],
    'a closed dossier keeps the read latest reply, and read asks and unsettled items stay hidden');
  assert.equal(unreadDisclosureOf(stack), undefined);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.className, 'stack-toggle');
  assert.deepEqual([...painted.tags.keys()].sort(), ['m1', 'm3', 'm6'], 'item outcomes follow their own cards');
  assert.ok(['m1','m2','m3','m4','m5','m6'].every(id => entryIn(f,id).dataset.item === undefined), 'no Only new markers');
  assert.deepEqual([painted.asks.get('m4'), painted.asks.get('m2')], [true, false], '"Asks you" on the stacked ask, and on no other');
});

test('on the conversation page a link from a tag or the address lands on a reply and keeps the dossier closed', async () => {
  const list = conversationMessages();
  list.find(message => message.id === 'm5').reply_to = 'm1';
  const { f, painted, opens, stackOf } = await conversationPage(list, { waits: ASKED, folded: ['m1'] });
  const scrolled = [];
  for (const id of ['m2', 'm4']) entryIn(f, id).scrollIntoView = () => scrolled.push(id);
  assert.equal(entryIn(f, 'm2').hidden, true, 'the reply the item\'s Answered tag names is folded away');
  // "agent-a's reply" on m1's Answered tag.
  painted.tags.get('m1').open('message', 'm2'); await settle();
  assert.equal(stackOf('m2').dataset.fold, 'folded', 'the dossier stays closed');
  assert.equal(entryIn(f, 'm3').hidden, true, 'the other folded replies stay hidden');
  assert.deepEqual([entryIn(f, 'm2').hidden, scrolled, opens.at(-1)], [false, ['m2'], ['m2', 'm2']],
    'the reply shows, is brought into view, and opens in the Reader from its own card');
  // The ask in m1's "Waiting on you" tag, kept in view: it is brought into view and opened the same way.
  painted.about.get('m1').open('message', 'm4'); await settle();
  assert.deepEqual([scrolled, opens.at(-1)], [['m2', 'm4'], ['m4', 'm4']]);
  // A message that is not on the page opens in the Reader alone, from where the person is.
  painted.about.get('m1').open('message', 'elsewhere'); await settle();
  assert.equal(opens.at(-1)[0], 'elsewhere');
  // A message's link (docs/links.md) to a folded reply in the conversation.
  const linked = await conversationPage(list, { waits: ASKED, href: 'https://fixture/?topic=t1&message=m2', folded: ['m1'] });
  assert.deepEqual([linked.stackOf('m2').dataset.fold, entryIn(linked.f, 'm2').hidden, linked.opens.at(-1)], ['folded', false, ['m2', 'm2']],
    'the address shows the reply and opens its Reader while the dossier stays closed');
});

test('on the conversation page More messages brings a stack\'s first message: the replies gather under it, and its tags and closed disclosure follow', async () => {
  const all = conversationMessages(), first = all[0];
  const { f, painted, stackOf } = await conversationPage(all.slice(1), { waits: ASKED, folded: ['m2'], legacyPositions: true });
  // Its parent not loaded, the ask heads nothing and stands alone; m2 heads its own replies.
  assert.deepEqual([stackOf('m4'), stackOf('m3') === stackOf('m2'), entryIn(f, 'm2').closest('.reply-stack')?.children[0].dataset.id], [null, true, 'm2']);
  f.views.messages.set(first.id, { topic_id: 't1', sent_ms: null, reply_to: null, unread: false, ...first });
  f.paintViews('messages'); await settle();
  const stack = stackOf('m1');
  assert.deepEqual(['m2', 'm3', 'm4', 'm5'].map(id => stackOf(id) === stack), [true, true, true, true], 'the older message heads the one stack');
  // This legacy response omits Core's stack_position. Until m1 is loaded,
  // it names m2 and m4 as separate dossiers; m1 therefore starts a new view.
  f.runObservation("stackState(document.getElementById('messages')).levels.set('m1', 'folded')");
  f.paintViews('messages'); await settle();
  assert.deepEqual(['m5', 'm4', 'm3', 'm2'].map(id => entryIn(f, id).hidden), [false, true, true, true], 'only the newest read reply shows');
  assert.equal(unreadDisclosureOf(stack), undefined);
  assert.equal(entryIn(f, 'm1').dataset.item, undefined, 'More paints no retired Only new marker');
  assert.equal(painted.about.get('m1').item.id, 'm1', 'More keeps ordinary source-link context');

  // A current Core response identifies the canonical dossier even before
  // its first message is loaded. Its explicit fold must survive reheading.
  const positioned = all.map(message => ({ ...message, stack_position: {
    root_id: message.id === 'm6' ? 'm6' : 'm1', through: null, below: false, aside_revision: 0,
    name: null, name_revision: 0, level: message.id === 'm6' ? null : 'folded', level_revision: message.id === 'm6' ? 0 : 1,
    at: { acts: 1, messages: 0 },
  } }));
  const current = await conversationPage(positioned.slice(1), { waits: ASKED, folded: ['m2'] });
  assert.equal(current.stackOf('m4') === current.stackOf('m2'), true, 'Core identifies the unloaded first message for every branch');
  current.f.views.messages.set('m1', { topic_id: 't1', sent_ms: null, reply_to: null, unread: false, ...positioned[0] });
  current.f.paintViews('messages'); await settle();
  assert.equal(current.stackOf('m1').dataset.fold, 'folded', 'the canonical dossier keeps its chosen fold when its first message loads');
  assert.deepEqual(['m2', 'm3', 'm4', 'm5'].map(id => current.stackOf(id) === current.stackOf('m1')), [true, true, true, true]);
  assert.deepEqual(['m5', 'm4', 'm3', 'm2'].map(id => entryIn(current.f, id).hidden), [false, true, true, true]);
  assert.equal(unreadDisclosureOf(current.stackOf('m1')), undefined);
  assert.equal(current.painted.about.get('m1').item.id, 'm1');
});

test('on the conversation page a folded context reply is never reported read while its child shows', async () => {
  const list = conversationMessages();
  list.find(message => message.id === 'm5').unread = true;
  const { f, stackOf } = await conversationPage(list, { waits: ASKED, folded: ['m1'] });
  assert.equal(unreadDisclosureOf(stackOf('m1')), undefined);
  assert.equal(entryIn(f, 'm5').hidden, false);
  const ranges = () => f.calls.filter(c => c.kind === 'topic.read_through').map(c => [c.envelope.args.from_seq, c.envelope.args.seq]);
  // On screen, as a browser sees it: every entry shown, and none folded away.
  const [observer] = f.observers;
  observer.callback(observer.targets.map(target => {
    const shown = !target.hidden;
    return { target, isIntersecting: shown, intersectionRatio: shown ? 1 : 0, intersectionRect: { height: shown ? 40 : 0 }, rootBounds: { height: 600 } };
  }));
  for (const handler of f.events.filter(e => e[0] === 'window-handler' && e[1] === 'focus')) handler[2]();
  await settle(); await settle();
  assert.equal(entryIn(f, 'm2').hidden, false, 'm2 is visible as immediate context');
  assert.equal(entryIn(f, 'm2').dataset.folded, 'true', 'm2 is still folded');
  assert.deepEqual(ranges(), [[5, 6]], 'the messages on screen are read, the folded reply is not, and the person\'s own is never reported');
});

async function starred655() {
  const f = fixture();
  await f.initialize();
  Object.assign(f.reader, { dialog: { open: false }, show() { this.dialog.open = true; }, paintPending() {}, paintRecipients() {} });
  f.registry.neighbors = async () => null;
  f.registry.recoveryCandidates = async () => ({ items: [], nextCursor: null });
  const source = { instance_id: 'fixture', source_ref: { kind: 'message', id: 'old-root' }, topic_id: 't1', seq: 1, body: 'The unnamed first line.\nMore words.', attachments: [] };
  const p = { token: 1, surface: 'reader', mode: 'reply', source, editors: { reply: { ...f.editor, offered: true } } };
  f.registry.current = p;
  const feed = { dossierName: () => null, arrange() {}, updateReading() {}, actsOf: () => ({}), asideOffer: () => null };
  f.inject({ ...f.owners(), api: f.api, bootstrap: f.bootstrap, reader: f.reader, topic: f.topic, views: f.views, stackFeed: feed });
  let position = { root_id: 'old-root', name: null, has_other_messages: true };
  const read = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name === 'stack_positions') return { instance_id: 'fixture', topic_id: 't1', items: [{ message_id: args.message_ids[0], stack_position: position }] };
    if (name === 'topic_messages' && args.message_ids) return { instance_id: 'fixture', items: [{ id: position.root_id, body: 'The unnamed first line.', attachments: [] }] };
    return read(name, args, options);
  };
  return { f, p, source, feed, setPosition: value => { position = value; } };
}

test('item 655 B1 unloaded unnamed roots and replies use the first line while singletons keep the topic fallback', async () => {
  const { f, p, source, setPosition } = await starred655();
  await f.present(p);
  assert.equal(f.readerDossierName(source), 'The unnamed first line.', 'an unloaded root with replies has the dossier first line');
  setPosition({ root_id: 'old-root', has_other_messages: false, name: null });
  await f.present(p);
  assert.equal(f.readerDossierName(source), null, 'a singleton does not acquire a dossier title');
  source.source_ref.id = 'old-reply';
  setPosition({ root_id: 'old-root', has_other_messages: true, name: null });
  await f.present(p);
  assert.equal(f.readerDossierName(source), 'The unnamed first line.', 'a reply uses its root, not its own words');
});

test('a standalone picture keeps its Reader title when the dossier position arrives', async () => {
  const { f, p, source, setPosition } = await starred655();
  const titleFrom = { sender: 'Tony', sent_ms: new Date(2026, 10, 5, 7, 9).getTime(), pictures: 1 };
  Object.assign(source, { body: '', dossier: { root_id: 'old-root', name: null, alone: true,
    first: { body: '', title_from: titleFrom } } });
  setPosition({ root_id: 'old-root', has_other_messages: false, name: null });
  assert.equal(f.readerDossierName(source), 'Tony, 7:09 AM');
  await f.present(p);
  await settle();
  assert.equal(f.readerDossierName(source), 'Tony, 7:09 AM');
  setPosition({ root_id: 'old-root', has_other_messages: false, name: { text: 'Harbor map' } });
  await f.present(p);
  await settle();
  assert.equal(f.readerDossierName(source), 'Harbor map');
  source.removal = { kind: 'retracted' };
  setPosition({ root_id: 'old-root', has_other_messages: false, name: null });
  await f.present(p);
  await settle();
  assert.equal(f.readerDossierName(source), null);
});

test('a cleared name or a split reveals the standalone picture title in Reader', async () => {
  const { f, p, source, setPosition } = await starred655();
  const attachments = [{ id: 'picture', content_type: 'image/png' }];
  const title_from = { sender: 'Tony', sent_ms: new Date(2026, 10, 5, 7, 9).getTime(), pictures: 1 };
  const opening = { body: '\u0085', attachments };
  Object.assign(source, { body: opening.body,
    dossier: { root_id: 'old-root', name: { text: 'Harbor map' }, alone: true, first: opening } });
  const apiView = f.api.view;
  let reads = 0;
  f.api.view = async (kind, args, options) => {
    if (kind !== 'topic_messages' || !args.message_ids) return apiView(kind, args, options);
    assert.deepEqual(Array.from(args.message_ids), ['old-root']);
    reads++;
    return { instance_id: 'fixture', items: [{ ...opening, id: 'old-root', title_from }] };
  };
  setPosition({ root_id: 'old-root', has_other_messages: false, name: { text: 'Harbor map' } });
  await f.present(p);
  await settle();
  source.attachments = attachments;
  f.enableFreshness({});
  const refresh = () => f.fresh.options.refresh('acts', 2, (name, args) => f.api.view(name, args), () => true);
  setPosition({ root_id: 'old-root', has_other_messages: false, name: null });
  await refresh();
  assert.equal(f.readerDossierName(source), 'Tony, 7:09 AM');
  setPosition({ root_id: 'old-root', has_other_messages: true, name: null });
  await refresh();
  assert.equal(f.readerDossierName(source), 'Tony, 7:09 AM');
  setPosition({ root_id: 'old-root', has_other_messages: false, name: null });
  source.dossier = { root_id: 'former-root', name: null, alone: false, first: { body: 'Former opening', attachments: [] } };
  await refresh();
  assert.equal(f.readerDossierName(source), 'Tony, 7:09 AM');
  assert.equal(reads, 3);
});

test('editing the Reader opening replaces its standalone attachment title', async () => {
  const { f, p, source, setPosition } = await starred655();
  const attachments = [{ id: 'picture', content_type: 'image/png' }];
  const title_from = { sender: 'Tony', sent_ms: new Date(2026, 10, 5, 7, 9).getTime(), pictures: 1 };
  const opening = { body: '', attachments, title_from };
  Object.assign(source, { body: opening.body, title_from, revision: 1,
    dossier: { root_id: 'old-root', name: null, alone: true, first: opening } });
  setPosition({ root_id: 'old-root', has_other_messages: false, name: null });
  await f.present(p);
  await settle();
  source.attachments = attachments;
  f.reader.source = source;
  f.reader.sourceBody = f.get('source-body');
  f.reader.redrawSource = () => {};
  f.enableFreshness({});
  const read = latest => (name, args) => name === 'source' ? latest : f.api.view(name, args);
  await f.fresh.options.refresh('edit:old-root', 2, read({ revision: 2, body: 'Harbor map', attachments }), () => true);
  assert.equal(f.readerDossierName(source), null);
  await f.fresh.options.refresh('edit:old-root', 3, read({ revision: 3, ...opening }), () => true);
  assert.equal(f.readerDossierName(source), 'Tony, 7:09 AM');

  source.source_ref.id = 'old-reply';
  setPosition({ root_id: 'old-root', has_other_messages: true, name: null });
  const readRoot = latest => (name, args) => name === 'topic_messages'
    ? { instance_id: 'fixture', items: [{ id: 'old-root', ...latest }] } : f.api.view(name, args);
  await f.fresh.options.refresh('edit:old-root', 4, readRoot({ ...opening, revision: 4, title_from: undefined, body: 'Harbor map' }), () => true);
  assert.equal(f.readerDossierName(source), 'Harbor map');
});

test('item 655 B2 freshness follows unloaded rename clear join split and loaded singleton without a stale cached name', async () => {
  const { f, p, source, setPosition } = await starred655();
  setPosition({ root_id: 'old-root', has_other_messages: true, name: { text: 'Old name' } });
  await f.present(p);
  assert.equal(f.readerDossierName(source), 'Old name');
  f.enableFreshness({});
  for (const [position, expected] of [
    [{ root_id: 'old-root', has_other_messages: true, name: { text: 'Renamed elsewhere' } }, 'Renamed elsewhere'],
    [{ root_id: 'old-root', has_other_messages: true, name: null }, 'The unnamed first line.'],
    [{ root_id: 'joined-root', has_other_messages: true, name: { text: 'Joined elsewhere' } }, 'Joined elsewhere'],
    [{ root_id: 'old-root', has_other_messages: true, name: null }, 'The unnamed first line.'],
  ]) {
    setPosition(position);
    await f.fresh.options.refresh('acts', 2, (name, args) => f.api.view(name, args), () => true);
    assert.equal(f.readerDossierName(source), expected, 'freshness must refresh the unloaded source title too');
  }
  p.dossierName = 'Old cached name';
  f.views.messages.set(source.source_ref.id, { id: source.source_ref.id });
  assert.equal(f.readerDossierName(source), null, 'a loaded singleton never falls back to a cached old dossier name');
});

test('item 932 remote question state invalidates acts without painting an unloaded dossier', async () => {
  const { f, p, source } = await starred655();
  source.question = { state: 'waiting', waiting_on: ['fixture-person'], can_answer_by_reply: true };
  const repaints = [];
  f.reader.paintChoice = () => repaints.push(source.question.state);
  await f.present(p);
  f.enableFreshness({});
  const invalidations = [];
  f.fresh.invalidate = (...args) => invalidations.push(args);
  const question = { state: 'resolved', waiting_on: [], may_resolve: false, by: 'asker', at_ms: 42, superseded_by: null };
  await assert.doesNotReject(f.fresh.options.refresh('question:' + source.source_ref.id, 1,
    async name => { assert.equal(name, 'source'); return { ...source, question }; }, () => true));
  assert.equal(source.question.state, 'resolved', 'the open Reader learns its exact source');
  assert.deepEqual(repaints, ['resolved'], 'the composer updates when the question can no longer be answered');
  assert.deepEqual(invalidations, [['acts', 0, true]], 'the view redraw follows ordinary freshness instead of a direct paint');
});

test('item 932 topic freshness updates only its open Reader question without reopening it', async () => {
  const { f, p, source } = await starred655();
  source.question = { state: 'waiting', waiting_on: ['answerer'], may_resolve: true, archived: false };
  await f.present(p);
  f.enableFreshness({});
  const reads = [];
  f.views.refresh = async () => true;
  await f.fresh.options.refresh('topic', 2, async (name, ref) => {
    reads.push([name, ref.id]);
    return { ...source, question: { state: 'answered', waiting_on: [], may_resolve: false, archived: true } };
  }, () => true);
  assert.deepEqual(reads, [['source', source.source_ref.id]]);
  assert.equal(source.question.archived, true);
  assert.equal(f.reader.dialog.open, true);
  assert.equal(f.reader.presentation.source, source);
});

for (const failedRead of ['stack_positions', 'topic_messages']) test(`item 655 B3 ${failedRead} lookup failure opens the exact source and shows a notice`, async () => {
  const { f, p, source } = await starred655();
  source.source_ref.id = 'old-reply';
  const view = f.api.view;
  f.api.view = async (name, ...args) => { if (name === failedRead) throw Error('Transient lookup refusal'); return view(name, ...args); };
  await assert.doesNotReject(f.present(p), 'metadata failure must not reject presentation');
  assert.equal(f.reader.dialog.open, true, 'metadata failure must not hide the source');
  assert.equal(f.reader.presentation.source, source);
  assert.match(f.get('reader-notice').textContent, /Dossier name could not be read/);
});




test('item 655 B1 a loaded root whose replies are still outside the page agrees with its scoped title', async () => {
  const { f, p, source, setPosition } = await starred655();
  const position = { root_id: source.source_ref.id, name_revision: 0, at: { acts: 3 }, has_other_messages: true, name: null };
  setPosition(position);
  f.views.messages.set(source.source_ref.id, { id: source.source_ref.id, stack_position: position });
  await f.present(p);
  assert.equal(f.readerDossierName(source), 'The unnamed first line.');
  f.views.messages.get(source.source_ref.id).stack_position = { ...position, name_revision: 1, at: { acts: 4 } };
  assert.equal(f.readerDossierName(source), null, 'a later loaded position refuses stale cached metadata');
});

test('item 655 B2 an older dossier lookup cannot reverse a newer freshness answer', async () => {
  const { f, p, source, setPosition } = await starred655();
  setPosition({ root_id: source.source_ref.id, name: { text: 'Latest confirmed name' } });
  const entered = defer(), held = defer(), view = f.api.view;
  let first = true;
  f.api.view = async (name, ...args) => {
    if (name === 'stack_positions' && first) { first = false; entered.resolve(); return held.promise; }
    return view(name, ...args);
  };
  const old = f.present(p);
  await entered.promise;
  await f.present(p);
  held.resolve({ instance_id: 'fixture', topic_id: 't1', items: [{ message_id: source.source_ref.id,
    stack_position: { root_id: source.source_ref.id, name: { text: 'Stale old name' } } }] });
  await old;
  assert.equal(f.readerDossierName(source), 'Latest confirmed name', 'the later lookup wins even when the older one finishes last');
});

test('item 655 B3 a metadata failure from an abandoned opening cannot paint over the newer Reader', async () => {
  const { f, p } = await starred655();
  const entered = defer(), held = defer(), view = f.api.view;
  let first = true;
  f.api.view = async (name, ...args) => {
    if (name === 'stack_positions' && first) { first = false; entered.resolve(); return held.promise; }
    return view(name, ...args);
  };
  const old = f.present(p).catch(error => error);
  await entered.promise;
  const next = { ...p, token: 2, source: { ...p.source, source_ref: { kind: 'message', id: 'newer-source' } } };
  f.registry.current = next;
  await f.present(next);
  held.reject(Error('Abandoned read failed'));
  await old;
  assert.equal(f.reader.presentation, next);
  assert.doesNotMatch(f.get('reader-notice').textContent, /Dossier name could not be read/);
});


test('835 legacy conversation links resolve to the ordinary topic with its actual title and unchanged writing destination',async()=>{
  const {f,renames}=await conversationPage(conversationMessages(),{waits:ASKED,href:'https://fixture/?conversation=w1'});
  assert.ok(renames.some(url=>url.startsWith('?topic=t1')), 'legacy address replaced with real topic identity');
  assert.equal(f.owners().registry.inline.topic.id,'t1');
  assert.equal(f.owners().registry.inline.editors.reply.context.topicId,'t1');
  assert.equal(f.owners().registry.inline.editors.reply.draft.body,'kept');
  assert.equal(f.get('topic-menu').hidden,true,'Core still refuses conversation settings');
  assert.equal(f.get('topic-title').textContent,'Workspace');
  assert.equal(f.get('conversation-show').children.length,0);
  assert.equal(f.get('conversation-row').children.length,0);
});

test('847, 852 and 879 outcome home keeps Team, Notebook and pencil without a right rail; topic context remains',async()=>{
  const thumbnails=[], live=stream(); let denied=false;
  const f=fixture('https://fixture/?workspace=w1',{paintThumb:(_host,_key,load)=>thumbnails.push(load), listen:(target,type,fn)=>target.addEventListener(type,fn), KeyTree:class {constructor(){} refresh(){} }}), original=f.api.view;
  f.topic.list_position=0;
  const pencil=f.get('new-topic-pencil-fixture');
  f.get('new-message').querySelector=selector=>selector==='svg'?pencil:null;
  f.api.media=async(instance,attachment,ref)=>{assert.equal(instance,'fixture');assert.equal(attachment.id,'image835');assert.equal(ref.id,'retained835');return {blob:'fixture image bytes'};};
  f.api.view=async(name,args,options)=>{
    if(['workspace','pipeline','conversation','stars','topic_messages','topic_images','topic_tools','topic_links'].includes(name))f.calls.push({name,args});
    if(name==='workspace'){if(denied)throw Object.assign(Error('No access'),{code:'FORBIDDEN'});return {instance_id:'fixture',workspace:{id:'w1',title:'Launch',purpose:'Ship',owner_id:'owner'}};}
    if(name==='topic_tools')return {instance_id:'fixture',linked:[]};
    if(name==='pipeline')return {instance_id:'fixture',pipeline:null,items:[],next_cursor:null};
    if(name==='conversation')return {instance_id:'fixture',conversation:{topic_id:'t1',version:1}};
    if(name==='stars')return {instance_id:'fixture',items:[{workspace_id:'w1',topic_id:'t1',message_id:'retained835',author_id:'fixture-person',excerpt:'Keep this reference',star_revision:1}]};
    if(name==='topic_messages')return {instance_id:'fixture',items:[{id:'retained835',topic_id:'t1',author_id:'fixture-person',body:'Current messages',item:{state:'new',takes:[]}}],next_cursor:null};
    if(name==='topic_links'){
      const source={root_id:'older835',message_id:'older835',author_id:'fixture-person',seq:1,sent_ms:1,topic_first:true};
      return {instance_id:'fixture',topic_id:'t1',items:[
        {...source,position:0,title:'Preview',kind:'PREVIEW',url:'https://example.test/preview/835'},
        {...source,position:1,title:'Change',kind:'PR',url:'https://github.com/example/project/pull/835'}
      ],next_cursor:null};
    }
    if(name==='topic_images')return {instance_id:'fixture',items:[{topic_id:'t1',author_id:'fixture-person',source_ref:{kind:'message',id:'retained835'},attachment:{id:'image835',name:'Plan.png'}}],next_cursor:null};
    return original(name,args,options);
  };
  f.inject({api:f.api,bootstrap:f.bootstrap}); f.useLive(live);
  await f.initialize();await drain();
  assertOutcomeTeamHeader(f);
  const ids=f.get('outcome-page').children.map(node=>node.id);
  assert.deepEqual(ids,['outcome-wheelhouse','outcomes-status','retry-workspaces','team-invite','outcome-references','page-here','topic-navigation','outcome-aside','outcome-standing','outcome-purpose','target-panel','pipeline-line','also-waiting','loop-panel','problems-panel']);
  assert.ok(f.get('outcome-page').children.find(node=>node.id==='outcome-aside').children.includes(f.get('outcome-tools')));
  assert.equal(f.get('new-topic').children[0]?.id,pencil.id);
  assert.notEqual(f.get('new-topic').children[0],pencil);
  assert.equal(f.get('new-topic').getAttribute('aria-label'),'New topic');
  const handles=f.runObservation('shell.handles');
  assert.equal(handles?.workspaceId,'w1','outcome initializes the same shell as topics');
  assert.equal(handles.topic,null);
  assert.equal(handles.api,f.api);
  assert.equal(Boolean(f.owners().topicRail),false,'the outcome page does not create an independent topic-list owner');
  assert.equal(typeof handles.outcomeTopics,'function','the outline publishes its current rows to the middle');
  assert.equal(typeof handles.centerPane?.focus,'function');
  assert.equal(typeof handles.centerPane?.key,'function');
  assert.equal(typeof handles.notebookCreate,'function');
  assert.equal(f.calls.some(call=>call.name==='stars'),false,'closed references read no stars');
  const count=name=>f.calls.filter(call=>call.name===name).length, notes=count('memory_items'),tools=count('tools');
  const rail=f.runObservation("(() => {const rail=new ThingsRail({host:document.getElementById('things'),backdrop:document.getElementById('things-backdrop'),doc:document,win:window});shell.follow(rail);return rail;})()");
  rail.begin(true,{kind:'workspace',id:'w1'});
  rail.ready(handles);
  assert.equal(rail.handles,null,'879 outcome home starts no right-rail owner');
  assert.equal(rail.host.hidden,true);
  rail.open(); await rail.reload(); await drain();
  assert.equal(f.calls.some(call=>call.name==='stars'),false);
  assert.equal(count('memory_items'),notes);assert.equal(count('tools'),tools);
  denied=true; live.emit({kind:'commit',seq:20}); await drain();
  assert.equal(handles.readable(),false);
  assert.ok([...rail.sections.values()].every(part=>part.details.hidden),'permission loss leaves no retained outcome context');
  denied=false; live.emit({kind:'commit',seq:21}); await drain(); await rail.reload();
  assert.equal(handles.readable(),true);
  assert.equal(rail.host.hidden,true,'recovery does not restore a removed home rail');
  // Retain the existing bounded context assertions on a real topic route,
  // where 788 now fixes it to this topic, with no scope-switch surface.
  f.runObservation("location.href='https://fixture/?topic=t1'");
  await f.initialize(); await drain();
  const topicHandles=f.runObservation('shell.handles');
  assert.equal(rail.handles,topicHandles);assert.equal(topicHandles.route.kind,'topic');
  assert.equal(typeof rail.choose,'undefined','788 retires the scope-choice handler');
  const toolsBeforeRail = count('tools');
  rail.open(); await rail.reload();await drain();
  assert.equal(f.calls.some(call=>call.name==='stars'),false,'788 removes the rail Stars read');
  assert.ok(count('memory_items')>notes,'the right rail includes its existing Notebook');
  assert.equal(count('tools'),toolsBeforeRail,'opening the topic rail does not read outcome tools');
  assert.ok(f.calls.some(call=>call.name==='topic_tools'&&call.args.topic_id==='t1'),'the rail reads this topic’s tools');
  assert.equal(count('topic_links'),1,'the topic rail uses the single shared link lookup');
  const walk=node=>[node,...(node.children??[]).flatMap(walk)], nodes=walk(f.get('things'));
  const shown=nodes.filter(node=>node.className==='things-sec'&&!node.hidden).map(node=>node.dataset.key);
  assert.deepEqual(shown,['prs','images','previews']);
  assert.ok(nodes.some(node=>node.href==='https://example.test/preview/835'));
  assert.ok(nodes.some(node=>node.href==='https://github.com/example/project/pull/835'));
  assert.equal(nodes.filter(node=>node.href==='?image=image835&message=retained835').length,1,'the image address carries its message and attachment; retired Starred and outcome Waiting do not appear');
  assert.equal(thumbnails.length,1);
  assert.equal(await thumbnails[0](),'fixture image bytes','right-rail image uses the current page media reader');
  assert.equal(rail.sections.get('images').details.hidden,false,'the topic rail still reads current context');
});

// 860: initialized page's actual Reader handler, Reactions and card callback.
// The API is a controlled peer; this does not claim a native click.
const decisionReactions860 = more => ({ version: 5, thumbs: [], answers: [], thumb_revision: 1, answer_revision: 7, ...more });
function decisionReceipt(envelope, error = null) {
  const { instance_id, operation_id, kind, target, expected, args } = envelope;
  const facts = { instance_id, operation_id, kind, recorded: true };
  if (error) return { ...facts, status: 'rejected', error: { code: 'FORBIDDEN', message: error } };
  return { ...facts, status: 'committed', result: { message_id: target.message_id, answer: args.answer,
    answer_revision: expected.answer_revision + 1, changed: true, reply_id: 'reply-' + operation_id } };
}

async function decisionPage860({ loaded = true } = {}) {
  const item = { id: 'decision860', seq: 1, author_id: 'agent-a', body: 'May I proceed?', intent: 'ask', go_ahead: true,
    addressees: ['fixture-person'], reactions: decisionReactions860() };
  const { f } = await conversationPage([item]);
  const presentation = { source: { ...item, author: item.author_id, source_ref: { kind: 'message', id: item.id } }, editors: { reply: f.editor }, mode: 'reply' };
  f.registry.current = presentation; Object.assign(f.reader, { dialog: { open: true }, presentation });
  let closes = 0; f.registry.close = async () => { closes++; };
  // These reaction checks observe close requests; item889 below executes
  // the real Reader/registry/device-save chain separately.
  f.reader.close = () => f.registry.close(f.reader.presentation);
  if (!loaded) f.views.messages.delete(item.id);
  let current = decisionReactions860(), command = null;
  const commands = [], original = f.api.view;
  f.api.view = async (name, args, options) => name === 'reactions'
    ? { instance_id: 'fixture', message_id: args.message_id, go_ahead: true, reactions: current } : original(name, args, options);
  f.api.command = async envelope => {
    commands.push(envelope); if (command) return command(envelope);
    current = decisionReactions860({ version: current.version + 1, answer_revision: current.answer_revision + 1,
      answers: [{ actor_id: 'fixture-person', answer: envelope.args.answer }] });
    return decisionReceipt(envelope);
  };
  const paint = () => f.runObservation('paintReaderThumb$()'); paint();
  return { f, item, presentation, commands, paint, get closes() { return closes; },
    answer: choice => f.get('reader-reactions').querySelector(`[data-react="${choice}"]`),
    setCommand: value => { command = value; }, setCurrent: value => { current = value; } };
}
const cardDecision860 = (f, choice) => entryIn(f, 'decision860')?.querySelector(`[data-react="${choice}"]`);

test('860/889 actual Reader answer uses the current revision, paints the card and requests close without losing writing', async () => {
  const d = await decisionPage860(), { f } = d;
  d.presentation.source.revision = 2;
  d.paint();
  assert.ok(d.answer('yes'), 'the actual Reader exposes Go ahead'); const stale = d.answer('yes');
  f.views.messages.set(d.item.id, { ...f.views.messages.get(d.item.id), revision: 3,
    reactions: decisionReactions860({ answer_revision: 19 }) });
  const held = defer(); d.setCommand(async () => held.promise); const sent = stale.onclick();
  assert.equal(d.commands.length, 1); assert.equal(d.commands[0].kind, 'message.answer');
  assert.equal(d.commands[0].target.message_id, 'decision860'); assert.equal(d.commands[0].expected.answer_revision, 19, 'latest revision at press');
  assert.equal(d.commands[0].expected.message_revision, 2, 'the words shown in Reader');
  assert.deepEqual({ ...d.commands[0].expected.authority }, { authority_id: 'a1', authority_epoch: 'e1' });
  assert.equal(d.commands[0].args.answer, 'yes');
  assert.equal(d.answer('yes').disabled, true); assert.equal(d.answer('no').disabled, true);
  assert.equal(d.answer('yes'), stale, 'pending repaint keeps the same control');
  await stale.onclick(); assert.equal(d.commands.length, 1, 'pending duplicate cannot send');
  f.editor.draft.body = 'newer writing while the decision waits';
  d.setCurrent(decisionReactions860({ version: 6, answer_revision: 20, answers: [{ actor_id: 'fixture-person', answer: 'yes' }] }));
  held.resolve(decisionReceipt(d.commands.at(-1))); await sent; await drain();
  assert.equal(d.answer('yes').getAttribute('aria-pressed'), 'true'); assert.equal(d.answer('yes').disabled, false);
  assert.equal(d.answer('yes'), stale, 'learned-result repaint keeps the same control');
  assert.equal(cardDecision860(f, 'yes').classList.contains('mine'), true, 'Reader result paints the actual card');
  assert.equal(f.editor.draft.body, 'newer writing while the decision waits');
  assert.equal(f.registry.current, d.presentation); assert.equal(d.closes, 1);
});

test('860 the actual card answer callback paints the open Reader and the card', async () => {
  const d = await decisionPage860(), { f } = d;
  await f.runObservation("menu.answer(views.messages.get('decision860'), 'no')"); await drain();
  assert.ok(d.answer('no'), 'the open Reader offers the same decisions');
  assert.equal(d.commands.length, 1); assert.equal(d.commands[0].args.answer, 'no');
  assert.equal(d.commands[0].expected.message_revision, 1);
  assert.equal(d.answer('no').getAttribute('aria-pressed'), 'true');
  assert.equal(cardDecision860(f, 'no').classList.contains('mine'), true);
});

test('860 source-only Reader preserves refused or lost answers in words and learns a committed decision', async () => {
  for (const outcome of ['refused', 'lost', 'committed']) {
    const d = await decisionPage860({ loaded: false }), { f } = d;
    assert.ok(d.answer('no'), 'source-only Reader has a decision button');
    d.setCommand(async envelope => {
      if (outcome === 'lost') throw new AttemptError('Connection interrupted. Confirmation is unknown; your writing is kept.');
      if (outcome === 'refused') return decisionReceipt(envelope, 'This question is no longer yours');
      d.setCurrent(decisionReactions860({ version: 6, answer_revision: 8, answers: [{ actor_id: 'fixture-person', answer: 'no' }] }));
      return decisionReceipt(envelope);
    });
    await d.answer('no').onclick(); await drain();
    assert.equal(d.commands.length, 1); assert.equal(d.commands[0].expected.answer_revision, 7);
    assert.equal(d.answer('no').disabled, false); assert.equal(d.closes, outcome === 'committed' ? 1 : 0); assert.equal(f.editor.draft.body, 'kept');
    const decisionStatus = f.get('reader-reactions').querySelector(':scope > .cover-answer-status');
    if (outcome === 'lost') assert.equal(decisionStatus.textContent, 'Answer unconfirmed. Press the same option again to check.');
    if (outcome === 'refused') assert.equal(decisionStatus.textContent, "That didn't save.");
    if (outcome === 'committed') assert.equal(d.answer('no').getAttribute('aria-pressed'), 'true');
  }
});

test('860 stale Reader button cannot answer after source, permission or withdrawal changes', async () => {
  for (const change of ['source', 'unavailable', 'non-message', 'agent', 'unaddressed', 'withdrawn']) {
    const d = await decisionPage860(), { f } = d;
    assert.ok(d.answer('yes'), 'start with an eligible button'); const stale = d.answer('yes');
    if (change === 'source') d.presentation.source = { ...d.item, author: 'dan', source_ref: { kind: 'message', id: 'other860' } };
    if (change === 'unavailable') d.presentation.sourceUnavailable = true;
    if (change === 'non-message') d.presentation.source.source_ref.kind = 'memory';
    if (change === 'agent') f.bootstrap.actor_kind = 'agent';
    if (change === 'unaddressed') f.views.messages.get(d.item.id).addressees = [];
    if (change === 'withdrawn') f.views.messages.get(d.item.id).withdrawal = { reason: 'Superseded' };
    await stale.onclick(); await drain(); assert.equal(d.commands.length, 0, change);
    d.paint();
    if (change === 'source') { assert.equal(d.answer('yes').dataset.messageId, 'other860'); assert.notEqual(d.answer('yes'), stale); }
    else assert.equal(d.answer('yes'), null, change);
  }
});

test('860 late refusal cannot replace another Reader source or its notice and writing', async () => {
  const d = await decisionPage860(), { f } = d, held = defer();
  assert.ok(d.answer('yes'), 'start with an eligible button');
  d.setCommand(() => held.promise); const sent = d.answer('yes').onclick();
  const next = { source: { source_ref: { kind: 'memory', id: 'note860' } }, editors: { reply: f.editor } };
  f.registry.current = next; f.editor.draft.body = 'new source writing'; f.reader.notice('Current source notice'); d.paint();
  held.resolve({ status: 'rejected', error: { code: 'FORBIDDEN', message: 'Old question refused' } }); await sent; await drain();
  assert.equal(f.registry.current, next); assert.equal(f.editor.draft.body, 'new source writing');
  assert.equal(f.get('reader-notice').textContent, 'Current source notice');
  assert.equal(f.get('reader-reactions').hidden, true); assert.equal(d.answer('yes'), null); assert.equal(d.closes, 0);
});

// 889: the real app/Reader/registry close chain, with only the device persist
// adapter kept in memory. No Core, device database, server or browser opens.
async function decisionPage889(options) {
  const d = await decisionPage860(options), { f } = d, saved = [], closes = [];
  let device = null, failSave = false;
  const session = { attempts: [], persist() {
    const copy = structuredClone({ draft: f.editor.draft, context: f.editor.context, localVersion: f.editor.localVersion });
    saved.push(copy); return device ? device.promise : failSave ? Promise.reject(Error('device unavailable')) : Promise.resolve();
  } };
  f.editor.localVersion = 2;
  f.editor.context = { kind: 'reply', topicId: 't1', sourceRef: { kind: 'message', id: d.item.id } };
  Object.assign(f.editor.draft, { body: 'unsent exact words', addressees: ['agent-a'], attachments: [{ id: 'fixture-image-889' }] });
  Object.assign(f.registry, { generation: 1, localWrites: new Map(), timers: { now: () => 100 }, activity() {}, changed() {}, sessionFor: () => session,
    close: EditorRegistry.prototype.close, keepLocal: EditorRegistry.prototype.keepLocal, keepEditorsLocal: EditorRegistry.prototype.keepEditorsLocal,
    persistLocal: EditorRegistry.prototype.persistLocal, savedAt: EditorRegistry.prototype.savedAt, closeRefusal: EditorRegistry.prototype.closeRefusal,
    closed: f.registry.options.closed });
  Object.assign(f.reader, { viewToken: 1, editor: f.editor, sessions: d.presentation.editors, opener: f.get('opener889'),
    rememberPlace() {}, caret: () => ({ start: 3, end: 5 }), placeReply() {}, disarm() {}, close: RealReader.prototype.close, finishClose: RealReader.prototype.finishClose });
  f.reader.dialog.close = () => { closes.push(f.reader.presentation); f.reader.dialog.open = false; };
  const coverDoc = miniDocument(), cover = { owner: 'fixture-person', stands: 'A choice waits', payload: null, waiting: [{ actor_id: 'fixture-person', ask_id: 'linked889', message_id: 'linked889', text: 'Proceed?', go_ahead: true, revision: 1, answer_revision: 4 }] };
  f.reader.$ = id => coverDoc.byId(id);
  f.reader.callbacks.dossierCover = () => ({ rootId: 'root889', topicId: 't1', cover });
  const paintCover = () => {
    const before = globalThis.document; globalThis.document = coverDoc;
    try { RealReader.prototype.paintCover.call(f.reader, f.reader.presentation.source); }
    finally { if (before === undefined) delete globalThis.document; else globalThis.document = before; }
    return coverDoc.byId('reader-cover').querySelectorAll('button.cover-answer');
  };
  return { ...d, f, saved, closes, paintCover, coverDoc, cover,
    holdDevice() { device = defer(); return device; }, refuseDevice() { failSave = true; },
    configureCover() {
      coverDoc.defaultView = {};
      const create = coverDoc.createElement;
      coverDoc.createElement = tag => Object.defineProperties(create(tag), {
        childNodes: { get() { return this.children; } },
        ownerDocument: { value: coverDoc },
        contains: { value(node) { return node === this || Array.from(this.descendants()).includes(node); } },
      });
      coverDoc.querySelectorAll = selector => coverDoc.byId('reader-cover').querySelectorAll(selector);
      const reactions = f.runObservation('reactions');
      reactions.doc = coverDoc;
      configureCoverAnswers(() => ({ reactions, changed() {} }));
    } };
}

// 908 reuses the actual close/save chain, and binds the actual Reader gesture
// to the app's existing callback. Only event/transport/device ports are fake.
async function foldPage908(acts = {}) {
  const d = await decisionPage889(), { f } = d;
  f.runObservation('globalThis.getComputedStyle = window.getComputedStyle;');
  f.views.ownAct = TopicViews.prototype.ownAct;
  const item = f.views.messages.get(d.item.id); item.acts = { fold_revision: 3, ...acts };
  d.presentation.source.topic_id = 't1';
  Object.assign(f.reader, { source: d.presentation.source, sourceBody: f.get('source-body') });
  f.paintViews('messages');
  await drain(); d.commands.length = 0; // Finish the initial reading mark before measuring the swipe.
  let pending;
  const fold = f.reader.callbacks.foldMessage;
  f.reader.callbacks.foldMessage = source => { pending = fold(source); return pending; };
  const target = { parentElement: f.reader.sourceBody, scrollWidth: 100, clientWidth: 100, closest: () => null };
  f.document.getSelection = () => ({ isCollapsed: true });
  RealReader.prototype.bindSwipe.call(f.reader);
  const swipe = () => {
    const before = globalThis.window; globalThis.window = { getSelection: () => ({ isCollapsed: true }) };
    let prevented = false;
    try { f.reader.sourceBody.handlers.wheel({ target, deltaX: -100, deltaY: 0, deltaMode: 0, timeStamp: 500, preventDefault() { prevented = true; } }); }
    finally { if (before === undefined) delete globalThis.window; else globalThis.window = before; }
    assert.equal(prevented, true); return pending;
  };
  return { ...d, item, swipe, feed: f.runObservation('stackFeed') };
}

test('908 Reader swipe waits for the committed fold and existing writing save before closing', async () => {
  const d = await foldPage908(), answer = defer(), device = d.holdDevice();
  d.setCommand(() => answer.promise); const done = d.swipe(); await drain();
  assert.equal(d.commands.length, 1); assert.equal(d.commands[0].kind, 'message.fold');
  assert.equal(d.commands[0].expected.fold_revision, 3); assert.equal(d.commands[0].args.folded, true);
  assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0);
  d.f.editor.draft.body = 'new writing while the fold waits';
  answer.resolve({ status: 'committed', result: { message_id: d.item.id, folded: true, fold_revision: 4 } }); await drain();
  assert.equal(d.saved.length, 1, d.f.get('reader-notice').textContent); assert.equal(d.closes.length, 0);
  assert.equal(d.saved[0].draft.body, 'new writing while the fold waits');
  assert.deepEqual(d.saved[0].draft.attachments, [{ id: 'fixture-image-889' }]);
  device.resolve(); await done; await drain();
  assert.equal(d.closes.length, 1); assert.equal(d.f.reader.dialog.open, false);
  assert.equal(d.item.acts.folded, true); assert.equal(d.f.editor.draft.body, 'new writing while the fold waits');
});

for (const kind of ['refused', 'lost']) test(`908 ${kind} fold keeps Reader writing and shows its notice`, async () => {
  const d = await foldPage908();
  d.setCommand(async () => { if (kind === 'lost') throw new AttemptError('Connection interrupted');
    return { status: 'rejected', error: { code: 'FORBIDDEN', message: 'Folding is not allowed here' } }; });
  await d.swipe(); await drain();
  assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0);
  assert.equal(d.f.reader.dialog.open, true); assert.equal(d.f.editor.draft.body, 'unsent exact words');
  assert.match(d.f.get('reader-notice').textContent, kind === 'lost' ? /connection was interrupted/i : /Folding is not allowed here/);
  assert.notEqual(d.item.acts.folded, true); d.feed.deafen();
});

test('908 a late committed fold cannot close a replacement Reader', async () => {
  const d = await foldPage908(), answer = defer(); d.setCommand(() => answer.promise);
  const done = d.swipe(); await drain();
  const next = { source: { source_ref: { kind: 'memory', id: 'next908' } }, editors: { reply: d.f.editor } };
  d.f.registry.current = next; d.f.reader.presentation = next; d.f.reader.viewToken++;
  answer.resolve({ status: 'committed', result: { message_id: d.item.id, folded: true, fold_revision: 4 } }); await done; await drain();
  assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0); assert.equal(d.f.registry.current, next);
  assert.equal(d.item.acts.folded, true, 'the original fold really committed');
});

test('908 a failed device save after the fold keeps Reader and writing open', async () => {
  const d = await foldPage908(); d.refuseDevice();
  d.setCommand(async () => ({ status: 'committed', result: { message_id: d.item.id, folded: true, fold_revision: 4 } }));
  await d.swipe(); await drain();
  assert.equal(d.item.acts.folded, true); assert.equal(d.saved.length, 1);
  assert.equal(d.closes.length, 0); assert.equal(d.f.reader.dialog.open, true);
  assert.equal(d.f.editor.draft.body, 'unsent exact words');
  assert.match(d.f.get('reader-notice').textContent, /kept|save|device/i);
});

test('908 a feed fold still leaves the open Reader and writing alone', async () => {
  const d = await foldPage908();
  d.setCommand(async () => ({ status: 'committed', result: { message_id: d.item.id, folded: true, fold_revision: 4 } }));
  await d.feed.swipeAct(entryIn(d.f, d.item.id), true);
  assert.equal(d.item.acts.folded, true); assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0);
});

for (const [acts, reason] of [[{ starred: true }, 'Starred messages stay in view; unstar it to fold.'], [{ folded: true }, 'Already folded.']])
  test(`917 Reader refused swipe says ${reason}`, async () => {
    const d = await foldPage908(acts); await d.swipe(); await drain();
    assert.equal(d.commands.length, 0); assert.equal(d.closes.length, 0);
    assert.equal(d.f.get('app-status').textContent, reason); assert.equal(d.f.get('reader-notice').textContent, reason);
  });

test('917 a qualifying feed swipe with no message is consumed and says what happened', async () => {
  const d = await foldPage908(); let prevented = false;
  d.feed.wheeled({ target: d.f.get('messages'), deltaX: -100, deltaY: 0, deltaMode: 0, timeStamp: 500, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(d.commands.length, 0);
  assert.equal(d.f.get('app-status').textContent, 'Nothing to fold here'); assert.equal(d.closes.length, 0);
});

test('917 a Reader without a message consumes its swipe and gives the existing notice', async () => {
  const d = await foldPage908(); d.f.reader.source = null; RealReader.prototype.bindSwipe.call(d.f.reader);
  await d.swipe(); await drain();
  assert.equal(d.commands.length, 0); assert.equal(d.closes.length, 0);
  assert.equal(d.f.get('reader-notice').textContent, 'Nothing to fold here');
  assert.equal(d.f.get('app-status').textContent, 'Nothing to fold here');
});

test('917 a starred feed message consumes wheel and touch refusals without a command', async () => {
  const d = await foldPage908({ starred: true }), card = entryIn(d.f, d.item.id);
  d.f.document.getSelection = () => ({ isCollapsed: true });
  let consumed = 0;
  d.feed.wheeled({ target: card, deltaX: -100, deltaY: 0, deltaMode: 0, timeStamp: 500, preventDefault() { consumed++; } });
  const touch = clientX => ({ identifier: 1, clientX, clientY: 0 });
  d.f.get('messages').handlers.touchstart({ target: card, touches: [touch(0)] });
  d.f.get('messages').handlers.touchend({ changedTouches: [touch(100)], preventDefault() { consumed++; } });
  assert.equal(consumed, 2); assert.equal(d.commands.length, 0);
  assert.equal(d.f.get('app-status').textContent, 'Starred messages stay in view; unstar it to fold.');
});

test('919 the Reader star agrees on first paint and immediately after unstar', async () => {
  const d = await foldPage908({ starred: true });
  d.f.runObservation('paintReaderStar()');
  assert.equal(d.f.get('reader-star').hidden, false); assert.equal(d.f.get('reader-star').getAttribute('aria-pressed'), 'true');
  assert.equal(d.f.get('reader-star').textContent, '★');
  d.item.acts = { starred: false, star_revision: 2 }; d.f.paintViews('acts');
  assert.equal(d.f.get('reader-star').getAttribute('aria-pressed'), 'false');
  assert.equal(d.f.get('reader-star').textContent, '☆');
});

test('101 a starred message lets Fold explain the refusal without sending a command', async () => {
  const d = await foldPage908({ starred: true });
  const choice = d.feed.menuItems(d.item, { reader: true }).first.find(item => item.key === 'fold');
  assert.ok(choice); assert.equal(choice.disabled, false);
  assert.match(choice.label, /Starred messages stay in view; unstar it to fold\./);
  assert.equal(choice.act(), false);
  assert.equal(d.commands.length, 0);
});

test('919 starred first card paints its filled star and dossier cue without a pointer event', async () => {
  const { f, stackOf } = await conversationPage([
    { id: 'star919', seq: 1, author_id: 'agent-a', body: 'Starred first message', acts: { starred: true, star_revision: 1 } },
    { id: 'reply919', seq: 2, author_id: 'dan', reply_to: 'star919', body: 'A reply' },
  ]);
  const card = entryIn(f, 'star919'), star = card.querySelector(':scope > .message-author > .card-star');
  assert.equal(card.dataset.starred, 'true'); assert.equal(star.textContent, '★'); assert.equal(star.getAttribute('aria-pressed'), 'true');
  const nodes = node => [node, ...(node.children ?? []).flatMap(nodes)];
  const headerStar = nodes(stackOf('star919')).find(node => node.classList?.contains('stack-star'));
  assert.equal(headerStar.textContent, '★\uFE0E'); assert.equal(headerStar.getAttribute('aria-pressed'), null);
  assert.equal(headerStar.getAttribute('aria-label'), 'Go to starred message');
  f.views.messages.get('star919').acts = { starred: false, star_revision: 2 }; f.paintViews('acts');
  assert.equal(card.dataset.starred, 'false'); assert.equal(star.textContent, '☆');
});

test('919 a starred first card has no CSS exception hiding its painted star until hover', () => {
  const look = webSource('stack-look.css');
  assert.match(look, /\[data-starred=true\] \.card-star\{visibility:visible\}/);
  assert.doesNotMatch(look, /\.stack-head-card\[data-starred=true\][^{]*\{[^}]*visibility:hidden/);
});

test('889 both Reader decisions wait for recorded success and the real device-save barrier before closing', async () => {
  for (const choice of ['yes', 'no']) {
    const d = await decisionPage889(), { f } = d, answer = defer(); d.setCommand(() => answer.promise);
    const device = d.holdDevice(), sent = d.answer(choice).onclick();
    assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0);
    f.editor.draft.body = 'newer unsent words while answer waits';
    answer.resolve(decisionReceipt(d.commands.at(-1))); await drain();
    assert.equal(d.saved.length, 1, 'actual keepLocal reaches the persist adapter'); assert.equal(f.reader.dialog.open, true);
    assert.equal(d.saved[0].draft.body, 'newer unsent words while answer waits');
    assert.deepEqual(d.saved[0].draft.addressees, ['agent-a']); assert.deepEqual(d.saved[0].draft.attachments, [{ id: 'fixture-image-889' }]);
    assert.deepEqual(d.saved[0].draft.caret, { start: 3, end: 5 }); assert.deepEqual(d.saved[0].context, f.editor.context);
    device.resolve(); await sent; await drain();
    assert.equal(d.closes.length, 1); assert.equal(f.reader.dialog.open, false); assert.equal(f.registry.current, null);
    assert.equal(f.editor.draft.body, 'newer unsent words while answer waits');
  }
});
test('889 refused and lost Reader answers keep the Reader and writing with their notice', async () => {
  for (const kind of ['refused', 'lost']) {
    const d = await decisionPage889({ loaded: false }); d.setCommand(async envelope => {
      if (kind === 'lost') throw new AttemptError('Connection interrupted.');
      return decisionReceipt(envelope, 'Question is no longer yours');
    });
    await d.answer('no').onclick(); await drain(); assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0);
    assert.equal(d.f.reader.dialog.open, true); assert.equal(d.f.editor.draft.body, 'unsent exact words');
    assert.match(d.f.get('reader-reactions').querySelector(':scope > .cover-answer-status').textContent,
      kind === 'lost' ? /^Answer unconfirmed\. Press the same option again to check\.$/ : /^That didn't save\.$/);
  }
});
test('889 local-save failure or a held image keeps a successfully answered Reader open', async () => {
  for (const kind of ['device', 'image']) {
    const d = await decisionPage889(); if (kind === 'device') d.refuseDevice(); else d.f.editor.imageReservation = {};
    const warn = console.warn; console.warn = () => {};
    try { await d.answer('yes').onclick(); await drain(); } finally { console.warn = warn; }
    assert.equal(d.commands.length, 1); assert.equal(d.closes.length, 0); assert.equal(d.f.reader.dialog.open, true);
    assert.equal(d.f.editor.draft.body, 'unsent exact words'); assert.match(d.f.get('reader-notice').textContent, kind === 'device' ? /Not closed.*keep your writing/ : /image/i);
  }
});
test('889 a successful late answer never closes a replacement Reader', async () => {
  const d = await decisionPage889(), held = defer(); d.setCommand(() => held.promise); const sent = d.answer('yes').onclick();
  const next = { source: { source_ref: { kind: 'memory', id: 'new889' } }, editors: { reply: d.f.editor } };
  d.f.registry.current = next; d.f.reader.presentation = next; d.f.reader.viewToken++;
  held.resolve(decisionReceipt(d.commands.at(-1))); await sent; await drain();
  assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0); assert.equal(d.f.registry.current, next);
});
test('889 a duplicate pending answer does not close early and a feed-card decision never closes Reader', async () => {
  const d = await decisionPage889(), held = defer(); d.setCommand(() => held.promise);
  const first = d.answer('yes').onclick(); await d.answer('no').onclick(); assert.equal(d.commands.length, 1); assert.equal(d.closes.length, 0);
  held.resolve(decisionReceipt(d.commands.at(-1), 'not taken')); await first;
  d.setCommand(null); await d.f.runObservation("menu.answer(views.messages.get('decision860'), 'no')"); await drain();
  assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0); assert.equal(d.f.reader.dialog.open, true);
});
test('889 Reader Waiting-on buttons share the close owner and their observed answer revision', async () => {
  for (const index of [0, 1]) {
    const d = await decisionPage889(); d.configureCover();
    try {
      const buttons = d.paintCover(); assert.equal(buttons.length, 2);
      await buttons[index].onclick({ stopPropagation() {} }); await drain();
      assert.equal(d.commands[0].target.message_id, 'linked889'); assert.equal(d.commands[0].expected.answer_revision, 4);
      assert.equal(d.commands[0].expected.message_revision, 1);
      assert.equal(d.commands[0].args.answer, index ? 'no' : 'yes');
      assert.equal(d.closes.length, 1); assert.equal(d.saved.length, 1, 'the cover answer keeps writing before closing');
      assert.equal(d.saved[0].draft.body, 'unsent exact words'); assert.equal(d.f.registry.current, null);
    } finally { configureCoverAnswers(null); }
  }
});
test('889 Waiting-on refusal and lost answer retain their status and a late success cannot close another Reader', async () => {
  for (const kind of ['refused', 'lost', 'late']) {
    const d = await decisionPage889(), held = defer(); d.configureCover();
    try {
      d.setCommand(() => held.promise); const sent = d.paintCover()[0].onclick({ stopPropagation() {} });
      if (kind === 'late') { const p = { source: { source_ref: { kind: 'memory', id: 'next889' } }, editors: { reply: d.f.editor } }; d.f.registry.current = p; d.f.reader.presentation = p; }
      if (kind === 'lost') held.reject(new AttemptError('Connection interrupted.'));
      else held.resolve(decisionReceipt(d.commands.at(-1), kind === 'refused' ? 'Not your choice' : null));
      await sent; await drain(); assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0); assert.equal(d.f.reader.dialog.open, true);
      if (kind !== 'late') assert.equal(d.coverDoc.byId('reader-cover').querySelector('.cover-answer-status').textContent,
        kind === 'lost' ? 'Answer unconfirmed. Press the same option again to check.' : "That didn't save.");
    } finally { configureCoverAnswers(null); }
  }
});
test('889 a reused unchanged cover captures its Reader at press, not when the cover was painted', async () => {
  const d = await decisionPage889(); d.configureCover();
  try {
    const old = d.paintCover()[0], next = { ...d.presentation, source: { ...d.presentation.source, source_ref: { kind: 'message', id: 'other-in-dossier889' } } };
    d.f.registry.current = next; d.f.reader.presentation = next; assert.equal(d.paintCover()[0] === old, true, 'actual unchanged cover reuses the control');
    await old.onclick({ stopPropagation() {} }); await drain(); assert.equal(d.closes.length, 1); assert.equal(d.closes[0] === next, true);
  } finally { configureCoverAnswers(null); }
});

test('889 feed-cover answers keep Reader open and duplicate pending Reader-cover answers cannot close early', async () => {
  const d = await decisionPage889(), held = defer(); d.configureCover();
  try {
    const feed = coverSheet(d.coverDoc, d.cover, { viewer: 'fixture-person', nameOf: id => id, topicId: 't1', rootId: 'root889' });
    await feed.querySelector('button.cover-answer').onclick({ stopPropagation() {} }); await drain();
    assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0); assert.equal(d.commands.length, 1);
    d.cover.waiting[0].answer_revision++;
    d.setCommand(() => held.promise); const buttons = d.paintCover(), sent = buttons[1].onclick({ stopPropagation() {} });
    await buttons[0].onclick({ stopPropagation() {} }); assert.equal(d.commands.length, 2); assert.equal(d.closes.length, 0); assert.equal(d.saved.length, 0);
    held.resolve(decisionReceipt(d.commands.at(-1))); await sent; await drain();
    assert.equal(d.closes.length, 1); assert.equal(d.saved.length, 1);
  } finally { configureCoverAnswers(null); }
});
test('889 the existing close generation protects a Reader replaced while its device save is pending', async () => {
  const d = await decisionPage889(), device = d.holdDevice(), sent = d.answer('yes').onclick(); await drain();
  assert.equal(d.saved.length, 1); assert.equal(d.closes.length, 0);
  const next = { source: { source_ref: { kind: 'memory', id: 'after-save889' } }, editors: { reply: d.f.editor } };
  d.f.registry.current = next; d.f.registry.generation++; d.f.reader.presentation = next; d.f.reader.viewToken++;
  d.f.editor.draft.body = 'new Reader writing'; device.resolve(); await sent; await drain();
  assert.equal(d.closes.length, 0); assert.equal(d.f.registry.current, next); assert.equal(d.f.reader.dialog.open, true);
  assert.equal(d.saved[0].draft.body, 'unsent exact words'); assert.equal(d.f.editor.draft.body, 'new Reader writing');
});

// Items 899 and 1465 exercise the team cards, command adapter, refresh and topic
// projection owners. Transport records/receipts and DOM are in memory only.
async function coordinatorPage899({ owner = 'fixture-person', coordinator = 'ally', member = true, prepare = () => {} } = {}) {
  const f = fixture('https://fixture/?workspace=w1');
  // The Add opener is removed and reoffered as permissions change. Native
  // remove() clears parentNode; the generic inline fake only unlists it.
  const create = f.document.createElement.bind(f.document);
  f.document.createElement = tag => {
    const element = create(tag), remove = element.remove.bind(element);
    element.remove = () => { remove(); element.parent = null; };
    return element;
  };
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.live = stream(); f.useLive(f.live);
  Object.assign(f.bootstrap.authority, { authority_id: 'a899', authority_epoch: 'e899' });
  pickerApi(f, { workspace: { owner_id: owner, coordinator_id: coordinator } });
  if (!member) f.pickers.members = f.pickers.members.filter(row => row.actor_id !== 'fixture-person');
  f.pickers.members.push({ actor_id: 'other899', name: 'Other member', kind: 'agent', enabled: true });
  f.pickers.actors.push({ id: 'outside899', name: 'Not on team', kind: 'agent' });
  const receipts = new Map();
  const exact = (request, more) => ({ instance_id: 'fixture', operation_id: request.operation_id, kind: request.kind, recorded: true, ...more });
  const apply = request => {
    if (receipts.has(request.operation_id)) return receipts.get(request.operation_id);
    assert.equal(request.kind, 'workspace.coordinator_set');
    let answer;
    if (request.expected.workspace_revision !== f.pickers.workspace.version) answer = exact(request, { status: 'rejected', error: { code: 'REVISION_CONFLICT', message: 'Writing changed; preserve this attempt and reconcile', current_versions: { workspace_revision: f.pickers.workspace.version } } });
    else if (request.args.actor_id !== null && !f.pickers.members.some(row => row.actor_id === request.args.actor_id)) answer = exact(request, { status: 'rejected', error: { code: 'INVALID_RECIPIENT', message: 'The coordinator must belong to the outcome’s team.' } });
    else {
      if (f.pickers.workspace.coordinator_id !== request.args.actor_id) { f.pickers.workspace.coordinator_id = request.args.actor_id; f.pickers.workspace.version++; }
      answer = exact(request, { status: 'committed', result: { workspace_id: 'w1', coordinator_id: request.args.actor_id, version: f.pickers.workspace.version } });
    }
    receipts.set(request.operation_id, answer); return answer;
  };
  f.api.command = async request => { f.calls.push({ kind: request.kind, envelope: structuredClone(request) }); return apply(request); };
  await prepare(f, { apply, exact });
  await f.initialize(); await drain();
  // Keep the actual page read, commit follower and command adapter. The
  // activity/calendar bodies aren't needed for these status-line actions.
  const doc = miniDocument(), createElement = doc.createElement;
  doc.createElement = tag => {
    const node = Object.assign(createElement(tag), { ownerDocument: doc });
    const remove = node.remove.bind(node);
    node.remove = () => { if (node === doc.activeElement) doc.activeElement = doc.body; remove(); };
    return node;
  };
  Object.assign(doc, { body: doc.byId('body'), visibilityState: 'visible', addEventListener() {}, removeEventListener() {} });
  const view = f.api.view;
  f.api.view = async (name, args) => {
    if (name !== 'workspace_team') return view(name, args);
    f.calls.push({ name, args });
    const { members, membersRefused, workspace } = f.pickers;
    if (membersRefused) throw Error('Team could not be read.');
    if (!members.some(row => row.actor_id === f.bootstrap.actor)) throw Error('Outcome access was removed.');
    return { instance_id: 'fixture', workspace_id: workspace.id, owner_id: workspace.owner_id,
      workspace_revision: workspace.version, coordinator_id: workspace.coordinator_id,
      hosted_seats: { in_use: 0, limit: 8 }, directory_agents: 2,
      items: members.map(row => ({ ...row, kind: row.kind === 'human' ? 'person' : 'mac' })) };
  };
  const cards = {
    mounts: new Map(), observe() {},
    render(page, row) {
      const id = row.actor_id;
      if (!this.mounts.has(id)) {
        const card = doc.createElement('article'), status = doc.createElement('div'), name = doc.createElement('button');
        card.dataset.teamActor = id;
        card.className = 'team-agent-card';
        status.append(doc.createElement('span'));
        card.append(name, status);
        this.mounts.set(id, { card, status, buttons: new Map([['agent', name]]) });
      }
      const entry = this.mounts.get(id);
      entry.row = row;
      entry.name = page.identityName(row);
      entry.buttons.get('agent').textContent = entry.name;
      page.coordinator.paint(entry);
      page.buttons.set(id, entry.buttons);
      return entry.card;
    },
  };
  const live = stream();
  let current = true, now = 0;
  const page = new TeamPage({ host: Object.assign(doc.byId('team'), { ownerDocument: doc }), workspace: 'w1',
    doc, cards, personChoice: f.runObservation('personChoice'), bootstrap: f.bootstrap, current: () => current, read: (...args) => f.api.view(...args),
    send: f.runObservation('pipelineSend'), reload: () => refresh.afterAction() });
  const refresh = followTeamCommits({ live, doc, load: () => page.load(), now: () => now += 5100 });
  await refresh.refresh();
  const choice = (id = 'other899') => page.buttons.get(id)?.get('coordinator');
  const choose = async (id = 'other899') => { assert.ok(choice(id), 'only an offered agent can be picked'); await choice(id).onclick(); await drain(); };
  const sent = () => f.calls.filter(call => call.kind === 'workspace.coordinator_set').map(call => call.envelope);
  const selected = () => page.grid.querySelector('.agent-card-coordinator')?.closest('.team-agent-card').dataset.teamActor;
  const choices = () => page.grid.querySelectorAll('.agent-card-coordinate');
  const reads = () => f.calls.filter(call => call.name === 'workspace_team').length;
  return { f, page, doc, live, selected, choices, choice, choose, sent, reads, apply, exact, refresh,
    fence(value) { current = !value; }, leave() { current = false; refresh.dispose(); }, notice: page.coordinator.notice };
}

test('1465 status lines replace the Coordinator row and leave New agent in Add', async () => {
  const p = await coordinatorPage899();
  const panel = p.f.runObservation('teamPanel');
  panel.toggle(true);
  assert.equal(walk(p.f.get('team-people')).some(node => node.classList?.contains('coordinator-choice')), false);
  assert.equal(panel.choices.children.filter(choice => !choice.hidden).at(-1), p.f.runObservation('teamInvite.opener'));
  assert.equal(p.selected(), 'ally');
  assert.equal(p.choice().textContent, 'Make coordinator');
  assert.equal(p.choices().length, 1);
  assert.equal(p.sent().length, 0);
});

test('899 ordinary member may choose coordinator without management controls or Invite', async () => {
  const p = await coordinatorPage899({ owner: 'someone-else' });
  assert.equal(p.f.runObservation('teamPanel.opener.parentNode'), null);
  assert.equal(p.f.runObservation('teamInvite.opener.hidden'), true);
  assert.equal(p.f.get('outcome-purpose').hidden, true);
  await p.choose();
  assert.equal(p.selected(), 'other899');
});

test('899 nonmember receives no coordinator capability', async () => {
  const p = await coordinatorPage899({ owner: 'someone-else', member: false });
  assert.equal(p.choices().length, 0);
  assert.equal(p.sent().length, 0);
  assert.match(p.page.note.textContent, /access was removed/);
});

test('899 a pick sends one exact viewed-revision authority command then rereads actual coordinator', async () => {
  const p = await coordinatorPage899();
  await p.choose();
  assert.equal(p.sent().length, 1);
  const request = p.sent()[0];
  assert.deepEqual([request.kind, request.target, request.expected, request.args], ['workspace.coordinator_set', { workspace_id: 'w1' }, { workspace_revision: 5, authority: { authority_id: 'a899', authority_epoch: 'e899' } }, { actor_id: 'other899' }]);
  assert.ok(request.operation_id);
  assert.equal(p.selected(), 'other899');
  assert.equal(p.reads(), 2);
  await p.choose('ally');
  assert.equal(p.selected(), 'ally');
  assert.equal(p.sent()[1].expected.workspace_revision, 6);
  assert.notEqual(p.sent()[1].operation_id, request.operation_id);
});

test('1465 an explicit clear shows the empty strip and offers agents only', async () => {
  const p = await coordinatorPage899();
  assert.equal(p.page.coordinator.empty.hidden, true);
  p.f.pickers.workspace.coordinator_id = null;
  await commit(p.live, 8);
  assert.equal(p.page.coordinator.empty.hidden, false);
  assert.equal(p.page.coordinator.empty.textContent, "Nobody answers the conversation yet. Pick a coordinator on an agent's card.");
  assert.deepEqual(p.choices().map(node => node.dataset.teamMember).sort(), ['ally', 'other899']);
  assert.equal(p.sent().length, 0);
});

test('899 stale pick refuses once, preserves reason and shows actual current coordinator', async () => {
  const p = await coordinatorPage899();
  p.f.pickers.workspace.version++;
  p.f.pickers.workspace.coordinator_id = 'fixture-person';
  await p.choose();
  assert.equal(p.sent().length, 1, 'no automatic conflict retry');
  assert.equal(p.notice.textContent, 'Someone else changed this at the same moment. Try again.');
  assert.equal(p.page.answer.coordinator_id, 'fixture-person');
  assert.equal(p.page.coordinator.empty.hidden, true);
  assert.equal(p.selected(), undefined);
  await p.choose();
  assert.equal(p.sent()[1].expected.workspace_revision, 6);
  assert.notEqual(p.sent()[1].operation_id, p.sent()[0].operation_id);
});

test('899 a target who left the team is refused and removed from refreshed choices', async () => {
  const p = await coordinatorPage899();
  const detached = p.choice();
  p.f.pickers.members = p.f.pickers.members.filter(row => row.actor_id !== 'other899');
  await p.choose();
  assert.match(p.notice.textContent, /must belong/);
  assert.equal(p.selected(), 'ally');
  assert.equal(p.choices().length, 0);
  await detached.onclick();
  assert.equal(p.sent().length, 1);
});

async function pendingCoordinator899(options = {}) {
  const gate = defer();
  const p = await coordinatorPage899({ ...options, prepare(f, { apply }) {
    f.api.command = async request => {
      f.calls.push({ kind: request.kind, envelope: structuredClone(request) });
      await gate.promise;
      return apply(request);
    };
  } });
  const target = p.choice();
  target.focus();
  const pending = target.onclick();
  return { ...p, target, async finish() { gate.resolve(); await pending; await drain(); } };
}

test('899 pending pick never relabels coordinator or sends a double pick', async () => {
  const p = await pendingCoordinator899({ coordinator: null });
  await p.target.onclick();
  await p.choice('ally').onclick();
  assert.equal(p.sent().length, 1);
  assert.equal(p.selected(), undefined);
  assert.ok(p.choices().every(node => node.getAttribute('aria-disabled') === 'true'));
  await p.finish();
  assert.equal(p.selected(), 'other899');
});

test('899 lost response retry keeps exact operation without claiming success', async () => {
  let attempts = 0;
  const p = await coordinatorPage899({ prepare(f, { apply }) { f.api.command = async request => {
    f.calls.push({ kind: request.kind, envelope: structuredClone(request) });
    if (++attempts === 1) throw Error('Fixture connection lost');
    return apply(request);
  }; } });
  await p.choose();
  assert.match(p.notice.textContent, /connection lost/);
  assert.equal(p.selected(), 'ally');
  await p.choose();
  assert.deepEqual(p.sent()[1], p.sent()[0]);
  assert.equal(p.selected(), 'other899');
});

test('899 unconfirmed receipt never claims success and a failed reread stays visible', async () => {
  const p = await coordinatorPage899();
  p.f.api.command = async request => p.exact(request, { status: 'committed', operation_id: 'some-other-operation',
    result: { workspace_id: 'w1', coordinator_id: 'other899', version: 6 } });
  p.f.api.view = async () => { throw Error('Fixture refresh offline'); };
  await p.choose();
  assert.equal(p.choices().length, 0);
  assert.match(p.notice.textContent, /not confirmed/i);
  assert.match(p.page.note.textContent, /refresh offline/);
});

test('1465 card actions exclude disabled, ended, retired, human and outside rows', async () => {
  const p = await coordinatorPage899({ coordinator: null });
  const rows = p.f.pickers.members;
  rows.push({ actor_id: 'offline', kind: 'agent', enabled: false },
    { actor_id: 'ended', kind: 'agent', enabled: true, seat_state: 'ended' },
    { actor_id: 'retired', kind: 'agent', enabled: true, retired: true });
  await p.refresh.afterAction();
  for (const actor_id of ['offline', 'ended', 'retired', 'fixture-person', 'outside899']) {
    const entry = { row: { actor_id }, buttons: new Map(), status: p.doc.createElement('div') };
    p.page.coordinator.paint(entry);
    assert.equal(entry.status.childElementCount, 0);
    await p.page.coordinator.choose(actor_id);
  }
  assert.equal(p.sent().length, 0);
});

test('899 existing commit refresh updates another open outcome page', async () => {
  const p = await coordinatorPage899(), other = await coordinatorPage899();
  await p.choose();
  other.f.pickers.workspace = { ...p.f.pickers.workspace };
  await commit(other.live, 7);
  assert.equal(other.selected(), 'other899');
});

test('899 duplicate displayed names use the same distinct team labels', async () => {
  const p = await coordinatorPage899({ coordinator: null, prepare(f) {
    f.pickers.members[1].name = f.pickers.members[2].name = 'Alex';
  } });
  const people = p.f.pickers.members, choice = p.f.runObservation('personChoice');
  const labels = new Map(people.slice(1).map(row => [row.actor_id, choice(row, people)]));
  assert.deepEqual([...labels.values()], ['Alex · olive 1', 'Alex · olive 2']);
  const check = selected => {
    assert.equal(p.selected(), selected);
    for (const [id, label] of labels) {
      assert.equal(p.page.buttons.get(id).get('agent').textContent, label);
      const current = selected === id;
      const control = current ? p.page.grid.querySelector('.agent-card-coordinator') : p.choice(id);
      const action = current ? 'Coordinator' : 'Make coordinator';
      assert.equal(control.textContent, action);
      assert.equal(control.getAttribute('aria-label'), action + ' · ' + label);
    }
  };
  check(undefined);
  for (const id of labels.keys()) {
    await p.choose(id);
    assert.equal(p.sent().at(-1).args.actor_id, id);
    check(id);
  }
  // Participant and color refreshes may arrive in either order.
  p.page.topicAgents = {};
  p.f.runObservation("colors = { color: id => id === 'other899' ? 'blue' : null }");
  p.page.paint();
  p.page.paintIdentityColors();
  labels.set('ally', 'Alex · olive');
  labels.set('other899', 'Alex · blue');
  check('other899');
  assert.match(p.page.explanation.textContent, /Alex · blue answers here/);
  p.f.runObservation('colors = null');
  p.page.paintIdentityColors();
  assert.match(p.page.explanation.textContent, /Alex · olive 2 answers here/);
  // A directory peer outside this team can arrive after both cards.
  p.page.topicAgents = null;
  p.f.runObservation("directoryPeople.push({ id: 'aa-outside', name: 'Alex', kind: 'agent' })");
  p.page.refreshIdentityNames();
  labels.set('ally', 'Alex · olive 2');
  labels.set('other899', 'Alex · olive 3');
  check('other899');
  assert.equal(p.reads(), 3);
});

test('899 late command result cannot repaint or refresh a replacement page choice', async () => {
  const p = await pendingCoordinator899();
  const before = p.reads();
  p.leave();
  const next = await coordinatorPage899({ coordinator: null });
  await p.finish();
  assert.equal(next.selected(), undefined);
  assert.equal(p.reads(), before);
  assert.equal(next.notice.hidden, true);
  assert.equal(next.choice().getAttribute('aria-disabled'), 'false');
});

test('899 older team read cannot restore an obsolete coordinator or choices', async () => {
  const p = await coordinatorPage899(), view = p.f.api.view, gate = defer();
  let count = 0;
  p.f.api.view = async (name, args) => {
    const result = await view(name, args);
    if (name === 'workspace_team' && ++count === 1) await gate.promise;
    return result;
  };
  const older = p.refresh.refresh();
  await settle();
  p.f.pickers.members = p.f.pickers.members.filter(row => row.actor_id !== 'ally');
  Object.assign(p.f.pickers.workspace, { version: 7, coordinator_id: 'other899' });
  const newer = p.refresh.afterAction();
  gate.resolve();
  await Promise.all([older, newer]);
  assert.equal(count, 2);
  assert.equal(p.selected(), 'other899');
  assert.equal(p.choices().length, 0);
});

test('899 losing membership on refusal keeps its reason visible outside the closed Add popover', async () => {
  const p = await coordinatorPage899({ owner: 'someone-else' });
  p.f.api.command = async request => {
    p.f.pickers.members = p.f.pickers.members.filter(row => row.actor_id !== 'fixture-person');
    return p.exact(request, { status: 'rejected', error: { message: 'You are no longer on this team.' } });
  };
  await p.choose();
  assert.equal(p.choices().length, 0);
  assert.match(p.notice.textContent, /no longer on this team/);
  assert.equal(p.notice.hidden, false);
});

test('1465 leaving the cards while a pick is pending preserves dismissal focus', async () => {
  const p = await pendingCoordinator899();
  p.leave();
  p.doc.body.focus();
  await p.finish();
  assert.equal(p.doc.activeElement, p.doc.body);
});

test('1465 a temporary reader check during a switch releases the same page for the next choice', async () => {
  const p = await pendingCoordinator899();
  p.fence(true);
  await p.finish();
  p.fence(false);
  assert.equal(p.notice.hidden, true);
  assert.equal(p.choice().getAttribute('aria-disabled'), 'false');
  await p.refresh.afterAction();
  assert.equal(p.selected(), 'other899');
  await p.choose('ally');
  assert.equal(p.selected(), 'ally');
});

test('899 changed authority drops an obsolete pending presentation without freezing the new one', async () => {
  const p = await pendingCoordinator899();
  p.f.bootstrap.authority.authority_epoch = 'new-epoch';
  await p.refresh.afterAction();
  await p.finish();
  assert.equal(p.selected(), 'ally');
  assert.equal(p.choice().getAttribute('aria-disabled'), 'false');
  assert.equal(p.notice.hidden, true);
  await p.choose();
  assert.equal(p.sent()[1].expected.authority.authority_epoch, 'new-epoch');
  assert.notEqual(p.sent()[0].operation_id, p.sent()[1].operation_id);
});

test('899 mismatched committed target is not treated as saved', async () => {
  const p = await coordinatorPage899();
  p.f.api.command = async request => p.exact(request, { status: 'committed', result: { workspace_id: 'different-outcome', coordinator_id: 'other899', version: 6 } });
  await p.choose();
  assert.equal(p.selected(), 'ally');
  assert.match(p.notice.textContent, /not confirmed/i);
});

test('899 existing workspace change key refreshes topic management through actual TopicViews', async () => {
  const f = fixture(); pickerApi(f, { topic: { owner_id: 'someone-else', creator_id: 'someone-else', coordinator_id: null } });
  await f.initialize(); await drain();
  const canAdd = () => Boolean(f.runObservation('participantsPanel.opener.parentNode'));
  const canRemove = () => f.runObservation('participantsPanel.removers.has("fable")');
  f.runObservation('participantsPanel.toggle(true)');
  assert.equal(canAdd(), true);
  assert.equal(canRemove(), false);
  const views = new TopicViews({ instanceId: 'fixture', topicId: 't1', paint: kind => { if (kind === 'topic') { Object.assign(f.views, { topic: views.topic, participants: views.participants }); f.paintViews('topic'); } }, invalidate() {} });
  const keys = views.keys({ resource_kind: 'workspace', resource_id: 'w1', version: 8 });
  assert.deepEqual(keys, [{ key: 'topic', version: 0 }]);
  const read = async (name, args) => { assert.equal(name, 'topic'); assert.deepEqual(args, { topic_id: 't1' }); return { instance_id: 'fixture', topic: { ...f.pickers.topic, coordinator_id: 'fixture-person' }, participants: f.pickers.participants, summary: { topic_id: 't1', latest_message_id: null } }; };
  await views.refresh(keys[0].key, keys[0].version, read, () => true);
  assert.equal(canAdd(), true);
  assert.equal(canRemove(), true, 'existing topic refresh grants the coordinator Remove');
});

test('899 loss of outcome access keeps the refused pick reason on the surviving page notice', async () => {
  const p = await coordinatorPage899({ owner: 'someone-else' });
  p.f.api.command = async request => {
    p.f.api.view = async () => { throw Object.assign(Error('Outcome access was removed.'), { code: 'FORBIDDEN' }); };
    return p.exact(request, { status: 'rejected', error: { message: 'You are no longer on this team.' } });
  };
  await p.choose();
  assert.equal(p.page.answer, null);
  assert.match(p.notice.textContent, /no longer on this team/);
  assert.match(p.page.note.textContent, /Outcome access was removed/);
});

test('1465 lost committed response rereads the mark and prevents a duplicate write', async () => {
  const p = await coordinatorPage899({ prepare(f, { apply }) { f.api.command = async request => {
    f.calls.push({ kind: request.kind, envelope: structuredClone(request) });
    const receipt = apply(request);
    if (request.expected.workspace_revision === 5) throw Error('Fixture response lost after record');
    return receipt;
  }; } });
  const old = p.choice();
  await p.choose();
  assert.equal(p.selected(), 'other899');
  assert.match(p.notice.textContent, /not confirmed/i);
  await old.onclick();
  assert.equal(p.sent().length, 1);
  assert.equal(p.f.pickers.workspace.version, 6);
  Object.assign(p.f.pickers.workspace, { version: 7, coordinator_id: 'ally' });
  await commit(p.live, 9);
  await p.choose();
  assert.equal(p.sent()[1].expected.workspace_revision, 7);
  assert.notEqual(p.sent()[1].operation_id, p.sent()[0].operation_id);
  assert.equal(p.selected(), 'other899');
});

test('899 failed membership read offers no stale choices and a later commit restores the capability', async () => {
  const p = await coordinatorPage899();
  p.f.pickers.membersRefused = true;
  await commit(p.live, 11);
  assert.equal(p.choices().length, 0);
  assert.match(p.page.note.textContent, /team could not be read/i);
  assert.equal(p.sent().length, 0);
  p.f.pickers.membersRefused = false;
  await commit(p.live, 12);
  assert.equal(p.selected(), 'ally');
  assert.equal(p.choices().length, 1);
});

test('899 a newer actual coordinator wins over the older successful receipt', async () => {
  const p = await coordinatorPage899();
  p.f.api.command = async request => {
    Object.assign(p.f.pickers.workspace, { version: 8, coordinator_id: 'fixture-person' });
    return p.exact(request, { status: 'committed', result: { workspace_id: 'w1', coordinator_id: request.args.actor_id, version: 6 } });
  };
  await p.choose();
  assert.equal(p.page.answer.coordinator_id, 'fixture-person');
  assert.equal(p.page.answer.workspace_revision, 8);
  assert.equal(p.selected(), undefined);
});

// 905 binds the actual Reader paint owners to the actual app callbacks. Only
// DOM ports are supplied here: descendant selectors and a local document for
// the natively imported Reader modules. No product body or source read is added.
async function conversationReader905() {
  const f = fixture();
  f.inject({ api: f.api, bootstrap: f.bootstrap }); f.live = stream(); f.useLive(f.live);
  pickerApi(f);
  f.pickers.members.push({ actor_id: 'other905', name: 'Other agent', kind: 'agent', enabled: true });
  let coordinator = 'ally';
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name !== 'conversation') return view(name, args, options);
    f.calls.push({ name, args, options });
    return { instance_id: 'fixture', conversation: { topic_id: 'conversation905', coordinator: { actor_id: coordinator }, waits: [] } };
  };
  await f.initialize(); await drain();
  assert.equal(f.runObservation('here.conversation'), false, 'this is an ordinary topic');
  assert.equal(f.runObservation('here.view.coordinator.actor_id'), 'ally');
  const adapt = node => {
    const query = node.querySelector.bind(node), all = node.querySelectorAll.bind(node);
    const matches = (child, selector) => {
      const simple = selector.match(/^([a-z]+)?(?:\.([\w-]+))?(?:\[data-([\w-]+)\])?$/);
      if (!simple || !child?.tagName && !child?.classList) return false;
      const [, tag, cls, data] = simple;
      return (!tag || child.tagName === tag.toUpperCase()) && (!cls || child.classList.contains(cls))
        && (!data || child.dataset?.[data.replace(/-(.)/g, (_, c) => c.toUpperCase())] !== undefined);
    };
    node.querySelectorAll = selector => {
      if (/^(?:[a-z]+)?(?:\.[\w-]+)?(?:\[data-[\w-]+\])?$/.test(selector)) return walk(node).filter(child => matches(child, selector));
      if (selector.startsWith(':scope > ')) return node.children.filter(child => matches(child, selector.slice(9)));
      return all(selector);
    };
    node.querySelector = selector => selector.startsWith('.') || selector.startsWith(':scope > ') || /^[a-z]+\[data-/.test(selector)
      ? node.querySelectorAll(selector)[0] ?? null : query(selector);
    return node;
  };
  const create = f.document.createElement.bind(f.document);
  f.document.createElement = tag => adapt(create(tag));
  const who = adapt(f.get('who-row-905')), label = adapt(f.get('who-label-905'));
  who.className = 'who-row'; label.className = 'who-label'; label.textContent = 'To';
  const audience = adapt(f.get('reply-audience')), chips = adapt(f.get('recipient-chips')), input = adapt(f.get('recipient-input'));
  chips.className = 'chips'; input.className = 'name-filter'; audience.append(chips, input); who.append(label, audience);
  for (const id of ['intent-row', 'who-sentence', 'send-reply']) adapt(f.get(id));
  const editor = { ...f.editor, key: 'reply905', draft: { ...f.editor.draft, body: '', addressees: [] }, context: { ...f.editor.context, topicId: 'conversation905' } };
  Object.assign(f.reader, { $: f.get, mode: 'reply', sessions: { reply: editor }, field: f.get('reply-field'),
    source: { source_ref: { kind: 'message', id: 'message905' }, topic_id: 't1' },
    presentation: { surface: 'reader', editors: { reply: editor } }, paintLine() {}, naming: null, compose: null });
  const withDocument = action => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: f.document });
    try { return action(); } finally { if (previous) Object.defineProperty(globalThis, 'document', previous); else delete globalThis.document; }
  };
  for (const name of ['paintRecipients', 'paintChoice', 'own', 'names', 'members', 'place', 'answering']) {
    f.reader[name] = (...args) => withDocument(() => RealReader.prototype[name].apply(f.reader, args));
  }
  Object.defineProperty(f.reader, 'kindOf', { get: () => Object.getOwnPropertyDescriptor(RealReader.prototype, 'kindOf').get.call(f.reader) });
  f.reader.paintRecipients(); f.reader.paintChoice();
  const defaults = () => walk(audience).filter(node => node.dataset?.answerer !== undefined && node.getAttribute('aria-pressed') === 'true').map(node => node.dataset.answerer);
  const refresh = async () => {
    coordinator = 'other905';
    const before = f.calls.length;
    assert.equal(await f.runObservation('loadConversation()'), true);
    assert.equal(f.runObservation('here.view.coordinator.actor_id'), 'other905', 'the actual app accepted the newer view');
    assert.deepEqual(structuredClone(f.calls.slice(before)), [{ name: 'conversation', args: { workspace_id: 'w1' }, options: { readClass: 'background' } }], 'repaint needs no extra read');
  };
  return { f, label, defaults, refresh };
}

test('1465 keyboard switch returns focus to the same agent when the button becomes a mark', async () => {
  const p = await pendingCoordinator899();
  assert.equal(p.doc.activeElement, p.target);
  await p.finish();
  assert.equal(p.selected(), 'other899');
  assert.equal(p.doc.activeElement, p.page.buttons.get('other899').get('agent'));
});

test('905 conversation refresh repaints the real Reader Answered by default', async () => {
  const p = await conversationReader905();
  assert.equal(p.label.textContent, 'Answered by'); assert.deepEqual(p.defaults(), ['ally']);
  await p.refresh();
  assert.deepEqual(p.defaults(), ['other905']);
});

test('905 conversation refresh repaints the real Reader answers there note', async () => {
  const p = await conversationReader905();
  assert.equal(p.f.get('destination-note').textContent, "Goes to the outcome's conversation with a link to this message. Ally answers there; nobody in this topic is woken.");
  await p.refresh();
  assert.equal(p.f.get('destination-note').textContent, "Goes to the outcome's conversation with a link to this message. Other agent answers there; nobody in this topic is woken.");
  assert.equal(p.f.get('destination-note').hidden, false);
});

test('905 a page-learned workspace revision is sent by the next pick and commits its row', async () => {
  const p = await coordinatorPage899();
  const retained = p.choice();
  p.f.pickers.workspace.version = 7;
  await commit(p.live, 7);
  assert.equal(p.choice(), retained);
  await p.choose();
  assert.equal(p.sent().length, 1);
  assert.equal(p.sent()[0].expected.workspace_revision, 7);
  assert.equal(p.f.pickers.workspace.version, 8);
  assert.equal(p.selected(), 'other899');
});

test('905 a pending pick preserves focus moved to a different control', async () => {
  const p = await pendingCoordinator899();
  const elsewhere = p.doc.createElement('button');
  elsewhere.focus();
  await p.finish();
  assert.equal(p.selected(), 'other899');
  assert.equal(p.doc.activeElement, elsewhere);
});

async function refusedKeyboardPick905B2({ moveFocus = false } = {}) {
  const p = await pendingCoordinator899();
  const elsewhere = p.doc.createElement('button');
  assert.equal(p.doc.activeElement, p.target);
  assert.equal(p.target.getAttribute('aria-disabled'), 'true');
  p.f.pickers.workspace.version++;
  if (moveFocus) elsewhere.focus();
  await p.finish();
  assert.equal(p.sent().length, 1);
  assert.equal(p.notice.textContent, 'Someone else changed this at the same moment. Try again.');
  assert.equal(p.notice.hidden, false);
  assert.equal(p.target.getAttribute('aria-disabled'), 'false');
  return { p, elsewhere };
}

test('1465 a refused keyboard action leaves focus on the same available button', async () => {
  const { p } = await refusedKeyboardPick905B2();
  assert.equal(p.doc.activeElement, p.choice());
});

test('905 B2 refused pick preserves focus moved to a different control', async () => {
  const { p, elsewhere } = await refusedKeyboardPick905B2({ moveFocus: true });
  assert.equal(p.doc.activeElement, elsewhere);
});

// Actual Reader callbacks remember their completed paint.
test('905 B2 an unchanged coordinator does not repaint the real Reader again', async () => {
  const p = await conversationReader905();
  const recipients = p.f.reader.paintRecipients, choice = p.f.reader.paintChoice;
  let recipientPaints = 0, choicePaints = 0;
  p.f.reader.paintRecipients = (...args) => { recipientPaints++; return recipients(...args); };
  p.f.reader.paintChoice = (...args) => { choicePaints++; return choice(...args); };
  await p.refresh();
  assert.equal(recipientPaints, 1, 'the changed coordinator repaints recipients once');
  assert.equal(choicePaints, 1, 'the changed coordinator repaints the destination note once');
  await p.refresh();
  assert.equal(recipientPaints, 1, 'an unchanged coordinator already painted by the real Reader is not repainted');
  assert.equal(choicePaints, 1, 'the already painted destination note is not repainted');
});

function outcomeReads923({ conversation = false } = {}) {
  const f = fixture('https://fixture/?workspace=w1');
  const outline = mountOutcomeOutline(f), calls = [], original = f.api.view;
  const conversationTopic = { ...f.topic, id: 'conversation-923', kind: 'conversation', version: 1, activity_ms: 1, list_position: 1 };
  f.api.view = async (name, args) => {
    calls.push({ name, args });
    if (name === 'workspace') return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Outcome 923', owner_id: 'fixture-person', version: 1 } };
    if (name === 'workspace_topics') return { instance_id: 'fixture', items: [{ ...f.topic, activity_ms: 2, list_position: 2 }], next_cursor: null };
    if (name === 'conversation') return { instance_id: 'fixture', conversation: conversation ? { topic_id: conversationTopic.id } : null };
    if (name === 'topic' && args.topic_id === conversationTopic.id) return { instance_id: 'fixture', topic: conversationTopic, participants: [] };
    return original(name, args);
  };
  return { f, outline, calls };
}

test('2055 fresh cards and the open outline share one root read per refresh and keep separate pages', async () => {
  const { f, outline, calls } = outcomeReads923({ conversation: true });
  const count = name => calls.filter(call => call.name === name).length;
  await f.initialize(); await drain();
  const outcome = outline.outcomes.get('w1'), cards = outline.cardRail, tree = outcome.rail;
  assert.ok(outline.isOpen('w1'));
  assert.notEqual(cards.pages, tree.pages);
  for (const rail of [cards, tree]) assert.equal(rail.pages.items[0].id, f.topic.id);
  assert.deepEqual(['workspace_topics', 'conversation', 'topic'].map(count), [1, 1, 1]);
  await outline.reload(new Set(['topics']));
  assert.deepEqual(['workspace_topics', 'conversation', 'topic'].map(count), [2, 2, 2]);
  await tree.load();
  assert.deepEqual(['workspace_topics', 'conversation', 'topic'].map(count), [3, 3, 3], 'a later rail retry reads again');
  tree.updateCurrent(f.topic);
  await outline.reload(new Set(['topics']));
  const reads = calls.filter(call => call.name === 'workspace_topics');
  assert.equal(reads.length, 5, 'selection requires a separate placement read');
  assert.deepEqual(reads.slice(-2).map(c => c.args.selected_topic_id), [undefined, f.topic.id]);
});

test('2055 folded and differently sized lists keep their own read budgets', async () => {
  const { f, outline, calls } = outcomeReads923();
  await f.initialize(); await drain();
  const tree = outline.outcomes.get('w1').rail;
  const reads = () => calls.filter(call => call.name === 'workspace_topics').map(call => call.args.limit);
  outline.opened.set('w1', false);
  calls.length = 0;
  await outline.reload(new Set(['topics']));
  assert.deepEqual(reads(), [20]);
  outline.opened.set('w1', true);
  tree.pageMax = 10;
  calls.length = 0;
  await outline.reload(new Set(['topics']));
  assert.deepEqual(reads(), [20, 10]);
});

test('2055 the open outline checks the shared root folder tree and recovers on a fresh read', async () => {
  const { f, outline, calls } = outcomeReads923(), view = f.api.view;
  // Only the synchronous folder projection is under test, before background counts.
  f.runObservation('window.requestAnimationFrame = () => 1');
  const element = Object.getPrototypeOf(f.document.createElement('span'));
  element.matches = function (selector) { return selector === '.glyph' && this.classList.contains('glyph'); };
  let parent = 'missing';
  f.api.view = async (name, args) => {
    const page = await view(name, args);
    if (name !== 'workspace_topics') return page;
    return { ...page, items: [], conversation_topic: null, folders: [
      { id: 'one', name: 'One', revision: 1, position: 1, parent_id: parent },
    ] };
  };
  await f.initialize(); await drain();
  const outcome = outline.outcomes.get('w1');
  assert.equal(outcome.rail.retry.hidden, false);
  assert.equal(outcome.folders.rows.size, 0);
  parent = null;
  await outline.reload(new Set(['topics'])); await drain();
  assert.equal(outcome.rail.retry.hidden, true);
  assert.ok(outcome.folders.rows.has('one'));
  assert.equal(calls.filter(call => call.name === 'workspace_topics').length, 2);
});

test('2055 invalidating the rail between cards and outcomes requires a new first page', async () => {
  const { f, outline } = outcomeReads923(), view = f.api.view;
  let title = 'Initial';
  f.api.view = async (name, args) => {
    if (name === 'workspaces' && title === 'Cards') {
      outline.outcomes.get('w1').rail.invalidate();
      title = 'Newer';
    }
    const answer = await view(name, args);
    if (name === 'workspace_topics') answer.items[0].title = title;
    return answer;
  };
  await f.initialize(); await drain();
  title = 'Cards';
  await outline.reload();
  assert.deepEqual(outcomeCardTitles(f), ['Cards']);
  assert.equal(outline.outcomes.get('w1').rail.pages.items[0].title, 'Newer');
});

for (const source of ['outline', 'cards']) for (const code of ['FORBIDDEN', 'READ_FAILED'])
test(`2055 a failed ${source} read (${code}) retires the earlier card page before the outline resumes`, async () => {
  const { f, outline } = outcomeReads923(), view = f.api.view;
  await f.initialize(); await drain();
  const outcome = outline.outcomes.get('w1'), own = outline.own.bind(outline);
  let reads = 0, attempts, refused;
  f.api.view = async (name, args) => {
    if (name === 'workspace_topics' && ++reads > 1) throw Object.assign(Error('Access check failed'), { code });
    return view(name, args);
  };
  // Hold the workspaces answer after it releases the foreground read slot.
  outline.own = handles => {
    const read = own(handles);
    return async (name, args) => {
      const result = await read(name, args);
      if (name === 'workspaces' && !attempts) {
        if (source === 'outline') {
          outline.setOpen(outcome, false);
          outline.setOpen(outcome, true);
          await outcome.rail.loading;
          refused = outcome.rail.denied;
        } else {
          await outline.cardRail.load();
          refused = outline.cardRail.denied;
        }
        attempts = reads;
      }
      return result;
    };
  };
  await outline.reload(); await drain();
  assert.equal(attempts, 2, 'cards succeeded, then the independent read failed');
  assert.equal(refused, code === 'FORBIDDEN');
  assert.equal(outcome.rail.denied, code === 'FORBIDDEN', 'a refusal keeps the old rows hidden');
  assert.equal(outcome.rail.retry.hidden, false);
  assert.equal(reads, 3, 'the outline checked access again instead of reusing the earlier success');
  f.api.view = view;
  await outline.reload(new Set(['topics']));
  for (const rail of [outline.cardRail, outcome.rail]) {
    assert.equal(rail.denied, false);
    assert.equal(rail.retry.hidden, true);
  }
});

test('923 actual outcome topics are asked before outcomes and paint while team and panels are held', async () => {
  const { f, calls } = outcomeReads923(), gate = defer(), view = f.api.view;
  const withheld = new Set(['wakes', 'workspace_members', 'outcome_checks', 'outcome_light', 'tools', 'memory_items', 'pipeline']);
  f.api.view = async (name, args) => { if (withheld.has(name)) await gate.promise; return view(name, args); };
  const opening = f.initialize(); await drain();
  const early = { cards: outcomeCardTitles(f), names: calls.map(call => call.name) };
  gate.resolve(); await opening; await drain();
  assert.deepEqual(early.cards, ['Fixture'], 'actual shared topic rows paint without waiting for the team or panels');
  assert.ok(early.names.indexOf('workspace_topics') >= 0);
  assert.ok(early.names.indexOf('workspaces') < 0 || early.names.indexOf('workspace_topics') < early.names.indexOf('workspaces'), 'current topics enter the lane first: ' + early.names.join(', '));
});

for (const conversation of [false, true]) test(`923 actual outline shares its one Conversation answer (${conversation ? 'present' : 'absent'})`, async () => {
  const { f, outline, calls } = outcomeReads923({ conversation });
  await f.initialize(); await drain();
  assert.equal(calls.filter(call => call.name === 'conversation').length, 1);
  assert.deepEqual(outcomeCardTitles(f), conversation ? ['Fixture', 'Fixture'] : ['Fixture']);
  assert.equal(outline.outcomes.get('w1').conversationRead, true);
  assert.equal(outline.outcomes.get('w1').conversation?.topic_id ?? null, conversation ? 'conversation-923' : null);
});

test('923 reopening an outcome shares its list Conversation answer too', async () => {
  const { f, outline, calls } = outcomeReads923({ conversation: true });
  await f.initialize(); await drain();
  const outcome = outline.outcomes.get('w1');
  outline.setOpen(outcome, false); calls.length = 0;
  outline.setOpen(outcome, true); await drain();
  assert.equal(calls.filter(call => call.name === 'conversation').length, 1);
  assert.equal(outcome.conversation.topic_id, 'conversation-923');
});

function scopedOutcome923(options = {}) {
  const setup = outcomeReads923(options), { f } = setup, history = { workspace: [], actor: [] };
  let seq = 0, denied = false;
  Object.assign(f.bootstrap, { authority: { authority_id: 'a', authority_epoch: 'e' }, transport: { read_admission: {
    version: 1, header: 'X-AIM-Read-Class', foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } });
  const view = f.api.view, changes = [];
  f.api.view = async (name, args) => {
    if (denied && (name === 'workspace' || name === 'changes' && args.scope.kind === 'workspace')) throw Object.assign(Error('No permission for this workspace'), { code: 'FORBIDDEN' });
    if (name !== 'changes') return view(name, args);
    changes.push(args);
    const { scope, cursor } = args, versions = scope.kind === 'actor' ? {} : { workspace: 1, notebook: 0 };
    return { instance_id: 'fixture', scope, baseline: !cursor, items: cursor ? history[scope.kind].filter(item => item.seq > cursor.after_seq) : [],
      has_more: false, continuation: null, covered_versions: versions,
      checkpoint: { v: 1, kind: 'checkpoint', instance_id: 'fixture', authority_id: 'a', authority_epoch: 'e', actor_id: f.bootstrap.actor, scope, after_seq: seq } };
  };
  return { ...setup, changes, deny: value => { denied = value; }, add: (scope, kind, id = 'w1') => {
    history[scope].push({ seq: ++seq, resource_kind: kind, resource_id: id, version: 1 }); return seq;
  } };
}

for (const route of ['workspace', 'topic']) test(`904 actual ${route} outline refreshes a remote rename on its key, not an ordinary message`, async () => {
  const setup = route === 'workspace' ? scopedOutcome923() : (() => {
    const f = fixture('https://fixture/?topic=t1');
    return { f, outline: mountOutcomeOutline(f) };
  })();
  const { f, outline } = setup, live = stream(); live.outcomes = 'first'; f.useLive(live);
  const view = f.api.view; let title = 'First title', reads = 0, fail = false;
  f.api.view = async (name, args) => {
    if (name === 'workspaces') {
      reads++; if (fail) throw Error('List interrupted');
      return { instance_id: 'fixture', items: [{ id: 'w1', title, title_truncated: false, owner_id: 'fixture-person', version: 1 }], next_cursor: null };
    }
    return view(name, args);
  };
  await f.initialize(); await drain();
  assert.equal(outline.pages.items[0].title, title);
  reads = 0; setup.add?.('workspace', 'topic', 't1');
  live.emit({ kind: 'commit', seq: 1, outcomes: 'first' }); await drain();
  assert.equal(reads, 0, 'ordinary message keeps the global list cached');
  title = 'Renamed elsewhere';
  live.emit({ kind: 'commit', seq: 2, outcomes: 'second' }); await drain();
  assert.equal(reads, 1, 'one remote rename commit refreshes the actual list');
  assert.equal(outline.pages.items[0].title, title);
  fail = true; title = 'Retried title';
  live.emit({ kind: 'commit', seq: 3, outcomes: 'third' }); await drain();
  assert.equal(outline.pages.items[0].title, 'Renamed elsewhere');
  fail = false;
  live.emit({ kind: 'commit', seq: 4, outcomes: 'third' }); await drain();
  assert.equal(outline.pages.items[0].title, title, 'failed key remains owed');
});

test('923 actual commit refresh leaves unrelated private work alone and refreshes only the changed panels or stars', async () => {
  const { f, calls, changes, add } = scopedOutcome923(), live = stream(); f.useLive(live);
  await f.initialize(); await drain(); calls.length = changes.length = 0;
  add('actor', 'draft', 'private-draft'); await commit(live, 10);
  const lists = new Set(['workspaces', 'workspace', 'workspace_topics', 'conversation', 'workspace_members', 'outcome_checks', 'outcome_light', 'tools', 'memory_items', 'pipeline_row', 'stars', 'memory_stars', 'dossier_tag_names']);
  assert.deepEqual(calls.filter(call => lists.has(call.name)), [], 'a private writing key changes none of these lists');
  assert.equal(changes.length, 2, 'both exact scopes are checked');
  calls.length = 0;
  add('workspace', 'checks', 'check-1'); await commit(live, 11);
  assert.deepEqual(calls.filter(call => lists.has(call.name)).map(call => call.name).sort(), ['outcome_checks', 'outcome_light']);
  calls.length = 0;
  add('actor', 'acts', 't1'); await commit(live, 12);
  assert.deepEqual(calls.filter(call => lists.has(call.name)).map(call => call.name).sort(), ['dossier_tag_names', 'stars'],
    'personal dossier changes refresh the tag list and the actual star owner, once each');
});

test('923 scoped access refusal hides the outcome and its cards, and a later permitted change recovers', async () => {
  const { f, deny, add } = scopedOutcome923(), live = stream(); f.useLive(live);
  await f.initialize(); await drain();
  assert.deepEqual(outcomeCardTitles(f), ['Fixture']);
  deny(true); await commit(live, 20);
  assert.equal(f.get('topic-title').textContent, 'Outcome unavailable');
  assert.equal(f.get('topic-navigation').hidden, true);
  assert.deepEqual(outcomeCardTitles(f), []);
  deny(false); add('workspace', 'workspace'); await commit(live, 21);
  assert.equal(f.get('topic-title').textContent, 'Outcome 923');
  assert.equal(f.get('topic-navigation').hidden, false);
  assert.deepEqual(outcomeCardTitles(f), ['Fixture']);
});

test('923 a failed full refresh remains owed even when the next change window is empty', async () => {
  const { f } = scopedOutcome923(), live = stream(); f.useLive(live);
  await f.initialize(); await drain();
  const view = f.api.view; let tools = 0;
  f.api.view = async (name, args) => {
    if (name === 'tools' && ++tools === 1) throw Error('The tools read was interrupted');
    return view(name, args);
  };
  for (const event of f.events.filter(event => event[0] === 'document-handler' && event[1] === 'visibilitychange')) event[2]({});
  await drain(); assert.equal(tools, 1);
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(tools, 2, 'the failed full read is retried without needing a new resource key');
});

test('923 B2 ordinary commit refreshes do not read the global list, but explicit workspace and visibility changes do', async () => {
  const { f, calls, add } = scopedOutcome923(), live = stream(); f.useLive(live);
  await f.initialize(); await drain();
  for (const [scope, kind] of [['workspace', 'topic'], ['workspace', 'pipeline'], ['actor', 'mark'], ['actor', 'delivery'], ['actor', 'waiting']]) {
    calls.length = 0; await commit(live, add(scope, kind));
    assert.equal(calls.filter(call => call.name === 'workspaces').length, 0, scope + ':' + kind);
    assert.ok(calls.some(call => call.name === 'workspace_topics'), 'local topic owner still refreshes');
  }
  calls.length = 0; await commit(live, add('workspace', 'workspace'));
  assert.equal(calls.filter(call => call.name === 'workspaces').length, 1);
  calls.length = 0;
  for (const event of f.events.filter(event => event[0] === 'document-handler' && event[1] === 'visibilitychange')) event[2]({});
  await drain(); assert.equal(calls.filter(call => call.name === 'workspaces').length, 1);
});

test('923 B2 failed changes read falls back to full lists and retries the same checkpoint', async () => {
  const { f, calls, changes, add } = scopedOutcome923(), live = stream(); f.useLive(live);
  await f.initialize(); await drain(); const view = f.api.view; let fail = true, refusedCursor;
  f.api.view = async (name, args) => {
    if (name === 'changes' && args.cursor && fail) { refusedCursor = args.cursor.after_seq; throw Error('Changes interrupted'); }
    return view(name, args);
  };
  calls.length = 0; await commit(live, add('workspace', 'checks'));
  assert.ok(calls.some(call => call.name === 'workspace'), 'failed scoped changes must not silently suppress the refresh');
  assert.ok(calls.some(call => call.name === 'outcome_checks'));
  fail = false; changes.length = 0; calls.length = 0; await commit(live, 50);
  assert.equal(changes[0].cursor.after_seq, refusedCursor, 'failed changes were never accepted');
  assert.ok(calls.some(call => call.name === 'outcome_checks'));
});

test('923 B2 a star commit during More reads a fresh star page before settling', async () => {
  const { f, outline, add } = scopedOutcome923(), live = stream(); f.useLive(live);
  await f.initialize(); await drain();
  // The outcome's center cards are not rail anchors. Model one visible topic
  // row while retaining the actual outline refresh and star sync/read/paint.
  const parent = f.document.createElement('a'); parent.dataset.topicId = 't1'; outline.list.append(parent);
  outline.dossiers.parents = () => [parent]; outline.dossiers.sync();
  await outline.dossiers.states.get('t1').busy;
  const view = f.api.view, old = defer(), fresh = defer(), reads = [];
  f.api.view = async (name, args) => {
    if (name !== 'stars') return view(name, args);
    reads.push(args); return reads.length === 1 ? old.promise : fresh.promise;
  };
  const state = outline.dossiers.states.get('t1'); state.next = 10;
  let done = false; const more = outline.dossiers.load(state, true).then(() => { done = true; });
  await drain(); await commit(live, add('actor', 'acts', 't1'));
  old.resolve({ instance_id: 'fixture', items: [], next_cursor: null }); await drain();
  assert.equal(reads.length, 2, 'the commit needs a newer page than the held More response');
  assert.equal(reads[1].cursor, undefined); assert.equal(done, false);
  fresh.resolve({ instance_id: 'fixture', items: [{ topic_id: 't1', star: 11, dossier: { id: 'star-923', name: 'New star' } }], next_cursor: null });
  await more; await drain();
  // 151 wraps original star words so a retracted name can be decorated.
  const words = node => typeof node === 'string' ? node : (node.textContent ?? '') + (node.children ?? []).map(words).join('');
  assert.equal(words(state.links.get('star-923')), '★ New star');
});

for (const legacy of [false, true]) for (const conversation of [false, true])
test(`923 actual app read trace reaches topics in bounded rounds (${legacy ? 'older Core, ' : ''}${conversation ? 'Conversation' : 'no Conversation'})`, async t => {
  const { f } = scopedOutcome923({ conversation }), pending = [], trace = [];
  async function network(name, args) {
    if (name !== 'workspace_opening') return f.api.view(name, args);
    if (legacy) return { instance_id: 'fixture', error: { code: 'UNKNOWN_VIEW', message: 'Older Core' } };
    assert.deepEqual(args, { workspace_id: 'w1' });
    const baseline = (kind, id) => f.api.view('changes', { scope: { kind, id } });
    const header = await f.api.view('workspace', args);
    const topics = await f.api.view('workspace_topics', args);
    topics.relevant_versions = { workspace: header.workspace.version };
    topics.conversation_topic = conversation
      ? { ...f.topic, id: 'conversation-923', kind: 'conversation', version: 1, activity_ms: 1, list_position: 1 } : null;
    return { instance_id: 'fixture', workspace_id: 'w1', header, topics,
      actor_changes: await baseline('actor', f.bootstrap.actor), workspace_changes: await baseline('workspace', 'w1') };
  }
  let round = 0, active = 0, max = 0, complete = false, failed = null, painted = null;
  const actual = new RealApi('fixture', (path, options) => {
    const body = options.body ? JSON.parse(options.body) : null, foreground = options.headers['X-AIM-Read-Class'] !== 'background';
    if (foreground) max = Math.max(max, ++active);
    trace.push({ round, name: body?.name ?? 'bootstrap' });
    return new Promise(resolve => pending.push(async () => {
      const value = path === '/api/bootstrap' ? f.bootstrap : await network(body.name, body.args);
      resolve({ ok: true, json: async () => { if (foreground) active--; return value; } });
    }));
  });
  // The only substituted boundary is the network: app, Api, Shell and Outline
  // retain their actual queues and call sites. No socket or store is opened.
  f.runObservation('globalThis.makeApi923 = null');
  f.runObservation('Api = class { constructor() { return globalThis.makeApi923(); } }');
  // Pass this real API through the existing VM observation door, without a
  // second app body or a different source loader.
  f.runObservation('globalThis.apiDoor923 = value => { globalThis.makeApi923 = () => value; }')(actual);
  const opening = f.initialize().then(() => { complete = true; }, error => { failed = error; complete = true; });
  for (let step = 0; step < 35; step++) {
    await drain();
    if (outcomeCardTitles(f).length && painted === null) painted = round;
    if (complete && !pending.length) break;
    const batch = pending.splice(0); round++;
    await Promise.all(batch.map(release => release()));
  }
  await opening; await drain();
  if (failed) throw failed;
  t.diagnostic(JSON.stringify({ legacy, conversation, roundsToTopics: painted, totalReads: trace.length, foregroundMaximum: max, trace }));
  assert.ok(complete);
  assert.ok(max <= 4, `actual API foreground maximum ${max}`);
  assert.deepEqual(trace.filter(call => call.name === 'workspace_opening').map(call => call.round), [1]);
  assert.deepEqual(outcomeCardTitles(f), conversation ? ['Fixture', 'Fixture'] : ['Fixture']);
  if (legacy) {
    // After one rejected probe the existing bootstrap + baseline + list budget still applies.
    assert.equal(painted - 1, conversation ? 6 : 5);
    assert.equal(trace.filter(call => call.name === 'conversation').length, 1);
  } else {
    assert.equal(painted, 2, 'bootstrap plus one authorized opening');
    assert.equal(trace.filter(call => call.name === 'attention').length, 1);
    assert.deepEqual(trace.filter(call => ['workspace', 'workspace_topics', 'conversation', 'changes'].includes(call.name)), []);
  }
});

// 933: actual app/OutlineRail/OutcomeChanges. Read-port answers only; no
// browser, Core, HTTP or time claim in these Node checks.
function countsOutline933(route = 'workspace') {
  const setup = route === 'workspace' ? scopedOutcome923() : (() => {
    const f = fixture('https://fixture/?topic=t1'); return { f, outline: mountOutcomeOutline(f) };
  })();
  const { f } = setup, live = stream(); live.outcomes = 'stable'; f.useLive(live);
  const metrics = (id, unread = 0) => ({ id, unread, addressed: 0, build: { unread: 0, addressed: 0 }, cover_waiting: 0, light: null });
  const rows = ['w1', 'w2'].map(id => ({ id, title: 'Outcome ' + id, title_truncated: false, owner_id: 'fixture-person', version: 1, ...metrics(id) }));
  const counts = new Map(rows.map(row => [row.id, metrics(row.id)])), calls = [], view = f.api.view;
  let fail = false, hold = null;
  f.api.view = async (name, args) => {
    calls.push({ name, args: structuredClone(args) });
    if (name === 'workspaces') return { instance_id: 'fixture', items: structuredClone(rows), next_cursor: null, order: { ids: ['w2', 'w1'], revision: 1 } };
    if (name === 'workspace_counts') {
      const answer = { instance_id: 'fixture', items: args.workspace_ids.map(id => structuredClone(counts.get(id))) };
      if (hold) await hold.promise;
      if (fail) throw Error('Counts interrupted');
      return answer;
    }
    return view(name, args);
  };
  return { ...setup, live, rows, counts, calls, fail: value => { fail = value; }, hold: value => { hold = value; } };
}

for (const route of ['workspace', 'topic']) test(`933 ${route}: arrival in folded Y updates its count/lamp and elsewhere in one commit without a list reread`, async () => {
  const { f, outline, live, counts, calls, add } = countsOutline933(route);
  await f.initialize(); await drain();
  outline.opened.set('w2', false); outline.paint();
  const y = outline.outcomes.get('w2'), node = y.li, before = outline.pages.items.map(row => [row.id, row.title]);
  const order = outline.pages.order, next = outline.pages.next;
  counts.set('w2', { id: 'w2', unread: 3, addressed: 2, build: { unread: 1, addressed: 1 }, cover_waiting: 1,
    light: { light: 'waiting', label: 'Waiting on you', short: { kind: 'asks', count: 2 }, unreadable: false } });
  calls.length = 0;
  live.emit({ kind: 'commit', seq: add?.('actor', 'delivery', 'foreign-message') ?? 2, outcomes: 'stable' }); await drain();
  assert.equal(outline.pages.loaded.get('w2').unread, 3);
  assert.equal(y.item.light.light, 'waiting');
  assert.equal(y.li.hasAttribute('data-fresh'), true, 'actual folded row paints new');
  assert.equal(y.li.hasAttribute('data-waiting'), true, 'actual folded row paints waiting');
  assert.equal(y.li, node); assert.equal(outline.isOpen('w2'), false);
  assert.deepEqual(outline.pages.items.map(row => [row.id, row.title]), before);
  assert.equal(outline.pages.order, order); assert.equal(outline.pages.next, next);
  assert.match(f.get('outline-elsewhere').children.map(child => child.textContent).join(' '), /3 new in 1 other outcome/);
  assert.equal(calls.filter(call => call.name === 'workspaces').length, 0);
  assert.equal(calls.filter(call => call.name === 'workspace_counts').length, 1);
  assert.deepEqual(calls.find(call => call.name === 'workspace_counts').args.workspace_ids, ['w1', 'w2']);
});

test('933 counts failure retains the scoped window; retry and a mark clear the count without a list read', async () => {
  const { f, outline, live, counts, calls, add, fail, changes } = countsOutline933();
  await f.initialize(); await drain();
  counts.get('w2').unread = 4; fail(true); calls.length = 0;
  await commit(live, add('actor', 'waiting', 'other-topic'));
  assert.equal(outline.pages.loaded.get('w2').unread, 0, 'failed answer publishes no counts');
  const refusedAt = changes.filter(args => args.scope.kind === 'actor' && args.cursor).at(-1).cursor.after_seq;
  fail(false); changes.length = 0; await commit(live, 20);
  assert.equal(outline.pages.loaded.get('w2').unread, 4);
  assert.equal(changes.find(args => args.scope.kind === 'actor' && args.cursor).cursor.after_seq, refusedAt);
  counts.get('w2').unread = 0;
  await commit(live, add('actor', 'mark', 'other-message'));
  assert.equal(outline.pages.loaded.get('w2').unread, 0);
  assert.equal(calls.filter(call => call.name === 'workspaces').length, 0);
});

test('933 a retired run cannot merge late counts', async () => {
  const { f, outline, counts, hold } = countsOutline933();
  await f.initialize(); await drain();
  const gate = defer(); counts.get('w2').unread = 7; hold(gate);
  const loading = outline.load(new Set(['counts'])); await drain();
  outline.begin(true); gate.resolve(); await loading;
  assert.equal(outline.pages.loaded.get('w2').unread, 0);
  hold(null);
  assert.equal(outline.handles, null);
});

test('933 bounded chunks publish atomically and reject missing, duplicate or foreign count rows', async () => {
  const { f, outline, counts, calls } = countsOutline933();
  await f.initialize(); await drain();
  f.bootstrap.limits = { page_max: 2 };
  outline.pages.loaded.set('w3', { ...outline.pages.loaded.get('w2'), id: 'w3' });
  counts.set('w3', { ...counts.get('w2'), id: 'w3' });
  for (const row of counts.values()) row.unread = 5;
  const view = f.api.view; let mode = 'failed-second';
  f.api.view = async (name, args) => {
    const answer = await view(name, args);
    if (name !== 'workspace_counts') return answer;
    if (mode === 'failed-second' && args.workspace_ids.includes('w3')) throw Error('Second chunk interrupted');
    if (mode === 'missing') answer.items.pop();
    if (mode === 'duplicate') answer.items[1] = answer.items[0];
    if (mode === 'foreign') answer.instance_id = 'foreign';
    return answer;
  };
  calls.length = 0;
  assert.equal(await outline.load(new Set(['counts'])), false);
  assert.equal(outline.pages.loaded.get('w1').unread, 0, 'successful first chunk cannot publish before the second');
  assert.deepEqual(calls.filter(call => call.name === 'workspace_counts').map(call => call.args.workspace_ids), [['w1', 'w2'], ['w3']]);
  for (mode of ['missing', 'duplicate', 'foreign']) {
    assert.equal(await outline.load(new Set(['counts'])), false, mode);
    assert.equal(outline.pages.loaded.get('w1').unread, 0, mode);
  }
  mode = 'valid';
  assert.equal(await outline.load(new Set(['counts'])), true);
  assert.deepEqual(Array.from(outline.pages.items, row => row.unread), [5, 5, 5]);
  assert.equal(calls.filter(call => call.name === 'workspaces').length, 0);
});

for (const canonicalFirst of [false,true]) test(`1249 actual app reconciles the local outer card when canonical arrival ${canonicalFirst?'precedes':'follows'} its exact receipt`,async()=>{
  const f=fixture();await f.initialize();await drain();
  Object.assign(f.bootstrap.authority,{authority_id:'a',authority_epoch:'e'});
  const editor=f.editor,session=f.registry.sessionFor(editor);
  Object.assign(editor.context,{instanceId:f.bootstrap.instance_id,actor:f.bootstrap.actor});
  f.registry.sessionFor=()=>({...session,underWay:()=>true});
  const item={id:'local1249',sendOperationId:'send1249',presentPending:true,topicId:'t1',sourceRef:{kind:'topic',id:'t1'},authority:structuredClone(f.bootstrap.authority),status:'preparing',snapshot:{body:'**Exact local words**',attachments:[]}};
  editor.submissions.push(item);f.runObservation('paintSubmittedWriting()');
  const local=f.get('messages').querySelector('[data-pending-send]');assert.ok(local);local.focus();
  const words=local.querySelector('.message-preview'),message={id:'m1249',seq:100,topic_id:'t1',author_id:editor.context.actor,author_kind:'human',body:item.snapshot.body,attachments:[]};
  const receipt={instance_id:editor.context.instanceId,operation_id:item.sendOperationId,kind:'message.send',status:'committed',recorded:true,result:{message_id:message.id,seq:100}};
  if(!canonicalFirst){item.status='confirmed';item.receipt=receipt;}
  f.views.messages.set(message.id,message);f.views.newest=100;f.paintViews('messages');await drain();
  if(canonicalFirst){item.status='confirmed';item.receipt=receipt;f.runObservation('paintSubmittedWriting()');}
  const canonical=entryIn(f,message.id);assert.ok(canonical);
  if(!canonicalFirst){assert.equal(canonical,local);assert.equal(canonical.querySelector('.message-preview'),words);}
  assert.equal(f.get('messages').querySelector('[data-pending-send]'),null);
  assert.equal(entries(f.get('messages')).filter(entry=>entry.dataset.id===message.id).length,1);
  assert.equal(f.document.activeElement,canonical);assert.equal(editor.submissions[0].snapshot.body,'**Exact local words**');
});

for (const canonicalFirst of [false,true]) for (const focused of [false,true,'button']) for (const folded of [false,true]) test(`1249 composed dossier tail and canonical move/blur (${canonicalFirst?'page':'receipt'} first, ${focused==='button'?'outside button':focused?'link focus':'outside writing'}, ${folded?'folded':'open'} parent)`,async()=>{
  const f=fixture();
  const port=Object.getPrototypeOf(f.get('messages')),closest=port.closest;
  Object.defineProperties(port,{nextElementSibling:{get(){const a=this.parent?.children??[];return a[a.indexOf(this)+1]??null;}},previousElementSibling:{get(){const a=this.parent?.children??[];return a[a.indexOf(this)-1]??null;}}});
  port.closest=function(selector){if(selector==='[data-pending-send]'){for(let at=this;at;at=at.parent)if(at.dataset?.pendingSend!==undefined)return at;return null;}return closest.call(this,selector);};
  await f.initialize();await drain();
  Object.assign(f.bootstrap.authority,{authority_id:'a',authority_epoch:'e'});
  const editor=f.editor,session=f.registry.sessionFor(editor);
  Object.assign(editor.context,{instanceId:f.bootstrap.instance_id,actor:f.bootstrap.actor});f.registry.sessionFor=()=>({...session,underWay:()=>true});
  const old=[{id:'early1249',seq:1,body:'Early source'},{id:'tail1249',seq:2,body:'Later reply',reply_to:'early1249'},
    {id:'other1249',seq:3,body:'Next dossier'}].map(item=>({...item,topic_id:'t1',author_id:'someone',acts:{folded,fold_revision:folded?1:0},stack_position:levelPosition858(item.id==='other1249'?item.id:'early1249')}));
  for(const item of old)f.views.messages.set(item.id,item);f.views.newest=3;f.views.line={seq:3};f.views.held=true;f.views.olderCursor=null;f.paintViews('messages');await drain();
  const item={id:'tail-local1249',sendOperationId:'tail-send1249',presentPending:true,topicId:'t1',sourceRef:{kind:'topic',id:'wrong'},authority:structuredClone(f.bootstrap.authority),status:'preparing',snapshot:{body:'**Frozen A** [link](https://example.test/)',reply_to:'early1249',attachments:[]}};
  editor.submissions.push(item);f.runObservation('paintSubmittedWriting()');
  const local=f.get('messages').querySelector('[data-pending-send]'),link=local.querySelector('a'),folder=entryIn(f,'early1249').closest('.reply-stack');
  assert.equal(local.parentElement,folder.querySelector(':scope > .stack-replies'),'first pending paint must use dossier tail');
  assert.equal(entryIn(f,'tail1249').nextElementSibling,local,'replying to early source appends after later canonical reply');
  assert.ok(f.get('messages').querySelector('[data-line]'),'red New line is present outside the dossier');
  f.document.documentElement.scrollHeight=5000;f.runObservation('window.scrollY=2000');local.box={top:2080,bottom:2120,height:40,left:0,right:300,width:300};
  const outside=f.get('inline-body');outside.tagName=focused==='button'?'BUTTON':'TEXTAREA';if(focused===true)link.focus();else outside.focus();
  const proto=Object.getPrototypeOf(local),insert=proto.insertBefore;let blurred=0;
  proto.insertBefore=function(node,before){const loses=local.contains(f.document.activeElement)&&node===local;const result=insert.call(this,node,before);if(node===local)node.box={top:800,bottom:840,height:40,left:0,right:300,width:300};if(loses){blurred++;f.document.activeElement=f.document.body;}return result;};
  try {
    const message={id:'confirmed-tail1249',seq:4,topic_id:'t1',author_id:editor.context.actor,author_kind:'human',reply_to:'early1249',body:item.snapshot.body,attachments:[],stack_position:levelPosition858('early1249')};
    const receipt={instance_id:editor.context.instanceId,operation_id:item.sendOperationId,kind:'message.send',status:'committed',recorded:true,result:{message_id:message.id,seq:4}};
    if(!canonicalFirst){item.status='confirmed';item.receipt=receipt;}
    f.views.messages.set(message.id,message);f.views.newest=4;f.paintViews('messages');await drain();
    if(canonicalFirst){item.status='confirmed';item.receipt=receipt;f.runObservation('paintSubmittedWriting()');}
    const canonical=entryIn(f,message.id);assert.ok(canonical);assert.equal(canonical.closest('.reply-stack'),folder);
    assert.equal(canonical.parentElement,folder.querySelector(':scope > .stack-replies'));
    assert.equal(f.get('messages').querySelector('[data-pending-send]'),null);
    assert.equal(entries(f.get('messages')).filter(entry=>entry.dataset.id===message.id).length,1);
    if(focused===true){assert.equal(f.document.activeElement===canonical||canonical.contains(f.document.activeElement),true);if(!canonicalFirst){assert.ok(blurred);assert.equal(canonical,local);assert.equal(canonical.querySelector('a'),link);}}
    else assert.equal(f.document.activeElement,outside,'confirmation must preserve outside focus');
    assert.equal(f.runObservation('window.scrollY'),2000,'adoption keeps the viewport at its reading position when the pending card moves');
  } finally {proto.insertBefore=insert;}
});

for (const change of ['unchanged','writing','navigation','access','authority','retired','canonical']) test(`1254 actual app Reader handoff keeps locally before close and fences ${change}`,async()=>{
  const f=fixture();await f.initialize();await drain();Object.assign(f.bootstrap.authority,{authority_id:'a',authority_epoch:'e'});
  const editor=f.editor,session=f.registry.sessionFor(editor);f.registry.sessionFor=()=>({...session,underWay:()=>true});Object.assign(editor.context,{instanceId:f.bootstrap.instance_id,actor:f.bootstrap.actor});
  const item={id:'reader-local1254',sendOperationId:'reader-send1254',presentPending:true,topicId:'t1',authority:structuredClone(f.bootstrap.authority),status:'preparing',snapshot:{body:'Exact A',attachments:[]}};
  editor.submissions.push(item);f.runObservation('paintSubmittedWriting()');
  const card=f.get('messages').querySelector('[data-pending-send]');assert.ok(card);
  const p={surface:'reader',editors:{reply:editor}},kept=defer();let closed=0;
  Object.assign(f.registry,{current:p,generation:1,activity(){},keepLocal:()=>kept.promise,close:EditorRegistry.prototype.close,closed(){closed++;},isCurrent:where=>where===f.registry.current&&!f.registry.pendingOpen&&!f.registry.closing});
  const version=editor.localVersion,owns=()=>editor.localVersion===version;
  const task=f.reader.callbacks.pending(p,editor,item,()=>owns()&&f.registry.current===p,owns);
  assert.equal(closed,0,'Reader cannot close before the local keep');
  if(change==='writing'){editor.draft.body='Later B';editor.localVersion++;}
  if(change==='navigation'){f.registry.generation++;f.registry.pendingOpen={};}
  if(change==='access')f.runObservation('++listAccessEpoch');
  if(change==='authority')f.registry.runtime.current={authority_id:'changed',authority_epoch:'e'};
  if(change==='retired')f.runObservation('retired = true');
  let confirmed=null;
  if(change==='canonical'){
    item.status='confirmed';item.receipt={instance_id:editor.context.instanceId,operation_id:item.sendOperationId,kind:'message.send',status:'committed',recorded:true,result:{message_id:'reader-canonical1254',seq:1}};
    f.views.messages.set('reader-canonical1254',{id:'reader-canonical1254',topic_id:'t1',seq:1,author_id:editor.context.actor,author_kind:'human',body:item.snapshot.body,attachments:[]});f.views.newest=1;f.paintViews('messages');await drain();confirmed=entryIn(f,'reader-canonical1254');assert.ok(confirmed);assert.equal(f.get('messages').querySelector('[data-pending-send]'),null);
  }
  const success=change==='unchanged'||change==='canonical';
  kept.resolve();assert.equal(await task,success);assert.equal(closed,success?1:0);
  if(success){assert.equal(f.registry.current,null);assert.equal(f.document.activeElement,confirmed??card,'a canonical arrival during local keep retains the intended focus target');}
  else {assert.equal(f.registry.current,p);if(change==='writing')assert.equal(editor.draft.body,'Later B');}
});


test('a consumed Reader swipe keeps its latch over the feed and leaves vertical scroll to the browser', () => {
  const doc = new EventTarget(), reader = { ownerDocument: doc }, feed = { ownerDocument: doc };
  const acts = [];
  const send = (surface, x, y, timeStamp) => {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaX: x, deltaY: y, deltaMode: 0 });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    doc.dispatchEvent(event);
    wheelSwipe(surface, event, () => across => acts.push([surface, across]));
    return event.defaultPrevented;
  };
  assert.equal(send(reader, -85, 0, 16), true);
  assert.equal(send(feed, 0, 12, 32), false);
  assert.equal(send(feed, 85, 0, 48), true);
  assert.deepEqual(acts, [[reader, -85]]);
  assert.equal(send(feed, 85, 0, 448), true);
  assert.deepEqual(acts, [[reader, -85], [feed, 85]]);
});

test('1429 only known eligible people supply draft names, even before team load and while freshness is dirty or stopped', () => {
  const f = fixture();
  const cynthia = { actor_id: 'p-' + '1'.repeat(32), kind: 'human', name: 'Cynthia' };
  f.views.participants = [cynthia, { ...cynthia, actor_id: f.bootstrap.actor },
    { ...cynthia, actor_id: 'off', enabled: false },
    { ...cynthia, actor_id: 'departed', outside: true, receiving: false }];
  const people = f.runObservation('whisperPeople()');
  assert.equal(people.members('another-topic').length, 0);
  assert.deepEqual(Array.from(people.members(f.topic.id), p => [p.id, p.preferName]), [[cynthia.actor_id, true]]);
  f.views.participants = [];
  f.inject({ ...f, freshness: f.fresh, outcomeMembers: [cynthia, { ...cynthia, actor_id: 'short', name_truncated: true }] });
  for (const state of ['topic', 'workspace_members', 'actors', 'availability', 'announced', 'disabled', 'stopped']) {
    Object.assign(f.fresh, { enabled: state !== 'disabled', stopped: state === 'stopped',
      hasUnclassifiedContent: () => state === 'announced', dirty: new Map([[state, 1]]) });
    assert.deepEqual(Array.from(people.members(f.topic.id), p => [p.id, p.preferName]),
      [[cynthia.actor_id, true], ['short', false]], state);
  }
});

for (const source of ['participants', 'team']) {
  test(`1429 an open cross-topic reply follows changes to the destination ${source} with wakes off`, async () => {
    const f = fixture(), doc = miniDocument(), field = doc.createElement('textarea');
    const person = { actor_id: 'p-' + '1'.repeat(32), name: 'Cynthia', kind: 'human', enabled: true };
    const topic = { ...f.topic, id: 'elsewhere', workspace_id: 'w2', dossier_wake: false, version: 2 };
    const live = stream();
    let people = [];
    f.useLive(live);
    const read = async (name, args) => {
      if (name === 'workspace_members') {
        assert.equal(args.workspace_id, 'w2');
        return { instance_id: 'fixture', items: source === 'team' ? people : [], next_cursor: null };
      }
      assert.equal(name, 'topic');
      assert.equal(args.topic_id, topic.id);
      return { instance_id: 'fixture', topic, participants: source === 'participants' ? people : [] };
    };
    const scope = await f.runObservation('scopedReplyRecipients')({ topic, participants: [] }, read, () => true);
    field.ownerDocument = doc;
    field.after = node => doc.byId('composer').append(node);
    field.focus();
    field.value = '@cy';
    field.selectionStart = field.selectionEnd = 3;
    const mentions = new MentionPick({ field, members: scope.people().members, admits: () => true });
    mentions.update();
    scope.followRecipients({ editor: {}, root: {}, input: { mentions }, paintRecipients() {}, paintChoice() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(mentions.open, false);
    people = [person];
    live.emit({ kind: 'commit' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(mentions.open, true);
    assert.equal(mentions.list.children[0].dataset.token, 'Cynthia');
    assert.equal(mentions.list.children[0].textContent, '@Cynthia');
    people = [person, { ...person, actor_id: 'p-' + '2'.repeat(32) }];
    live.emit({ kind: 'commit' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(mentions.open, false);
    assert.equal(field.value, '@cy');
  });
}

test('1526 a waiting Ask uses the current topic’s message pin and drops stale actions', () => {
  const menus = [], writes = [];
  const f = fixture(undefined, { openMessageMenu: menu => menus.push(menu),
    pinHost: { topicId: 't1', directItems: pin => [{ glyph: 'pin', act: () => writes.push([pin.kind, pin.id]) }] } });
  f.topic.kind = 'topic';
  const menuFor = f.runObservation('waitingAskMenu');
  assert.equal(menuFor('other', 'ask'), null);
  const open = menuFor('t1', 'ask');
  const anchor = { isConnected: true };
  open(anchor);
  assert.equal(menus.length, 0);
  f.runObservation('topicPins = pinHost');
  open(anchor);
  assert.equal(menus[0].items[0].label, 'Pin');
  menus[0].items[0].act();
  assert.deepEqual(writes, [['message', 'ask']]);
  open(anchor);
  f.views.messages.set('ask', { topic_id: 'other' });
  menus[1].items[0].act();
  open(anchor);
  assert.equal(menuFor('t1', 'ask'), null);
  assert.equal(menus.length, 2);
  assert.equal(writes.length, 1);
});

test('1609 cover Snooze precedes Pin and Wake now targets only the viewer’s current deadline', () => {
  const menus = [], writes = [], owner = {};
  const f = fixture(undefined, { openMessageMenu: menu => menus.push(menu), snoozeOwner: () => owner,
    openSnooze: (anchor, id, actor) => writes.push(['start', id, actor]),
    wakeAsk: (doc, actor, id, until) => writes.push(['wake', id, actor, until]),
    pinHost: { topicId: 't1', directItems: () => [{ glyph: 'pin' }] } });
  f.topic.kind = 'topic';
  const menuFor = f.runObservation('waitingAskMenu');
  const anchor = { isConnected: true };
  const show = wait => {
    menuFor('t1', 'ask', wait)(anchor);
    return menus.at(-1).items;
  };
  const wait = { ask_id: 'ask', actor_id: 'fixture-person' };
  assert.deepEqual(Array.from(show(wait), item => item.label), ['Snooze…']);
  f.runObservation('topicPins = pinHost');
  const active = show(wait);
  assert.deepEqual(Array.from(active, item => item.label), ['Snooze…', 'Pin']);
  assert.equal(active[0].glyph, 'clock');
  active[0].act();
  const sleeping = show({ ...wait, snoozed: [{ actor_id: 'fixture-person', until_ms: 1234 }] });
  assert.deepEqual(Array.from(sleeping, item => item.label), ['Wake now', 'Pin']);
  sleeping[0].act();
  assert.deepEqual(Array.from(show({ ...wait, actor_id: 'someone' }), item => item.label), ['Pin']);
  anchor.isConnected = false;
  sleeping[0].act();
  active[0].act();
  assert.deepEqual(writes, [['start', 'ask', owner], ['wake', 'ask', owner, 1234]]);
});

test('1609 Conversation cover menus offer only the recipient timer and drop stale actions', () => {
  const menus = [], writes = [];
  const f = fixture(undefined, { openMessageMenu: menu => menus.push(menu), snoozeOwner: () => ({}),
    openSnooze: (anchor, id) => writes.push(['start', id]),
    wakeAsk: (doc, actor, id, until) => writes.push(['wake', id, until]),
    pinHost: { topicId: 't1', directItems: () => assert.fail('Conversations cannot pin') } });
  f.topic.kind = 'conversation';
  f.runObservation('topicPins = pinHost');
  const menuFor = f.runObservation('waitingAskMenu'), anchor = { isConnected: true };
  const wait = { ask_id: 'ask', actor_id: 'fixture-person' };
  const sleeping = { ...wait, snoozed: [{ actor_id: wait.actor_id, until_ms: 9000 }] };
  assert.equal(menuFor('t1', 'ask', { ...wait, actor_id: 'other' }), null);
  assert.equal(menuFor('t1', 'ask'), null);
  const open = menuFor('t1', 'ask', wait);
  assert.equal(typeof open, 'function');
  open(anchor);
  menuFor('t1', 'ask', sleeping)(anchor);
  assert.deepEqual(menus.map(menu => Array.from(menu.items, row => row.label)), [['Snooze…'], ['Wake now']]);
  const pressBoth = () => menus.forEach(menu => menu.items[0].act());
  pressBoth();
  for (const key of ['archived', 'replaced_by']) {
    f.topic[key] = true;
    assert.equal(menuFor('t1', 'ask', wait), null);
    open(anchor);
    pressBoth();
    delete f.topic[key];
  }
  f.runObservation('outcomeReached = true');
  pressBoth();
  f.runObservation('outcomeReached = false; topicUnavailable = true');
  pressBoth();
  assert.equal(menus.length, 2);
  assert.deepEqual(writes, [['start', 'ask'], ['wake', 'ask', 9000]]);
});

test('1743 personal marks leave the change pass immediately, retry quietly and let visibility take the foreground', async () => {
  let at = 0;
  const jobs = new Map(), reads = [], first = defer();
  const f = fixture('https://fixture/?topic=t1', {
    performance: { now: () => at },
    setTimeout(fn, delay) { jobs.set(fn, at + delay); return fn; }, clearTimeout(fn) { jobs.delete(fn); },
  });
  const page = { instance_id: 'fixture', topic_id: f.topic.id, items: [], next_cursor: null };
  f.api.view = async (name, args, options) => {
    reads.push([name, at, options.readClass]);
    if (reads.length === 2) return first.promise;
    if (reads.length === 3) return { error: { code: 'SERVER_BUSY' } };
    return page;
  };
  const load = cause => f.runObservation("loadMarks('" + cause + "')");
  const advance = async ms => {
    at += ms;
    for (const [fn, when] of [...jobs]) if (when <= at) { jobs.delete(fn); fn(); }
    await drain();
  };
  await load('initial');
  for (let n = 0; n < 30; n++) load(n % 2 ? 'commit' : 'recorded');
  await drain();
  assert.deepEqual(reads, [['marks', 0, 'foreground'], ['marks', 0, 'background']]);
  assert.equal(await load('commit'), true);
  first.resolve(page); await advance(999);
  assert.equal(reads.length, 2);
  await advance(1); await advance(999); assert.equal(reads.length, 3);
  await advance(1);
  assert.deepEqual(reads.slice(2), [['marks', 1000, 'background'], ['marks', 2000, 'background']]);
  load('commit'); await load('visibility');
  assert.deepEqual(reads.at(-1), ['marks', 2000, 'foreground']);
  await advance(2000); assert.equal(reads.length, 5);
  load('commit'); await drain(); load('recorded');
  f.runObservation('retired = new Map()');
  await advance(2000); assert.equal(reads.length, 6);
});

test('1743 a topic without a live stream still restores marks immediately when it becomes visible', async () => {
  const f = fixture(), base = f.api.view, reads = [];
  f.api.view = async (name, args, options) => {
    if (name !== 'marks') return base(name, args, options);
    reads.push([options.openingTrigger, options.readClass]);
    return { instance_id: 'fixture', topic_id: args.topic_id, items: [], next_cursor: null };
  };
  await f.initialize(); await drain();
  assert.equal(f.runObservation('Boolean(live)'), false);
  const listeners = f.events.filter(([kind, name]) => kind === 'document-handler' && name === 'visibilitychange').map(([, , fn]) => fn);
  assert.ok(listeners.length);
  const before = reads.length;
  for (const listener of listeners) listener({ type: 'visibilitychange' });
  await drain();
  assert.deepEqual(reads.slice(before), [['visibility', 'foreground']]);
});
