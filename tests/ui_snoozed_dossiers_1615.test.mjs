import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDossierListRow, paintDossierListRow } from '../web/dossier-list-row.mjs';
import { clock } from '../web/times.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const at = (day, hour = 16, minute = 40) => new Date(2026, 11, day, hour, minute).getTime();

function fixture(t) {
  t.mock.method(clock, 'now', () => at(21, 10));
  const doc = miniDocument();
  const controls = makeDossierListRow(doc, 'button', { folder: true });
  controls.mark.ownerDocument = doc;
  const paint = fields => paintDossierListRow(controls, {
    title: 'Exhibition dates', stage: 'Snoozed', unread: 2, waits: false, ...fields,
  }, false, { singleDossier: true });
  return { ...controls, paint };
}

for (const [day, visible, spoken] of [
  [21, '4:40 PM', '4:40 PM'],
  [22, 'Tue 4:40 PM', 'Tuesday 4:40 PM'],
  [27, 'Sun 4:40 PM', 'Sunday 4:40 PM'],
  [28, 'Dec 28', 'December 28'],
  [30, 'Dec 30', 'December 30'],
]) test('a snoozed folder shows ' + visible + ' without a waiting badge or a clock icon', t => {
  const row = fixture(t);
  row.paint({ kind: 'Question', snoozed_until_ms: at(day) });
  assert.equal(row.detail.textContent, 'Question · Snoozed · ' + visible);
  assert.equal(row.detail.childElementCount, 0);
  assert.ok(row.button.getAttribute('aria-label').includes('Question · Snoozed until ' + spoken));
  assert.equal(row.mark.dataset.state, 'new');
  assert.equal(row.mark.getAttribute('data-snoozed'), '');
  assert.equal(row.unread.textContent, '');
  assert.equal(row.unread.dataset.signal, 'new');
});

test('reading a snoozed dossier clears only the unread mark and a new reply restores it', t => {
  const row = fixture(t);
  for (const unread of [2, 0, 1]) {
    row.paint({ unread, snoozed_until_ms: at(21) });
    assert.equal(row.mark.dataset.state, unread ? 'new' : 'read');
    assert.equal(row.unread.dataset.signal, unread ? 'new' : '');
    assert.equal(row.unread.textContent, '');
    assert.equal(row.button.getAttribute('aria-label').includes(' new'), Boolean(unread));
    assert.equal(row.detail.textContent, 'Snoozed · 4:40 PM');
  }
});

test('uncovered and closed dossier labels update in place as a clock wakes and returns', t => {
  const row = fixture(t);
  for (let i = 0; i < 2; i++) {
    row.paint({ snoozed_until_ms: at(21) });
    assert.equal(row.detail.textContent, 'Snoozed · 4:40 PM');
    row.paint({ kept: true, kind: 'Question', snoozed_until_ms: at(22) });
    assert.equal(row.detail.textContent, 'closed · Question · Snoozed · Tue 4:40 PM');
    assert.ok(row.button.getAttribute('aria-label').endsWith('Snoozed until Tuesday 4:40 PM, closed'));
    row.paint({ stage: 'Waiting on you', kind: 'Question', waits: true, wait_counts: { questions: 1, to_accept: 0 } });
    assert.equal(row.detail.textContent, 'Question · Waiting on you');
    assert.equal(row.mark.dataset.state, 'waiting');
    assert.equal(row.mark.getAttribute('data-snoozed'), null);
    assert.equal(row.unread.textContent, '1');
    assert.doesNotMatch(row.button.getAttribute('aria-label'), /Snoozed/);
  }
});

test('only the Snoozed stage consumes a wake time', t => {
  const row = fixture(t);
  row.paint({ unread: 0, snoozed_until_ms: at(22), kind: 'Question' });
  assert.equal(row.mark.dataset.state, 'read');
  assert.equal(row.mark.getAttribute('data-snoozed'), '');
  for (const stage of ['Live · Release 7', 'Checking', 'Waiting']) {
    row.paint({ stage, snoozed_until_ms: at(22) });
    assert.equal(row.mark.getAttribute('data-snoozed'), null);
    assert.equal(row.detail.textContent, stage);
    assert.doesNotMatch(row.button.getAttribute('aria-label'), /Snoozed|Tuesday/);
  }
});
