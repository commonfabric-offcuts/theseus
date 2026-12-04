import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const { AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING } = process.env;
const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--live'], {
  env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'],
});
const closed = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
let serial = 0;
async function control(method) {
  const id = ++serial;
  fixture.stdin.write(JSON.stringify({ method, id }) + '\n');
  const line = await lines.next();
  if (line.done) throw Error('The Conversation fixture stopped.');
  const result = JSON.parse(line.value);
  assert.equal(result.id, id);
  assert.equal(result.failure, undefined);
  return result.answer;
}

let browser;
try {
  const { origin } = await control('ready');
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  let sawConversation = false, registered = false, sawCheckpoint = false;
  const before = [];
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name === 'actors') {
      const response = route.fetch();
      if (!sawCheckpoint) before.push(response);
      await route.fulfill({ response: await response });
    } else if (name === 'conversation' && !sawConversation) {
      sawConversation = true;
      const response = await route.fetch();
      // A stale startup directory, if launched early, has time to reach its
      // actual server snapshot before the Conversation lookup lets startup continue.
      await new Promise(settle => setTimeout(settle, 80));
      await Promise.all(before);
      assert.equal((await control('people_directory_register_398')).actor.id, 'fixture-new-person');
      registered = true;
      await route.fulfill({ response });
    } else {
      if (name === 'changes' && args?.scope?.kind === 'actor' && !args.cursor) {
        assert.equal(registered, true, 'the registration commits before the actor checkpoint');
        sawCheckpoint = true;
      }
      await route.continue();
    }
  });
  await page.goto(origin + '/?conversation=w1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(sawConversation && registered && sawCheckpoint, true);
  await page.locator('#directory-names option[value="fixture-new-person"]').waitFor({ state: 'attached' });
  assert.equal(before.length, 0, 'the startup directory follows the actor checkpoint');
  process.stdout.write('PASS Conversation startup includes a registration committed during the conversation lookup\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await closed;
}
