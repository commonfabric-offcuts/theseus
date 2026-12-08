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
