// The browser loads build-stamped modules. A compiled startup build may put a
// module's implementation in a chunk and serve a re-export at its old URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export function pencilBuild(files) {
  return JSON.parse(execFileSync('/usr/bin/python3', ['-B', '-c', `
from hashlib import sha256
import json
import sys
from aim_next.web_build import load
build = load("web")
chunks = {name for name in build.startup_modules if name.startswith("startup-app")}
names = set(sys.argv[1:]) | {"app.mjs"} | chunks
prefix = "/b/" + build.stamp + "/"
print(json.dumps({prefix + name: sha256(build.asset(prefix + name)).hexdigest() for name in sorted(names)}))
`, ...files], { encoding: 'utf8' }));
}

export async function verifyPencilBuild(page, build, save = async () => {}) {
  const entry = await page.locator('script[type="module"][src$="/app.mjs"]').getAttribute('src');
  assert.ok(Object.hasOwn(build, entry), 'page opened on the expected build');
  const served = {};
  for (const [path, expected] of Object.entries(build)) {
    const url = new URL(path, page.url()).href;
    const response = await page.request.get(url);
    assert.equal(response.status(), 200, path);
    const bytes = await response.body();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha256, expected, path);
    const name = path.split('/').at(-1);
    served[name] = { url, sha256 };
    await save(name, bytes);
  }
  return served;
}
