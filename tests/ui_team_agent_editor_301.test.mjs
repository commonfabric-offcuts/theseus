import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TeamAgentEditor } from '../web/team-agent-editor.mjs';

const editor = fields => Object.assign(Object.create(TeamAgentEditor.prototype), {
  actor: 'workshop-agent', instanceId: 'workshop', current: () => true, controls() {},
}, fields);

test('a reopened editor retries the same save after an unrecorded failure', async () => {
  const attempts = {};
  const args = { body: 'Preserve these exact words.' };
  const expected = { prompt_revision: 3 };
  const requests = [];
  const section = { key: 'prompt', note: {}, busy: false };
  const kind = 'agent_prompt.save';
  const refused = editor({
    attempts,
    async send(kind, target, args, expected, id) {
      requests.push({kind, target, args, expected, id});
      return {instance_id: 'workshop', operation_id: id, kind, status: 'rejected', recorded: false,
        error: {code: 'INTERNAL_ERROR'}};
    },
  });
  assert.equal(await refused.write(section, kind, args, expected), null);
  assert.match(section.note.textContent, /Confirmation is unknown/);

  const reopened = editor({
    attempts,
    async send(kind, target, args, expected, id) {
      requests.push({kind, target, args, expected, id});
      return {instance_id: 'workshop', operation_id: id, kind, status: 'committed', recorded: true,
        result: {actor_id: target.actor_id, version: 4}};
    },
  });
  assert.deepEqual(await reopened.write(section, kind, {body: 'Different words.'}, {prompt_revision: 4}),
    {actor_id: 'workshop-agent', version: 4});
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(attempts, {});
});

test('prompt history starts from the exact saved version displayed', async () => {
  const seen = [];
  const page = editor({
    async read(name, args) {
      seen.push({name, args});
      return name === 'agent_prompt' ? {current_version: 2} : {items: [{version: 2}, {version: 1}]};
    },
  });
  const {prompt, history} = await page.readPromptVersions();
  assert.equal(prompt.current_version, 2);
  assert.equal(history.items[0].version, 2);
  assert.deepEqual(seen, [
    {name: 'agent_prompt', args: {actor_id: 'workshop-agent'}},
    {name: 'agent_prompt_history', args: {actor_id: 'workshop-agent', cursor: 3, limit: 8}},
  ]);
});

test('a definite refusal leaves the prompt editor ready to try different text or another source', async () => {
  const kind = 'agent_prompt.save';
  const section = {key: 'prompt', note: {}, busy: false};
  const attempts = {};
  const core = editor({
    attempts,
    async send(kind, _target, _args, _expected, id) {
      return {instance_id: 'workshop', operation_id: id, kind, status: 'rejected', recorded: false,
        error: {code: 'INVALID_ARGUMENT', message: 'Write or choose a nonempty prompt'}};
    },
  });
  const web = editor({
    attempts,
    async send() {
      throw Object.assign(Error('The request exceeds this instance limit.'), {
        status: 413, details: {error: {code: 'ENVELOPE_TOO_LARGE'}},
      });
    },
  });
  const expected = {prompt_revision: 1};
  assert.equal(await core.write(section, kind, {notebook: {item_id: 'blank', revision: 1}}, expected), null);
  assert.equal(section.note.textContent, 'Write or choose a nonempty prompt');
  assert.deepEqual(attempts, {});
  assert.equal(await web.write(section, kind, {body: 'Too long'}, expected), null);
  assert.equal(section.note.textContent, 'The request exceeds this instance limit.');
  assert.deepEqual(attempts, {});
});

test('one save records both changed fields and stops if the role save fails', async () => {
  const writes = [];
  let rolesAccepted = true;
  const sheet = editor({
    saveButton: {disabled: false},
    text: {value: 'New prompt'},
    changes: () => ({roles: true, prompt: true}),
    async saveRoles() {
      writes.push('roles');
      return rolesAccepted;
    },
    async savePrompt(args) { writes.push(args); },
  });
  await sheet.saveChanges();
  assert.deepEqual(writes, ['roles', {body: 'New prompt'}]);
  assert.equal(sheet.savingChanges, false);

  writes.length = 0;
  rolesAccepted = false;
  await sheet.saveChanges();
  assert.deepEqual(writes, ['roles']);
});

test('the retry selects only the captured command when a later draft also changed', () => {
  const sheet = editor({
    attempts: {},
    roles: new Set(['build', 'audit']),
    savedRoles: new Set(['build']),
    prompt: {prompt: {body: 'Saved text'}},
    text: {value: 'New text'},
  });
  assert.deepEqual(sheet.changes(), {roles: true, prompt: true});
  sheet.attempts.roles = {};
  assert.deepEqual(sheet.changes(), {roles: true, prompt: false});
  delete sheet.attempts.roles;
  sheet.attempts.prompt = {};
  assert.deepEqual(sheet.changes(), {roles: false, prompt: true});
});
