import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'sheet-dossier.mjs', 'sheet-dossier-reply.mjs', 'inline-composer.mjs', 'outcome-pencil.mjs']);
const runs = [], captures = [];
let browser;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
async function arrived(gate) {
  let timeout;
  try {
    await Promise.race([gate.promise, new Promise((_, fail) => {
      timeout = setTimeout(() => fail(Error('The retracted parent’s source read did not arrive')), 9000);
    })]);
  } finally { clearTimeout(timeout); }
}

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, target, args, expected = {}) =>
    api.command({ v: 1, instance_id: facts.instance_id, operation_id, kind, target, expected: { authority, ...expected }, args });
  const member = await command('workspace.member_set', '156-seed-member', target,
    { actor_id: facts.agent, present: true }, { workspace_revision: workspace.version });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '156-seed-coordinator', target,
    { actor_id: facts.agent }, { workspace_revision: member.result.version });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, command, topic: workspace.conversation_id };
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => run.errors.push(error.message));
  const label = run.route === 'workspace=w1' ? 'Outcome' : 'Topic';
  const key = ['156', label, run.width, run.theme, run.repair ?? (run.removal ? 'removed' : 'reply')].join('-');
  const offlineReceipt = label === 'Topic' && run.width === 390 && run.theme === 'light' && !run.removal && !run.repair;
  const flood = label === 'Outcome' && run.width === 390 && run.theme === 'dark' && !run.repair;
  const writes = [];
  let published = null;
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    writes.push(request);
    if (request?.kind !== 'message.send' || !offlineReceipt || published) return route.continue();
    const response = await route.fetch();
    published = await response.json();
    assert.equal(published.status, 'committed');
    await route.abort('connectionreset');
  });
  await page.goto(facts.origin + '/?' + run.route);
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const dossier = sheet.getByRole('region', { name: 'Posted dossier' });
  const prompt = sheet.locator('#inline-writing-body');
  const subject = 'Could you confirm the north gate?';
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  await prompt.fill(subject);
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const posted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === 'message.post');
  await prompt.press('Meta+Enter');
  const post = await (await posted).json();
  assert.equal(post.status, 'committed');
  const root = post.result.message_id;
  if (run.repair === 'scope') {
    for (let n = 0; n < 12; n++) {
      const receipt = await facts.command('message.post', key + '-bump-' + n, { topic_id: facts.topic }, { body: 'Separate Conversation update ' + n });
      assert.equal(receipt.status, 'committed');
    }
  }
  const answer = (suffix, body) => control({ method: 'agent_message', operation_id: key + '-' + suffix,
    topic_id: facts.topic, whole_topic: true, body, post_args: { reply_to: root, part: true,
      reply_without_quote: 'The whole question is relevant.', addressees: [facts.actor], intent: 'tell' } });
  async function batch(suffix, words) {
    const gate = deferred();
    const hold = async route => {
      const request = route.request().postDataJSON();
      if (request?.name !== 'topic_messages' || request.args.dossier_id !== root) return route.fallback();
      await gate.promise;
      return route.continue();
    };
    await page.route('**/api/view', hold);
    try {
      for (let n = 1; n <= 12; n++) await answer(suffix + n, words + n);
    } finally {
      gate.resolve();
      await page.unroute('**/api/view', hold);
    }
  }
  const pinnedWords = 'The north gate was shut early.';
  const anchored = run.removal
    ? await facts.command('message.post', key + '-parent', { topic_id: facts.topic }, { body: pinnedWords, reply_to: root })
    : await answer('parent', pinnedWords);
  assert.equal(anchored.status, 'committed');
  const parentId = anchored.result.message_id;
  const interrupt = run.repair?.startsWith('interrupt-');
  const rechecks = interrupt ? [0, 1].map(() => ({ started: deferred(), return: deferred() })) : [];
  let recheck = 0;
  if (interrupt) await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    const ref = request?.args?.source_ref ?? request?.args;
    if (request?.name !== 'source' || ref?.id !== parentId || recheck >= rechecks.length) return route.continue();
    const response = await route.fetch();
    const answer = await response.json();
    if (answer.removal?.kind !== 'retracted' || recheck >= rechecks.length) return route.fulfill({ response });
    const gate = rechecks[recheck++];
    gate.started.resolve();
    await gate.return.promise;
    // The first response can be aborted by closing or switching modes.
    await route.fulfill({ response }).catch(() => {});
  });
  const sourceRef = { kind: 'message', id: parentId };
  await dossier.getByText(pinnedWords, { exact: true }).waitFor();
  const reply = dossier.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.focus();
  const status = dossier.locator('#inline-dossier-reply-state');
  const target = dossier.locator('#inline-dossier-reply-target');
  const send = dossier.getByRole('button', { name: 'Send reply', exact: true, includeHidden: true });
  await page.waitForFunction(() => {
    const field = document.querySelector('.sheet-dossier-reply textarea');
    return field && !field.readOnly;
  });
  const shortcut = send.locator('span[aria-hidden=true]');
  assert.equal(await shortcut.textContent(), '⌘↵');
  assert.equal(await shortcut.isVisible(), run.width === 1280);
  if (run.width === 390) assert.ok((await send.boundingBox()).height >= 44);
  await target.filter({ hasText: /north gate was shut early/ }).waitFor();
  assert.equal(await reply.evaluate(field => field.ownerDocument.activeElement === field), true);
  await reply.fill('Thanks, I’ll check');
  await reply.press('Enter');
  await reply.press('End');
  await reply.pressSequentially('I’ll use the south gate.');
  const words = 'Thanks, I’ll check\nI’ll use the south gate.';
  assert.equal(await reply.inputValue(), words);
  await status.getByText('Saved to Theseus', { exact: true }).waitFor();
  const saved = await facts.api.view('editor_state', { source_ref: sourceRef, topic_id: facts.topic });
  assert.equal(saved.draft?.body, words);
  assert.deepEqual(saved.source_ref, sourceRef);
  assert.deepEqual(saved.destination, { topic_id: facts.topic });
  assert.ok(writes.some(request => request.kind === 'draft.save' && request.args.topic_id === facts.topic &&
    request.args.source_ref.id === parentId && request.args.body === words));

  if (run.repair === 'tabs') {
    const selected = () => reply.evaluate(field => [field.selectionStart, field.selectionEnd, field.selectionDirection]);
    await reply.evaluate(field => field.setSelectionRange(2, 7, 'backward'));
    const before = await selected();
    const mode = name => sheet.getByRole('tab', { name, exact: true });
    await reply.press('Tab');
    assert.equal(await mode(label === 'Topic' ? 'Dossier' : 'Search').getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await mode('Conversation').getAttribute('aria-selected'), 'true');
    assert.deepEqual(await selected(), before);
    await reply.press('Shift+Tab');
    assert.equal(await mode('Search').getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Tab');
    await reply.waitFor();
    assert.equal(await reply.evaluate(field => field.ownerDocument.activeElement === field), true);
    assert.deepEqual(await selected(), before);
    assert.equal(await reply.inputValue(), words);
  }

  if (run.removal) {
    if (run.repair === 'off-page' || interrupt) {
      await batch('beyond-', 'Another message ');
      await dossier.getByText('Another message 12', { exact: true }).waitFor();
      assert.equal(await dossier.getByText(pinnedWords, { exact: true }).count(), 0);
      await page.waitForFunction(() => !document.querySelector('.sheet-dossier-reply button[type=submit]').disabled);
    }
    const removed = await facts.command('message.retract', key + '-retract', { message_id: parentId }, {});
    assert.equal(removed.status, 'committed');
    if (interrupt) {
      try {
        await arrived(rechecks[0].started);
        if (run.repair === 'interrupt-close') {
          await page.keyboard.press('Escape');
          await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
        } else {
          await sheet.getByRole('tab', { name: 'Search', exact: true }).click();
          assert.equal(await sheet.getByRole('tab', { name: 'Search', exact: true }).getAttribute('aria-selected'), 'true');
        }
        rechecks[0].return.resolve();
        if (run.repair === 'interrupt-close') await page.keyboard.press('Alt+c');
        else await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
        await page.locator('#new-message-sheet[open]').waitFor();
        await reply.waitFor();
        assert.equal(await sheet.getByRole('tab', { name: 'Conversation', exact: true }).getAttribute('aria-selected'), 'true');
        assert.equal(await reply.inputValue(), words);
        const readOnly = await reply.evaluate(field => field.readOnly);
        assert.ok(readOnly, 'the reply stays read-only after reopening during a source check: ' + await status.textContent());
        assert.equal(await send.isDisabled(), true);
        await arrived(rechecks[1].started);
        assert.equal(await send.isDisabled(), true);
        rechecks[1].return.resolve();
      } finally { for (const gate of rechecks) gate.return.resolve(); }
    }
    await status.getByText('The reply’s message is unavailable. Saved writing is kept.', { exact: true }).waitFor();
    assert.equal(await reply.inputValue(), words);
    assert.equal(await send.isDisabled(), true);
    assert.equal(await send.isVisible(), false);
    const open = dossier.getByRole('link', { name: 'Open in Conversation', exact: true });
    await open.waitFor();
    assert.ok(await open.evaluate(link => {
      const edge = link.getBoundingClientRect().right;
      return Math.abs(edge - link.closest('form').getBoundingClientRect().right) <= 1;
    }), 'the Conversation link occupies the right edge when the reply is unavailable');
    assert.ok(writes.every(request => request.kind !== 'submission.prepare' && request.kind !== 'message.send'));
    assert.deepEqual(run.errors, []);
    return;
  }

  await answer('newer', 'Security checked a second time.');
  await dossier.getByText('Security checked a second time.', { exact: true }).waitFor();
  assert.match(await target.innerText(), /north gate was shut early/);
  assert.equal(await reply.inputValue(), words);
  const capture = out + '/' + label + ' saved reply ' + run.width + ' ' + run.theme + '.png';
  if (!run.repair) {
    await reply.scrollIntoViewIfNeeded();
    await page.screenshot({ path: capture, animations: 'disabled' });
    captures.push(capture);
  }

  await page.keyboard.press('Escape');
  await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
  await page.keyboard.press('Alt+c');
  await reply.waitFor();
  assert.equal(await reply.evaluate(field => field.ownerDocument.activeElement === field), true);
  assert.equal(await reply.inputValue(), words);
  if (flood) {
    await batch('later-', 'Later check ');
    await dossier.getByText('Later check 12', { exact: true }).waitFor();
    assert.equal(await dossier.getByText(pinnedWords, { exact: true }).count(), 0);
    assert.equal(await reply.inputValue(), words);
  }

  await page.waitForFunction(() => !document.querySelector('.sheet-dossier-reply button[type=submit]').disabled);
  const sent = offlineReceipt ? null : page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === 'message.send');
  await reply.press('Meta+Enter');
  if (sent) published = await (await sent).json();
  await status.getByText('Reply sent', { exact: true }).waitFor();
  assert.equal(published?.status, 'committed');
  const messageId = published.result.message_id;
  const message = await facts.api.view('source', { kind: 'message', id: messageId });
  assert.equal(message.reply_to, parentId);
  assert.equal(message.topic_id, facts.topic);
  assert.equal(message.body, words);
  assert.equal(await reply.inputValue(), '');
  assert.equal(await reply.evaluate(field => field.ownerDocument.activeElement === field), true, 'sending keeps the reply caret');
  if (run.repair === 'scope') {
    const { topic } = await facts.api.view('topic', { topic_id: 't1' });
    assert.ok(published.result.topic.version > topic.version + 1, 'Conversation has a higher topic version than the source');
    await page.keyboard.press('Escape');
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
    const arrival = 'The source topic received its next live message.';
    const received = await facts.command('message.post', key + '-source-arrival', { topic_id: 't1' }, { body: arrival });
    assert.equal(received.status, 'committed');
    await page.locator('#messages .message-preview').getByText(arrival, { exact: true }).waitFor();
  }
  const requests = writes.filter(request => request.kind === 'message.send');
  assert.equal(new Set(requests.map(request => request.operation_id)).size, 1, 'one frozen send identity');
  if (run.repair !== 'scope') await dossier.getByRole('article').filter({ hasText: 'I’ll use the south gate.' }).waitFor();
  assert.deepEqual(run.errors, []);
  run.sourceId = parentId;
  run.publishedId = messageId;
  run.lostReceipt = offlineReceipt;
  run.outsideNewestPage = flood;
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const variants = process.env.AIM_ONE_REPLY_CASE
    ? [[390, 'light', 'topic=t1']]
    : [390, 1280].flatMap(width => ['light', 'dark'].flatMap(theme => ['topic=t1', 'workspace=w1'].map(route => [width, theme, route])));
  const repairs = [[1280, 'light', 'topic=t1', false, 'scope'], [390, 'dark', 'workspace=w1', true, 'off-page'],
    [1280, 'dark', 'topic=t1', false, 'tabs'], [1280, 'light', 'workspace=w1', false, 'tabs']];
  const interrupts = [[1280, 'light', 'topic=t1', true, 'interrupt-close'], [390, 'dark', 'workspace=w1', true, 'interrupt-search']];
  const cases = process.env.AIM_REPLY_INTERRUPT_ONLY ? interrupts : process.env.AIM_REPLY_REPAIR_ONLY
    ? [...repairs, ...interrupts] : [...variants, [390, 'light', 'workspace=w1', true], ...repairs, ...interrupts];
  for (const [width, theme, route, removal, repair] of cases) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
    const run = { width, theme, route, removal: Boolean(removal), repair, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    catch (error) { run.failure = error.stack; }
    finally { await context.close(); }
  }
  assert.ok(runs.every(run => run.passed), JSON.stringify(runs.filter(run => !run.passed).map(({ repair, route, failure }) => ({ repair, route, failure }))));
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, captures, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(runs.length + ' Chrome saved reply runs passed');
