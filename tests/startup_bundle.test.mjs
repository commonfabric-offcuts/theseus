import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

test('the committed startup archive matches the web modules in the release tree', async t => {
  // A matching digest alone cannot tell us whether the server fell back to source modules.
  const probe = fileURLToPath(new URL('./fixtures/startup_bundle.py', import.meta.url));
  const { limit, modules, served } = JSON.parse(execFileSync('/usr/bin/python3', ['-IB', probe]));
  const digest = createHash('sha256');
  for (const path of (await modulePaths()).sort()) {
    const bytes = await readFile(join(web, path));
    digest.update(path + '\0' + bytes.length + '\0');
    digest.update(bytes);
  }
  const compressed = await readFile(join(web, 'startup-modules.json.gz'));
  let expanded;
  try {
    expanded = gunzipSync(compressed, { maxOutputLength: limit });
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') assert.fail(`Startup archive exceeds the server limit of ${limit} expanded bytes.`);
    throw error;
  }
  t.diagnostic(`Startup archive uses ${expanded.length} of ${limit} expanded bytes. The server loaded ${modules} modules.`);
  const archive = JSON.parse(expanded);
  assert.equal(archive.source, digest.digest('hex'),
    'The startup archive is stale. In tools/web-bundle, run npm ci and npm run build, then commit the archive.');
  assert.ok(served, 'The server did not load and serve every startup chunk from the committed archive.');
  assert.equal(modules, Object.keys(archive.files).length);
});

test('startup keeps the entry separate and groups app dependencies by stable module path', async () => {
  const { files } = JSON.parse(gunzipSync(await readFile(join(web, 'startup-modules.json.gz'))));
  const hot = new Set(['reply-stacks', 'stack-order', 'stack-feed', 'message-menu', 'message-palette',
    'stack-menu-items', 'dossier-settings', 'dossier-chat', 'open-dossiers', 'topic-navigation',
    'freshness', 'command-checks'].map(name => name + '.mjs'));
  const chunks = ['hot', 0, 1, 2, 3, 4, 5, 6, 7].map(key => 'startup-app-' + key + '.mjs');
  assert.deepEqual(Object.keys(files).filter(name => name.startsWith('startup-app')).sort(), chunks.sort());
  for (const chunk of chunks) assert.ok(files['app.mjs'].includes(`'./${chunk}'`), chunk);
  for (const name of hot) assert.ok(files[name].includes("from './startup-app-hot.mjs'"), name);
  for (const name of ['api.mjs', 'outline-rail.mjs', 'reader.mjs', 'action-timing.mjs']) {
    const bucket = createHash('sha256').update(name).digest()[0] % 8;
    assert.ok(files[name].includes(`from './startup-app-${bucket}.mjs'`), name);
  }
  assert.ok(!files['look.mjs'].includes('startup-app-'));
});
