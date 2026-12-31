import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tools = join(root, 'tools/web-bundle');

test('both committed Clew bundles match the release tree, including shared web imports', t => {
  const env = { ...process.env };
  // A clean Checks worker has no Rollup. Install from the same lockfile
  // outside the checkout so concurrent checks never touch one another.
  if (!existsSync(join(tools, 'node_modules/rollup/package.json'))) {
    const directory = mkdtempSync(join(tmpdir(), 'clew-bundler-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    for (const name of ['package.json', 'package-lock.json']) {
      copyFileSync(join(tools, name), join(directory, name));
    }
    execFileSync('npm', ['ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund', '--prefer-offline'],
      { cwd: directory, timeout: 120000 });
    env.NODE_PATH = join(directory, 'node_modules');
  }
  execFileSync(process.execPath, ['clew/bundle.mjs', '--check'], { cwd: root, env });
});
