import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineRail } from '../web/outline-rail.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { TopicNavigation, routeHref, parseRoute, routeKey } from '../web/topic-navigation.mjs';
import { writeTopicOnArrival } from '../web/topic-writing.mjs';
import { railTopicWritingFixture, receipt, refused } from './fixtures/rail_topic_writing_1165.mjs';

const owners = { OutlineRail, Shell, InlineComposer, TopicNavigation, routeHref };
const settle = () => new Promise(setImmediate);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function fixture(t, options = {}) {
  const f = railTopicWritingFixture(owners, { arrival: writeTopicOnArrival, ...options }); t.after(f.restore);
  const input = f.openLine(); input.value = 'A new topic'; return f;
}

test('1336 settling an empty pencil immediately restores its quiet row', t => {
  const f = fixture(t), fold = f.outcome.fold;
  assert.equal(fold.editing, f.input().parent);
  const measures = [];
  fold.measure = force => measures.push([force, fold.editing]);
  f.input().value = '';
  f.outcome.newTopic.onclick();
  assert.equal(f.input(), null);
  assert.deepEqual(measures, [[true, null]]);
  assert.equal(f.doc.activeElement, f.outcome.newTopic);
  assert.equal(f.commands.length, 0);
});

test('1165 confirmed rail creation focuses its in-page editor', async t => {
  const f = fixture(t); f.press('Enter'); await settle();
  assert.equal(f.sheet.open, false, 'confirmed rail creation leaves the sheet closed');
  assert.equal(f.doc.activeElement, f.field); assert.equal(f.field.selection, undefined, 'arrival leaves the restored caret alone');
  assert.deepEqual(f.opened, [{ kind: 'topic', id: 'made', act: 'topic-write' }]);
  assert.equal(new URL(f.win.location.href).hash, '', 'the action was consumed once');
});

test('1165 creation uses the existing opening save and publish with the rail outcome', async t => {
  const f = fixture(t); f.press('Enter'); f.press('Enter'); await settle();
  assert.deepEqual(f.commands.map(r => r.kind), ['opening.save', 'opening.publish']);
  const [save, publish] = f.commands;
  assert.equal(save.args.workspace_id, 'outcome'); assert.equal(save.args.title, 'A new topic');
  assert.equal(save.args.body, ''); assert.deepEqual(save.args.attachments, []);
  assert.equal(publish.target.opening_id, save.target.opening_id); assert.equal(publish.expected.opening_revision, 1);
});

test('1165 unknown publish selects nothing and retry retains the exact publish operation', async t => {
  let lost = true;
  const f = fixture(t, { answer: request => {
    if (request.kind === 'opening.save') return receipt(request, { opening_revision: 1 });
    if (lost) { lost = false; throw Error('offline'); }
    return receipt(request, { topic: { id: 'made' } });
  } });
  f.press('Enter'); await settle();
  assert.deepEqual(f.opened, []); assert.equal(f.sheet.open, false); assert.equal(f.input().value, 'A new topic');
  f.press('Enter'); await settle();
  assert.deepEqual(f.commands[2], f.commands[1]); assert.equal(f.doc.activeElement, f.field); assert.equal(f.sheet.open, false);
});

test('1165 refused publish retains the title without selecting a destination', async t => {
  const f = fixture(t, { answer: request => request.kind === 'opening.save' ? receipt(request, { opening_revision: 1 }) : refused(request) });
  f.press('Enter'); await settle();
  assert.deepEqual(f.opened, []); assert.equal(f.sheet.open, false); assert.equal(f.input().value, 'A new topic');
  assert.equal(f.doc.activeElement, f.input());
});

test('1165 mismatched receipt cannot select its purported destination', async t => {
  const f = fixture(t, { answer: request => ({ ...receipt(request, { topic: { id: 'wrong' } }), operation_id: 'other' }) });
  f.press('Enter'); await settle(); assert.deepEqual(f.opened, []); assert.equal(f.sheet.open, false);
});

test('1165 a newer navigation before creation confirmation owns destination and focus', async t => {
  const gate = deferred();
  const f = fixture(t, { answer: request => request.kind === 'opening.save' ? receipt(request, { opening_revision: 1 }) : gate.promise });
  f.press('Enter'); await settle();
  await f.choose({ kind: 'topic', id: 'later' }); const later = f.doc.createElement('button'); f.doc.body.append(later); later.focus();
  gate.resolve(receipt(f.commands.at(-1), { topic: { id: 'made' } })); await settle();
  assert.deepEqual(f.opened, [{ kind: 'topic', id: 'later' }]); assert.equal(f.doc.activeElement, later); assert.equal(f.sheet.open, false);
});

test('1165 navigation during placement closes the submitted title without reopening the created topic', async t => {
  const order = deferred();
  const f = fixture(t, { placeBeside: () => order.promise });
  f.press('Enter'); await settle();
  const created = { kind: 'topic', id: 'made', act: 'topic-write' };
  assert.deepEqual(f.opened, [created], '1336 confirmed navigation starts before placement finishes');
  assert.equal(f.doc.activeElement, f.field);
  await f.choose({ kind: 'topic', id: 'later' });
  const later = f.doc.createElement('button'); f.doc.body.append(later); later.focus();
  order.resolve(); await settle();
  assert.deepEqual(f.opened, [created, { kind: 'topic', id: 'later' }]);
  assert.equal(f.doc.activeElement, later);
  assert.equal(f.input(), null);
});

test('1165 placement failure still opens the confirmed topic for writing', async t => {
  const f = fixture(t, { placeBeside: async () => { throw Error('Ordering unavailable'); } });
  f.press('Enter'); await settle();
  assert.deepEqual(f.opened, [{ kind: 'topic', id: 'made', act: 'topic-write' }]);
  assert.equal(f.doc.activeElement, f.field);
  assert.equal(f.input(), null);
});

test('1165 a late refusal after newer navigation cannot steal focus', async t => {
  const gate = deferred(); const f = fixture(t, { answer: () => gate.promise }); f.press('Enter');
  await f.choose({ kind: 'topic', id: 'later' }); const later = f.doc.createElement('button'); f.doc.body.append(later); later.focus();
  gate.resolve(refused(f.commands[0])); await settle(); assert.equal(f.doc.activeElement === later, true, 'late refusal preserves the newer focus owner'); assert.equal(f.sheet.open, false);
});

test('1165 cancelling and reopening a pending title does not resurrect its old focus request', async t => {
  const gate = deferred(); const f = fixture(t, { answer: request => request.kind === 'opening.save' ? receipt(request, { opening_revision: 1 }) : gate.promise });
  f.press('Enter'); await settle();
  f.input().value = ''; f.press('Escape'); f.openLine();
  f.input().value = 'Later title';
  gate.resolve(receipt(f.commands.at(-1), { topic: { id: 'made' } })); await settle();
  assert.deepEqual(f.opened, []); assert.equal(f.sheet.open, false); assert.equal(f.input().value, 'Later title');
});

test('1165 a retired rail run cannot navigate from its late confirmation', async t => {
  const gate = deferred(); const f = fixture(t, { answer: request => request.kind === 'opening.save' ? receipt(request, { opening_revision: 1 }) : gate.promise });
  f.press('Enter'); await settle(); f.rail.run++;
  gate.resolve(receipt(f.commands.at(-1), { topic: { id: 'made' } })); await settle(); assert.deepEqual(f.opened, []); assert.equal(f.sheet.open, false);
});

test('1165 the existing departure guard can refuse a confirmed creation navigation', async t => {
  const f = fixture(t, { beforeLeave: async () => { throw Error('Writing is not safely saved.'); } });
  f.press('Enter'); await settle(); assert.equal(f.commands.length, 2); assert.deepEqual(f.opened, []); assert.equal(f.sheet.open, false);
});

test('1165 writing arrival round-trips through the normal topic URL and is consumed once', t => {
  const f = fixture(t), route = { kind: 'topic', id: 'made', act: 'topic-write' };
  f.doc.body.focus(); // A direct URL arrival has no newer title in progress.
  f.win.location.href = new URL(routeHref(route), f.win.location.href).href;
  assert.deepEqual(parseRoute(new URL(f.win.location.href)), route);
  const args = { route, topic: { id: 'made' }, registry: f.registry, shell: f.shell, field: f.field, current: () => true, win: f.win };
  assert.equal(writeTopicOnArrival(args), true); assert.equal(writeTopicOnArrival(args), false);
  assert.equal(f.doc.activeElement, f.field);
});

test('1165 an unavailable or replaced inline owner admits no writing arrival', t => {
  const f = fixture(t), route = { kind: 'topic', id: 'made', act: 'topic-write' };
  f.win.location.href = new URL(routeHref(route), f.win.location.href).href;
  const args = { route, topic: { id: 'made' }, registry: f.registry, shell: f.shell, field: f.field, current: () => true, win: f.win };
  f.presentation.destinationAvailable = false; assert.equal(writeTopicOnArrival(args), false);
  f.presentation.destinationAvailable = true; f.presentation.availabilityUnconfirmed = true; assert.equal(writeTopicOnArrival(args), false);
  f.presentation.availabilityUnconfirmed = false; f.registry.inline = null; assert.equal(writeTopicOnArrival(args), false);
  assert.equal(f.sheet.open, false);
});

test('1165 a newer queued move or retired arrival does not focus the earlier editor', t => {
  const f = fixture(t), route = { kind: 'topic', id: 'made', act: 'topic-write' };
  f.win.location.href = new URL(routeHref(route), f.win.location.href).href;
  const args = { route, topic: { id: 'made' }, registry: f.registry, shell: f.shell, field: f.field, current: () => true, win: f.win };
  f.shell.owed = { open: { kind: 'topic', id: 'later' } }; assert.equal(writeTopicOnArrival(args), false);
  f.shell.owed = null; assert.equal(writeTopicOnArrival({ ...args, current: () => false }), false); assert.equal(f.sheet.open, false);
});

test('1165 topic writing action cannot be combined with another UI destination', () => {
  for (const extra of [{ message: 'm' }, { page: 'n' }, { at: 'unread' }, { choice: 'Edit' }]) {
    assert.throws(() => routeKey({ kind: 'topic', id: 'made', act: 'topic-write', ...extra }));
  }
});

test('1165 actual readiness keeps a queued newer choice ahead of the earlier writing arrival', async t => {
  const f = fixture(t), route = { kind: 'topic', id: 'made', act: 'topic-write' }, gate = deferred(), opened = [];
  t.after(() => gate.resolve(false));
  f.win.location.href = new URL(routeHref(route), f.win.location.href).href;
  f.shell.installed = true; f.shell.feed = true; f.shell.begun = route;
  f.shell.page = { open: async target => { opened.push(target); return gate.promise; } };
  let focused = 0;
  f.field.focus = () => { focused++; };
  const later = f.doc.createElement('button'); f.doc.body.append(later); later.focus();
  const pending = f.shell.open({ kind: 'topic', id: 'later' }, 'Later choice');
  f.shell.ready({ view: async () => ({}) });
  const args = { route, topic: { id: 'made' }, registry: f.registry, shell: f.shell, field: f.field, current: () => true, win: f.win };
  assert.equal(writeTopicOnArrival(args), false);
  assert.equal(focused, 0); assert.equal(f.doc.activeElement, later); assert.equal(f.sheet.open, false);
  await settle(); assert.deepEqual(opened, [{ kind: 'topic', id: 'later' }]);
  gate.resolve(false); assert.equal(await pending, false);
  assert.equal(writeTopicOnArrival(args), false); assert.equal(focused, 0); assert.equal(f.doc.activeElement, later);
});

test('1165 actual readiness never focuses the earlier editor when the queued departure is refused', async t => {
  const f = fixture(t, { beforeLeave: async () => { throw Error('Writing is not safely saved.'); } });
  const route = { kind: 'topic', id: 'made', act: 'topic-write' }, opened = [];
  f.win.location.href = new URL(routeHref(route), f.win.location.href).href;
  f.shell.installed = true; f.shell.feed = true; f.shell.begun = route;
  f.shell.page = { open: async target => {
    opened.push(target);
    try { return await f.rail.open(target, 'Refused choice'); } catch { return false; }
  } };
  let focused = 0;
  f.field.focus = () => { focused++; };
  const later = f.doc.createElement('button'); f.doc.body.append(later); later.focus();
  const pending = f.shell.open({ kind: 'topic', id: 'later' }, 'Refused choice');
  f.shell.ready({ view: async () => ({}) });
  const args = { route, topic: { id: 'made' }, registry: f.registry, shell: f.shell, field: f.field, current: () => true, win: f.win };
  assert.equal(writeTopicOnArrival(args), false);
  assert.equal(focused, 0); assert.equal(f.doc.activeElement, later);
  assert.equal(await pending, false); assert.deepEqual(opened, [{ kind: 'topic', id: 'later' }]);
  assert.equal(writeTopicOnArrival(args), false); assert.equal(focused, 0); assert.equal(f.doc.activeElement, later); assert.equal(f.sheet.open, false);
});

test('1336 a different editor owns focus through publish or refusal, even without another navigation', async t => {
  for (const success of [true, false]) {
    const gate = deferred();
    const f = fixture(t, { answer: request => request.kind === 'opening.save' ? receipt(request, { opening_revision: 1 }) : gate.promise });
    f.press('Enter'); await settle();
    const other = f.doc.createElement('input');
    f.doc.body.append(other); other.focus(); other.value = 'Next name';
    const publish = f.commands.at(-1);
    gate.resolve(success ? receipt(publish, { topic: { id: 'made' } }) : refused(publish));
    await settle();
    assert.deepEqual(f.opened, []);
    assert.equal(f.doc.activeElement, other);
    assert.equal(other.value, 'Next name');
    assert.equal(f.input()?.value, success ? undefined : 'A new topic');
    assert.equal(f.outcome.rail.creating.size, 0);
  }
});

test('1336 a final departure refusal retires the reserved slot without a new ready event', async t => {
  const f = fixture(t);
  f.shell.listeners.add(f.rail);
  f.press('Enter'); await settle();
  assert.equal(f.outcome.fold.arriving, 'made');
  f.shell.decide({ still: () => false }, null);
  assert.equal(f.outcome.fold.arriving, null);
});

test('1336 a second title keeps focus when both the page and writing action finish', async t => {
  const f = fixture(t), route = { kind: 'topic', id: 'made', act: 'topic-write' };
  f.rail.host.id = 'rail';
  const title = f.input();
  title.value = 'Not finished';
  f.win.location.href = new URL(routeHref(route), f.win.location.href).href;
  const heading = f.doc.createElement('h1');
  f.doc.querySelector = () => heading;
  f.shell.land();
  assert.equal(f.doc.activeElement, title);
  assert.equal(writeTopicOnArrival({ route, topic: { id: 'made' }, registry: f.registry, shell: f.shell,
    field: f.field, current: () => true, win: f.win }), true);
  assert.equal(f.doc.activeElement, title);
  assert.equal(new URL(f.win.location.href).hash, '');
  assert.equal(f.commands.length, 0);
});

test('1336 a second name can submit while the first departure guard is pending', async t => {
  const gate = deferred();
  const f = fixture(t, { beforeLeave: () => gate.promise });
  f.press('Enter'); await settle();
  assert.equal(f.commands.length, 2);
  const second = f.openLine();
  second.value = 'Second name';
  f.press('Enter'); await settle();
  assert.equal(f.commands.length, 4);
  assert.equal(f.commands[2].args.title, 'Second name');
  assert.notEqual(f.commands[0].args.topic_id, f.commands[2].args.topic_id);
  gate.resolve(); await settle();
  assert.equal(f.opened.length, 1);
});

test('1336 an opening identity collision releases the original slot and retries with a new id', async t => {
  const f = fixture(t, { answer: (request, n) => n === 1 ? refused(request, 'REVISION_CONFLICT') :
    receipt(request, request.kind === 'opening.save' ? { opening_revision: 1 } : { topic: { id: 'made' } }) });
  f.press('Enter'); await settle();
  assert.equal(f.outcome.rail.creating.size, 0);
  assert.equal(f.input().value, 'A new topic');
  f.press('Enter'); await settle();
  assert.notEqual(f.commands[0].args.topic_id, f.commands[1].args.topic_id);
  assert.equal(f.outcome.rail.creating.size, 0);
  assert.equal(f.doc.activeElement, f.field);
});
