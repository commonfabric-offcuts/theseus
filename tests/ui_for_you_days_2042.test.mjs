import assert from 'node:assert/strict';
import test from 'node:test';
import { dossierCalendarRows } from '../web/dossier-calendar.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { matches } from './fixtures/mini_dom.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

const midnight = +new Date(2026, 10, 2);
const yesterday = midnight - 1;

function surface(phone = false) {
  const doc = escapeDocument();
  let now = midnight + 200;
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, now: () => now, listeners: new AbortController(), loaded: true, cursor: null,
    sheet: { open: phone }, frame: { state: { folded: false } }, rows: new Map(), readRows: new Map(),
    answers: new Map(), answeredRow: () => false, openRow: () => false, poppedRow: () => false,
    read: () => assert.fail('grouping must not fetch history'),
  });
  panel.mountRows(doc.body);
  function add(id, sent_ms, topic = 'here', extra = {}) {
    const item = { root_id: id, topic_id: topic, wait: { sent_ms }, ...extra };
    const element = doc.createElement('div'), link = doc.createElement('a');
    element.className = 'for-you-list-row';
    element.dataset.dossier = id;
    link.className = 'for-you-dossier';
    element.append(link);
    const row = { element, item, link };
    panel.rows.set(id, row);
    panel.readRows.set(id, topic);
    return row;
  }
  function paint() {
    const visible = [...panel.rows.values()].filter(row => !row.result);
    panel.count = visible.length;
    panel.paintRows(visible[0]?.item, visible, visible.length);
  }
  const outline = () => panel.list.children.filter(x => !x.hidden).map(x =>
    x.classList.contains('dossier-calendar-heading') ? x.firstElementChild.text : x.dataset.dossier ?? x.text);
  return { panel, add, paint, outline, changeDay: ms => { now = ms; panel.repaintDay(); } };
}

for (const phone of [false, true]) {
  test('2042 ' + (phone ? 'sheet' : 'window') + ' groups the existing rows twice without disturbing focus', () => {
    const { panel, add, paint, outline } = surface(phone);
    add('first', midnight);
    const second = add('second', midnight);
    add('older', yesterday);
    paint();
    const initial = ['Today2', 'first', 'second', 'Yesterday1', 'older'];
    assert.deepEqual(outline(), initial);
    second.link.focus();
    const today = panel.list.firstElementChild;
    for (let i = 0; i < 2; i++) {
      add('next', yesterday);
      paint();
      assert.deepEqual(outline(), ['Today2', 'first', 'second', 'Yesterday2', 'older', 'next']);
      assert.equal(panel.list.firstElementChild, today);
      panel.rows.delete('next');
      paint();
      assert.deepEqual(outline(), initial);
      assert.equal(panel.doc.activeElement, second.link);
      assert.ok(second.link.isConnected);
      assert.deepEqual(panel.list.querySelectorAll('a').map(a => a.parentElement.dataset.dossier), ['first', 'second', 'older']);
    }
    panel.rows.clear();
    paint();
    assert.deepEqual(outline(), []);
  });
}

test('2042 uses the arrival that set each wait’s rank, with the rail’s local calendar boundaries', () => {
  const { panel, add, paint, outline } = surface();
  add('action', undefined, 'here', { action_notice: { at_ms: midnight } });
  add('confirmed', yesterday).item.wait.confirmed_ms = midnight;
  add('awake', yesterday).item.wait.snooze = { woke_ms: midnight };
  add('notice', yesterday, 'here', { release: { item: 1 } });
  add('deadline', +new Date(2026, 9, 31), 'here', { wiki_deadline: { id: 'd' } });
  add('old', +new Date(2025, 11, 31));
  add('missing', undefined);
  paint();
  // An action result starts a separate calendar run under From schedules.
  // Its arrival still sets the day, but it is not a waiting Ask.
  assert.deepEqual(outline(), ['Today2', 'confirmed', 'awake', 'Yesterday1', 'notice',
    'Last week1', 'deadline', 'December 20251', 'old', 'Date unavailable1', 'missing',
    'From schedules · 0', 'Today1', 'action']);
  assert.equal(panel.schedules.summary.textContent, '1 result');
  const groups = dossierCalendarRows([midnight, yesterday, +new Date(2026, 9, 31), +new Date(2025, 11, 31), undefined]
    .map(activity_ms => ({ activity_ms })), midnight).map(d => d.group);
  assert.deepEqual(panel.list.querySelectorAll('.dossier-calendar-heading').map(h => h.firstElementChild.text.slice(0, -1)),
    [...groups, groups[0]]);
});

test('2042 topic headings separate same-day rows, hidden waits and Undo receipts get no count', () => {
  const { panel, add, paint, outline } = surface();
  panel.topic = { id: 'here', title: 'Workshop' };
  panel.scope = { everywhere: false };
  add('here', midnight);
  add('there', midnight, 'there');
  const receipt = add('receipt', yesterday, 'there');
  receipt.result = true;
  panel.readRows.delete('receipt');
  paint();
  assert.deepEqual(outline(), ['Today1', 'here']);
  panel.scope.everywhere = true;
  paint();
  assert.deepEqual(outline(), ['Workshop · 1', 'Today1', 'here', 'Elsewhere · 1', 'Today1', 'there', 'receipt']);
  panel.scope = null;
  paint();
  assert.deepEqual(outline(), ['Today2', 'here', 'there', 'receipt']);
});

test('2042 a local day change merges earlier groups without another load or moving the editor', () => {
  const { panel, add, paint, outline, changeDay } = surface();
  add('now', midnight);
  const row = add('sunday', yesterday);
  add('saturday', +new Date(2026, 9, 31));
  paint();
  assert.deepEqual(outline(), ['Today1', 'now', 'Yesterday1', 'sunday', 'Last week1', 'saturday']);
  const editor = panel.doc.createElement('textarea');
  row.element.append(editor);
  editor.focus();
  panel.scheduleSourceReads = () => assert.fail('midnight must not schedule new reads');
  for (let i = 0; i < 2; i++) {
    for (const element of panel.list.children) element.matches = selector => matches(element, selector);
    changeDay(+new Date(2026, 10, 3));
    assert.deepEqual(outline(), ['Yesterday1', 'now', 'Last week2', 'sunday', 'saturday']);
    assert.equal(panel.doc.activeElement, editor);
    assert.ok(editor.isConnected);
  }
});
