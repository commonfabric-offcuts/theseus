import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentCreation } from '../web/agent-creation.mjs';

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

test('topic creation resumes the one recorded participation request', async () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const agent = { id: 'fixture-agent', name: 'Fixture agent' };
  const outcome = { id: 'work', version: 4 };
  const requests = [];
  const creatorOptions = {
    bootstrap: { instance_id: 'fixture', actor: 'owner', authority: { authority_id: 'authority', authority_epoch: 'epoch' } },
    workspace: outcome.id, topicId: 'fixture-topic', storage, id: () => 'request-' + requests.length,
    read: async (name, target) => {
      assert.deepEqual([name, target], ['topic', { topic_id: 'fixture-topic' }]);
      return { topic: { id: 'fixture-topic', version: 7 } };
    },
    api: {
      command: async request => {
        requests.push(request);
        let result;
        switch (request.kind) {
          case 'workspace.hosted_seat_add':
            result = { workspace_id: outcome.id, agent, seat_request_id: 'seat-fixture',
              seat: { id: 'seat-fixture', agent_id: agent.id, role: request.args.role } };
            break;
          case 'color.set':
            result = { actor_id: agent.id, color: request.args.color };
            break;
          case 'participation.set':
            assert.deepEqual(request.target, { topic_id: 'fixture-topic' });
            assert.equal(request.expected.topic_revision, 7);
            if (requests.length === 3) throw Error('Connection interrupted');
            result = { topic_id: 'fixture-topic', actor_id: agent.id, present: true };
            break;
          default: assert.fail(request.kind);
        }
        return { instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind,
          recorded: true, status: 'committed', result };
      },
    },
  };
  const first = new AgentCreation(creatorOptions);
  first.begin({ primary: outcome, outcomes: [outcome], program: 'hosted', name: agent.name,
    roles: [], prompt: '', color: 'moss' });
  await assert.rejects(first.create(), /Connection interrupted/);
  const resumed = new AgentCreation(creatorOptions);
  assert.deepEqual((await resumed.create()).agent, agent);
  assert.deepEqual(requests.map(request => request.kind),
    ['workspace.hosted_seat_add', 'color.set', 'participation.set', 'participation.set']);
  assert.deepEqual(requests[2], requests[3]);
  assert.equal(new AgentCreation({ ...creatorOptions, topicId: null }).record, null);
});

test('a topic can resume an earlier outcome draft with its saved scope', () => {
  const values = new Map();
  const options = {
    bootstrap: { instance_id: 'fixture', actor: 'owner', authority: { authority_id: 'authority', authority_epoch: 'epoch' } },
    workspace: 'work',
    storage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
  };
  const team = new AgentCreation(options);
  team.begin({ name: 'Earlier creation' });
  const resumed = new AgentCreation({ ...options, topicId: 'fixture-topic' });
  assert.equal(resumed.key, team.key);
  assert.deepEqual(resumed.record, team.record);
  assert.equal(resumed.topicId, null);
});
