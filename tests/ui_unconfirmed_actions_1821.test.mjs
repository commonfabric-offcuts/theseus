import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionTimings } from '../web/action-timing.mjs';
import { AttemptError } from '../web/api.mjs';
import { Editor } from '../web/editor.mjs';
import { healthLines } from '../web/health.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { Reactions } from '../web/reactions.mjs';
import { EditorSession, RuntimeAuthority } from '../web/session.mjs';

const instanceId = 'instance', authority = { authority_id: 'authority', authority_epoch: 'epoch', continuity: 'initial' };
const recorder = () => new ActionTimings({ instanceId, build: 'loaded-build', frame: null, Observer: null,
  timers: { setTimeout: () => 1, clearTimeout() {} } });

function details(row) {
  const now = 1000000;
  const timing = { retained: 1, record_limit: 256, retention_ms: 3600000, window_start_ms: now, window_end_ms: now,
    counts: { complete: 0, failed: 0, incomplete: 0, running: 0, [row.outcome]: 1 }, cap_dropped: 0, expired: 0,
    local_lost: 0, report_failures: 0, slowest: [row], unfinished: ['incomplete', 'running'].includes(row.outcome) ? [row] : [] };
  return healthLines({ runner: {}, agents: [], tab_performance: timing }, { now }).find(line => line.key === 'action-timing').details;
}

const cases = [
  ['unknown', new AttemptError('Unconfirmed', 500, { error: { code: 'REQUEST_UNCONFIRMED' } })],
  ['unknown', Error('No receipt')],
  ['transport', new AttemptError('Offline')],
  ['refused', new AttemptError('Busy', 503, { error: { code: 'SERVER_BUSY' } })],
  ['refused', new AttemptError('Restarted', 401, { error: { code: 'SESSION_REQUIRED' } })],
  ['refused', new AttemptError('Invalid', 400, { error: { code: 'INVALID' } })],
  ['refused', { status: 'rejected', recorded: true, error: { code: 'REVISION_CONFLICT', message: 'Changed' } }],
];

function checkTiming(trace, failure) {
  const row = trace.snapshot();
  assert.equal(row.failure, failure);
  const label = failure === 'unknown' ? 'unconfirmed' : failure;
  const slow = details(row).find(line => line.startsWith(row.kind + ':'));
  const expected = row.outcome === 'failed' && failure === 'unknown' ? 'unconfirmed' : row.outcome + ' (' + label + ')';
  assert.equal(slow.split(' · ')[1], expected);
}

test('1821 thumb observations depend on the answer, whether shown on the card or thrown', async () => {
  const owner = recorder();
  for (const [failure, response] of cases) {
    const item = { id: 'message' };
    const api = { command: async () => { if (response instanceof Error) throw response; return response; },
      view: async () => ({ instance_id: instanceId, message_id: item.id }) };
    const reactions = new Reactions({ api, instanceId, authority: () => authority });
    for (const show of [true, false]) {
      const timing = owner.begin('thumb');
      let said;
      const action = reactions.thumb(item, true, show ? value => { said = value; } : null, timing);
      if (!show || failure === 'transport') await assert.rejects(action);
      else {
        assert.equal(await action, null);
        assert.equal(said.receipt ?? said.error, response);
      }
      assert.equal(timing.row.outcome, 'failed');
      checkTiming(timing, failure);
    }
  }
});

test('1821 send preparation keeps the original operation and reports its failure without sending', async () => {
  for (const [failure, response] of cases) {
    const editor = new Editor({ instanceId, actor: 'person', sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic', kind: 'reply' },
      { id: 'draft', generation: 'A', revision: 0 });
    const rows = new Map(), calls = [];
    const journal = new RecoveryJournal({ put: async row => rows.set(row.id, structuredClone(row)), get: async id => structuredClone(rows.get(id)) }, 'tab');
    const api = { command: async envelope => {
      calls.push(envelope);
      const receipt = { instance_id: instanceId, operation_id: envelope.operation_id, kind: envelope.kind, recorded: true };
      if (envelope.kind === 'draft.save') return { ...receipt, status: 'committed', result: { draft_id: 'draft', generation: 'A', draft_revision: 1 } };
      if (response instanceof Error) throw response;
      return { ...receipt, ...response };
    } };
    const session = new EditorSession(editor, { api, authority, runtime: new RuntimeAuthority({ api, instanceId, authority }), journal });
    editor.edit({ body: 'Keep this reply' });
    const timing = recorder().begin('send');
    const item = await session.send({ timing });
    assert.deepEqual(calls.map(c => c.kind), ['draft.save', 'submission.prepare']);
    assert.equal(calls[1].operation_id, item.prepareOperationId);
    if (response.recorded) assert.equal(item.receipt.error.code, 'REVISION_CONFLICT');
    else assert.equal(item.blocked.operationId, item.prepareOperationId);
    assert.doesNotMatch(JSON.stringify(await journal.own(editor.key)), /elapsed_ms|overhead_ms|loaded-build/);
    if (failure === 'unknown') assert.equal(timing.row.outcome, 'failed');
    checkTiming(timing, failure);
    if (failure !== 'unknown') continue;

    // A later attempt checks the same operation. A saved refusal there
    // must never inherit the earlier observation's unconfirmed status.
    api.view = async (name, args) => {
      assert.equal(name, 'operation');
      assert.equal(args.operation_id, item.prepareOperationId);
      return { instance_id: instanceId, operation_id: args.operation_id, kind: 'submission.prepare',
        status: 'rejected', recorded: true, error: { code: 'INVALID', message: 'Invalid' } };
    };
    const retry = recorder().begin('send');
    await session.send({ timing: retry });
    assert.equal(item.receipt.error.code, 'INVALID');
    assert.equal(calls.length, 2);
    checkTiming(retry, 'refused');
    checkTiming(timing, 'unknown');
  }
});

test('1821 Health uses the same label on slow and unfinished actions, keeping existing codes intact', () => {
  const row = recorder().begin('send').snapshot();
  for (const outcome of ['running', 'incomplete', 'failed']) {
    for (const failure of ['unknown', 'refused', 'transport', 'storage', 'timeout', 'unsupported', 'retired', 'cancelled', null]) {
      const lines = details({ ...row, outcome, failure }).filter(line => /^(?:Unfinished )?send:/.test(line));
      assert.equal(lines.length, outcome === 'failed' ? 1 : 2);
      const label = failure === 'unknown' ? 'unconfirmed' : failure;
      const expected = failure === 'unknown' && outcome === 'failed' ? 'unconfirmed' : outcome + (label ? ' (' + label + ')' : '');
      for (const line of lines) {
        const status = line.startsWith('Unfinished ') ? line.split(': ')[1].split(';')[0] : line.split(' · ')[1];
        assert.equal(status, expected, line);
      }
    }
  }
});
