import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWritingField } from './src/mentions.mjs';
import { sendClock, sentCard, timeSend } from './src/send-timing.mjs';

const build = '0123456789abcdef0123';
const words = 'Confidential note for the next crossing';
const confirmed = { status: 'confirmed', body: words };

function record(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const frames = [], reports = [], life = new AbortController();
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  globalThis.CSS = { escape: id => id };
  t.after(() => { life.abort(); delete globalThis.requestAnimationFrame; delete globalThis.CSS; });
  const api = {
    command(envelope) {
      reports.push(envelope);
      return new Promise(() => {}); // A stalled report must never stall another send.
    },
  };
  const bootstrap = { clew_build: build, instance_id: 'test', authority: {} };
  const clock = sendClock({ api, bootstrap, confirmedBuild: () => build }, life.signal, build);
  const tick = ms => t.mock.timers.tick(ms);
  const card = {
    isConnected: true, closest: () => null, contains: node => node === card || node === body,
    getBoundingClientRect: () => ({ top: 60, bottom: 110, left: 25, right: 50, height: 50, width: 25 }),
  };
  const item = { id: 'saved' };
  const body = { ...card, contains: node => node === body };
  card.querySelector = selector => selector === '.message-words' ? body : null;
  const messages = {
    item, body, current: () => new Map([['saved', item]]),
    ownerDocument: { hidden: false, defaultView: { innerHeight: 100, innerWidth: 100 },
      elementFromPoint: (x, y) => x === 37.5 && y === 80 ? body : null },
    querySelector: selector => selector === '.message-card[data-id="saved"]' ? card : null,
  };
  async function flush() {
    tick(10000);
    await Promise.resolve();
    return reports.flatMap(report => report.args.records);
  }
  return { clock, tick, flush, reports, messages, frames, bootstrap };
}

function heldMention(signal) {
  const field = Object.assign(new EventTarget(), { ownerDocument: {}, value: '@sample ' + words });
  const picker = mountWritingField(field, { api: {}, signal });
  const check = Promise.withResolvers();
  picker.pending.add({ done: check.promise, start: 0, token: 'sample', value: field.value });
  return { field, picker, check };
}

test('editing or retiring a pending mention never prepares a submission', async t => {
  const { clock, tick, flush } = record(t);
  for (const retire of [false, true]) {
    const writer = new AbortController();
    const { field, picker, check } = heldMention(writer.signal);
    tick(120);
    const send = timeSend(clock, writer.signal, timing => picker.whenChecked(
      () => assert.fail('sent changed draft'), undefined, () => timing.finish('incomplete', 'cancelled')));
    assert(picker.waiting);
    tick(35);
    if (retire) writer.abort();
    else {
      field.value += '?';
      picker.track();
    }
    tick(1200); // The roster can stay stuck long after the edit or navigation.
    check.resolve(true);
    assert.equal(await send, undefined);
    writer.abort();
  }
  const rows = await flush();
  assert.deepEqual(rows.map(row => [row.elapsed_ms, row.outcome, row.failure]), [
    [35, 'incomplete', 'cancelled'], [35, 'incomplete', 'retired'],
  ]);
  assert(!JSON.stringify(rows).includes(words));
});

test('one private clock includes the remaining check wait and runs through the confirmed frames', async t => {
  const { clock, tick, frames, messages, reports, flush } = record(t);
  const writer = new AbortController(), read = new AbortController();
  const { picker, check } = heldMention(writer.signal);
  tick(600); // time already spent looking up a name
  const send = timeSend(clock, writer.signal, timing => picker.whenChecked(() => {
    const request = timing.requestId();
    timing.mark('fetch_dispatch', { request, call: 'submission.prepare', operation: words });
    tick(21);
    timing.mark('response_decoded', { request });
    timing.watch(null);
    writer.abort(); // For you closes its editor on confirmation.
    timing.watch(read.signal);
    tick(8);
    sentCard(messages, { id: 'saved', timing }, messages.current);
    return confirmed;
  }));
  assert(picker.waiting);
  tick(350);
  check.resolve(true);
  assert.equal(await send, confirmed);
  assert.equal(frames.length, 1);
  tick(10);
  frames.shift()();
  tick(12);
  frames.shift()();
  read.abort();
  assert.deepEqual(reports, []);
  const rows = await flush();
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.kind, 'send');
  assert.equal(row.outcome, 'complete');
  assert.equal(row.build, build);
  assert.equal(row.elapsed_ms, 401);
  assert.deepEqual(row.phases.map(p => [p.name, p.at_ms]), [
    ['input', 0], ['fetch_dispatch', 350], ['response_decoded', 371],
    ['send_canonical_dom', 379], ['frame1', 389], ['frame2', 401], ['action_end', 401],
  ]);
  assert(!JSON.stringify(row).includes(words));
  assert(!JSON.stringify(row).includes('saved'));
  assert.deepEqual(row.operations, []);
  assert.equal(row.submission, null);
  assert.equal(await timeSend(clock, read.signal, () => undefined), undefined);
});

test('the receipt and read survive the record limit even with a draft guard and held messages', async t => {
  const { clock, messages, frames, flush, tick } = record(t);
  await timeSend(clock, new AbortController().signal, timing => {
    // 101 missing held messages need three pages of 50.
    for (const call of ['editor_state', 'submission.prepare', 'message.send', 'topic_opening',
      'topic_messages', 'topic_messages', 'topic_messages']) {
      timing.count('requests');
      for (let n = 0; n < 10; ++n) timing.span('journal_queue')();
      const request = timing.requestId();
      if (!call.includes('.')) timing.mark('followup_read', { request });
      timing.mark('fetch_dispatch', { request, call });
      tick(15);
      timing.mark('response_headers', { request });
      for (const name of ['server_admission', 'server_store']) {
        timing.mark(name, { request, at_ms: 0, duration_ms: 7, clock: 'server' });
      }
      timing.mark('response_decoded', { request });
    }
    sentCard(messages, { id: 'saved', timing }, messages.current);
    return confirmed;
  });
  while (frames.length) frames.shift()();
  const [row] = await flush();
  assert(Buffer.byteLength(JSON.stringify(row)) <= 4096);
  const dispatch = row.phases.filter(p => p.name === 'fetch_dispatch');
  assert.equal(row.counts.requests, 7);
  const linked = (name, call) => row.phases.find(p => p.name === name &&
    p.request === dispatch.find(p => p.call === call).request);
  assert.equal(linked('response_decoded', 'message.send').at_ms, 45);
  assert.equal(new Set(dispatch.map(p => p.request)).size, 5);
  assert.equal(linked('server_store', 'topic_messages').duration_ms, 7);
  assert.equal(linked('server_store', 'topic_opening').duration_ms, 7);
  assert.equal(linked('server_admission', 'topic_opening').duration_ms, 7);
  assert(row.phases.some(p => p.name === 'send_canonical_dom'));
});

test('busy attempts cannot stand in for the committed receipt or the final read', async t => {
  const { clock, messages, frames, flush, tick } = record(t);
  await timeSend(clock, new AbortController().signal, timing => {
    for (const call of ['editor_state', 'submission.prepare', 'message.send', 'topic_opening']) {
      for (const wait of [3, 17]) {
        timing.count('requests');
        if (wait === 17) timing.count('retries');
        const request = timing.requestId();
        if (!call.includes('.')) timing.mark('followup_read', { request });
        timing.mark('fetch_dispatch', { request, call });
        tick(wait);
        timing.mark('response_headers', { request });
        timing.mark('server_store', { request, at_ms: 0, duration_ms: wait, clock: 'server' });
        timing.mark('response_decoded', { request });
      }
    }
    sentCard(messages, { id: 'saved', timing }, messages.current);
    return confirmed;
  });
  while (frames.length) frames.shift()();
  const [row] = await flush();
  assert.equal(row.counts.requests, 8);
  assert.equal(row.counts.retries, 4);
  for (const [call, at] of [['submission.prepare', 40], ['message.send', 60], ['topic_opening', 80]]) {
    const { request } = row.phases.find(p => p.call === call);
    const phase = name => row.phases.find(p => p.name === name && p.request === request);
    assert.equal(phase('response_decoded').at_ms, at);
    assert.equal(phase('server_store').duration_ms, 17);
  }
});

test('edit cancellation, failed submission, absent card and navigation never complete', async t => {
  const { clock, tick, messages, flush } = record(t);
  const submit = fn => timeSend(clock, new AbortController().signal, fn);
  await submit(async () => { tick(12); });
  await assert.rejects(submit(() => { throw Error(words); }), /Confidential/);
  await submit(() => ({ status: 'refused' }));
  await submit(timing => { sentCard(messages, { id: 'other', timing }, messages.current); return confirmed; });
  for (const before of [true, false]) {
    const visit = new AbortController();
    await submit(timing => {
      timing.watch(visit.signal);
      if (before) visit.abort();
      sentCard(messages, { id: 'saved', timing }, messages.current);
      visit.abort();
      return confirmed;
    });
  }
  const rows = await flush();
  assert.deepEqual(rows.map(row => [row.outcome, row.failure]), [
    ['incomplete', 'cancelled'], ['failed', 'unknown'], ['failed', 'refused'],
    ['incomplete', 'unknown'], ['incomplete', 'retired'], ['incomplete', 'retired'],
  ]);
  assert.equal(rows[0].elapsed_ms, 12);
  assert(!JSON.stringify(rows).includes(words));
  assert(!rows.slice(0, 5).some(row => row.phases.some(p => p.name === 'send_canonical_dom')));
});

test('offscreen, covered and background cards cannot count as confirmed display', async t => {
  const { clock, messages, flush } = record(t);
  const doc = messages.ownerDocument;
  for (const hide of [() => { doc.defaultView.innerHeight = 50; },
    () => { doc.defaultView.innerHeight = 100; doc.hidden = true; },
    () => { doc.hidden = false; doc.elementFromPoint = () => null; }]) {
    hide();
    await timeSend(clock, new AbortController().signal, timing => {
      sentCard(messages, { id: 'saved', timing }, messages.current);
      return confirmed;
    });
  }
  const rows = await flush();
  assert.deepEqual(rows.map(row => row.outcome), ['incomplete', 'incomplete', 'incomplete']);
  assert(!rows.some(row => row.phases.some(p => p.name === 'send_canonical_dom')));
});

test('hit-testing only the bubble padding is not a confirmed display', async t => {
  const { clock, messages, frames, flush } = record(t);
  const { ownerDocument: doc, body } = messages;
  const box = body.getBoundingClientRect();
  doc.elementFromPoint = () => body;
  for (const edge of [{ top: 96, bottom: 146 }, { top: -46, bottom: 4 }, { left: 96, right: 121 }]) {
    body.getBoundingClientRect = () => ({ ...box, ...edge });
    await timeSend(clock, new AbortController().signal, timing => {
      sentCard(messages, { id: 'saved', timing }, messages.current);
      return confirmed;
    });
    while (frames.length) frames.shift()();
  }
  const rows = await flush();
  assert.deepEqual(rows.map(row => row.outcome), ['incomplete', 'incomplete', 'incomplete']);
  assert(!rows.some(row => row.phases.some(p => p.name === 'send_canonical_dom')));
});

test('an empty margin, placeholder or card covered before paint cannot earn a visible receipt', async t => {
  const { clock, messages, frames, flush } = record(t);
  const { ownerDocument: doc, body, item } = messages;
  const hit = doc.elementFromPoint, box = body.getBoundingClientRect;
  for (const scenario of ['margin', 'removed', 'withheld', 'first', 'second', 'taken']) {
    if (scenario === 'margin') body.getBoundingClientRect = () => ({ ...box(), top: 101, bottom: 130 });
    if (scenario === 'removed') item.removal = { kind: 'retracted' };
    if (scenario === 'withheld') item.withheld = true;
    await timeSend(clock, new AbortController().signal, timing => {
      sentCard(messages, { id: 'saved', timing }, messages.current);
      return confirmed;
    });
    if (scenario === 'second' || scenario === 'taken') frames.shift()();
    if (scenario === 'first' || scenario === 'second') doc.elementFromPoint = () => null;
    if (scenario === 'taken') item.removal = { kind: 'retracted' };
    while (frames.length) frames.shift()();
    doc.elementFromPoint = hit;
    body.getBoundingClientRect = box;
    delete item.removal;
    delete item.withheld;
  }
  const rows = await flush();
  assert.equal(rows.length, 6);
  assert(rows.every(row => row.outcome === 'incomplete'));
  assert(!rows.some(row => row.phases.some(p => p.name === 'send_canonical_dom')));
});

test('changed builds suppress queued reports and cannot interfere with sending', async t => {
  const { clock, flush, bootstrap } = record(t);
  const signal = new AbortController().signal;
  await timeSend(clock, signal, () => undefined);
  bootstrap.clew_build = 'different';
  assert.equal(await timeSend(clock, signal, timing => {
    assert.equal(timing, undefined);
    return confirmed;
  }), confirmed);
  assert.deepEqual(await flush(), []);
});
