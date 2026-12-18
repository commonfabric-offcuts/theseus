import test from 'node:test';
import assert from 'node:assert/strict';
import cases from './fixtures/shared_message_links.json' with { type: 'json' };
import { formatWords } from '../web/message-format.mjs';
import { document1178 } from './fixtures/angle_links_1178.mjs';
import { linksIn, sharedMessageLinks } from '../web/things-rail.mjs';

for (const { name, body, items } of cases) {
  test(`shared message links: ${name}`, () => assert.deepEqual(sharedMessageLinks(body), items));
}

test('written angle addresses in Knowledge and the rail open the same destination as Feed', () => {
  for (const target of ['a path(b)?x=1&y=2!', 'a%20b  c\\<d\\>?q=two words#page 1', 'end space ']) {
    const body = '[Map](<https://elsewhere.example/' + target + '>)';
    const feed = formatWords(document1178().createElement('div'), body);
    const url = feed.querySelector('a').href;
    assert.deepEqual(linksIn(body), [{ url, text: 'Map' }]);
    assert.deepEqual(sharedMessageLinks(body), [{ url, title: 'Map', kind: 'WEB', position: 0 }]);
  }
});
