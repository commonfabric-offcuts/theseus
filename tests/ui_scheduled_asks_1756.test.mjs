import test from 'node:test';
import assert from 'node:assert/strict';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';
import { scheduledHero, scheduleGroup } from '../web/scheduled-asks.mjs';
import { menuRouteValid } from '../web/menu-route.mjs';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';

const source = { topic_id: 'topic', wiki_id: 'wiki-1' };
const review = { kind: 'research', source_title: 'Harbor routes', what_ran: 'Daily refresh · 4 pages',
  source_target: source, changes_target: { ...source, run_ask_id: 'ask', run_ms: 47 } };
const target = { topic_id: 'topic', root_id: 'dossier', action_id: 'post' };
const action = { kind: 'action', source_title: 'Post the watch list', what_ran: 'Cover action · scheduled once',
  source_target: target, changes_target: target };

test('schedule links name the exact source and distinguish the run from its Wiki', () => {
  const doc = escapeDocument(), opened = [];
  for (const [info, text] of [[action, 'Open the action ›'], [review, 'See what changed ›'],
    [{ ...review, kind: 'missed', changes_target: source }, 'Open the wiki ›']]) {
    const hero = scheduledHero(doc, info, route => opened.push(route));
    assert.equal(hero.querySelector('.scheduled-source').textContent, info.source_title + ' ›');
    assert.equal(hero.querySelector('span').textContent, info.what_ran);
    assert.equal(hero.querySelector('.scheduled-changes').textContent, text);
    for (const anchor of hero.querySelectorAll('a')) {
      anchor.onclick({ button: 0, preventDefault() {} });
      assert.equal(anchor.href, routeHref(opened.at(-1)));
      assert.deepEqual(parseRoute(new URL(anchor.href, 'https://example.org')), opened.at(-1));
    }
  }
  assert.deepEqual(opened[0], { kind: 'topic', id: 'topic', message: 'dossier', land: 'dossier', act: 'schedule', choice: 'post' });
  assert.deepEqual(opened[0], opened[1]);
  assert.deepEqual(opened[2], { kind: 'topic', id: 'topic', wiki: 'wiki-1' });
  assert.deepEqual(opened[3], { kind: 'topic', id: 'topic', act: 'wiki-run', choice: '["wiki-1","ask",47]' });
  assert.deepEqual(opened[4], opened[2]);
  assert.deepEqual(opened[5], opened[2]);
  for (const choice of ['[]', '["wiki","ask",null]', 'no', '["wiki","",47]', '["wiki","ask",0]']) {
    assert.equal(menuRouteValid({ ...opened[3], choice }), false);
  }
});

test('a fold remembers only its own preference and lists scoped Asks before uncounted results', () => {
  const doc = escapeDocument(), prefs = new Map([['reader:snoozed', 'open']]);
  doc.defaultView.localStorage = { getItem: key => prefs.get(key), setItem: (key, value) => prefs.set(key, value) };
  const row = scheduled => ({ item: { wait: { scheduled } }, element: doc.createElement('div') });
  const done = { item: { action_notice: { text: 'Done' } }, element: doc.createElement('div') };
  const question = row(review), confirm = row(action), manual = row(null), other = row({ source_title: 'Private' });
  const host = { doc, heightKey: 'reader', showsRow: r => r !== other, answeredRow: () => false, paint() {} };
  const rows = [done, manual, question, confirm, other], order = [manual.element];
  assert.equal(scheduleGroup(host, rows, order), false);
  const { heading, summary, toggle } = host.schedules;
  assert.equal(toggle.textContent, 'From schedules · 2');
  assert.deepEqual(order, [manual.element, heading, summary, question.element, confirm.element, other.element, done.element]);
  toggle.onclick();
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(prefs.get('reader:snoozed'), 'open');
  delete host.schedules;
  assert.equal(scheduleGroup(host, rows, []), true);
  assert.equal(host.schedules.summary.textContent, 'Harbor routes · Post the watch list · 1 result');
  assert.equal(scheduleGroup(host, [done], []), true);
  assert.equal(host.schedules.toggle.textContent, 'From schedules · 0');
  assert.equal(host.schedules.summary.textContent, 'Done · 1 result');
  const hidden = [];
  assert.equal(scheduleGroup(host, [manual, other], hidden), false);
  assert.deepEqual(hidden, [other.element]);
  Object.assign(host, { cursor: 2, readWorkspace: () => 'home', loadedWorkspace: 'home', scheduledCount: 9,
    scheduledTopic: 'harbor', answerTopic: () => 'harbor', scheduledTopicCount: 3 });
  scheduleGroup(host, rows, []);
  assert.equal(host.schedules.toggle.textContent, 'From schedules · 3');
  host.answerTopic = () => null;
  scheduleGroup(host, rows, []);
  assert.equal(host.schedules.toggle.textContent, 'From schedules · 9');
});

test('a scheduled-only outcome leaves no empty heading and keeps its actual total', () => {
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc: escapeDocument(), outcomes: new Map([['a', 'Harbor'], ['b', 'Hill']]),
    outcomeCounts: { a: 1, b: 1 }, workspace: 'a',
  });
  const scheduled = { listWorkspace: 'a', item: { wait: { scheduled: review } } };
  const manual = { listWorkspace: 'b', item: { wait: {} }, element: 'manual' };
  assert.deepEqual(panel.groupOutcomes([manual], [scheduled, manual]).map(n => n.textContent ?? n),
    ['Hill · 1', 'manual']);
  assert.deepEqual(panel.outcomeCounts, { a: 1, b: 1 });
});
