import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentCreation, AgentDraft } from '../web/agent-creation.mjs';
import { AgentColors } from '../web/colors.mjs';

test('resuming setup restores only the confirmed agent’s color and keeps newer choices', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const bootstrap = {
    instance_id: 'fixture', actor: 'owner', actor_kind: 'human',
    authority: { authority_id: 'authority', authority_epoch: 'epoch' },
  };
  const fresh = () => new AgentColors({ api: {}, instanceId: 'fixture', authority: () => bootstrap.authority });
  const colors = fresh();
  const options = { bootstrap, storage, colors, workspace: 'work' };
  const creator = new AgentCreation(options);
  const save = actor_id => creator.save({ configured: true, receipts: {
    agent: { result: { agent: { id: 'zinnia', name: 'Zinnia' } } },
    color: { result: { actor_id, color: 'violet', color_revision: 1 } },
  } });
  save('other');
  new AgentCreation(options);
  assert.equal(colors.chosen('other'), null);
  assert.equal(colors.chosen('zinnia'), null);
  save('zinnia');
  new AgentCreation(options);
  assert.equal(colors.chosen('zinnia'), 'violet');
  assert.equal(colors.envelope('zinnia', 'peach').envelope.expected.color_revision, 1);
  colors.remember('zinnia', { color: 'peach', color_revision: 2 });
  new AgentCreation(options);
  assert.equal(colors.chosen('zinnia'), 'peach');
  const reloaded = new AgentCreation({ ...options, colors: fresh() });
  assert.equal(reloaded.colors.chosen('zinnia'), 'peach');
  assert.equal(reloaded.colors.envelope('zinnia', 'green').envelope.expected.color_revision, 2);
  assert.equal(reloaded.record.receipts.color.result.color, 'violet');
  reloaded.colors.remember('zinnia', { color: null, color_revision: 3 });
  reloaded.keepLatestColor();
  const reset = new AgentCreation({ ...options, colors: fresh() });
  assert.equal(reset.colors.chosen('zinnia'), null);
  assert.equal(reset.colors.envelope('zinnia', 'green').envelope.expected.color_revision, 3);
});

for (const hosted of [true, false]) {
  test(`Team refreshes during a delayed ${hosted ? 'seat' : 'sign-in'} read cause one follow-up`, async () => {
    const agent = { id: 'arrival' }, team = { workspace_id: 'work' };
    const seat = { id: 'seat', agent_id: agent.id, version: 1, state: 'pending' };
    const first = Promise.withResolvers();
    const reads = [];
    const draft = Object.assign(Object.create(AgentDraft.prototype), {
      workspace: team.workspace_id, teams: new Map(), current: () => true,
      creation: { record: { form: { primary: { id: team.workspace_id } } } },
      created: { agent, seat: hosted ? seat : null }, done: {}, state: { dataset: {} },
      paint() {}, finish() {},
      read(view, target) {
        reads.push([view, target]);
        if (reads.length === 1) return first.promise;
        return hosted ? { seat: { ...seat, version: 2, state: 'ready' } } : { ...target, signed_in_ms: 200 };
      },
    });
    const pending = draft.observe(team);
    await draft.observe(team);
    await draft.observe(team);
    assert.equal(reads.length, 1);
    first.resolve(hosted ? { seat } : { ...team, actor_id: agent.id, signed_in_ms: null });
    await pending;
    assert.equal(reads.length, 2);
    assert.deepEqual(reads[1], reads[0]);
    assert.equal(draft.settled, true);
  });
}

test('a canceled roster catch-up keeps setup until Team catches up with the Ready seat', async () => {
  const seat = { id: 'seat', agent_id: 'arrival', version: 1, state: 'pending' };
  const team = state => ({ workspace_id: 'work', items: [{ actor_id: seat.agent_id, seat_state: state }] });
  let refreshes = 0, finishes = 0;
  const draft = Object.assign(Object.create(AgentDraft.prototype), {
    workspace: 'work', teams: new Map(), current: () => true,
    creation: { record: { form: { primary: { id: 'work' } } } },
    created: { agent: { id: seat.agent_id }, seat }, state: { dataset: {} }, done: {},
    paint() {}, finish() { finishes++; },
    read: async () => ({ seat: { ...seat, state: 'ready', version: 2 } }),
    refresh: async () => { refreshes++; return false; },
  });
  await draft.observe(team('pending'));
  assert.equal(refreshes, 1);
  assert.equal(finishes, 0);
  await draft.observe(team('ready'));
  assert.equal(refreshes, 1);
  assert.equal(finishes, 1);
});

test('hosted creation writes the kickoff prompt with the seat and keeps the Core baseline', async () => {
  const requests = [];
  const values = new Map();
  const agent = { id: 'fixture-agent', name: 'Fixture agent' };
  const outcome = { id: 'work', version: 4 };
  const bootstrap = {
    instance_id: 'fixture', actor: 'owner', actor_kind: 'human',
    authority: { authority_id: 'authority', authority_epoch: 'epoch' },
  };
  const creator = new AgentCreation({
    bootstrap, workspace: outcome.id, id: () => 'request-' + requests.length,
    storage: {
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    read: async (name, target) => {
      assert.equal(name, 'agent_prompt');
      assert.equal(target.actor_id, agent.id);
      return { actor_id: agent.id, current_version: 1, prompt: { source_kind: 'seat_role' } };
    },
    api: {
      command: async request => {
        requests.push(request);
        const seat = { id: 'seat-fixture', agent_id: agent.id, role: request.args.role };
        const result = request.kind === 'workspace.hosted_seat_add'
          ? { workspace_id: outcome.id, agent, seat, seat_request_id: seat.id }
          : { actor_id: agent.id, color: request.args.color };
        return { instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
          recorded: true, status: 'committed', result };
      },
    },
  });
  creator.begin({ primary: outcome, outcomes: [outcome], program: 'hosted', name: agent.name,
    roles: [], prompt: 'Check the fixture outcome.', color: 'moss' });
  const result = await creator.create();
  assert.deepEqual(requests.map(request => request.kind), ['workspace.hosted_seat_add', 'color.set']);
  assert.equal(requests[0].args.role, 'Check the fixture outcome.');
  assert.equal(result.seat.agent_id, agent.id);
});

test('inline creation sends workspace.agent_invite with harness carbon and keeps the sign-in prompt', async () => {
  const requests = [];
  const values = new Map();
  const agent = { id: 'carbon-agent', name: 'Carbon agent' };
  const outcome = { id: 'work', version: 4 };
  const bootstrap = {
    instance_id: 'fixture', actor: 'owner', actor_kind: 'human',
    authority: { authority_id: 'authority', authority_epoch: 'epoch' },
  };
  const creator = new AgentCreation({
    bootstrap, workspace: outcome.id, id: () => 'request-' + requests.length,
    storage: {
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    read: async (name, target) => {
      assert.equal(target.actor_id, agent.id);
      return name === 'agent_roles' ? { actor_id: agent.id, role_revision: 0 }
        : { actor_id: agent.id, current_version: 0 };
    },
    api: {
      command: async request => {
        requests.push(request);
        const result = request.kind === 'workspace.agent_invite'
          ? { workspace_id: outcome.id, agent, harness: request.args.harness }
          : request.kind === 'agent_roles.set' ? { actor_id: agent.id, roles: request.args.roles }
            : request.kind === 'agent_prompt.save' ? { actor_id: agent.id, version: 1 }
              : { actor_id: agent.id, color: request.args.color };
        const signIn = request.kind === 'workspace.agent_invite'
          ? { sign_in: { written: true, path: '/i/carbon-agent.profile.json', prompt: 'You run in Carbon.' } } : {};
        return { instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
          recorded: true, status: 'committed', result, ...signIn };
      },
    },
  });
  creator.begin({ primary: outcome, outcomes: [outcome], program: 'carbon', name: agent.name,
    roles: ['build'], prompt: 'Ship Carbon.', color: 'moss' });
  const result = await creator.create();
  assert.deepEqual(requests.map(request => request.kind),
    ['workspace.agent_invite', 'agent_roles.set', 'agent_prompt.save', 'color.set']);
  assert.equal(requests[0].args.harness, 'carbon');
  assert.equal(creator.record.receipts.agent.signIn.prompt, 'You run in Carbon.');
  assert.equal(result.agent.id, agent.id);
  assert.equal(result.seat, undefined);
});

for (const entry of ['topic', 'outcome', 'outside', 'hosted setup']) {
  test(`creation from a saved ${entry} draft resumes the recorded participation request`, async () => {
    const values = new Map();
    const storage = {
      getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    };
    const agent = { id: 'fixture-agent', name: 'Fixture agent' };
    const outcome = { id: 'work', version: 4 };
    const primary = entry === 'outside' ? { id: 'other-outcome', version: 3 } : outcome;
    const topicId = 'fixture-topic';
    const requests = [], reads = [];
    const options = {
      bootstrap: { instance_id: 'fixture', actor: 'owner', authority: { authority_id: 'authority', authority_epoch: 'epoch' } },
      workspace: outcome.id, storage, id: () => 'request-' + requests.length,
      read: async (name, target) => {
        reads.push([name, target]);
        if (name === 'workspace') return { workspace: outcome };
        assert.deepEqual([name, target], ['topic', { topic_id: topicId }]);
        return { topic: { id: topicId, version: 7 } };
      },
      api: {
        command: async request => {
          requests.push(request);
          let result;
          switch (request.kind) {
            case 'workspace.hosted_seat_add':
              result = { workspace_id: primary.id, agent, seat_request_id: 'seat-fixture',
                seat: { id: 'seat-fixture', agent_id: agent.id, role: request.args.role } };
              break;
            case 'color.set':
              result = { actor_id: agent.id, color: request.args.color };
              break;
            case 'workspace.member_set':
              assert.deepEqual(request.target, { workspace_id: outcome.id });
              assert.equal(request.expected.workspace_revision, 4);
              result = { workspace_id: outcome.id, actor_id: agent.id, present: true };
              break;
            case 'workspace.hosted_seat_retry':
              if (requests.filter(row => row.kind === 'workspace.hosted_seat_retry').length === 1) throw Error('Connection interrupted');
              result = { seat: { id: 'seat-fixture', agent_id: agent.id, state: 'pending' } };
              break;
            case 'participation.set':
              assert.deepEqual(request.target, { topic_id: topicId });
              assert.equal(request.expected.topic_revision, 7);
              if (requests.filter(row => row.kind === 'participation.set').length === 1) throw Error('Connection interrupted');
              result = { topic_id: topicId, actor_id: agent.id, present: true };
              break;
            default: assert.fail(request.kind);
          }
          return { instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
            recorded: true, status: 'committed', result };
        },
      },
    };
    const first = new AgentCreation({ ...options, topicId: entry === 'topic' ? topicId : null });
    first.begin({ primary, outcomes: [primary], program: 'hosted', name: agent.name,
      roles: [], prompt: '', color: 'moss' });
    const setup = entry === 'hosted setup' ? ['workspace.hosted_seat_retry', 'workspace.hosted_seat_retry'] : [];
    if (setup.length) {
      await first.create();
      await assert.rejects(first.step('seat-retry:1', setup[0], { workspace_id: primary.id, seat_request_id: 'seat-fixture' },
        {}, { seat_revision: 1 }, () => true), /Connection interrupted/);
    }
    const fromTopic = new AgentCreation({ ...options, topicId });
    assert.equal(fromTopic.key, first.key);
    assert.equal(fromTopic.topicId, topicId);
    await assert.rejects(fromTopic.create(), /Connection interrupted/);
    assert.equal(new AgentCreation({ ...options, topicId: 'another-topic' }).record, null);
    const resumed = new AgentCreation({ ...options, topicId: entry === 'topic' ? topicId : null });
    assert.equal(resumed.topicId, topicId, 'the saved outcome key carries the exact topic on retry');
    assert.deepEqual((await resumed.create()).agent, agent);
    const membership = entry === 'outside' ? ['workspace.member_set'] : [];
    assert.deepEqual(requests.map(request => request.kind),
      ['workspace.hosted_seat_add', 'color.set', ...setup, ...membership, 'participation.set', 'participation.set']);
    if (setup.length) assert.deepEqual(requests[2], requests[3]);
    assert.deepEqual(requests.at(-2), requests.at(-1));
    assert.equal(reads.filter(([name]) => name === 'topic').length, 1);
    if (entry === 'topic') assert.equal(new AgentCreation(options).record, null);
  });
}
