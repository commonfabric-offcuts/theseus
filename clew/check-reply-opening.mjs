// Two real questions in one thread. Check server reads as well as the
// displayed draft, since the journal alone could hide a stale second open.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { watchPage } from './check-page-errors.mjs';

const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const [scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const fixture = fileURLToPath(new URL('read-fixture.py', import.meta.url));
assert(scratch);

async function check(page, engine, width, origin, a, b) {
  const phone = width === 390, reads = [], visits = watchPage(page);
  const press = loc => phone ? loc.tap() : loc.click();
  const host = page.locator('#reply'), field = host.locator('textarea');
  const answer = id => page.locator('#ask-' + id).getByText('Answer in your own words');
  const ready = id => page.locator('#reply[data-journal=ready][data-reply-target="' + id + '"] textarea').waitFor();
  const view = origin + '/api/view', url = origin + '/clew/?topic=nursery';
  page.setDefaultTimeout(8000);
  page.on('request', request => {
    if (request.url() !== view) return;
    const { name, args } = request.postDataJSON();
    if (name === 'editor_state') reads.push(args.source_ref.id);
  });
  const opening = page.waitForResponse(r => r.url() === view && r.request().postDataJSON().name === 'topic_opening');
  await visits.goto(url);
  await page.locator('#reply[data-journal=ready] textarea').waitFor();
  await press(field);
  await ready(a);
  assert.equal((await (await opening).json()).reply_editor?.source_ref.id, a);
  assert.deepEqual(reads, []);
  const save = async text => {
    const response = page.waitForResponse(r => r.url() === origin + '/api/command' &&
      r.request().postDataJSON().kind === 'draft.save' && r.request().postDataJSON().args.body === text);
    await field.fill(text);
    assert.equal((await (await response).json()).status, 'committed');
    reads.length = 0;
  };
  await save('First planting plan');
  await press(answer(b));
  await ready(b);
  assert.equal(await field.inputValue(), '');
  await press(answer(a));
  await ready(a);
  assert.equal(await field.inputValue(), 'First planting plan');
  assert.deepEqual(reads, [b, a]);

  await save('Plant tomatoes in June');
  if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
  await press(page.getByRole('button', { name: 'New thread', exact: true }));
  await page.getByRole('textbox', { name: 'Write a new thread' }).waitFor();
  // New thread can start from the topic opening. Returning to a
  // selected reply still requires its own fresh, scoped state.
  assert.deepEqual(reads, []);
  await press(host.locator('[data-close]'));
  await ready(a);
  assert.equal(await field.inputValue(), 'Plant tomatoes in June');
  assert.deepEqual(reads, [a]);

  await save('Move the tomatoes to July');
  await press(answer(b));
  await ready(b);
  // Fail one read on the way back. Retry must acquire current state again.
  let failed = false;
  await page.route(view, async route => {
    const { name, args } = route.request().postDataJSON();
    if (failed || name !== 'editor_state' || args.source_ref.id !== a) return route.continue();
    failed = true;
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), source_available: false } });
  });
  await press(answer(a));
  await press(host.getByRole('button', { name: 'Retry', exact: true }));
  await ready(a);
  assert.equal(await field.inputValue(), 'Move the tomatoes to July');
  assert.deepEqual(reads, [b, a, a]);
  await page.unrouteAll({ behavior: 'wait' });
  if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-retry.png') });

  // Back may remember a different reply from the server’s newest suggestion.
  // Even a bypassed snapshot must not be used when returning to its target.
  reads.length = 0;
  await page.waitForLoadState('networkidle');
  await page.evaluate(id => {
    history.replaceState({ ...history.state, clewReply: { ...history.state.clewReply, id } }, '');
  }, b);
  await visits.reload();
  await page.locator('#reply[data-journal=ready] textarea').waitFor();
  await press(field);
  await ready(b);
  assert.equal(await field.inputValue(), '');
  assert.deepEqual(reads, [b]);
  await press(answer(a));
  await ready(a);
  assert.equal(await field.inputValue(), 'Move the tomatoes to July');
  assert.deepEqual(reads, [b, a]);

  // Reopen the second question by address, then reload it with a saved draft.
  reads.length = 0;
  await page.waitForLoadState('networkidle');
  await visits.goto(url + '&message=' + b);
  await page.locator('#reply[data-journal=ready] textarea').waitFor();
  await press(field);
  await ready(b);
  assert.deepEqual(reads, []);
  await save('Water the beans early');
  await page.waitForLoadState('networkidle');
  await visits.reload();
  await ready(b);
  assert.equal(await field.inputValue(), 'Water the beans early');
  assert.deepEqual(reads, []);
  assert.deepEqual(visits.failures(), []);
  console.log(JSON.stringify({ engine, width, matchedReads: reads.length, switchBack: true, newThread: true, retry: true }));
}

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1280, 390]) {
      const child = spawn('/usr/bin/python3', ['-IB', fixture, checkout, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
      const exit = once(child, 'exit');
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const read = async () => JSON.parse((await lines.next()).value);
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
        hasTouch: width === 390, isMobile: width === 390 });
      try {
        const { origin } = await read();
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        child.stdin.write('drafts\n');
        const first = await read();
        child.stdin.write('parallel-ask\n');
        await check(page, engine.name(), width, origin, await read(), first);
      } finally {
        await page.close();
        child.stdin.end();
        assert.equal((await exit)[0], 0);
      }
    }
  } finally { await browser.close(); }
}
