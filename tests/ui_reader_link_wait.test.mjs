import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { linkedReaderText } from './stack_native.mjs';

const url = 'http://localhost/?topic=order&message=b4';

test('a Reader link waits for the target document, open dialog and source text', async () => {
  const location = { href: 'http://localhost/?topic=order' };
  const navigation = { name: location.href };
  const performance = { getEntriesByType: type => type === 'navigation' ? [navigation] : [] };
  const elements = new Map();
  const document = { querySelector: selector => elements.get(selector) ?? null };
  const page = { evaluate: code => vm.runInNewContext(code, { location, performance, document }) };
  const ready = async () => (await linkedReaderText(page, url))?.includes('Item 731 b4');

  elements.set('#reader', { open: true });
  elements.set('#source-body', { textContent: 'Item 731 b4' });
  assert.ok(!await ready(), 'the previous document cannot satisfy the wait');
  navigation.name = url;
  elements.clear();
  assert.ok(!await ready(), 'the reader has not been parsed yet');
  elements.set('#reader', { open: true });
  assert.ok(!await ready(), 'the source body has not been parsed yet');
  elements.set('#source-body', { textContent: 'Item 731 b3' });
  assert.ok(!await ready(), 'the previous reply is still displayed');
  elements.get('#source-body').textContent = 'Item 731 b4';
  elements.get('#reader').open = false;
  assert.ok(!await ready(), 'a closed reader cannot satisfy the wait');
  elements.get('#reader').open = true;
  assert.ok(await ready(), 'the app can remove the message from the address after consuming the link');
});

test('a Reader link propagates browser evaluation errors', async () => {
  const failure = new Error('page evaluation failed');
  const page = { evaluate: async () => { throw failure; } };
  await assert.rejects(() => linkedReaderText(page, url), failure);
});
