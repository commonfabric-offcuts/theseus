import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { configureCoverActions, waitWords, coverSheet, coverPills, coverKey } from '../web/dossier-cover.mjs';
import { configureCoverAnswers } from '../web/cover-answers.mjs';
import { configureQuestionStates, QuestionStates } from '../web/question-state.mjs';
import { Reader } from '../web/reader.mjs';
import { clock } from '../web/times.mjs';

const mine = 'Waiting for your answer.', generic = 'Waiting for an answer.';
const context = viewer => ({ viewer, owner: 'owner', nameOf: id => id === 'owner' ? 'Casey' : 'Another reader', topicId: 'topic', rootId: 'root' });
const cover = waiting => ({ owner: 'owner', waiting, stands: null, payload: null, root_id: 'root', revision: 1 });
const wait = { text: 'Choose a date', actor_id: 'owner', ask_id: 'ask', message_id: 'ask', default: null };

for (const [name, value, ctx, expected] of [
  ['awaited reader', wait, context('owner'), mine],
  ['other reader', wait, context('other'), generic],
  ['missing viewer', wait, context(undefined), generic],
  ['missing context', wait, undefined, generic],
  ['legacy owner is the awaited reader', { default: null }, context('owner'), mine],
  ['legacy owner differs from reader', { default: null }, context('other'), generic],
  ['explicit actor overrides owner', { ...wait, actor_id: 'other' }, context('owner'), generic],
  ['both identities unknown', { default: null }, { viewer: null, owner: null }, generic],
]) test('1272 formatter: ' + name, () => assert.equal(waitWords(value, ctx), expected));

test('1272 generic note performs no identity lookup or mutation', () => {
  const reasons = [
    'No choices or default were supplied; waiting for your response.',
    'No choices were supplied; waiting for your response.',
    'The topic started waiting for your reply.',
  ];
  const reason = 'Only you know the name. Please use the wording printed on the certificate.';
  const privateWait = { ...wait, actor_id: 'private-actor', options: [], reason };
  const before = JSON.stringify(privateWait);
  assert.equal(waitWords(privateWait, { viewer: 'other', nameOf() { throw Error('unexpected identity lookup'); } }), reason);
  assert.equal(JSON.stringify(privateWait), before);
  for (const viewer of ['owner', 'other']) {
    const ctx = context(viewer);
    for (const generated of reasons) {
      const value = { ...wait, options: [], reason: generated };
      const original = JSON.stringify(value);
      assert.equal(waitWords(value, { ...ctx, nameOf() { throw Error('unexpected identity lookup'); } }),
        viewer === 'owner' ? mine : generic);
      const sheet = coverSheet(miniDocument(), cover([value]), ctx);
      assert.equal(sheet.querySelector('.cover-open-answer-reason'), null);
      assert.equal(JSON.stringify(value), original);
    }
    const value = { ...wait, options: [], reason };
    const sheet = coverSheet(miniDocument(), cover([value]), ctx);
    const note = sheet.querySelector('.cover-open-answer-reason');
    assert.equal(waitWords(value, ctx), reason);
    assert.equal(note.text, reason);
    const row = sheet.querySelector('.cover-wait');
    const question = row.querySelector('.cover-words');
    assert.ok(row.children.indexOf(question) < row.children.indexOf(note));
    if (viewer === 'owner') assert.ok(row.children.indexOf(note) < row.children.indexOf(row.querySelector('.cover-wait-reply')));
  }
});

test('1272 actual sheet and hover tooltip use the current awaited reader', () => {
  const doc = miniDocument(), value = cover([wait]), before = JSON.stringify(value);
  const reader = coverSheet(doc, value, context('owner'));
  assert.equal(reader.querySelector('.cover-wait-block-title'), null);
  assert.match(reader.querySelector('.cover-wait-reply').href, /message=ask/);
  const other = coverSheet(doc, value, context('other'));
  assert.equal(other.querySelector('.cover-note').text, generic);
  assert.equal(other.querySelector('.topic-state').text, 'Waits on Casey');
  assert.match(other.querySelector('.topic-state').href, /message=ask/);
  assert.equal(waitWords(wait, context('owner')), mine);
  assert.equal(coverPills(doc, value, context('other')).querySelector('.pill-waits').getAttribute('title'), null);
  assert.equal(JSON.stringify(value), before);
});

test('1272 choices, default and authored reason retain their exact words', () => {
  const value = { ...wait, options: ['Friday', 'Saturday'], default: 'Friday', reason: 'Already booked' };
  for (const [viewer, label] of [['owner', "If you don't answer"], ['other', "If Casey doesn't answer"], [null, "If Casey doesn't answer"]]) {
    const expected = `Options: Friday | Saturday · ${label}: Friday. · Already booked`;
    assert.equal(waitWords(value, context(viewer)), expected);
    assert.equal(coverSheet(miniDocument(), cover([value]), context(viewer)).querySelector('.cover-note').text, expected);
    const doc = miniDocument(), create = doc.createElement;
    doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
    for (const fallback of ['Friday', 'Saturday', 'Next week']) {
      const sheet = coverSheet(doc, cover([{ ...value, can_choose: true, default: fallback }]), context(viewer));
      const note = sheet.querySelector('.cover-note');
      const chips = sheet.querySelectorAll('.ask-choice-chip').filter(chip => chip.dataset.option);
      assert.deepEqual(chips.map(chip => chip.dataset.option), value.options);
      const marked = chips.find(chip => chip.text.includes('· default'));
      if (value.options.includes(fallback)) {
        assert.equal(note, null);
        assert.equal(marked?.dataset.option, fallback);
        assert.match(marked.text, /\s· default$/u);
      } else {
        assert.equal(note.text, `${label}: ${fallback}.`);
        assert.equal(marked, undefined);
      }
      assert.equal(sheet.querySelector('.ask-choice-detail').text, value.reason);
    }
  }
});

test('1272 changed viewer, legacy owner and actual awaited actor replace stale words', () => {
  const doc = miniDocument(), value = cover([{ text: 'Legacy wait', default: null }]);
  const ctx = context('owner'), first = coverSheet(doc, value, ctx);
  assert.equal(first.querySelector('.cover-wait-block-title'), null);
  const other = coverSheet(doc, value, context('other'), first);
  assert.notEqual(other, first);
  assert.equal(other.querySelector('.cover-note').text, generic);
  const moved = { ...value, owner: 'other' };
  assert.notEqual(coverKey(value, ctx), coverKey(moved, ctx));
  const next = coverSheet(doc, moved, ctx, first);
  assert.equal(next.querySelector('.cover-note').text, generic);
  const explicit = coverSheet(doc, { ...moved, waiting: [{ ...wait, actor_id: 'owner' }] }, ctx, next);
  assert.equal(explicit.querySelector('.cover-wait-block-title'), null);
  assert.match(explicit.querySelector('.cover-wait-reply').href, /message=ask/);
});

test('1272 unrelated cover revision retains the wait row and modeled focus', () => {
  const doc = miniDocument(), ctx = context('other'), value = { ...cover([wait]), stands: 'Before' };
  const root = doc.byId('root'), first = coverSheet(doc, value, ctx); root.append(first);
  const row = first.querySelector('.cover-wait'), words = row.querySelector('.cover-words'); words.focus();
  assert.equal(row.querySelector('.cover-note').text, generic);
  const next = coverSheet(doc, { ...value, stands: 'After', revision: 2 }, ctx, first);
  assert.equal(next, first);
  assert.equal(next.querySelector('.cover-wait'), row);
  assert.equal(doc.activeElement, words);
});

for (const state of ['resolved', 'withdrawn', 'superseded']) test('1272 ' + state + ' wait stays absent after an older cover read', t => {
  const states = new QuestionStates(); configureQuestionStates(states); t.after(() => configureQuestionStates(null));
  const doc = miniDocument(), value = cover([wait]);
  assert.equal(coverSheet(doc, value, context('other')).querySelectorAll('.cover-wait').length, 1);
  states.learn('ask', { state, waiting_on: [], may_resolve: false });
  assert.equal(coverSheet(doc, value, context('other')).querySelectorAll('.cover-wait').length, 0);
  assert.equal(coverPills(doc, value, context('other')), null);
});

test('1272 answer button click and keyboard isolation keep current identity/revision', async t => {
  const sent = [], doc = miniDocument();
  configureCoverAnswers(() => ({ reactions: { answer: async (message, answer) => sent.push({ message, answer }) }, changed() {} }));
  t.after(() => configureCoverAnswers(null));
  const value = cover([{ ...wait, revision: 1, go_ahead: true, answer_revision: 7 }]);
  const sheet = coverSheet(doc, value, context('owner')), button = sheet.querySelector('.cover-answer');
  let stopped = 0; button.onkeydown({ stopPropagation() { stopped++; } }); assert.equal(stopped, 1);
  await button.onclick({ stopPropagation() { stopped++; } });
  assert.equal(sent[0].message.id, 'ask'); assert.equal(sent[0].message.revision, 1);
  assert.equal(sent[0].message.reactions.answer_revision, 7); assert.equal(sent[0].answer, 'yes');
  const updated = { ...value, waiting: [{ ...value.waiting[0], answer_revision: 8 }] };
  const next = coverSheet(doc, updated, context('owner'), sheet);
  assert.notEqual(next.querySelector('.cover-answer'), button);
  await next.querySelectorAll('.cover-answer')[1].onclick({ stopPropagation() {} });
  assert.equal(sent[1].message.reactions.answer_revision, 8); assert.equal(sent[1].answer, 'no');
  assert.equal(coverSheet(doc, updated, context('other')).querySelectorAll('.cover-answer').length, 0);
});

test('an edited go-ahead wait links to the current Ask instead of answering from its earlier summary', () => {
  const value = cover([{ ...wait, revision: 2, go_ahead: true, go_ahead_changed: true }]);
  for (const readOnly of [false, true]) {
    const sheet = coverSheet(miniDocument(), value, { ...context('owner'), readOnly });
    assert.equal(sheet.querySelectorAll('.cover-answer').length, 0);
    const [review, ...others] = sheet.querySelectorAll('.answer-in-conversation');
    assert.equal(review.text, 'Review edited Ask');
    assert.match(review.href, /message=ask/);
    assert.deepEqual(others, []);
  }
});

test('1272 actual Reader cover paint follows reader changes and keeps its opened dossier', t => {
  const doc = miniDocument(), previous = globalThis.document; globalThis.document = doc;
  t.after(() => { globalThis.document = previous; });
  const host = doc.byId('reader-cover'), line = doc.byId('reader-cover-line'); host.append(line);
  let viewer = 'owner';
  const reader = Object.assign(Object.create(Reader.prototype), { $: id => doc.byId(id), callbacks: {
    actor: () => viewer, actorName: id => id, dossierCover: () => ({ cover: cover([wait]), rootId: 'root', topicId: 'topic' }),
  } });
  const source = { source_ref: { kind: 'message', id: 'root' } };
  reader.paintCover(source); host.open = true;
  assert.equal(host.querySelector('.cover-wait-block-title'), null);
  viewer = 'other'; reader.paintCover(source);
  assert.equal(host.querySelector('.cover-note').text, generic);
  assert.equal(host.open, true);
  assert.equal(line.querySelector('.reader-cover-words').text, 'Something waits on owner');
});


for (const kind of ['go-ahead', 'preview']) {
  test(`736 a committed ${kind} stays out of a stale cover after its receipt`, async t => {
    const doc = miniDocument(), ctx = context('owner');
    const originalTimer = clock.setTimeout;
    let expire;
    clock.setTimeout = (callback, ms) => {
      assert.equal(ms, 3000);
      expire = callback;
    };
    const ask = { ...wait, revision: 1, go_ahead: true, answer_revision: 0 };
    const payload = { kind: 'preview', text: 'Workshop handout', message_id: 'preview' };
    configureCoverAnswers(() => ({ reactions: { answer: async () => ({ status: 'committed' }) }, changed() {} }));
    configureCoverActions({ accept: async () => true });
    t.after(() => {
      clock.setTimeout = originalTimer;
      configureCoverActions(null);
      configureCoverAnswers(null);
    });

    const initial = kind === 'preview' ? { ...cover([]), payload } : cover([ask]);
    const sheet = coverSheet(doc, initial, ctx);
    doc.byId('root').append(sheet);
    if (kind === 'preview') {
      assert.ok(sheet.querySelector('.cover-reader-waits').querySelector('.cover-payload'));
      assert.equal(sheet.querySelector('.cover-deep-body').querySelector('.cover-payload'), null);
    }
    const button = sheet.querySelector('.cover-answer');
    await button.onclick({ stopPropagation() {} });
    assert.match(sheet.querySelector('.cover-wait-receipt').text, /✓ (Go ahead|Accepted) · You · just now/);
    assert.equal(sheet.querySelector('.cover-wait-block-title'), null);

    // No cover read has returned yet. Another paint with the old projection
    // must not offer the same action again between receipt expiry and refresh.
    expire();
    assert.equal(sheet.querySelector('.cover-reader-waits'), null);
    assert.equal(sheet.querySelector('.cover-answer'), null);
    coverSheet(doc, { ...initial, stands: 'The same wait came back on a cover read.' }, ctx, sheet);
    assert.equal(sheet.querySelector('.cover-reader-waits'), null);

    const recorded = kind === 'preview'
      ? { ...initial, payload: { ...payload, done: { how: 'thumb', by: 'owner', at_ms: 12 } } }
      : cover([]);
    coverSheet(doc, recorded, ctx, sheet);
    assert.equal(sheet.querySelector('.cover-reader-waits'), null);

    // Core can show new work on the same source after the answer is removed.
    coverSheet(doc, initial, ctx, sheet);
    assert.equal(sheet.querySelector('.cover-wait-block-title'), null);
    assert.ok(sheet.querySelector('.cover-answer'));
  });
}
