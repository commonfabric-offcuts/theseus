import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { NewWikiSheet } from '../web/wiki-new-wiki.mjs';
import { WikiHeaderActions } from '../web/wiki-header-actions.mjs';
import { ResearchHome } from '../web/wiki-research-home.mjs';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const setup = { topic_id: 'coast', research_agent: { id: 'pilot', name: 'Pilot' } };
const select = (root, value) => {
  const input = root.querySelector('select');
  assert.ok(input.children.some(option => option.value === value), 'offers ' + value);
  input.value = value;
  input.onchange();
};
const chip = (root, day) => root.querySelector('button[aria-label="' + day + '"]');
const time = root => root.querySelector('.wiki-schedule-time')?.querySelector('input');

function createSheet(form = { name: 'Routes', purpose: 'learns', instructions: '', questions: [], cadence: 'weekly', approveFirst: false }) {
  const doc = miniDocument();
  const sheet = Object.assign(Object.create(NewWikiSheet.prototype), {
    doc, setup, row: { form }, topic: { id: 'coast' }, modeFields: doc.createElement('div'),
    edited() { this.snapshot = structuredClone(form); },
    questionFields: () => doc.createElement('fieldset'),
    command: (kind, target, args) => ({ kind, target, args }),
    receipt: async () => ({ status: 'committed', result: { wiki_id: 'routes' } }),
    save: async () => {}, active: () => false,
  });
  sheet.paintMode();
  return sheet;
}

async function editSheet(values) {
  const doc = miniDocument();
  const wiki = { id: 'routes', topic_id: 'coast', keeper_id: 'pilot', purpose: 'learns', keeps: 'Tides',
    approve_first: false, ...values };
  const node = (tag, className = '', textContent = '') => Object.assign(doc.createElement(tag), { className, textContent });
  const actions = Object.assign(Object.create(WikiHeaderActions.prototype), {
    doc, frame: { wiki, node, keeper: { readSetup: async () => setup,
      readKeeper: async () => ({ wiki, topic_revision: 8, can_update: true }) } },
    openForm(kind, title, submit) {
      this.submit = submit;
      this.form = node('form');
      const save = node('button');
      save.setAttribute('type', 'submit');
      this.form.append(save);
      return this.form;
    },
    closeForm() { this.closed = true; },
    request: (kind, target, args, expected) => ({ kind, target, args, expected }),
    change(request, label, undo) { this.sent = request; this.undo = undo; },
  });
  await actions.settings();
  return actions;
}

test('Research Wiki creation sends each preset in Core shape, and settings reopen it without rewriting it', async () => {
  for (const [preset, cadence, at, aim, days] of [
    ['morning', 'daily', '07:00', 'ready'], ['nightly', 'daily', '03:00', 'start'],
    ['weekdays', 'weekly', '03:00', 'start', [1, 2, 3, 4, 5]],
    ['weekly', 'weekly', '03:00', 'start', [7]], ['on_request', 'on_request'],
  ]) {
    const sheet = createSheet(), picker = sheet.modeFields.querySelector('.wiki-schedule');
    assert.ok(picker);
    select(picker, preset);
    if (preset === 'weekly') select(picker.querySelector('.wiki-schedule-details'), '7');
    if (at) assert.equal(time(picker).step, '900');
    else assert.equal(time(picker), undefined);
    await sheet.createWiki();
    const { args } = sheet.row.create;
    assert.equal(args.cadence, cadence);
    assert.deepEqual(args.schedule, at ? { at, aim, timezone: zone, ...(days && { days }) } : undefined);
    const editor = await editSheet(args);
    assert.equal(editor.form.querySelector('.wiki-schedule').querySelector('select').value, preset);
    editor.submit();
    assert.ok(editor.closed);
    assert.equal(editor.sent, undefined);
  }
});

test('Custom days keep at least one chip selected and a restored draft keeps the time and aim', async () => {
  const sheet = createSheet();
  const root = sheet.modeFields.querySelector('.wiki-schedule');
  select(root, 'weekly');
  select(root.querySelector('.wiki-schedule-details'), '3');
  select(root, 'custom');
  chip(root, 'Wednesday').onclick();
  assert.equal(chip(root, 'Wednesday').getAttribute('aria-pressed'), 'true');
  chip(root, 'Tuesday').onclick();
  chip(root, 'Sunday').onclick();
  select(root.querySelector('.wiki-schedule-time'), 'ready');
  time(root).value = '08:45';
  time(root).oninput();
  const restored = createSheet(sheet.snapshot);
  await restored.createWiki();
  assert.equal(restored.row.create.args.cadence, 'weekly');
  assert.deepEqual(restored.row.create.args.schedule, { at: '08:45', aim: 'ready', timezone: zone, days: [2, 3, 7] });
});

test('Weekly without saved days uses the next due weekday in the schedule zone on time-only edits', async () => {
  const due = Date.UTC(2026, 11, 19, 2); // Saturday in UTC, Friday in California.
  for (const [schedule, day] of [
    [null, new Date(due).getDay() || 7],
    [{ at: '03:00', aim: 'start', timezone: 'America/Los_Angeles' }, 5],
    [{ at: '03:00', aim: 'start', timezone: 'Asia/Tokyo' }, 6],
    [{ at: '03:00', aim: 'start', timezone: 'Unknown/Browser' }, 6],
  ]) {
    const editor = await editSheet({ cadence: 'weekly', schedule, next_due_ms: due });
    const root = editor.form.querySelector('.wiki-schedule');
    assert.equal(root.querySelector('.wiki-schedule-details').querySelector('select').value, String(day));
    time(root).value = '07:00';
    time(root).oninput();
    editor.submit();
    assert.deepEqual(editor.sent.args.schedule.days, [day]);
    const undo = editor.undo({ topic_revision: 9 }, 'time');
    assert.equal(undo.args.restore_cadence_from, 'time');
    assert.equal(Object.hasOwn(undo.args, 'schedule'), false);
  }
});

test('Editing a saved CLI schedule keeps its zone and uses the receipt for time and cadence Undo', async () => {
  const schedule = { at: '08:07', aim: 'ready', timezone: 'Asia/Tokyo', days: [2, 4] };
  const editor = await editSheet({ cadence: 'weekly', schedule });
  const root = editor.form.querySelector('.wiki-schedule');
  assert.equal(time(root).value, '08:07');
  assert.equal(time(root).step, '60');
  time(root).value = '09:15';
  time(root).oninput();
  assert.equal(time(root).step, '900');
  editor.submit();
  assert.deepEqual(editor.sent.args.schedule, { ...schedule, at: '09:15' });
  assert.deepEqual(editor.sent.expected, { topic_revision: 8 });
  const timeUndo = editor.undo({ topic_revision: 9 }, 'time');
  assert.equal(timeUndo.args.restore_cadence_from, 'time');
  assert.equal(Object.hasOwn(timeUndo.args, 'cadence'), false);
  assert.equal(Object.hasOwn(timeUndo.args, 'schedule'), false);
  select(root, 'morning');
  editor.submit();
  const undo = editor.undo({ topic_revision: 10 }, 'change');
  assert.equal(undo.args.restore_cadence_from, 'change');
  assert.equal(Object.hasOwn(undo.args, 'cadence'), false);
  assert.equal(Object.hasOwn(undo.args, 'schedule'), false);
  select(root, '');
  editor.submit();
  assert.equal(editor.sent.args.cadence, null);
  assert.equal(Object.hasOwn(editor.sent.args, 'schedule'), false);
});

test('Research header uses both Core deadlines even before the first run, and clears stale ready or paused times', () => {
  const doc = miniDocument();
  const start = Date.UTC(2099, 6, 8, 23, 40), ready = Date.UTC(2099, 6, 9, 1);
  const header = { cadence: 'daily', schedule: { aim: 'ready', timezone: 'UTC' }, next_due_ms: start, ready_by_ms: ready };
  const home = { keeper: { wiki: {} }, keeperHeader: header, pendingActions: new Map(),
    keeperState: doc.createElement('span'), keeperAction: {}, policyText: {}, policyButton: {}, nextRun: {} };
  const paint = () => ResearchHome.prototype.paintKeeperStatus.call(home);
  const format = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  paint();
  assert.ok(home.nextRun.textContent.startsWith('Next: starts ' + format.format(start)));
  assert.ok(home.nextRun.textContent.includes('ready by ' + format.format(ready)));
  header.schedule.aim = 'start';
  paint();
  assert.ok(!home.nextRun.textContent.includes('ready by'));
  header.schedule.timezone = 'Unknown/Browser';
  paint();
  assert.ok(home.nextRun.textContent.includes(format.format(start)));
  header.cadence = 'paused';
  paint();
  assert.equal(home.nextRun.textContent, '');
});

test('A saved daily time keeps its clock label when the aim changes, including non-preset times', async () => {
  for (const [at, aim, preset] of [['07:00', 'start', 'morning'], ['22:00', 'ready', 'nightly'], ['13:45', 'start', 'daily']]) {
    const editor = await editSheet({ cadence: 'daily', schedule: { at, aim, timezone: zone } });
    const root = editor.form.querySelector('.wiki-schedule');
    assert.equal(root.querySelector('select').value, preset);
    assert.equal(time(root).value, at);
    assert.equal(root.querySelector('.wiki-schedule-time').querySelector('select').value, aim);
    editor.submit();
    assert.ok(editor.closed);
    assert.equal(editor.sent, undefined);
  }
});
