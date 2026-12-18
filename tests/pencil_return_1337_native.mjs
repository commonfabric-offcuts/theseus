import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const build = pencilBuild(['inline-composer.mjs', 'pencil-keys.mjs', 'sheet-dossier-reply.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const errors = [];
let browser;
try {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const commit = async (kind, target, expected, args) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
      expected: { authority, ...expected } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  };
  const workspace = { workspace_id: 'w1' };
  const version = (await api.view('workspace', workspace)).workspace.version;
  const member = await commit('workspace.member_set', workspace, { workspace_revision: version }, { actor_id: agent, present: true });
  await commit('workspace.coordinator_set', workspace, { workspace_revision: member.version }, { actor_id: agent });
  const conversation = (await api.view('conversation', workspace)).conversation.topic_id;
  const topic_id = 'station-notes';
  const [opened] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Station notes', participants: [agent] }] });
  const root = opened.result.message_id;
  await commit('dossier_order.set', {}, { order_revision: 0 }, { enabled: true });
  const update = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id,
    whole_topic: true, body: 'The next report is ready.', post_args: {
      intent: 'tell', addressees: [actor], reply_to: root, reply_without_quote: 'Another station report.',
    } });
  assert.equal(update.status, 'committed', JSON.stringify(update.error));
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => errors.push(error.message));
  const posts = [];
  const commands = url => url.pathname === '/api/command';
  const operation = request => commands(new URL(request.url())) && request.postDataJSON()?.kind;
  page.on('request', request => {
    if (['message.send', 'message.post', 'memory.create'].includes(operation(request))) posts.push(operation(request));
  });
  const pencil = page.locator('#new-message');
  const sheet = page.locator('#new-message-sheet[open]');
  const reply = page.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]');
  const field = page.locator('#inline-writing-body');
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const closed = () => sheet.waitFor({ state: 'detached' });
  const shot = name => page.screenshot({ path: out + '/' + name + '.png', animations: 'disabled' });
  const rejected = async (command, words, error) => {
    const refuse = async route => {
      const { instance_id, operation_id, kind } = route.request().postDataJSON();
      if (kind !== command) return route.continue();
      await route.fulfill({ json: { v: 1, instance_id, operation_id, kind, recorded: true,
        status: 'rejected', error: { code: 'INVALID_ARGUMENT', message: error } } });
    };
    await page.route(commands, refuse);
    try {
      const receipt = page.waitForResponse(response => operation(response.request()) === command);
      await field.press('Meta+Enter');
      const refusal = await receipt;
      assert.equal((await refusal.json()).status, 'rejected', refusal.url());
      await sheet.getByText(error, { exact: false }).first().waitFor();
      assert.equal(await field.inputValue(), words);
      await shot(command + '-failed');
    } finally { await page.unroute(commands, refuse); }
  };
  const onePost = async (target, kind, words, destination = topic_id) => {
    const previous = posts.length;
    const receipt = page.waitForResponse(response => operation(response.request()) === kind);
    await target.press('Meta+Enter');
    const answer = await (await receipt).json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    if (kind === 'memory.create') {
      const saved = await api.view('memory_current', { item_id: answer.result.item_id });
      assert.equal(saved.title, words.split('\n')[0]);
      assert.ok(saved.body.includes(words.split('\n')[1]));
    } else {
      const { items } = await api.view('topic_messages', { topic_id: destination, limit: 30 });
      const matches = items.filter(item => item.body === words);
      assert.deepEqual(matches.map(item => item.id), [answer.result.message_id]);
      if (words.startsWith('Reply')) assert.equal(matches[0].reply_to, root);
    }
    assert.deepEqual(posts.slice(previous), [kind]);
    console.log(engine, 'confirmed once', words);
    return answer.result;
  };
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  await page.locator('[data-single-dossier-view] [data-center-dossier][data-dossier="' + root + '"]').waitFor();
  await pencil.click();
  await reply.fill('Reply from the sheet');
  await shot('reply');
  await onePost(reply, 'message.send', 'Reply from the sheet');
  await closed();
  await shot('reply-sent');
  await reply.fill('Reply at the foot of the feed');
  await onePost(reply, 'message.send', 'Reply at the foot of the feed');
  await reply.waitFor();
  assert.equal(await reply.inputValue(), '');
  assert.equal(await sheet.count(), 0);

  await pencil.click();
  await tab('Search').click();
  await sheet.locator('#inline-search-query').press('Meta+Enter');
  assert.equal(await tab('Search').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  await closed();
  assert.equal(posts.length, 2);

  // Stop the prepared send before Core receives it. Exercise the same editor
  // both across an Escape/reopen and while typing the next draft in place.
  for (const reopen of [true, false]) {
    await pencil.click();
    const words = reopen ? 'Reply before reopening' : 'Reply before more writing';
    await reply.fill(words);
    let release, intercepted = false;
    const held = new Promise(resolve => { release = resolve; });
    const hold = async route => {
      if (operation(route.request()) === 'message.send') {
        intercepted = true;
        await held;
      }
      await route.continue();
    };
    await page.route(commands, hold);
    const sent = page.waitForRequest(request => operation(request) === 'message.send');
    const receipt = page.waitForResponse(response => operation(response.request()) === 'message.send');
    try {
      await reply.press('Meta+Enter');
      await sent;
      assert.equal(await sheet.count(), 1, 'confirmation is still outstanding');
      if (reopen) {
        await page.keyboard.press('Escape');
        await closed();
        await pencil.click();
        await reply.waitFor();
      } else await reply.fill('Newer writing');
      assert.ok(intercepted, 'the original send was held until the later action');
    } finally { release(); }
    const answer = await (await receipt).json();
    await page.unroute(commands, hold);
    assert.equal(answer.status, 'committed');
    await page.locator('[data-center-dossier] [data-id="' + answer.result.message_id + '"]').first().waitFor({ state: 'attached' });
    assert.equal(await sheet.count(), 1, 'late confirmation must leave this sheet open');
    assert.equal(await reply.inputValue(), reopen ? '' : 'Newer writing');
    if (!reopen) await reply.fill('');
    await page.keyboard.press('Escape');
    await closed();
    console.log(engine, 'late confirmation protected', reopen ? 'reopened sheet' : 'newer draft');
  }

  await pencil.click();
  await reply.fill('Reply from another control');
  await onePost(sheet.locator('#new-message-close'), 'message.send', 'Reply from another control');
  await closed();
  await pencil.click();
  await tab('Dossier').click();
  await field.fill('Morning report');
  await rejected('submission.prepare', 'Morning report', 'Please review this report.');
  const report = await onePost(field, 'message.send', 'Morning report');
  await closed();
  await page.locator('[data-center-dossier][data-dossier="' + report.message_id + '"]').waitFor();
  assert.equal(await page.locator('#inline-notice').isVisible(), false);
  await shot('dossier-sent');

  await pencil.click();
  await tab('Conversation').click();
  await field.fill('Question about the timetable');
  await page.waitForFunction(() => !document.querySelector('#inline-send').disabled);
  await rejected('message.post', 'Question about the timetable', 'Please review this question.');
  const question = await onePost(field, 'message.post', 'Question about the timetable', conversation);
  await closed();

  // The normal result and its Reply editor are still there on return.
  await pencil.click();
  await tab('Conversation').click();
  const link = sheet.getByRole('link', { name: 'Open in Conversation', exact: true });
  await link.waitFor();
  assert.equal(await sheet.locator('#inline-notice').isVisible(), false);
  assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('message'), question.message_id);
  const followUp = sheet.getByRole('region', { name: 'Posted dossier' }).getByRole('textbox', { name: 'Reply', exact: true });
  await followUp.fill('And the platform number?');
  await shot('conversation-reply');
  const posted = await onePost(followUp, 'message.send', 'And the platform number?', conversation);
  await closed();
  const source = await api.view('source', { kind: 'message', id: posted.message_id });
  assert.equal(source.reply_to, question.message_id);

  await pencil.click();
  await tab('Note').click();
  const words = 'Station plan\nPlatform seven is ready.';
  await field.fill(words);
  await rejected('memory.create', words, 'Check this title.');
  await onePost(field, 'memory.create', words);
  await closed();
  assert.deepEqual(errors, []);
  console.log(engine, 'verified all four modes, docked Reply, Search, Escape, late replies, refusals and retries');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
