import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';

const web = fileURLToPath(new URL('../web/', import.meta.url));

async function modulePaths(directory = '') {
  const paths = [];
  for (const entry of await readdir(join(web, directory), { withFileTypes: true })) {
    const path = directory ? directory + '/' + entry.name : entry.name;
    if (entry.isDirectory()) paths.push(...await modulePaths(path));
    else if (entry.isFile() && path.endsWith('.mjs')) paths.push(path);
  }
  return paths;
}

test('the committed startup archive matches the web modules in the release tree', async () => {
  const digest = createHash('sha256');
  for (const path of (await modulePaths()).sort()) {
    const bytes = await readFile(join(web, path));
    digest.update(path + '\0' + bytes.length + '\0');
    digest.update(bytes);
  }
  const archive = JSON.parse(gunzipSync(await readFile(join(web, 'startup-modules.json.gz'))));
  assert.equal(archive.source, digest.digest('hex'),
    'The startup archive is stale. In tools/web-bundle, run npm ci and npm run build, then commit the archive.');
});
