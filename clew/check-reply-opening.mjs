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

// A thread link and the last message read in that thread can differ.
// Only the author can have read the message before a real unsend.
async function checkLinkedPlace(page, engine, width, origin, command) {
  const { link, gone, other } = await command('linked-place');
  const phone = width === 390, visits = watchPage(page);
  const press = loc => phone ? loc.tap() : loc.click();
  const open = async id => {
    if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
    const list = phone ? '#all-threads' : '#threads';
    await press(page.locator(list + ' a[data-thread-id="' + id + '"]').first());
    await page.waitForURL(url => url.searchParams.get('message') === id);
    await page.locator('#messages[data-thread-id="' + id + '"]').waitFor();
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
  };
  page.setDefaultTimeout(8000);
  await visits.goto(origin + '/clew/?topic=orchard');
  await page.locator('#messages[data-thread-id="' + other + '"]').waitFor();
  await open(link);
  const field = page.locator('#reply textarea');
  const body = 'Keep the pear tree near the gate';
  const saved = page.waitForResponse(r => r.url() === origin + '/api/command' &&
    r.request().postDataJSON().args.body === body);
  await field.fill(body);
  assert.equal((await (await saved).json()).status, 'committed');
  await field.blur();
  const words = page.locator('#messages [data-id="' + gone + '"] .message-words');
  await words.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top + 1, behavior: 'instant' }));
  await page.waitForFunction(id => history.state?.clew?.id === id, gone);
  // Leave without opening a phone drawer over the saved reading line.
  await page.locator('#outline a[data-topic-id=garden]').evaluate(link => link.click());
  await page.locator('#clew[data-topic=garden] #reply[data-journal=ready]').waitFor({ state: 'attached' });
  assert.equal(await command('unsend-place'), 'unsent');
  const openings = [], lookups = [];
  function record(request) {
    if (request.url() !== origin + '/api/view') return;
    const { name, args } = request.postDataJSON();
    if (args.topic_id !== 'orchard') return;
    if (name === 'topic_opening') openings.push(args.message_id);
    if (name === 'topic_messages' && args.message_ids?.includes(gone)) lookups.push(gone);
  }
  page.on('request', record);
  for (const step of ['goBack', 'reload']) {
    await page.waitForLoadState('networkidle');
    await visits[step]();
    await page.waitForFunction(id => !document.querySelector('#load-error').hidden ||
      document.querySelector('#messages')?.dataset.threadId === id, link);
    assert(await page.locator('#load-error').isHidden(), step);
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), link);
    assert.equal(await field.inputValue(), body);
    assert.notEqual(await page.evaluate(() => history.state?.clew?.id), gone);
    assert.deepEqual(openings, step === 'goBack' ? [link, link] : [link, link, link]);
    assert.deepEqual(lookups, [gone]);
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + step + '.png') });
  }
  await page.waitForLoadState('networkidle');
  page.off('request', record);
  assert.deepEqual(visits.failures(), []);
  console.log(JSON.stringify({ engine, width, linkedPlace: 'unsent', openings: openings.length, draft: true }));
}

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
  await press(host.locator('[data-close]'));
  await ready(a);
  assert.equal(await field.inputValue(), 'Plant tomatoes in June');
  assert.deepEqual(reads, ['nursery', a]);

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

  // Re-create a Back entry pointing at a message since unsent. The topic
  // opens, but Core refuses the follow-up read by saved message ID.
  await press(answer(b));
  await ready(b);
  await save('Check the seedlings');
  // networkidle already fired on this document. Let the save's live
  // change reads finish before replacing it or WebKit can cancel them.
  const deadline = performance.now() + 8000;
  do {
    await page.waitForTimeout(100);
    assert(performance.now() < deadline, 'Draft refresh did not settle');
  } while (visits.trace().requests.some(r => r.endpoint === '/api/view' &&
    (r.end === null || r.end > performance.now() - 100)));
  const gone = 'm-' + '0'.repeat(32);
  const scope = await page.evaluate(() => history.state.clewReply.scope);
  const [instance, actor, topic] = JSON.parse(scope);
  const key = 'clew-reply:' + JSON.stringify([instance, actor, topic]);
  await page.addInitScript(({ key, scope, gone, b }) => {
    const mode = sessionStorage.getItem('next-visit');
    if (!mode) return;
    sessionStorage.removeItem('next-visit');
    const state = { ...history.state };
    delete state.clew;
    delete state.clewReply;
    sessionStorage.removeItem(key);
    if (mode === 'session') sessionStorage.setItem(key, gone);
    else if (mode === 'reply') state.clewReply = { scope, id: gone };
    else {
      state.clew = { scope, id: gone, top: 85 };
      state.clewReply = { scope, id: b };
    }
    history.replaceState(state, '');
  }, { key, scope, gone, b });
  let opens, refused, revoked;
  await page.route(view, async route => {
    const { name, args } = route.request().postDataJSON();
    const deny = () => route.fulfill({ status: 200, json: { instance_id: instance, error: { code: 'FORBIDDEN' } } });
    if (args.topic_id === topic && name === 'topic_opening') {
      opens++;
      if (revoked && opens > 1 || args.message_id === gone) return deny();
    }
    if (args.topic_id === topic && name === 'topic_messages' && args.message_ids?.includes(gone)) {
      refused++;
      return deny();
    }
    return route.continue();
  });
  for (const mode of ['position', 'position', 'reply', 'session', 'revoked']) {
    await page.waitForLoadState('networkidle');
    opens = refused = 0;
    revoked = mode === 'revoked';
    await page.evaluate(mode => sessionStorage.setItem('next-visit', mode), mode);
    await visits.reload();
    if (revoked) {
      await page.locator('#load-error').waitFor();
      assert(await page.locator('#clew').isHidden());
    } else {
      await page.locator('#load-error:visible, #reply[data-journal=ready] textarea:visible').first().waitFor();
      assert(await page.locator('#load-error').isHidden(), mode);
      await ready(mode === 'position' ? b : a);
      assert.equal(await field.inputValue(), mode === 'position' ? 'Check the seedlings' : 'Move the tomatoes to July');
      assert(await page.evaluate(({ key, gone }) => history.state?.clew?.id !== gone &&
        history.state?.clewReply?.id !== gone && sessionStorage.getItem(key) !== gone, { key, gone }));
    }
    assert.deepEqual([opens, refused], [2, 1]);
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + mode + '.png') });
  }
  await page.waitForLoadState('networkidle');
  revoked = false;
  opens = refused = 0;
  await visits.goto(url + '&message=' + gone);
  await page.locator('#load-error').waitFor();
  assert(await page.locator('#clew').isHidden());
  assert.deepEqual([opens, refused], [1, 0]);
  if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-link.png') });
  await page.unrouteAll({ behavior: 'wait' });

  // Reopen the second question by address, then reload it with a saved draft.
  reads.length = 0;
  await page.waitForLoadState('networkidle');
  await visits.goto(url + '&message=' + b);
  await page.locator('#reply[data-journal=ready] textarea').waitFor();
  await press(field);
  await ready(b);
  assert.deepEqual(reads, []);
  assert.equal(await field.inputValue(), 'Check the seedlings');
  await save('Water the beans early');
  await page.waitForLoadState('networkidle');
  await visits.reload();
  await ready(b);
  assert.equal(await field.inputValue(), 'Water the beans early');
  assert.deepEqual(reads, []);
  assert.deepEqual(visits.failures(), []);
  console.log(JSON.stringify({ engine, width, matchedReads: reads.length, switchBack: true, newThread: true, retry: true,
    recovered: ['position', 'position', 'reply', 'session'], denied: ['revoked', 'link'], drafts: 2 }));
}

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1280, 390]) {
      const child = spawn('/usr/bin/python3', ['-IB', fixture, checkout, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
      const exit = once(child, 'exit');
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const read = async () => JSON.parse((await lines.next()).value);
      const options = { viewport: { width, height: width === 390 ? 844 : 900 },
        hasTouch: width === 390, isMobile: width === 390 };
      try {
        const { origin } = await read();
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        // Each page watcher must see all the requests from its own visit.
        const linked = await browser.newPage(options);
        try {
          await checkLinkedPlace(linked, engine.name(), width, origin, action => {
            child.stdin.write(action + '\n');
            return read();
          });
        } finally { await linked.close(); }
        child.stdin.write('drafts\n');
        const first = await read();
        child.stdin.write('parallel-ask\n');
        const page = await browser.newPage(options);
        try { await check(page, engine.name(), width, origin, await read(), first); }
        finally { await page.close(); }
      } finally {
        child.stdin.end();
        assert.equal((await exit)[0], 0);
      }
    }
  } finally { await browser.close(); }
}
