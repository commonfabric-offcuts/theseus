import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

function panel(age = 0) {
  const doc = escapeDocument(), sent = [], timers = new Map();
  const item = { root_id: 'root', topic_id: 'topic', title: 'Posters', topic_title: 'Workshop',
    wait: { kind: 'ask', message_id: 'ask', ask_id: 'ask', author_id: 'artist', actor_id: 'reader',
      text: 'Collect the posters?', sent_ms: Date.now() - age, can_thumb: true, ask_context: { revision: 1 } } };
  const source = { source_ref: { kind: 'message', id: 'ask' }, topic_id: 'topic', author: 'artist',
    author_kind: 'human', revision: 1, intent: 'ask', addressees: ['reader'], body: item.wait.text,
    question: { state: 'waiting', waiting_on: ['reader'], can_answer_by_reply: true }, reactions: { thumb_revision: 2 } };
  const fy = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, reader: 'reader', nameOf: () => 'Lee', colorOf: () => null, available: () => true,
    rows: new Map(), readRows: new Map([['root', 'topic']]), count: 1, now: Date.now,
    listeners: new AbortController(), motion: { matches: false }, win: {
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    },
    paint() {}, refresh() {}, sourceChanged() {}, readSource: async () => source, sourceReads: new Map(),
    thumbAsk: async (id, revision, thumbRevision, on) => {
      sent.push({ id, revision, thumbRevision, on });
      return { message_id: id, thumbed: on, answered: on, thumb_revision: thumbRevision + 1, changed: true };
    },
  });
  const row = fy.drawRow(item);
  fy.rows.set('root', row);
  doc.body.append(row.element);
  const draw = (record = source) => fy.paintResources(row, [], record);
  const done = () => row.element.querySelector('.for-you-done');
  return { fy, item, source, sent, timers, row, draw, done };
}

test('Done follows Reply only for a current, replyable plain ask from another person', () => {
  const { source, item, row, draw, done } = panel();
  assert.equal(done(), null);
  for (const extra of [
    { author_kind: 'agent' }, { author_kind: undefined }, { author: 'other' }, { go_ahead: true },
    { question: null }, { question: { ...source.question, can_answer_by_reply: false } },
    { question: { ...source.question, waiting_on: ['someone'] } }, { addressees: ['someone'] },
    { question: { ...source.question, archived: true } }, { withheld: true },
    { source_ref: { kind: 'message', id: 'other' } }, { topic_id: 'other' },
    { withdrawal: {} }, { removal: {} }, { revision: 2 }, { intent: 'tell' },
    { question: { ...source.question, choice_rows: [{ actor_id: 'reader', options: ['Yes', 'No'] }] } },
  ]) {
    draw({ ...source, ...extra });
    assert.equal(done(), null, JSON.stringify(extra));
  }
  for (const extra of [{ options: ['Yes', 'No'] }, { kind: 'preview' }, { go_ahead: true },
    { actor_id: 'someone' }, { can_thumb: false }]) {
    const original = row.item.wait;
    row.item.wait = { ...item.wait, ...extra };
    draw();
    assert.equal(done(), null);
    row.item.wait = original;
  }
  draw();
  draw();
  assert.equal(row.replyButton.nextElementSibling?.textContent, '✓ Done');
  assert.ok(done().classList.contains('ask-choice-chip'));
  assert.equal(row.element.querySelectorAll('.for-you-done').length, 1);
  assert.ok(row.element.querySelector('.for-you-check-corner'));
  draw(null);
  assert.equal(done(), null, 'editing invalidates the displayed action until the new source is known');
});

test('on an older plain ask, Done stays between Reply and Still needed?', () => {
  const { row, draw, done } = panel(25 * 3600000);
  draw();
  assert.equal(row.replyButton.nextElementSibling, done());
  assert.equal(done().nextElementSibling.textContent, 'Still needed?');
});

test('one press settles once and Undo targets only the revision that Done wrote', async () => {
  const { source, draw, done, sent, row, fy, timers } = panel();
  draw();
  const button = done();
  await Promise.all([button.onclick(), button.onclick()]);
  assert.deepEqual(sent, [{ id: 'ask', revision: 1, thumbRevision: 2, on: true }]);
  assert.equal(fy.count, 0);
  assert.match(row.element.text, /Done · 👍 on Lee's message · Undo/);
  assert.ok([...timers.values()].some(ms => ms >= 5000));
  source.reactions.thumb_revision = 5;
  const undo = row.element.querySelector('.for-you-undo');
  await Promise.all([undo.onclick(), undo.onclick()]);
  assert.deepEqual(sent.slice(1), [{ id: 'ask', revision: 1, thumbRevision: 3, on: false }]);
  assert.equal(row.restoring, true);
  assert.equal(row.element.querySelector('.for-you-result').textContent, 'Thumb removed');
  assert.equal(timers.size, 0, 'keep the receipt in place until a fresh list arrives');
});

test('an unsuccessful Undo keeps the receipt and retries against the original thumb only', async () => {
  const { fy, draw, done, row, timers } = panel();
  const attempts = [], notices = [];
  fy.notice = error => notices.push(error.message);
  draw();
  await done().onclick();
  fy.thumbAsk = async (_id, _revision, thumbRevision) => {
    attempts.push(thumbRevision);
    throw Error('Thumb changed');
  };
  const undo = row.element.querySelector('.for-you-undo');
  await undo.onclick();
  await undo.onclick();
  assert.deepEqual(notices, ['Thumb changed', 'Thumb changed']);
  assert.deepEqual(attempts, [3, 3]);
  assert.equal(row.result, true);
  assert.equal(fy.count, 0);
  assert.equal([...timers.values()].filter(ms => ms >= 5000).length, 1);
});

test('revalidate before sending and never show success for an unconfirmed answer', async () => {
  for (const change of ['edit', 'answered', 'not saved', 'not answered', 'draft']) {
    const { source, row, fy, draw, done, sent } = panel();
    draw();
    if (change === 'edit') fy.readSource = async () => ({ ...source, revision: 2, edited_ms: Date.now() });
    if (change === 'answered') fy.readSource = async () => ({ ...source, question: null });
    if (change === 'not saved') fy.thumbAsk = async () => { throw Error('Try again'); };
    if (change === 'not answered') fy.thumbAsk = async () => ({ thumbed: true, answered: false });
    if (change === 'draft') fy.keepRowReply = async () => false;
    await done().onclick();
    assert.equal(sent.length, 0);
    assert.equal(row.result, false);
    assert.equal(row.actions.inert, false);
    assert.equal(fy.count, 1);
    if (change !== 'draft') assert.ok(row.status.textContent);
  }
});
