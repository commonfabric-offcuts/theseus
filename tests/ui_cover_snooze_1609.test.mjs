import assert from 'node:assert/strict';
import test from 'node:test';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { copyOfCover, coverPills, coverSheet } from '../web/dossier-cover.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const ask = { text: 'Which trail?', ask_id: 'ask', actor_id: 'reader', revision: 1 };
const choice = { ...ask, options: ['North', 'South'], default: 'North', can_choose: true };
const timer = { actor_id: 'reader', until_ms: new Date(2026, 11, 22, 16, 40).getTime() };

function fixture() {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const context = { viewer: 'reader', nameOf: id => id === 'reader' ? 'Drew' : id, topicId: 'trail', rootId: 'root',
    choices: new AskChoices({}), answerWait: () => {} };
  const cover = waiting => ({ owner: 'reader', by: 'guide', waiting });
  return {
    sheet: (row, extra = {}, previous = null) => coverSheet(doc, cover([row]), { ...context, ...extra }, previous),
    pills: waiting => coverPills(doc, cover(waiting), context),
  };
}

test('1609 each open Ask offers one Snooze after its answer controls, compact pills offer none', () => {
  const { sheet, pills } = fixture();
  for (const row of [choice, ask, { ...ask, go_ahead: true, answer_revision: 0 }]) {
    const block = sheet(row).querySelector('.cover-reader-wait');
    assert.equal(block.querySelectorAll('.ask-snooze').length, 1);
    assert.ok(block.text.indexOf('Snooze') > block.text.indexOf(row.go_ahead ? 'Go ahead' : 'Reply'));
    assert.equal(pills([row]).querySelector('.ask-snooze'), null);
  }
});

test('1609 read-only, unlinked, met, other-reader and agent waits lack the Snooze action', () => {
  const { sheet } = fixture();
  for (const row of [{ ...choice, met: true }, { ...ask, ask_id: undefined }, { ...ask, actor_id: 'other' }])
    assert.equal(sheet(row).querySelector('.ask-snooze'), null);
  assert.equal(sheet(choice, { readOnly: true }).querySelector('.ask-snooze'), null);
  assert.equal(sheet(choice, { choices: new AskChoices({ human: false }) }).querySelector('.ask-snooze'), null);
});

test('1609 active timers mute the retained row, explain the wait to each reader and leave counts until wake', () => {
  const { sheet, pills } = fixture();
  const delayed = { ...choice, snoozed: [timer] };
  const painted = sheet(delayed, {}, sheet(choice));
  const row = painted.querySelector('.cover-reader-wait');
  assert.ok(row.classList.contains('cover-wait-snoozed'));
  assert.equal(row.querySelector('.ask-snooze-line').textContent, 'You snoozed this until Tue 4:40 PM');
  assert.equal(sheet(delayed, { viewer: 'other' }).querySelector('.ask-snooze-line').textContent,
    'Drew snoozed this until Tue 4:40 PM · not waiting on them until then');
  assert.equal(pills([delayed]).querySelector('.pill-waits'), null);
  assert.equal(pills([delayed, { ...ask, ask_id: 'open' }]).querySelector('.pill-waits').text, 'waits on you');
  const awake = sheet(choice, {}, painted);
  assert.equal(awake.querySelector('.cover-wait-snoozed'), null);
  assert.equal(awake.querySelector('.ask-snooze-line'), null);
  assert.ok(pills([choice]).querySelector('.pill-waits'));
});

test('1609 Deep dive and copied text keep the right status for another reader through snooze and wake', () => {
  for (const question of [choice, ask, { ...ask, go_ahead: true }]) {
    const { sheet } = fixture(), viewer = { viewer: 'other' };
    const initial = sheet(question, viewer);
    const source = initial.querySelector('.topic-state').href;
    assert.match(source, /message=ask/);
    const asleep = sheet({ ...question, snoozed: [timer] }, viewer, initial);
    const row = asleep.querySelector('.cover-wait'), label = row.querySelector('.topic-state');
    assert.equal(label.textContent, 'Snoozed by Drew');
    assert.equal(label.href, source);
    assert.notEqual(label.dataset.state, 'waiting');
    assert.equal(label.querySelector('svg').getAttribute('data-glyph'), 'clock');
    assert.ok(row.classList.contains('cover-wait-snoozed'));
    assert.match(row.text, /Which trail\?/);
    assert.match(row.text, /Drew snoozed this until Tue 4:40 PM · not waiting on them until then/);
    assert.doesNotMatch(row.text, /Waits on|Waiting for an answer/);
    assert.match(copyOfCover(asleep)(), /Snoozed by Drew: Which trail\?/);
    const awake = sheet(question, viewer, asleep);
    const restored = awake.querySelector('.cover-wait');
    assert.equal(restored.querySelector('.topic-state').textContent, 'Waits on Drew');
    assert.equal(restored.querySelector('.topic-state').href, source);
    assert.equal(restored.querySelector('.topic-state').dataset.state, 'waiting');
    assert.equal(restored.querySelector('.topic-state').querySelector('svg'), null);
    assert.ok(!restored.classList.contains('cover-wait-snoozed'));
    assert.equal(restored.querySelector('.ask-snooze-line'), null);
    assert.match(copyOfCover(awake)(), /Waits on Drew: Which trail\?/);
  }
});
