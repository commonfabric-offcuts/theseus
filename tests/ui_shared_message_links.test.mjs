import test from 'node:test';
import assert from 'node:assert/strict';
import cases from './fixtures/shared_message_links.json' with { type: 'json' };
import { sharedMessageLinks } from '../web/things-rail.mjs';

for (const { name, body, items } of cases) {
  test(`shared message links: ${name}`, () => assert.deepEqual(sharedMessageLinks(body), items));
}
