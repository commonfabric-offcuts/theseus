import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sharedMessageLinks } from '../web/things-rail.mjs';

const cases = JSON.parse(readFileSync(new URL('./fixtures/shared_message_links.json', import.meta.url), 'utf8'));
for (const { name, body, items } of cases) {
  test(`shared message links: ${name}`, () => assert.deepEqual(sharedMessageLinks(body), items));
}
