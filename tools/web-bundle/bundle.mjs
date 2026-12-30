import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { rollup } from 'rollup';

const web = fileURLToPath(new URL('../../web/', import.meta.url));
const archive = join(web, 'startup-modules.json.gz');
const entries = ['look.mjs', 'app.mjs'];
// Frequently edited modules stay together. Hash web-relative paths so a
// checkout move or a new dependency cannot reshuffle the remaining modules.
const hot = new Set(['reply-stacks', 'stack-order', 'stack-feed', 'message-menu', 'message-palette',
  'stack-menu-items', 'dossier-settings', 'dossier-chat', 'open-dossiers', 'topic-navigation',
  'freshness', 'command-checks'].map(name => name + '.mjs'));

// These modules read each other's bindings during initial evaluation. A
// facade can start the graph at any chunk, so hash each group by one stable
// path. Imports used only inside functions can safely cross chunk cycles.
const groupPath = new Map();
for (const [owner, ...members] of [
  ['api', 'lines'],
  ['in-place-navigation', 'rails', 'topic-preview', 'new-build-prefetch'],
  ['editor', 'writing-helpers', 'dossier-writing', 'outcome-conversation'],
  ['deck-page', 'notebook-page'],
  ['rail-menu-commands', 'image-stars', 'image-rail-menu'],
  ['new-person-appearance', 'rail-prefs'],
  ['wiki-schedule', 'cover-schedule'],
  ['designed-card', 'designed-card-families', 'designed-card-layouts-826'],
]) {
  for (const member of members) groupPath.set(member + '.mjs', owner + '.mjs');
}

async function moduleNames(directory = '') {
  const names = [];
  for (const entry of await readdir(join(web, directory), { withFileTypes: true })) {
    const name = directory ? directory + '/' + entry.name : entry.name;
    if (entry.isDirectory()) names.push(...await moduleNames(name));
    else if (entry.isFile() && name.endsWith('.mjs')) names.push(name);
  }
  return names;
}

function dependencies(entry, info) {
  const modules = new Set();
  const visit = id => {
    if (modules.has(id)) return;
    modules.add(id);
    for (const imported of info(id).importedIds) visit(imported);
  };
  visit(entry);
  return modules;
}

const names = (await moduleNames()).sort();
const digest = createHash('sha256');
for (const name of names) {
  const bytes = await readFile(join(web, name));
  digest.update(name + '\0' + bytes.length + '\0');
  digest.update(bytes);
}
// Match the page's entry order, then expose the original module URLs as
// facades for other consumers of the same exports.
const ordered = [...entries, ...names.filter(name => !entries.includes(name))];
const input = Object.fromEntries(ordered.map(name => [name.slice(0, -4), join(web, name)]));
const entryIds = entries.map(name => join(web, name));
const bundle = await rollup({ input, preserveEntrySignatures: 'strict', treeshake: false });
try {
  let look, app;
  const { output } = await bundle.generate({
    format: 'es',
    entryFileNames: '[name].mjs',
    chunkFileNames: 'startup-[name].mjs',
    onlyExplicitManualChunks: true,
    minifyInternalExports: false,
    hoistTransitiveImports: false,
    manualChunks(id, { getModuleInfo }) {
      look ??= dependencies(input.look, getModuleInfo);
      app ??= dependencies(input.app, getModuleInfo);
      if (entryIds.includes(id)) return;
      if (look.has(id)) return 'look';
      if (app.has(id)) {
        const name = id.slice(web.length);
        if (hot.has(name)) return 'app-hot';
        return 'app-' + (createHash('sha256').update(groupPath.get(name) ?? name).digest()[0] % 8);
      }
    },
  });
  const files = Object.fromEntries(output.sort((a, b) => a.fileName < b.fileName ? -1 : 1)
    .map(chunk => [chunk.fileName, chunk.code]));
  const packed = Buffer.from(JSON.stringify({ version: 1, source: digest.digest('hex'), files }));
  if (process.argv.includes('--check')) {
    if (!gunzipSync(await readFile(archive)).equals(packed)) throw Error('Regenerate the startup modules with npm run build.');
  } else {
    await writeFile(archive, gzipSync(packed));
  }
} finally {
  await bundle.close();
}
