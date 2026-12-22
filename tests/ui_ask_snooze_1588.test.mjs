import assert from 'node:assert/strict';
import test from 'node:test';
import { AskChoices, paintChoiceRows, snoozeOwner } from '../web/ask-choice-controls.mjs';
import { canSnooze, openSnooze, pickTime, presets, retireReplacedTimers, sendTimer, snoozeTime, wakeAsk, wakeWords } from '../web/ask-snooze.mjs';
import { paintSnoozed } from '../web/for-you-snoozed.mjs';
import { ForYouArrivals } from '../web/for-you-arrivals.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { SheetDossierReply } from '../web/sheet-dossier-reply.mjs';
import { SheetDossier } from '../web/sheet-dossier.mjs';
import { configureQuestionStates, QuestionStates, questionPill } from '../web/question-state.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';
import { cardPaletteParts } from '../web/message-palette.mjs';

const at = (day, hour, minutes = 0) => new Date(2026, 11, day, hour, minutes).getTime();
test('1588 presets use the local calendar, including the 5 PM and Monday cutoffs', () => {
  const before = presets(at(21, 16, 59));
  assert.deepEqual(before[0], ['In 1 hour', at(21, 17, 59), '5:59 PM']);
  assert.deepEqual(before[1], ['This evening', at(21, 18), '6 PM']);
  assert.deepEqual(before[2], ['Tomorrow', at(22, 9), 'Tue 9 AM']);
  assert.deepEqual(before[3], ['Next Monday', at(28, 9), 'Mon Dec 28, 9 AM']);
  for (let day = 21; day <= 27; day++) {
    const after = presets(at(day, 17));
    assert.equal(after[1][0], 'Tomorrow evening');
    assert.equal(after[1][1], at(day + 1, 18));
    assert.equal(after[3][0], day < 25 ? 'Next Monday' : 'Monday');
    assert.equal(after[3][1], at(28, 9));
  }
  assert.equal(presets(at(31, 23, 30))[0][1], at(32, 0, 30));
});

test('1588 custom deadlines refuse rollover, invalid, past and overlong dates and preview the selected minute', () => {
  const now = at(21, 15);
  for (const day of ['', '2026-02-30', '2026-12-21', '2027-12-22']) assert.ok(pickTime(day, '15:00', now).error);
  assert.ok(pickTime('2026-12-24', '', now).error);
  assert.ok(pickTime('2026-12-21', '14:59', now).error);
  assert.equal(pickTime('2027-12-21', '15:00', now).until, now + 365 * 86400000);
  assert.ok(pickTime('2027-12-21', '15:01', now).error);
  assert.deepEqual(pickTime('2026-12-23', '09:00', now),
    { until: at(23, 9), preview: 'Wed Dec 23, 9:00 AM · in 1 day, 18 hours' });
  assert.equal(snoozeTime(at(22, 9, 30)), 'Tue 9:30 AM');
  assert.equal(snoozeTime(at(22, 9, 30), at(22, 8)), '9:30 AM');
  assert.equal(snoozeTime(at(22, 0), at(21, 23, 59)), 'Tue 12 AM');
  assert.equal(snoozeTime(at(29, 9), at(22, 8)), 'Tue 9 AM');
});

test('1588 local 9 AM across daylight changes differs from adding 24 hours', t => {
  const tz = process.env.TZ;
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  process.env.TZ = 'America/Los_Angeles';
  const now = new Date(2026, 2, 7, 9).getTime();
  assert.equal(presets(now)[2][1] - now, 23 * 3600000);
  assert.ok(pickTime('2026-03-08', '02:30', now).error);
  const autumn = new Date(2026, 9, 31, 9).getTime();
  assert.equal(presets(autumn)[2][1] - autumn, 25 * 3600000);
});

test('1588 only a waiting reader can snooze, and badges retain the other readers', () => {
  const doc = escapeDocument();
  const question = { state: 'waiting', waiting_on: ['Lee', 'Sam'], snoozed: [{ actor_id: 'Sam', until_ms: at(22, 9) }] };
  assert.equal(snoozeOwner(new AskChoices({ human: false })), null);
  assert.equal(canSnooze(question, 'Lee'), true);
  assert.equal(canSnooze(question, 'Mia'), false);
  assert.equal(canSnooze({ ...question, archived: true }, 'Lee'), false);
  assert.equal(canSnooze({ ...question, state: 'resolved' }, 'Lee'), false);
  assert.equal(questionPill(doc, { question }).textContent, 'Waiting on Lee · Snoozed by Sam · Tue 9 AM');
  for (const reader of [true, false]) {
    const snooze = { label: 'Snooze', glyph: 'clock' };
    assert.ok(cardPaletteParts([snooze], { reader }).sections.flat().includes(snooze));
  }
});

test('1588 personal wording follows the signed-in reader id even for readers with the same name', () => {
  const doc = escapeDocument(), host = doc.createElement('section');
  const ask = { id: 'a', question: { state: 'waiting', waiting_on: ['first', 'second'], snoozed: [
    { actor_id: 'first', until_ms: at(22, 9) }, { actor_id: 'second', until_ms: at(23, 15) },
  ] } };
  const render = (viewer, name = 'Dana') => {
    const context = { viewer, nameOf: () => name, readOnly: true };
    paintChoiceRows(host, [], context, { ask });
    return [questionPill(doc, ask, context).textContent,
      ...Array.from(host.querySelectorAll('.ask-snooze-line'), node => node.textContent)];
  };
  const first = 'Dana snoozed this until Tue 9 AM · not waiting on them until then';
  const second = 'Dana snoozed this until Wed 3 PM · not waiting on them until then';
  assert.equal(render('asker', 'Tony')[1], 'Tony snoozed this until Tue 9 AM · not waiting on them until then');
  assert.deepEqual(render('first'), ['Snoozed · Tue 9 AM · Snoozed by Dana · Wed 3 PM',
    'You snoozed this until Tue 9 AM', second]);
  assert.deepEqual(render('second'), ['Snoozed by Dana · Tue 9 AM · Snoozed · Wed 3 PM',
    first, 'You snoozed this until Wed 3 PM']);
  assert.deepEqual(render('asker'), ['Snoozed by Dana · Tue 9 AM · Snoozed by Dana · Wed 3 PM', first, second]);
});

test('1588 a wake is a fresh arrival despite its original send time and is announced once', () => {
  const arrivals = new ForYouArrivals({ defaultView: {} }, { matches: true }, 'me');
  const other = { root_id: 'b', topic_id: 't', wait: { sent_ms: at(21, 17) } };
  arrivals.observe([other], new Map(), { baseline: true, complete: true });
  const snooze = { until_ms: at(22, 9), woke_ms: at(22, 9, 1) };
  const first = { root_id: 'a', topic_id: 't', wait: { sent_ms: at(21, 12), snooze } };
  assert.equal(wakeWords(snooze), 'Snoozed until 9 AM · back now');
  arrivals.observe([first, other], new Map([['b', 't']]), { complete: true });
  assert.deepEqual(arrivals.rootsFor('t'), ['a']);
  arrivals.pending.clear();
  arrivals.observe([first, other], new Map([['a', 't'], ['b', 't']]), { complete: true });
  assert.deepEqual(arrivals.rootsFor('t'), []);
});

test('1588 the fold displays the authoritative total even if only one preview fits and resets when empty', () => {
  const doc = escapeDocument(), host = doc.createElement('section');
  const rows = { count: 61, items: [{ message_id: 'a', asked_by: 'Mia', line: '**Which day?**',
    topic_title: 'Calendar', until_ms: at(22, 9) }] };
  const render = result => paintSnoozed(host, result, id => id, 'local', () => true);
  render(rows);
  assert.equal(host.querySelector('.for-you-group button').textContent, 'Snoozed · 61');
  assert.equal(host.querySelectorAll('.snoozed-row').length, 1);
  assert.equal(host.querySelector('strong').textContent, 'Mia: Which day?');
  const fold = host.querySelector('button');
  fold.onclick();
  render(rows);
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  render({ count: 0, items: [] });
  assert.equal(host.hidden, true);
});

test('1588 a lost or mismatched receipt retries the exact timer, and a later wake has its own operation', async () => {
  const requests = [];
  let refreshes = 0;
  const authority = { authority_id: 'test', authority_epoch: 4 };
  const owner = new AskChoices({ instanceId: 'instance', authority: () => authority, refresh: () => refreshes++,
    api: { command: async req => {
      requests.push(req);
      if (requests.length === 1) throw Error('lost');
      const result = { message_id: requests.length === 2 ? 'wrong' : 'ask', ...req.args };
      return { ...req, result, recorded: true, status: 'committed' };
    } } });
  const until = at(23, 9);
  await assert.rejects(sendTimer(owner, 'ask', until), /lost/);
  await assert.rejects(sendTimer(owner, 'ask', until), /confirm/);
  assert.equal(refreshes, 0);
  await Promise.all([sendTimer(owner, 'ask', until), sendTimer(owner, 'ask', until)]);
  assert.equal(refreshes, 1);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[1], requests[2]);
  assert.deepEqual(requests[0].expected, { authority });
  await sendTimer(owner, 'ask', until, true);
  await sendTimer(owner, 'ask', until + 60000);
  await sendTimer(owner, 'ask', until + 60000, true);
  assert.deepEqual(requests[3].args, { if_until_ms: until });
  assert.equal(requests[3].kind, 'ask.unsnooze');
  assert.equal(new Set(requests.map(req => req.operation_id)).size, 4);
  assert.equal(refreshes, 4);
});

test('1588 failed wake retries the same request only until a recorded refusal refreshes the row', async t => {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const requests = [];
  let refreshes = 0;
  const owner = new AskChoices({ instanceId: 'is', authority: () => ({ authority_id: 'test', authority_epoch: 4 }),
    refresh: () => refreshes++, api: { command: async req => {
      requests.push(req);
      if (requests.length === 1) throw Error('Offline');
      return { ...req, status: 'refused', recorded: true, error: { message: 'Already resolved' } };
    } } });
  await wakeAsk(doc, owner, 'ask', at(22, 9));
  const notice = () => doc.body.querySelector('.kept-dossier-toast');
  assert.equal(notice().dataset.tone, 'trouble');
  assert.equal(refreshes, 0);
  const retry = notice().querySelector('button');
  assert.equal(retry.textContent, 'Retry');
  await retry.onclick();
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.deepEqual(requests[1].args, { if_until_ms: at(22, 9) });
  assert.equal(refreshes, 1);
  assert.equal(notice().dataset.tone, 'trouble');
  assert.equal(notice().querySelector('button'), null);
  assert.equal(notice().querySelector('span').textContent, 'Already resolved');
});

test('1588 only a known different deadline retires an unconfirmed Retry', async t => {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const owner = { current: () => true, review: async () => { throw Error('Offline'); } };
  await wakeAsk(doc, owner, 'ask', at(22, 9));
  const retry = () => doc.body.querySelector('button');
  retireReplacedTimers(owner, []);
  retireReplacedTimers(owner, [{ message_id: 'ask', until_ms: at(22, 9) }]);
  assert.equal(retry().textContent, 'Retry');
  retireReplacedTimers(owner, [{ message_id: 'ask', until_ms: at(22, 18) }]);
  assert.equal(retry(), null);
});

test('1588 a resolved Ask in a pop-out drops snooze state even if the source still says waiting', t => {
  const doc = escapeDocument(), card = doc.createElement('article');
  const states = new QuestionStates();
  configureQuestionStates(states);
  t.after(() => configureQuestionStates(null));
  states.learn('ask', { state: 'resolved', waiting_on: [], choice_rows: [{ actor_id: 'viewer', options: [] }] });
  const item = { id: 'ask', topic_id: 'topic', intent: 'ask', body: 'When?', question: { state: 'waiting',
    archived: false, waiting_on: ['viewer'], snoozed: [{ actor_id: 'viewer', until_ms: at(22, 9) }] } };
  const sheet = { document: doc, bootstrap: { actor: 'viewer' }, goAheadAvailable: () => false, askChoices: new AskChoices({}) };
  SheetDossier.prototype.addDetails.call(sheet, card, item, 'root');
  assert.ok(card.querySelector('.sheet-dossier-choices'));
  assert.equal(card.querySelector('.ask-snooze-line'), null);
  assert.equal(card.querySelector('.ask-snooze'), null);
});

test('1588 a snooze that fails after the menu closes still reports trouble', async t => {
  const doc = escapeDocument(), create = doc.createElement, find = doc.querySelector;
  doc.querySelector = selector => selector === 'dialog:modal' ? null : find(selector);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  doc.createElement = tag => {
    const node = create(tag);
    if (tag === 'dialog') {
      node.showModal = () => { node.open = true; };
      node.close = () => { node.open = false; node.onclose(); };
    }
    return node;
  };
  let reject;
  const request = new Promise((_, fail) => { reject = fail; });
  openSnooze(doc.createElement('button'), 'ask', { current: () => true, review: () => request });
  const dialog = doc.querySelector('.ask-snooze-menu');
  const saving = dialog.querySelector('button').onclick();
  dialog.close();
  reject(Error('Offline'));
  await saving;
  const notice = doc.querySelector('.kept-dossier-toast');
  assert.equal(notice.dataset.tone, 'trouble');
  assert.equal(notice.querySelector('span').textContent, 'Offline');
});

for (const closed of [false, true]) {
  const label = closed ? 'Answer anyway → Other…' : 'Reply…';
  test('1588 posted sheet ' + label + ' opens the original Ask and rejects a replaced entry', async () => {
    const doc = escapeDocument(), card = doc.createElement('article');
    doc.body.append(card);
    const question = closed
      ? { state: 'resolved', waiting_on: [], checks: [{ author_id: 'writer', reader_id: 'viewer',
        closed_ms: Date.now() - 2 * 86400000, can_reply: true, options: [] }] }
      : { state: 'waiting', waiting_on: ['viewer'], archived: false, can_answer_by_reply: true };
    const item = { id: 'ask', intent: 'ask', topic_id: 't', body: 'Choose?', question };
    const entries = new Map([['ask', { item }]]);
    let focused = 0, target;
    const reply = { begin: SheetDossierReply.prototype.begin, posted: { topicId: 't' }, replyRegistry: () => ({}),
      readChoice: async ask => { target = ask; return { item: ask }; },
      bar: { close() {} }, paint() {}, field: { focus() { focused++; } } };
    const sheet = { document: doc, entries, reply, bootstrap: { actor: 'viewer' }, actorName: id => id,
      goAheadAvailable: () => false, askChoices: new AskChoices({}) };
    SheetDossier.prototype.addDetails.call(sheet, card, item, 'root');
    const press = words => [...card.querySelectorAll('button')].find(button => button.textContent === words)
      .onclick({ stopPropagation() {} });
    if (closed) await press('Answer anyway');
    const action = closed ? 'Other…' : 'Reply…';
    await press(action);
    assert.equal(focused, 1);
    assert.equal(target, item);
    entries.set('ask', { item: { ...item, revision: 2 } });
    await press(action);
    assert.equal(focused, 1);
  });
}
