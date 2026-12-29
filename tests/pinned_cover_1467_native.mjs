// Run this script from each checkout with OUT chromium|webkit [--before] [--quick].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const outside = flags.includes('--outside'), privateReply = flags.includes('--private');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'card-replies.mjs', 'dossier-cover.mjs', 'stack-look.css']);
const results = [];
await mkdir(out, { recursive: true });

async function exercise(page, sample, control, phone) {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const commit = async promise => {
    const receipt = await promise;
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const topic_id = 't1';
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const post = (sender, body, extra) => commit(control({ method: 'agent_message', operation_id: crypto.randomUUID(),
    topic_id, source: 'topic', sender, body, ...extra }));
  await control({ method: 'navigation_topics', topics: [{ id: 'pins-away', title: 'Field notes' }] });
  if (privateReply) await post(agent, 'Welcome to the park.', { join: true, divergence_reason: 'Welcome note.' });
  const { message_id: root } = await post(actor, 'Reopen the waterfront trail', privateReply ?
    { whisper: true, addressees: [agent], divergence_reason: 'Private trail fixture.' } : { divergence_reason: 'Isolated trail fixture.' });
  const reply = { reply_to: root, reply_without_quote: 'A route update for the walk.' };
  const { message_id: answer } = await post(agent, 'The west gate opens at nine.', privateReply ?
    { ...reply, whisper: true, addressees: [actor] } : { ...reply, join: true });
  const act = (kind, args) => commit(control({ method: 'stack_act', kind: 'stack.' + kind,
    operation_id: crypto.randomUUID(), sender: agent, message_id: root, args }));
  let stands = 'The west gate is ready. The footbridge still needs a safety check.';
  if (privateReply) await act('cover', { stands, nature: 'Build' });
  else await act('birth', { nature: 'Build', reply_id: answer, stands, done_when: 'The trail is open to walkers.' });
  await act('cover', { sections: { why: 'Walkers need a safe way to the shore.',
    how: '| Step | State |\n| --- | --- |\n| Mark the trail | Done |\n| Check the bridge | Now |\n| Open the gate | Next |' } });
  for (const [kind, message_id] of [['cover', root], ['message', answer]]) {
    await commit(api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'topic_pin.set', target: { topic_id, message_id }, args: { kind, pinned: true },
      expected: { authority: { authority_id, authority_epoch } } }));
  }
  // Move the pin outside the initial message window. Read the newer
  // dossiers too, so the next-unread preload won't bring the root back.
  if (outside) {
    for (let n = 0; n < 42; n++) await post(actor, 'Another trail ' + n, { whole_topic: true, read: true });
  }
  const reads = [], inFlight = new Set();
  let lastResponse = 0;
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON());
    if (['/api/command', '/api/view'].includes(new URL(request.url()).pathname)) inFlight.add(request);
  });
  const finish = request => { if (inFlight.delete(request)) lastResponse = Date.now(); };
  page.on('requestfinished', finish);
  page.on('requestfailed', request => {
    finish(request);
    if (request.url().endsWith('/api/command')) sample.errors.push([request.postDataJSON().kind, request.failure()]);
  });
  // Networkidle may have fired long before the last gesture. Wait through
  // the Pins debounce and any follow-on writes before leaving the document.
  const quiet = async () => {
    const start = Date.now();
    while (inFlight.size || Date.now() - Math.max(lastResponse, start) < 450) {
      assert.ok(Date.now() - start < 10000, 'fixture activity did not settle');
      await page.waitForTimeout(50);
    }
  };
  await page.addInitScript(({ look, instance_id, actor }) => {
    localStorage.setItem('theseus-look', look);
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
  }, { look: sample.look, instance_id, actor });
  // In Paper, start in a different dossier so the pin must address an
  // opening that isn't the selected dossier.
  let otherDossier;
  if (sample.look === 'paper') {
    const { message_id: other } = await post(actor, 'Order new signs', { divergence_reason: 'Another dossier.', read: outside });
    otherDossier = other;
    await commit(api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'dossier_order.set', target: {}, args: { enabled: true },
      expected: { order_revision: 0, authority: { authority_id, authority_epoch } } }));
    await page.goto(origin + '/?topic=' + topic_id + '&message=' + other + '&land=dossier');
    await page.locator('#messages [data-center-dossier][data-dossier="' + other + '"]').waitFor();
  } else await page.goto(origin + '/?topic=' + topic_id);
  const strip = page.locator('#topic-pins');
  const [cover, message] = [0, 1].map(i => strip.locator('.topic-pin').nth(i));
  const title = cover.locator('.topic-pin-open'), other = message.locator('.topic-pin-open');
  const sheet = cover.locator('.dossier-cover');
  const ask = sheet.locator('.cover-ask-field');
  const send = sheet.getByRole('button', { name: 'Ask', exact: true });
  const dive = sheet.locator('.cover-deep-toggle');
  const footer = sheet.locator('.cover-footer');
  const update = footer.locator('.cover-refresh-glyph');
  const press = node => phone ? node.tap() : node.click();
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await other.waitFor({ state: 'attached' });
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.look), sample.look);
  };
  const reload = async () => {
    await quiet();
    await page.reload();
    await ready();
  };
  const state = async (open, second) => {
    for (const [button, expanded] of [[title, open], [other, second]]) {
      assert.equal(await button.getAttribute('aria-expanded'), String(expanded));
    }
    assert.equal(await cover.locator('.topic-pin-panel').isVisible(), open);
    assert.equal(await message.locator('.topic-pin-panel').isVisible(), second);
    sample.states.push([open, second]);
  };
  const frame = async phase => {
    const size = page.viewportSize();
    const height = await strip.evaluate(node => node.scrollHeight);
    if (height > size.height - 120) await page.setViewportSize({ ...size, height: height + 180 });
    await strip.evaluate(node => node.scrollIntoView({ block: 'center' }));
    if (phone) await page.waitForTimeout(350); // Let the native tap highlight fade.
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.ok(await strip.evaluate(node => node.scrollWidth <= node.clientWidth + 1), phase);
    await page.screenshot({ path: join(out, sample.label + '-' + phase + '.png') });
    if (size.height !== page.viewportSize().height) await page.setViewportSize(size);
  };
  await ready();
  sample.served = await verifyPencilBuild(page, build);
  const sourceStack = page.locator('#messages .reply-stack[data-dossier="' + root + '"]');
  const openReply = async () => {
    const text = 'Which trail is open?';
    if (privateReply) {
      assert.equal(await ask.count(), 0);
      await press(sheet.getByRole('button', { name: 'Reply privately' }));
    } else {
      await ask.fill(text);
      await press(sheet.locator('.cover-ask-composer'));
    }
    const editor = page.locator('textarea:visible:focus, [contenteditable=true]:visible:focus');
    await editor.waitFor();
    if (otherDossier) await page.locator('#messages [data-center-dossier][data-dossier="' + root + '"]').waitFor();
    const body = await editor.evaluate(node => node.value ?? node.textContent);
    assert.ok(body.includes(stands), body);
    if (!privateReply) assert.ok(body.includes(text), body);
    await sourceStack.waitFor();
    sample.reply = { root, privateReply, body };
    await frame('reply');
  };
  await state(false, false);
  await frame('folded');
  const start = reads.length;
  await press(title);
  await sheet.waitFor();
  await state(true, false);
  sample.openReads = reads.slice(start).filter(r => r.name === 'topic_messages').map(r => r.args);
  assert.deepEqual(sample.openReads.filter(args => args.message_ids?.includes(root)).map(args => args.message_ids), [[root]]);
  assert.ok(!sample.openReads.some(args => args.dossier_id || args.dossier_branch));
  assert.equal(await cover.locator('[data-pin-message]').count(), 0);
  if (outside || privateReply || flags.includes('--transfer')) {
    await quiet();
    sample.windows = reads.filter(r => r.name === 'topic_messages').map(r => r.args);
    sample.resident = await sourceStack.count();
    sample.sourceVisible = await sourceStack.isVisible();
    if (outside) assert.equal(sample.resident, 0);
    if (otherDossier) assert.equal(sample.sourceVisible, false);
    if (outside && !privateReply) {
      await press(dive);
      await press(footer.locator('.cover-example-button'));
      await quiet();
      sample.tag = await footer.locator('.cover-example [role=status]').innerText();
      assert.equal(sample.tag, 'Example tag applied.');
      const tags = await view('dossier_tag_names', { workspace_id: 'w1', message_id: root, prefix: 'Example' });
      assert.equal(tags.exact.applied, true);
      assert.equal(await sourceStack.count(), 0);
    }
    await openReply();
    return;
  }
  if (before) {
    await frame('open');
    assert.equal(await ask.count(), 0);
    assert.equal(await footer.count(), 0);
    await reload();
    await state(false, false);
    return;
  }
  await ask.waitFor();
  assert.match(await ask.getAttribute('aria-label'), /^Ask .+ about this/);
  assert.match(await send.textContent(), /Ask ⌘↵/);
  await frame('open');
  await press(dive);
  await footer.getByText('How this card works', { exact: true }).waitFor();
  await footer.getByText('Use as example', { exact: true }).waitFor();
  await footer.locator('.cover-revision-line').waitFor();
  if (!phone) await footer.hover();
  await update.waitFor();
  await frame('footer');
  for (let i = 1; i <= 2; i++) {
    const revision = Number(await sheet.getAttribute('data-cover-quote-revision'));
    const pending = page.waitForResponse(res => res.url().endsWith('/api/command') &&
      res.request().postDataJSON()?.kind === 'stack.cover_refresh');
    if (!phone) await footer.hover();
    await press(update);
    const response = await pending, command = response.request().postDataJSON();
    assert.deepEqual(command.target, { message_id: root });
    assert.equal(command.expected.cover_revision, revision);
    await commit(response.json());
    await footer.locator('[data-pending=true][aria-label^="Awaiting"]').waitFor();
    if (i === 1) await frame('waiting');
    stands = i === 1 ? 'The footbridge passed inspection.' : 'The trail is ready for the weekend.';
    await act('cover', { stands });
    await cover.locator('.dossier-cover[data-cover-quote-revision="' + (revision + 1) + '"]').waitFor();
    await footer.locator('button.cover-refresh-glyph[data-pending=false]').waitFor();
    sample.refresh.push({ root, revision, stands });
  }
  await press(dive);
  await reload();
  await ask.waitFor();
  await state(true, false);
  await press(other);
  await message.locator('[data-pin-message]').waitFor();
  await press(cover.locator('.topic-pin-fold'));
  await state(false, true);
  await reload();
  await message.locator('[data-pin-message]').waitFor();
  await state(false, true);
  const reread = page.waitForResponse(res => res.url().endsWith('/api/view') &&
    res.request().postDataJSON()?.args?.message_ids?.includes(answer));
  await post(agent, 'The map is now at both gates.', reply);
  await reread;
  await quiet();
  await state(false, true);
  assert.equal(await sheet.count(), 0);
  await press(message.locator('.topic-pin-fold'));
  await press(title);
  await ask.waitFor();
  await state(true, false);
  const doc = await page.evaluate(() => window.pinDocument = crypto.randomUUID());
  for (const id of ['pins-away', topic_id]) {
    if (phone) await press(page.locator('#rail-open'));
    const summary = page.waitForRequest(req => req.url().endsWith('/api/view') &&
      req.postDataJSON()?.name === 'topic_pins' && req.postDataJSON().args.topic_id === id);
    await press(page.locator('#outline a[data-topic-id="' + id + '"]'));
    await summary;
    assert.equal(await page.evaluate(() => window.pinDocument), doc);
    if (id === 'pins-away') assert.equal(await strip.isVisible(), false);
  }
  await ready();
  await ask.waitFor();
  await state(true, false);
  if (otherDossier) {
    const center = page.locator('#messages [data-center-dossier][data-dossier="' + otherDossier + '"]');
    if (!await center.isVisible()) {
      if (phone) await press(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first());
      await press(page.locator('button[data-open-dossier="' + otherDossier + '"]:visible').first());
      await center.waitFor();
    }
  }
  if (otherDossier) await sourceStack.waitFor({ state: 'hidden' });
  sample.sourceVisible = await sourceStack.isVisible();
  assert.equal(sample.sourceVisible, !otherDossier);
  for (const text of ['Will the east gate open too?', 'Where can we pick up a map?']) {
    await ask.fill(text);
    if (!sample.sent.length) {
      await frame('composing');
      await ask.evaluate(node => window.typingInPin = node);
      const refreshed = page.waitForResponse(res => res.url().endsWith('/api/view') &&
        res.request().postDataJSON()?.args?.message_ids?.includes(root));
      await post(agent, 'The signs arrived this morning.', reply);
      await refreshed;
      await quiet();
      await state(true, false);
      assert.ok(await ask.evaluate(node => window.typingInPin === node && document.activeElement === node));
      assert.equal(await ask.inputValue(), text);
    }
    await press(send);
    let sent;
    for (let attempt = 0; attempt < 80; attempt++) {
      const pageData = await view('topic_messages', { topic_id, limit: 20, direction: 'before' });
      sent = pageData.items.filter(item => item.body?.includes(text));
      if (sent.length && !await ask.inputValue()) break;
      await page.waitForTimeout(100);
    }
    assert.equal(sent.length, 1);
    assert.equal(await ask.inputValue(), '');
    assert.equal(sent[0].reply_to, root);
    const source = await view('source', { source_ref: { kind: 'message', id: sent[0].id } });
    assert.equal(source.intent, 'ask');
    assert.deepEqual(source.addressees, [agent]);
    assert.deepEqual(source.quotes[0].source, { kind: 'cover', id: root, part: 'stands', revision: sample.refresh.at(-1).revision + 1 });
    assert.equal(source.quotes[0].excerpt, stands);
    sample.sent.push({ id: sent[0].id, parent: sent[0].reply_to, quote: source.quotes[0] });
  }
  await openReply();
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    if ((outside || privateReply || flags.includes('--transfer')) && look !== 'paper') continue;
    if (flags.includes('--quick') && (width !== 390 || look !== 'black')) continue;
    if (flags.includes('--paper') && (width !== 1280 || look !== 'paper')) continue;
    const sample = { label: [engine, width, look].join('-'), version: browser.version(), look,
      states: [], sent: [], refresh: [], errors: [] };
    results.push(sample);
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
    const { control, exit, errors } = fixtureControl(child);
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => sample.errors.push(error.stack));
    try {
      await exercise(page, sample, control, phone);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(sample.errors, []);
      console.log(sample.label, 'passed');
    } catch (error) {
      await page.screenshot({ path: join(out, sample.label + '-failure.png') });
      throw error;
    } finally {
      await page.close();
      child.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
}
