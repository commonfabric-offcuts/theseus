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

function setupEditor(fields = {}) {
  return editor({
    attempts: {}, roleRevision: 1, savedRoles: new Set(['build']), roles: new Set(['build']),
    prompt: {current_version: 1, prompt: {body: 'Saved'}}, promptReady: true,
    roleWrite: {note: {}}, promptWrite: {note: {}}, text: {value: 'Saved', focus() {}},
    saveButton: {focus() {}}, ...fields,
  });
}

test('1494 restoring a prompt makes a draft against the latest revision and keeps original line endings', async () => {
  const calls = [];
  const sheet = setupEditor({
    async read(name, args) {
      calls.push({name, args});
      return {actor_id: 'workshop-agent', instance_id: 'workshop', current_version: 3,
        prompt: {version: 1, body: 'First\r\nsecond'}};
    },
    roleRevision: 3, prompt: {current_version: 3, prompt: {body: 'Saved'}},
  });
  await sheet.restorePrompt(1);
  assert.deepEqual(calls, [{name: 'agent_prompt', args: {actor_id: 'workshop-agent', version: 1}}]);
  assert.deepEqual(sheet.changes(), {roles: false, prompt: true});
  assert.equal(sheet.roleRevision, 3);
  assert.equal(sheet.prompt.current_version, 3);
  assert.equal(sheet.promptBody(), 'First\r\nsecond');
  assert.equal(sheet.prompt.prompt.body, 'Saved');
  assert.deepEqual([...sheet.savedRoles], ['build']);
});

test('1494 a late or mismatched version cannot overwrite a draft or move a save to a different agent', async () => {
  const sheet = setupEditor({
    async read() { return {instance_id: 'workshop', actor_id: 'other', prompt: {version: 1, body: 'Other'}}; },
  });
  await sheet.restorePrompt(1);
  assert.match(sheet.promptWrite.note.textContent, /could not be confirmed/);
  assert.equal(sheet.text.value, 'Saved');
  sheet.read = async () => {
    sheet.current = () => false;
    return {instance_id: 'workshop', actor_id: 'workshop-agent', prompt: {version: 1, body: 'Old'}};
  };
  await sheet.restorePrompt(1);
  assert.equal(sheet.text.value, 'Saved');
});

test('1494 live changes refresh a clean editor but guard both drafts and pending retries', () => {
  const calls = [];
  const sheet = setupEditor({
    refreshPrompt() { calls.push(['prompt']); },
  });
  const row = {role_revision: 2, prompt: {version: 2}};
  sheet.showUpdates({role_revision: 1, prompt: {version: 1}});
  assert.deepEqual(calls, []);
  sheet.showUpdates(row);
  assert.deepEqual(calls, [['prompt']]);
  sheet.text.value = 'Local draft';
  sheet.roles.add('audit');
  sheet.showUpdates(row);
  assert.equal(sheet.promptReady, false);
  assert.equal(sheet.keepPromptDraft, true);
  assert.equal(sheet.text.value, 'Local draft');
  assert.deepEqual([...sheet.roles], ['build', 'audit']);
  assert.equal(calls.length, 1);

  const retry = setupEditor({attempts: {prompt: {id: 'same-operation'}},
    refreshRoles() { assert.fail('unexpected reload'); }, refreshPrompt() { assert.fail('unexpected reload'); }});
  retry.showUpdates(row);
  assert.equal(retry.attempts.prompt.id, 'same-operation');
});

test('1494 a read newer than the save receipt clears the prior success note', async () => {
  const sheet = setupEditor({
    promptWrite: {note: {textContent: 'Saved as v2.'}}, comparison: {replaceChildren() {}},
    paintHistory() {},
    async readPromptVersions() {
      const target = {instance_id: 'workshop', actor_id: this.actor};
      return {prompt: {...target, current_version: 3, prompt: {body: 'Later'}}, history: {...target, items: []}};
    },
  });
  await sheet.refreshPrompt(false, 2);
  assert.equal(sheet.text.value, 'Later');
  assert.equal(sheet.promptWrite.note.textContent, '');
});

test('1494 history and comparison link the editor to the readable request only', () => {
  const doc = { createElement(tag) {
    return { tag, children: [], setAttribute(k, v) { this[k] = v; }, append(...nodes) { this.children.push(...nodes); } };
  } };
  const sheet = setupEditor({ doc });
  const version = { version: 3, editor_name: 'Alex', recorded_ms: 1, because_message_id: 'm-2' };
  assert.equal(sheet.versionSource(version).children.length, 0);
  const cited = { ...version, because_topic_id: 'a & b' };
  const source = sheet.versionSource({ ...cited, because_author_name: 'Morgan' });
  assert.match(source.textContent, /v3 · Alex/);
  const link = source.children.find(node => node.tag === 'a');
  assert.equal(link.href, '?topic=a+%26+b&message=m-2');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener');
  assert.equal(link.textContent, 'Morgan’s message');
  assert.equal(link['aria-label'], 'Morgan’s message for v3 (opens in a new tab)');
  assert.equal(sheet.versionSource(cited, true).children.at(-1).textContent, 'Owner’s message');
});

test('1494 restore preserves a declined draft and a pending save', async () => {
  const sheet = setupEditor({
    read() { assert.fail('no version should load'); },
    doc: { defaultView: { confirm: () => false } },
    text: { value: 'In progress' },
  });
  await sheet.restorePrompt(1);
  assert.equal(sheet.text.value, 'In progress');
  sheet.attempts.prompt = { id: 'retry-me' };
  sheet.doc.defaultView.confirm = () => true;
  await sheet.restorePrompt(1);
  assert.equal(sheet.attempts.prompt.id, 'retry-me');
});
