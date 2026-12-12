import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('card and window text is not copied to a native title', async () => {
  for (const file of ['for-you-row.mjs', 'message-windows.mjs', 'dossier-cover.mjs']) {
    const source = await readFile(new URL('../web/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\.title\s*=\s*[\w$]+\.textContent\b/u, file);
  }
});
