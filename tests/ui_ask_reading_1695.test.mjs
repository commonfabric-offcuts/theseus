import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const look = readFileSync('web/look.css', 'utf8');
const stack = readFileSync('web/stack-look.css', 'utf8');

test('Ask prose joins the shared reading rule without styling action or metadata containers', () => {
  const start = look.indexOf(':root :is(.notebook-rendered, .deck-opening');
  assert.notEqual(start, -1);
  const hosts = look.slice(start, look.indexOf('{', start));
  for (const name of ['cover-wait-question', 'cover-wait-lead', 'cover-words', 'cover-payload-text',
    'agent-card-wait-source', 'agent-card-ask-words', 'for-you-context', 'for-you-answer-words', 'wh-question', 'wh-explanation']) {
    assert.ok(hosts.includes('.' + name), name);
  }
  assert.match(hosts, /:where\(\.wheelhouse \.wh-wait\) :is\(\.wh-question, \.wh-explanation\)/);
  assert.match(hosts, /\.agent-card-wait-row:not\(\[data-release-item\] \*, \.for-you-deadline \*\)/);
  assert.doesNotMatch(stack, /\.cover-wait-lead\s*\{[^}]*line-height/);
});
