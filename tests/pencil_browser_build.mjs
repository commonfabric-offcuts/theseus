import { assetPath, pageGraph } from './served_modules.mjs';
// The browser loads build-selected modules. A compiled startup build may put a
// module's implementation in a chunk and serve a re-export at its old URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export function pencilBuild(files) {
  const { stamp, assets } = JSON.parse(execFileSync('/usr/bin/python3', ['-B', '-c', `
from hashlib import sha256
import json
import sys
from aim_next.web_build import load
build = load("web")
sys.path.insert(0, "tests")
from served_modules import page_imports
imports = page_imports(build.index, build.stamp)
names = set(sys.argv[1:]) | {"app.mjs"} | {n for n in build.startup_modules if n.startswith("startup-app")}
assets = {}
for name in sorted(names):
    path = imports["/" + name] if name.endswith((".mjs", ".js")) else imports["/"] + name
    assets[name] = [path, sha256(build.asset(path)).hexdigest()]
print(json.dumps(dict(stamp=build.stamp, assets=assets)))
`, ...files], { encoding: 'utf8' }));
  return { stamp, assets };
}

export async function verifyPencilBuild(page, build, save = async () => {}) {
  const graph = await page.evaluate(pageGraph);
  assert.equal(graph.build, build.stamp, 'page opened on the expected build');
  const served = {};
  for (const [name, [path, expected]] of Object.entries(build.assets)) {
    assert.equal(assetPath(graph, name), path, name);
    const url = new URL(path, page.url()).href;
    const response = await page.request.get(url);
    assert.equal(response.status(), 200, path);
    const bytes = await response.body();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha256, expected, path);
    served[name] = { url, sha256 };
    await save(name, bytes);
  }
  return served;
}
