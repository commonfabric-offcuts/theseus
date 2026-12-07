import assert from 'node:assert/strict';
import test from 'node:test';
import { outputHref } from '../web/team-agent-outputs.js';

test('Team output tiles use the readable message, exact Notebook revision and release routes', () => {
  const file = { topic_id: 'topic', source_ref: { kind: 'message', id: 'message' } };
  assert.equal(outputHref({ kind: 'file', ...file }), '?topic=topic&message=message');
  assert.equal(outputHref({ kind: 'page', owner_scope: { kind: 'workspace', id: 'team' },
    source_ref: { kind: 'memory', id: 'page', revision: 3 } }), '?workspace=team&page=page&revision=3');
  assert.equal(outputHref({ kind: 'release', topic_id: 'releases', message_id: 'record' }),
    '?topic=releases&message=record');
  assert.equal(outputHref({ kind: 'release', topic_id: 'releases' }), '?topic=releases');
  assert.equal(outputHref({ kind: 'release' }), null);
  assert.equal(outputHref({ kind: 'payload', ...file, link: '/preview' }, 'https://fixture.example/'),
    'https://fixture.example/preview');
  assert.equal(outputHref({ kind: 'payload', ...file, link: 'javascript:void(0)' }, 'https://fixture.example/'),
    '?topic=topic&message=message');
});
