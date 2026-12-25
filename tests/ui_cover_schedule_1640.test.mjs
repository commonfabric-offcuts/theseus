import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { scheduleWords, scheduleNext, scheduleFields, scheduleDraft, scheduleArgs, scheduleSkip } from '../web/cover-schedule.mjs';
import { runServices, drawCoverActions, refreshRunReplies } from '../web/cover-actions.mjs';
import { clock } from '../web/times.mjs';

const tz = 'America/Los_Angeles', when = Date.parse('2026-12-30T15:00:00Z');
const plan = { kind: 'weekdays', time: '07:00', aim: 'starts', tz, next_ms: when, slot_ms: when };
const item = { id: 'forecast', text: 'Update the forecast', owner: 'neon', open: null, runs: [] };

test('1640 chip and next line use the saved local zone, slot and confirmation recipient', () => {
  assert.deepEqual(scheduleWords({ schedule: plan }), ['Weekdays 7:00 AM', 'next Wed']);
  assert.deepEqual(scheduleWords({ schedule: plan, waiting_on: 'lee', ask_id: 'ask' }, 'lee'), ['Weekdays 7:00 AM', 'waiting on you']);
  assert.equal(scheduleWords({ schedule: plan, waiting_on: 'lee', ask_id: 'ask' }, 'guest')[1], 'next Wed');
  assert.deepEqual(scheduleWords({ schedule: { ...plan, paused: true } }), ['Paused', 'Weekdays 7:00 AM']);
  assert.equal(scheduleNext({ ...plan, paused: true }), 'Paused');
  assert.equal(scheduleNext(plan), 'Next: starts 7:00 AM Wed');
  const ready = { ...plan, next_ms: when - 3600000, ready_by_ms: when, aim: 'ready' };
  assert.equal(scheduleWords({ schedule: ready })[0], 'Weekdays ready by 7:00 AM');
  assert.equal(scheduleNext(ready), 'Next: starts 6:00 AM Wed · ready by 7:00 AM');
  assert.equal(scheduleSkip(ready), 'Skip Wed 7:00 AM');
  for (const extra of [{paused:true}, {next_ms:null}, {skip_next_ms:when}]) assert.equal(scheduleSkip({ ...plan, ...extra }), null);
});

test('1640 a pending Once keeps the original slot even when the saved plan has cleared', t => {
  const { draw } = setup(t);
  const pending = { ask_id:'ask', waiting_on:'lee' };
  const row = draw(pending);
  const chip = row.querySelector('.cover-action-schedule');
  assert.match(chip.text, /Once.*waiting on you/);
  const confirmation_slot_ms = new Date(2026, 11, 30, 4, 27).getTime();
  draw({ ...pending, confirmation_slot_ms });
  assert.match(chip.text, /Once · 4:27 AM.*waiting on you/);
  assert.deepEqual(scheduleWords({ ...pending, confirmation_slot_ms }, 'pat'), []);
  draw({ ...pending, confirmation_slot_ms:confirmation_slot_ms + 60000 });
  assert.match(chip.text, /Once · 4:28 AM.*waiting on you/);
});

test('1640 calendar and interval labels do not display the background activity poll', () => {
  for (const [kind, expected] of [['morning','Every morning 7:00 AM'], ['nightly','Nightly 7:00 AM'],
    ['weekly','Mon 7:00 AM'], ['custom','Mon, Wed, Fri 7:00 AM'], ['every_hours','Every 4 h'],
    ['after_activity','After activity · at most every 2 h'], ['once','Once · Dec 30 7:00 AM']]) {
    const schedule = { ...plan, kind, every_hours:4, min_gap_hours:2, once_at:when, days:kind==='weekly'?[1]:[1,3,5] };
    assert.equal(scheduleWords({ schedule })[0], expected);
  }
  assert.equal(scheduleNext({ ...plan, kind:'after_activity', next_ms:null }), 'After new activity');
});

test('1640 warned schedules default to asking and preserve an explicit opt-out', () => {
  const draft = scheduleDraft(item);
  assert.equal(draft.tell, true);
  assert.equal(draft.confirm, false);
  assert.equal(scheduleDraft({ ...item, risky:'Publish' }).confirm, true);
  const unchecked = scheduleDraft({ ...item, risky:'Publish', schedule:{ ...plan, confirm_first:false } });
  assert.equal(unchecked.confirm, false);
  assert.equal(scheduleArgs(unchecked).confirm_first, false);
  unchecked.confirm = true;
  assert.equal(scheduleArgs(unchecked).confirm_first, true);
  const existing = scheduleDraft({ ...item, schedule:{ ...plan, paused:true, tell_when_done:false, confirm_first:true } });
  assert.deepEqual(scheduleArgs(existing), { kind:'weekdays', time:'07:00', aim:'starts', tz, tell_when_done:false, confirm_first:true });
  for (const [preset, key] of [['every_hours','every_hours'],['after_activity','min_gap_hours']]) {
    const value = scheduleArgs({ ...existing, preset, hours:4, gap:5 });
    assert.equal(value[key], preset==='every_hours'?4:5);
    assert.ok(!('time' in value) && !('days' in value));
  }
});

test('1640 once uses the schedule zone and rejects a DST gap without changing the hour', () => {
  const draft = scheduleDraft({ ...item, schedule:{ kind:'once', once_at:when, tz } });
  assert.equal(draft.date, '2026-12-30');
  assert.equal(draft.at, '07:00');
  assert.equal(scheduleArgs(draft).once_at, when);
  assert.equal(scheduleArgs({ ...draft, date:'2026-07-01' }).once_at, Date.parse('2026-07-01T14:00:00Z'));
  assert.throws(() => scheduleArgs({ ...draft, date:'2027-03-14', at:'02:15' }), /time/i);
});

test('1640 shared weekday controls preserve the final selected day and map to action fields', () => {
  const doc = miniDocument(), state = scheduleDraft({ ...item, schedule:plan });
  const root = scheduleFields(doc, state);
  const preset = root.querySelector('select');
  preset.value = 'custom'; preset.onchange();
  const days = root.querySelector('.wiki-schedule-days').children;
  for (const i of [1,3]) days[i].onclick();
  assert.deepEqual(scheduleArgs(state).days, [1,3,5]);
  for (const i of [2,4,0]) days[i].onclick();
  assert.deepEqual(scheduleArgs(state).days, [1]);
  assert.equal(days[0].getAttribute('aria-pressed'), 'true');
  preset.value = 'once'; preset.onchange();
  assert.equal(root.querySelector('.wiki-schedule-days'), null);
  assert.equal(root.querySelector('.wiki-schedule-time').querySelector('input').step, '900');
});

test('1640 schedule uses the same bound envelope as Run, including explicit null and partial edits', async () => {
  const requests = [], accepted = [];
  const services = runServices({ binding: () => ({ instance_id:'demo', authority:{ authority_id:'a', authority_epoch:2 } }),
    changed() {}, api:{ command: async req => { requests.push(req); return {...req, recorded:true, status:'committed'}; } } });
  for (const schedule of [null, { paused:true }, {skip_next_ms:when}]) {
    const req = services.schedule('root', 'forecast', 7, schedule);
    await services.send(req, value => accepted.push(value));
    assert.equal(req.kind, 'action.schedule');
    assert.deepEqual(req.target, {message_id:'root'});
    assert.deepEqual(req.args, {action_id:'forecast',schedule});
    assert.deepEqual(req.expected, { cover_revision:7, authority:{authority_id:'a',authority_epoch:2} });
  }
  assert.equal(new Set(requests.map(r => r.operation_id)).size,3);
  assert.equal(accepted.length,3);
});

function setup(t, { readReply, canRun = () => true, canSchedule } = {}) {
  const doc = miniDocument(), host = doc.byId('actions');
  t.mock.method(clock, 'now', () => when + 7200000);
  const services = runServices({ canRun, canSchedule, readReply });
  const draw = (values, context) => {
    drawCoverActions(doc, host, { revision:1, actions:[{...item, ...values}] },
      {viewer:'lee',topicId:'harbor',rootId:'root',nameOf:id=>id,...context}, services);
    return host.querySelector('.cover-action');
  };
  return {doc,draw,host};
}
const press = button => button.onclick({stopPropagation() {}});
test('1640 chip precedes Run, updates on the same revision and is absent for nonwriters and private roots', t => {
  const {draw} = setup(t);
  const row = draw({});
  const chip = row.querySelector('.cover-action-schedule');
  assert.equal(chip.dataset.scheduleAction,'forecast');
  assert.equal(chip.getAttribute('aria-label'),'Schedule Update the forecast…');
  assert.equal(row.querySelector('.cover-action-controls').children[0],chip);
  draw({schedule:plan});
  assert.match(chip.text,/Weekdays 7:00 AM/);
  draw({schedule:plan, waiting_on:'lee', ask_id:'ask'});
  assert.match(chip.text,/waiting on you/);
  for (const context of [{privateRoot:true},{readOnly:true}]) assert.equal(draw({},context).querySelector('.cover-action-schedule'),null);
});

test('1640 history expands only on demand, sorts and bounds slots, resolves credits and clears removed replies', async t => {
  const reads = [];
  const {draw,host} = setup(t,{readReply: async (ref, current) => {
    assert.ok(current(), "source must be mounted when the first read checks its owner");
    reads.push(ref.id);
    return {source_ref:ref,topic_id:'harbor',body:'Clear until noon.\nSecond line.'};
  }});
  const result = (i, outcome, credit) => ({outcome,credit,at_ms:when+i,run_message_id:'run-'+i,
    reply_message_id:'reply-'+i,reply_source:{kind:'message',id:'reply-'+i}});
  const runs = [result(0,'done','scheduled'), result(11,'done',{confirmed_by:'lee'}), result(10,'failed',{by:'lee'}),
    ...['said skip','not confirmed','paused','running','skip next'].map((reason,i)=>({at_ms:when+9-i,outcome:'skipped',reason,credit:'scheduled'})),
    {at_ms:when+4,outcome:'no_result',credit:'scheduled',run_message_id:'stale'},result(3,'done',{by:'pat'}),result(2,'done','scheduled')];
  const row = draw({runs});
  assert.equal(reads.length,0);
  const trigger = row.querySelector('.cover-history-toggle');
  press(trigger);
  await Promise.resolve();
  const lines = row.querySelectorAll('.cover-history-line');
  assert.equal(lines.length,10);
  assert.match(lines[0].text,/Confirmed by you.*Clear until noon/);
  assert.doesNotMatch(lines[0].text,/Second line/);
  assert.match(lines[0].querySelector('a').href,/message=reply-11/);
  assert.match(lines[1].text,/Run by you.*Failed/);
  assert.match(lines[2].text,/Skipped · you said skip/);
  assert.match(lines[3].text,/Skipped · not confirmed/);
  assert.match(lines[4].text,/Skipped · paused/);
  assert.match(lines[5].text,/Skipped · already running/);
  assert.match(lines[6].text,/Skipped · you pressed Skip next/);
  assert.match(lines[7].text,/No result · neon didn't reply within an hour/);
  assert.match(lines[8].text,/Run by pat/);
  assert.deepEqual(reads,['reply-11','reply-3','reply-2']);
  press(lines[1].querySelector('button'));
  await Promise.resolve();
  assert.match(lines[1].text,/Second line.*Open the run/s);
  refreshRunReplies(host,[{resource_kind:'removal',resource_id:'reply-11'}]);
  assert.doesNotMatch(lines[0].text,/Clear until noon/);
  press(row.querySelector('.cover-history-fewer'));
  assert.equal(row.querySelector('.cover-history'),null);
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
});

test('1640 losing writer or human access removes the clock and preserves the existing Run policy', t => {
  let writer = true, human = true;
  const { draw } = setup(t, { canRun: () => writer, canSchedule: () => human });
  const row = draw({ schedule: plan });
  assert.ok(row.querySelector('.cover-action-schedule'));
  human = false;
  draw({ schedule: plan });
  assert.equal(row.querySelector('.cover-action-schedule'), null);
  assert.ok(row.querySelector('.cover-action-run'));
  human = true;
  writer = false;
  draw({ schedule: plan });
  assert.equal(row.querySelector('.cover-action-schedule'), null);
  assert.equal(row.querySelector('.cover-action-run'), null);
});

test('1640 an edited older reply cannot restore a removed or collapsed history line', async t => {
  const requests = [];
  const { draw, host } = setup(t, { readReply: (ref, current) => new Promise(resolve => requests.push({ ref, current, resolve })) });
  const result = { outcome: 'done', credit: 'scheduled', at_ms: when, run_message_id: 'start',
    reply_message_id: 'reply', reply_source: { kind: 'message', id: 'reply' } };
  const row = draw({ runs: [result] });
  const toggle = row.querySelector('.cover-history-toggle');
  press(toggle);
  const link = row.querySelector('.cover-history-line').querySelector('a');
  refreshRunReplies(host, [{ resource_kind: 'edit', resource_id: 'reply' }]);
  const finish = async (index, body) => {
    requests[index].resolve({ source_ref: result.reply_source, topic_id: 'harbor', body });
    await Promise.resolve();
  };
  await finish(1, '**Fresh** [map](https://example.com)\nPrivate detail');
  assert.match(link.text, /Fresh map/);
  assert.equal(link.querySelector('a'), null);
  assert.doesNotMatch(link.text, /Private detail/);
  await finish(0, 'Previous words');
  assert.doesNotMatch(link.text, /Previous words/);
  refreshRunReplies(host, [{ resource_kind: 'withdrawal', resource_id: 'reply' }]);
  assert.equal(link.text, 'Reply unavailable');
  press(toggle);
  assert.equal(requests[2].current(), false);
  await finish(2, 'A late read');
  assert.equal(link.text, 'Reply unavailable');
});

test('1640 an uncertain schedule retry keeps its operation, authority and payload', async () => {
  const observed = [];
  let committed;
  const services = runServices({ changed() {}, binding: () => ({
    instance_id: 'demo', authority: { authority_id: 'a', authority_epoch: 3 } }),
    api: { async command(value) {
      observed.push(structuredClone(value));
      if (observed.length === 1) {
        value.args.schedule.paused = false;
        return { ...value, operation_id: 'unrelated', status: 'committed', recorded: true };
      }
      return { ...value, status: 'committed', recorded: true };
    } } });
  const request = services.schedule('root', 'forecast', 8, { paused: true });
  const accept = receipt => { committed = receipt; };
  await assert.rejects(services.send(request, accept), /Unconfirmed/);
  assert.equal(committed, undefined);
  await services.send(request, accept);
  assert.deepEqual(observed[0], observed[1]);
  assert.equal(committed.args.schedule.paused, true);
});

test('1640 an existing Once off the quarter hour allows checkbox edits without rounding the instant', () => {
  const once_at = Date.parse('2026-12-30T17:05:42.123Z');
  const state = scheduleDraft({ ...item, schedule: { kind: 'once', tz, once_at } });
  const root = scheduleFields(miniDocument(), state);
  const field = () => root.querySelector('.wiki-schedule-time').querySelector('input');
  assert.equal(field().value, '09:05');
  assert.equal(field().step, '60');
  state.tell = false;
  assert.equal(scheduleArgs(state).once_at, once_at);
  const time = field();
  time.value = '09:06'; time.oninput();
  assert.equal(time.step, '900');
  time.value = '09:05'; time.oninput();
  assert.equal(time.step, '60');
  const preset = root.querySelector('select');
  preset.value = 'weekdays'; preset.onchange();
  assert.equal(field().step, '900');
});

test('1640 unknown browser zones use an explicit UTC fallback without replacing the saved zone', () => {
  const tz = 'Test/Unknown_Zone';
  const once_at = Date.parse('2026-12-31T01:00:00Z');
  const schedule = { kind:'once', tz, once_at, next_ms:once_at, slot_ms:once_at };
  assert.deepEqual(scheduleWords({ schedule }), ['Once · Dec 31 1:00 AM UTC', 'next Thu UTC']);
  assert.equal(scheduleNext(schedule), 'Next: starts 1:00 AM Thu UTC');
  assert.equal(scheduleSkip(schedule), 'Skip Thu 1:00 AM UTC');
  const draft = scheduleDraft({ ...item, schedule });
  assert.match(scheduleFields(miniDocument(), draft).text, /shown in UTC/);
  assert.equal(scheduleArgs(draft).tz, tz);
  assert.equal(scheduleArgs(draft).once_at, once_at);
  assert.equal(scheduleArgs({ ...draft, at:'02:00' }).once_at, once_at + 3600000);
  assert.deepEqual(scheduleWords({ schedule:{ ...plan, tz } }), ['Weekdays 7:00 AM', 'next Wed UTC']);
});

test('1640 incomplete failure references never start a history read or offer a broken link', t => {
  const reads = [];
  const { draw } = setup(t, { readReply: async ref => { reads.push(ref); } });
  const run = { at_ms:when, outcome:'failed', credit:'scheduled', run_message_id:'run', reply_message_id:'reply' };
  const row = draw({ runs:[run, { ...run, reply_message_id:null, reply_source:{ id:'reply' } }] });
  press(row.querySelector('.cover-history-toggle'));
  const lines = row.querySelectorAll('.cover-history-line');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line.text, /Reply unavailable/);
    assert.equal(line.querySelector('button'), null);
  }
  assert.deepEqual(reads, []);
});

test('1640 weekly schedules keep every saved day when editing options or adding another day', () => {
  const schedule = { kind:'weekly', days:[1, 3], aim:'ready', time:'07:15', tz, tell_when_done:true, confirm_first:false };
  const state = scheduleDraft({ schedule });
  const root = scheduleFields(miniDocument(), state);
  const buttons = root.querySelector('.wiki-schedule-days')?.children;
  assert.equal(buttons?.length, 7);
  const selected = () => buttons.flatMap((day, i) => day.getAttribute('aria-pressed') === 'true' ? [i + 1] : []);
  assert.deepEqual(selected(), [1, 3]);
  state.tell = false;
  assert.deepEqual(scheduleArgs(state), { ...schedule, tell_when_done:false });
  buttons[1].onclick();
  assert.deepEqual(selected(), [1, 2, 3]);
  assert.deepEqual(scheduleArgs(state).days, [1, 2, 3]);
  assert.deepEqual(schedule.days, [1, 3]);
});

test('1640 activity polls keep an open draft while a real change or lost access closes it', t => {
  const { doc, draw } = setup(t);
  // Supply only the modal lifecycle missing from the small DOM.
  class Observer { observe() {} disconnect() {} }
  doc.body = doc.byId('body');
  doc.defaultView = { ResizeObserver:Observer, MutationObserver:Observer, addEventListener() {},
    removeEventListener() {}, matchMedia:() => ({ matches:true }) };
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    if (tag === 'dialog') Object.assign(node, { style:{ removeProperty() {} },
      showModal() { this.open = true; }, close() { this.open = false; } });
    return node;
  };
  const schedule = { kind:'after_activity', tz, min_gap_hours:2, next_ms:null, next_due_ms:when };
  const open = value => {
    press(draw({ schedule:value }).querySelector('.cover-action-schedule'));
    return doc.body.querySelector('dialog');
  };
  for (const skipping of [false, true]) {
    const before = { ...schedule, skip_next_ms:skipping ? when : null };
    const picker = open(before);
    const gap = picker.querySelector('input');
    assert.equal(gap.type, 'number');
    gap.value = '6';
    gap.oninput();
    const next = when + 60000;
    const after = { ...before, next_due_ms:next, skip_next_ms:skipping ? next : null };
    draw({ schedule:after });
    assert.ok(picker.open);
    assert.equal(picker.querySelector('input').value, '6');
    draw({ schedule:{ ...after, min_gap_hours:4 } });
    assert.ok(!picker.open);
  }
  const skipped = open(schedule);
  draw({ schedule:{ ...schedule, skip_next_ms:when } });
  assert.ok(!skipped.open);
  const calendar = open(plan);
  draw({ schedule:{ ...plan, next_due_ms:when + 60000, next_ms:when + 60000 } });
  assert.ok(!calendar.open);
  const lost = open(schedule);
  draw({ schedule }, { readOnly:true });
  assert.ok(!lost.open);
});

const crew = { channel:'imessage', to:'a'.repeat(64) };
const sender = { risky:'The crew receives an iMessage.', send_destinations:[{ ...crew, label:'Sailing crew' }] };
const standing = { by:'lee', at_ms:when, scope:[crew] };
const approved = { ...plan, set_by:'lee', standing, approval_revision:'current', confirm_first:false };

test('1759 only selected exact routes enter a grant and no scope enters a one-time schedule', () => {
  const draft = scheduleDraft(sender);
  assert.ok(draft.confirm);
  assert.ok(!('scope' in scheduleArgs(draft)));
  draft.confirm = false;
  assert.equal(scheduleArgs(draft).confirm_first, false);
  assert.ok(!('scope' in scheduleArgs(draft)));
  const fresh = scheduleDraft({ ...sender, approval_revision:'after-delete' });
  fresh.confirm = false;
  fresh.routes = sender.send_destinations;
  assert.equal(scheduleArgs(fresh).approval_revision, 'after-delete');
  draft.preset = 'once';
  assert.ok(!('scope' in scheduleArgs(draft)));
  const saved = scheduleDraft({ ...sender, schedule:approved });
  assert.deepEqual(scheduleArgs(saved).scope, [crew]);
  assert.equal(scheduleArgs(saved).approval_revision, 'current');
  saved.routes = [];
  assert.throws(() => scheduleArgs(saved), /approved destination/);
  saved.confirm = true;
  assert.ok(!('scope' in scheduleArgs(saved)));
  assert.ok(!('approval_revision' in scheduleArgs(saved)));
});

test('1759 prefill filters last-used destinations against current approved options', () => {
  const draft = scheduleDraft({ ...sender, last_destinations:[crew, { ...crew, to:'absent' }] });
  assert.deepEqual(draft.routes, sender.send_destinations);
  draft.confirm = false;
  assert.deepEqual(scheduleArgs(draft).scope, [crew]);
});

test('1759 the cover credits the approver and limits Revoke to the direct setter', t => {
  const { draw } = setup(t);
  const row = draw({ ...sender, schedule:approved });
  const line = () => row.querySelector('.cover-approval');
  assert.match(line().text, /Runs without asking · approved by lee Dec/);
  assert.equal(line().querySelector('button').text, 'Revoke');
  draw({ ...sender, schedule:approved }, {viewer:'pat'});
  assert.match(line().text, /approved by lee/);
  assert.equal(line().querySelector('button'), null);
  draw({ ...sender, schedule:approved }, {readOnly:true});
  assert.equal(line().querySelector('button'), null);
  draw({ ...sender, schedule:plan });
  assert.equal(line(), null);
});

test('1759 history distinguishes standing approval and invalidation from a skipped run', t => {
  const { draw } = setup(t);
  const runs = [{ outcome:'approval_cleared', at_ms:when + 2 }, { outcome:'no_result', at_ms:when,
    started_ms:when - 3600000, run_message_id:'notice', credit:{standing_id:'grant', approved_by:'lee'} }];
  const row = draw({ ...sender, runs });
  press(row.querySelector('.cover-history-toggle'));
  assert.match(row.text, /Approval cleared · the action changed/);
  assert.match(row.text, /Ran without asking · your standing approval/);
});

test('1759 a lost Revoke response retries the same operation and a refusal leaves approval visible', async () => {
  const doc = miniDocument(), host = doc.byId('actions'), sent = [];
  const services = runServices({ canRun: () => true, changed() {},
    binding: () => ({ instance_id:'demo', authority:{authority_id:'a',authority_epoch:2} }),
    api:{ command: async req => {
      sent.push(req);
      if (sent.length === 1) throw Error('Offline');
      if (sent.length === 2) return { ...req, recorded:true, status:'rejected', error:{message:'Still approved'} };
      return { ...req, recorded:true, status:'committed' };
    } } });
  drawCoverActions(doc, host, { revision:7, actions:[{...item, ...sender, schedule:approved}] },
    {viewer:'lee', topicId:'harbor', rootId:'root', nameOf:id=>id}, services);
  const line = host.querySelector('.cover-approval'), revoke = line.querySelector('button');
  await press(revoke);
  assert.equal(revoke.text, 'Retry');
  assert.match(line.text, /Revocation unconfirmed/);
  await press(revoke);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[0].args, {action_id:'forecast', schedule:{confirm_first:true}});
  assert.equal(sent[0].expected.cover_revision, 7);
  assert.match(line.text, /Still approved/);
  assert.equal(revoke.text, 'Revoke');
  await press(revoke);
  assert.notEqual(sent[1].operation_id, sent[2].operation_id);
  assert.match(line.text, /Asking before the next run/);
});
