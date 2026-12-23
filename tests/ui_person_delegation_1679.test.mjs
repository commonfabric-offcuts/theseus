import assert from 'node:assert/strict';
import test from 'node:test';
import { operatorWriting } from '../web/operator-delegation.mjs';

test('a private person topic clears the previous outcome’s posting controls and mounts none', () => {
  const controls = new Set(['.operator-writing-button', '.operator-writing']);
  const host = {
    querySelector: selector => controls.has(selector) ? { remove: () => controls.delete(selector) } : null,
    ownerDocument: { createElement: tag => assert.fail(`unexpected ${tag} on a person page`) },
  };
  operatorWriting(host, {
    bootstrap: { actor: 'tony', operator_delegation: true },
    topic: { id: 'dm', workspace_id: 'w-people', owner_id: 'theseus', archived: false },
  });
  assert.equal(controls.size, 0);
});
