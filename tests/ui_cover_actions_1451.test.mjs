import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { configureCoverActions, coverSheet, coverKey } from '../web/dossier-cover.mjs';
import { refreshRunReplies, runServices } from '../web/cover-actions.mjs';
import { returnIntent } from '../web/pane-keys.mjs';
import { clock } from '../web/times.mjs';

const hour = 3600000, now = 1797700000000;
const ctx = { topicId: 't-one', viewer: 'owner', nameOf: id => id === 'pilot' ? 'Pilot' : id };
const action = { id: 'update', text: 'Update the maps', owner: 'pilot', open: null, runs: [] };
const cover = { by: 'pilot', owner: 'owner', root_id: 'm-root', revision: 7, stands: 'The maps are ready.',
  at_ms: now, waiting: [], actions: [action] };
const completion = (outcome, at_ms, id = 1) => ({ outcome, at_ms, run_message_id: 'm-run-' + id,
  reply_message_id: 'm-reply-' + id, reply_source: { kind: 'message', id: 'm-reply-' + id } });
const source = (body, id = 1) => ({ body, topic_id: ctx.topicId, source_ref: { kind: 'message', id: 'm-reply-' + id } });
const press = node => node.onclick({ stopPropagation() {} });

test('Return belongs to the focused Run control or link even if pinned outside the feed', () => {
  for (const selector of ['.cover-actions button', '.cover-actions a[href]']) {
    const target = { matches: query => query.split(', ').includes(selector), closest: () => null };
    const doc = { activeElement: target, querySelector: () => null };
    const feed = { contains: () => false };
    assert.equal(returnIntent({ key: 'Enter', target }, doc, feed, undefined, false), null);
  }
});

function setup(t, options = {}) {
  const requests = [], ticks = new Map(), doc = miniDocument();
  t.mock.method(clock, 'now', () => now);
  t.mock.method(clock, 'setTimeout', (fn, ms) => { ticks.set(fn, ms); return fn; });
  t.mock.method(clock, 'clearTimeout', fn => ticks.delete(fn));
  const services = runServices({ canRun: () => true, changed() {},
    binding: () => ({ instance_id: 'sample', authority: { authority_id: 'pilot', authority_epoch: 3 } }),
    api: { command: request => new Promise(resolve => requests.push({ request,
      answer: values => resolve({ ...request, recorded: true, ...values }) })) }, ...options });
  configureCoverActions({ runs: services });
  t.after(() => configureCoverActions(null));
  const host = doc.byId('host');
  let sheet;
  const draw = (delta, revision = 7, context = ctx) => {
    const next = coverSheet(doc, { ...cover, revision, actions: [{ ...action, ...delta }] }, context, sheet);
    if (next !== sheet) host.replaceChildren(next);
    sheet = next;
    return sheet.querySelector('.cover-action');
  };
  const advance = ms => {
    clock.now.mock.mockImplementation(() => now + ms);
    for (const tick of [...ticks.keys()]) tick();
  };
  return { requests, draw, doc, services, advance, ticks };
}

test('Ready uses the last three of ten in order, links the newest and never reads old replies', t => {
  let reads = 0;
  const { draw } = setup(t, { readReply: async () => { ++reads; } });
  const runs = Array.from({ length: 10 }, (_, i) => completion(i === 8 ? 'failed' : 'done', now - 2 * hour - 9 + i, i));
  const row = draw({ runs });
  assert.match(row.text, /Pilot · ✓✗✓ · last run 2 h ago/);
  assert.match(row.querySelector('.cover-history-toggle').text, /✓✗✓ · last run 2 h ago/);
  assert.equal(row.querySelector('.cover-history'), null);
  assert.equal(reads, 0);
  assert.equal(row.querySelector('[title]'), null);
  // Ready makes no historical reads. Expanding it links the latest owner reply.
  press(row.querySelector('.cover-history-toggle'));
  const lines = row.querySelectorAll('.cover-history-line');
  assert.equal(lines.length, 10);
  assert.match(lines[0].querySelector('a').href, /message=m-reply-9/);
  assert.equal(reads, 9); // The failure loads only on Show why.
});

test('read-only covers and nonwriters see status without a Run control, including after a permission change', t => {
  let allowed = true;
  const { draw } = setup(t, { canRun: () => allowed });
  const key = coverKey(cover, ctx);
  assert.ok(draw({}).querySelector('button'));
  allowed = false;
  assert.notEqual(coverKey(cover, ctx), key);
  assert.equal(draw({}).querySelector('button'), null);
  allowed = true;
  const read = draw({ open: { at_ms: now, run_message_id: 'm-live' } }, 8, { ...ctx, readOnly: true });
  assert.match(read.text, /Pilot is on it/);
  assert.equal(read.querySelector('button'), null);
});

test('risky confirmation survives ordinary refresh, cancels with Escape and resets on changed warning', async t => {
  const { doc, draw, requests } = setup(t);
  const risky = { risky: 'This restarts the map server.' };
  const row = draw(risky), button = row.querySelector('.cover-action-run');
  await press(button);
  assert.match(row.text, /This restarts the map server.*Run now\?/);
  assert.equal(doc.activeElement, button);
  assert.equal(draw(risky, 8).querySelector('.cover-action-run'), button);
  assert.equal(row.dataset.phase, 'confirm');
  row.querySelector('.cover-action-controls').onkeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(row.dataset.phase, 'ready');
  await press(button);
  draw({ risky: 'Email subscribers.' }, 9);
  assert.equal(row.dataset.phase, 'ready');
  assert.equal(requests.length, 0);
});

test('the real command uses the shown revision and ignores double presses and late receipts', async t => {
  const { draw, requests } = setup(t);
  const row = draw({}), button = row.querySelector('.cover-action-run');
  const sending = press(button);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  await press(button);
  assert.equal(requests.length, 1);
  const { request, answer } = requests[0];
  assert.deepEqual(request, { v: 1, kind: 'action.run', operation_id: request.operation_id, instance_id: 'sample',
    target: { message_id: 'm-root' }, args: { action_id: 'update' },
    expected: { cover_revision: 7, authority: { authority_id: 'pilot', authority_epoch: 3 } } });
  draw({ runs: [completion('failed', now)] }, 9);
  answer({ status: 'committed', result: { run_message_id: 'm-run-1', at_ms: now } });
  await sending;
  assert.equal(row.dataset.phase, 'failed');
});

test('a conflicting tab gets an inline explanation and the projected open run blocks another press', async t => {
  const { draw, requests } = setup(t);
  const row = draw({}), button = row.querySelector('.cover-action-run');
  const sent = press(button);
  requests[0].answer({ status: 'refused', error: { code: 'REVISION_CONFLICT' } });
  await sent;
  assert.match(row.text, /cover changed/);
  draw({ open: { at_ms: now, run_message_id: 'm-other' } }, 8);
  assert.doesNotMatch(row.text, /cover changed/);
  await press(button);
  assert.equal(requests.length, 1);
});

test('uncertain delivery retries the same envelope and a committed run stays blocked until its cover arrives', async t => {
  const calls = [];
  const { draw } = setup(t, { api: { async command(sent) {
    calls.push(sent);
    if (calls.length === 1) throw Error('network');
    return { ...sent, status: 'committed', recorded: true, result: { at_ms: now, run_message_id: 'm-live' } };
  } } });
  const row = draw({}), button = row.querySelector('.cover-action-run');
  await press(button);
  assert.match(row.text, /unconfirmed/);
  await press(button);
  await press(button);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(row.dataset.phase, 'running');
});

test('busy retries keep their identity, but a rejected epoch refreshes and the next press uses the current authority', async t => {
  let epoch = 3, refreshes = 0;
  const { draw, requests } = setup(t, {
    binding: () => ({ instance_id: 'sample', authority: { authority_id: 'pilot', authority_epoch: epoch } }),
    changed: () => ++refreshes,
  });
  const row = draw({}), button = row.querySelector('.cover-action-run');
  let sending = press(button);
  requests[0].answer({ status: 'retryable', recorded: false, error: { code: 'DATABASE_BUSY', retryable: true } });
  await sending;
  assert.match(row.text, /retry the same request/);
  assert.equal(refreshes, 0);
  epoch = 4;
  sending = press(button);
  assert.deepEqual(requests[1].request, requests[0].request);
  requests[1].answer({ status: 'rejected', recorded: false, error: { code: 'AUTHORITY_CHANGED', retryable: false } });
  await sending;
  assert.equal(refreshes, 1);
  assert.match(row.text, /Check the latest run/);
  assert.doesNotMatch(row.text, /retry the same request/);
  assert.equal(requests.length, 2);
  sending = press(button);
  assert.notEqual(requests[2].request.operation_id, requests[1].request.operation_id);
  assert.equal(requests[2].request.expected.authority.authority_epoch, 4);
  assert.equal(requests[2].request.expected.cover_revision, 7);
  requests[2].answer({ status: 'committed', result: { at_ms: now, run_message_id: 'm-live' } });
  await sending;
  assert.equal(row.dataset.phase, 'running');
});

test('only a matching definitive rejection releases the saved request', async t => {
  const { draw, requests } = setup(t);
  const row = draw({}), button = row.querySelector('.cover-action-run');
  const rejected = { status: 'rejected', recorded: false, error: { code: 'INVALID_ARGUMENT', retryable: false, message: 'Invalid action.' } };
  for (const fields of [{ operation_id: 'other' }, { kind: 'action.result' }, { instance_id: 'other' },
    { error: { code: 'REQUEST_UNCONFIRMED', retryable: false } }, {}]) {
    const sending = press(button);
    const { request, answer } = requests.at(-1);
    assert.deepEqual(request, requests[0].request);
    answer({ ...rejected, ...fields });
    await sending;
  }
  assert.match(row.text, /Invalid action/);
  const sending = press(button);
  assert.notEqual(requests.at(-1).request.operation_id, requests[0].request.operation_id);
  requests.at(-1).answer({ ...rejected, instance_id: 'other', error: { code: 'INSTANCE_MISMATCH', retryable: false } });
  await sending;
  assert.match(row.text, /Reload/);
  assert.doesNotMatch(row.text, /retry the same request/);
});

test('the open run outranks a late result and automatically returns Run at exactly one hour', t => {
  const { draw, advance, ticks } = setup(t);
  const row = draw({ open: { at_ms: now - hour + 1, run_message_id: 'm-live' }, runs: [completion('failed', now)] });
  assert.equal(row.dataset.phase, 'running');
  assert.deepEqual([...ticks.values()], [1]);
  advance(1);
  assert.match(row.text, /No result yet · Pilot didn't reply within an hour · Open the run ›/);
  assert.match(row.querySelector('a').href, /message=m-live/);
  assert.equal(row.querySelector('.cover-action-run').getAttribute('aria-disabled'), 'false');
});

test('Done quotes only the formatted first line and gives way to Ready after an hour', t => {
  const { draw, advance } = setup(t, { knownReply: () => source('**Both** maps updated.\nOmit the log.') });
  const row = draw({ runs: [completion('done', now - hour + 1)] });
  assert.match(row.text, /✓ Done 59 min ago · Both maps updated. · Open the run/);
  assert.ok(row.querySelector('.cover-action-reply').querySelector('strong'));
  assert.doesNotMatch(row.text, /Omit|\*\*/);
  advance(1);
  assert.equal(row.dataset.phase, 'ready');
  assert.match(row.text, /last run 1 h ago/);
});

test('Show why reads just the failed reply, keeps focus and stays expanded through newer cover revisions', async t => {
  const read = [];
  const { doc, draw } = setup(t, { readReply: async ref => { read.push(ref); return source('Stopped.\n**Bridge** closed.'); } });
  const failed = { runs: [completion('failed', now - 2 * hour)] }, row = draw(failed);
  const why = row.querySelector('.cover-action-why');
  assert.deepEqual(read, []);
  why.focus();
  await press(why);
  assert.deepEqual(read, [failed.runs[0].reply_source]);
  assert.match(row.text, /Hide why.*Pilot: Stopped.\nBridge closed.Open the run/);
  assert.equal(draw(failed, 8), row);
  assert.equal(doc.activeElement, why);
  assert.equal(why.getAttribute('aria-expanded'), 'true');
  await press(why);
  assert.equal(row.querySelector('.cover-action-detail'), null);
});

for (const outcome of ['done', 'failed']) {
  test(outcome + ' refreshes only the displayed off-feed reply and ignores a late read of the same run', async t => {
    const reads = [];
    const { draw, doc } = setup(t, { knownReply: () => undefined,
      readReply: (ref, current) => new Promise(resolve => reads.push({ ref, current, resolve })) });
    const host = doc.byId('host'), result = completion(outcome, now), value = { runs: [result] };
    const edit = { resource_kind: 'edit', resource_id: result.reply_message_id };
    const row = draw(value), why = row.querySelector('.cover-action-why');
    if (why) {
      refreshRunReplies(host, [edit]);
      assert.equal(reads.length, 0);
      why.focus();
      await press(why);
    }
    assert.match(row.text, /Loading reply…/);
    reads[0].resolve(source('The bridge is open.\nWalk across.'));
    await Promise.resolve();
    assert.match(row.text, /The bridge is open/);
    const shown = row.text;
    if (why) assert.match(shown, /Walk across/);
    refreshRunReplies(host, [{ ...edit, resource_id: 'm-other' }, { ...edit, resource_kind: 'reaction' }]);
    assert.equal(draw(value, 8), row);
    assert.equal(reads.length, 1);
    refreshRunReplies(host, [edit, edit]);
    assert.equal(row.text, shown);
    refreshRunReplies(host, [edit]);
    assert.equal(draw(value, 9), row);
    assert.equal(row.text, shown);
    assert.deepEqual(reads.map(r => r.ref), Array(3).fill(result.reply_source));
    assert.equal(reads[1].current(), false);
    assert.equal(reads[2].current(), true);
    reads[2].resolve(source('The bridge is closed.'));
    await Promise.resolve();
    reads[1].resolve(source('The bridge may close.'));
    await Promise.resolve();
    assert.match(row.text, /The bridge is closed/);
    if (why) {
      assert.equal(doc.activeElement, why);
      assert.equal(why.getAttribute('aria-expanded'), 'true');
      await press(why);
    } else draw({ runs: [] }, 10);
    refreshRunReplies(host, [edit]);
    assert.equal(reads.length, 3);
  });
}

test('a changes gap rechecks visible results even when the feed supplied the original reply', async t => {
  const { draw, doc } = setup(t, { knownReply: () => source('Map published.'),
    readReply: async () => ({ ...source('Map published.'), withdrawal: true }) });
  const row = draw({ runs: [completion('done', now)] });
  assert.match(row.text, /Map published/);
  refreshRunReplies(doc.byId('host'));
  assert.match(row.text, /Map published/);
  await Promise.resolve();
  assert.match(row.text, /Reply unavailable/);
  assert.doesNotMatch(row.text, /Map published/);
});

test('removal and withdrawal clear both result text and credit before a new source read finishes', async t => {
  const { draw, doc } = setup(t, { knownReply: () => ({ ...source('Map checked.'), author_id: 'Arlo' }),
    readReply: async () => ({ ...source('Map checked.'), withheld: true }) });
  let revision = 7;
  for (const outcome of ['done', 'failed']) {
    for (const resource_kind of ['removal', 'withdrawal']) {
      const row = draw({ runs: [completion(outcome, now - revision)] }, revision++);
      const why = row.querySelector('.cover-action-why');
      if (why && why.getAttribute('aria-expanded') === 'false') await press(why);
      assert.match(row.text, why ? /Arlo: Map checked/ : /Map checked/);
      refreshRunReplies(doc.byId('host'), [{ resource_kind, resource_id: 'm-reply-1' }]);
      assert.match(row.text, /Reply unavailable/);
      assert.doesNotMatch(row.text, /Arlo|Map checked/);
      await Promise.resolve();
      assert.doesNotMatch(row.text, /Arlo|Map checked/);
    }
  }
});

test('a withheld reply after a changes gap loses its author credit with its text', async t => {
  const { draw, doc } = setup(t, { knownReply: () => ({ ...source('Bridge closed.'), author_id: 'Arlo' }),
    readReply: async () => ({ ...source('Bridge closed.'), withheld: true }) });
  const row = draw({ runs: [completion('failed', now)] });
  await press(row.querySelector('.cover-action-why'));
  refreshRunReplies(doc.byId('host'));
  assert.match(row.text, /Arlo: Bridge closed/);
  await Promise.resolve();
  assert.doesNotMatch(row.text, /Arlo|Bridge closed/);
  assert.match(row.text, /Reply unavailable.*Open the run/);
});

test('unavailable, wrong-topic and stale replies never fill a different run', async t => {
  let release;
  const { draw } = setup(t, { readReply: () => new Promise(resolve => { release = resolve; }) });
  const row = draw({ runs: [completion('done', now)] });
  const earlier = release;
  draw({ runs: [completion('done', now, 2)] }, 8);
  earlier(source('old words'));
  release({ ...source('private', 2), topic_id: 't-other' });
  await Promise.resolve();
  assert.doesNotMatch(row.text, /old words|private/);
  assert.match(row.text, /Reply unavailable.*Open the run/);
});

test('an agent reply shows its own words, never the Core quote, and updates on edit or withdrawal', t => {
  let message = { ...source('> Start the checks\n\n**Trail open**\nMore detail.'), reply_basis: { excerpt: 'Start the checks' }, revision: 1 };
  const { draw } = setup(t, { knownReply: () => message });
  const result = { runs: [completion('done', now)] };
  const row = draw(result), key = coverKey({ ...cover, actions: [{ ...action, ...result }] }, ctx);
  assert.match(row.text, /Trail open/);
  assert.doesNotMatch(row.text, /Start the checks|More detail/);
  message = { ...source('**Trail closed**'), revision: 2 };
  assert.notEqual(coverKey({ ...cover, actions: [{ ...action, ...result }] }, ctx), key);
  assert.match(draw(result).text, /Trail closed/);
  message.withdrawal = { actor: 'pilot' };
  assert.match(draw(result).text, /Reply unavailable/);
  assert.doesNotMatch(row.text, /Trail closed/);
});

test('an open failure credits the agent who actually replied after an action changes hands', async t => {
  const { draw } = setup(t, { knownReply: () => ({ ...source('Paused.'), author_id: 'pilot' }) });
  const row = draw({ owner: 'another', runs: [completion('failed', now)] });
  await press(row.querySelector('.cover-action-why'));
  assert.match(row.text, /Pilot: Paused/);
  assert.doesNotMatch(row.text, /another/);
});

test('a stale pin cannot start a run, and the current pin may confirm and send exactly once', async t => {
  let current = true;
  const { draw, requests } = setup(t);
  const row = draw({ risky: 'Post the map.' }, 7, { ...ctx, current: () => current });
  const button = row.querySelector('.cover-action-run');
  // Invalidate an already painted button before its click can be handled.
  current = false;
  await press(button);
  assert.equal(row.dataset.phase, 'ready');
  assert.equal(requests.length, 0);
  current = true;
  await press(button);
  await button.onclick({ detail: 2, stopPropagation() {} });
  assert.equal(requests.length, 0);
  const sent = press(button);
  await press(button);
  assert.equal(requests.length, 1);
  requests[0].answer({ status: 'refused', error: { code: 'ACTION_RUNNING' } });
  await sent;
  assert.match(row.text, /already running/);
});

for (const order of ['oldest first', 'newest first']) {
  test(`cover status uses the latest completed reply in ${order} history and ignores skips and timeouts`, t => {
    const lookups = [];
    const { draw } = setup(t, { knownReply: id => { lookups.push(id); return source('Latest tide', 2); } });
    const runs = [completion('failed', now - hour, 1),
      { outcome: 'no_result', run_message_id: 'timed-out', at_ms: now - 120_000 },
      completion('done', now - 60_000, 2),
      { outcome: 'skipped', reason: 'paused', at_ms: now }];
    if (order === 'newest first') runs.reverse();
    const original = [...runs];
    const row = draw({ runs });
    assert.equal(row.dataset.phase, 'done');
    assert.match(row.text, /Latest tide/);
    assert.match(row.querySelector('a').href, /message=m-run-2/);
    assert.deepEqual([...new Set(lookups)], ['m-reply-2']);
    assert.deepEqual(runs, original);
  });
  test(`newer timeout keeps its run link over an older completion in ${order} history`, t => {
    const calls = [];
    const { draw } = setup(t, { knownReply: id => calls.push(id), readReply: id => calls.push(id) });
    const runs = [completion('done', now - 24 * hour, 1),
      { outcome: 'no_result', run_message_id: 'm-no-reply', started_ms: now - hour, at_ms: now },
      { outcome: 'skipped', reason: 'paused', at_ms: now + 1 }];
    if (order === 'newest first') runs.reverse();
    const row = draw({ runs });
    assert.equal(row.dataset.phase, 'silent');
    assert.match(row.text, /No result yet/);
    assert.match(row.querySelector('a').href, /message=m-no-reply/);
    assert.deepEqual(calls, []);
  });
}

test('reply-less slots never issue a lookup or paint a successful result', t => {
  const { draw } = setup(t, { knownReply: () => assert.fail('no reply to look up'),
    readReply: () => assert.fail('no reply to fetch') });
  const skip = { outcome: 'skipped', at_ms: now, reason: 'running' };
  const row = draw({ runs: [skip] });
  assert.equal(row.dataset.phase, 'ready');
  assert.equal(row.querySelector('a'), null);
  draw({ runs: [skip, { outcome: 'no_result', run_message_id: 'm-old', started_ms: now - hour, at_ms: now }] });
  assert.equal(row.dataset.phase, 'silent');
  assert.match(row.querySelector('a').href, /message=m-old/);
});
