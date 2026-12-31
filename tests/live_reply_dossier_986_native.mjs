import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: driver } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(output, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(child);
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const report = { revision, engine };
let browser, context, page, releaseHead;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const pageErrors = [];
  const quick = '986-quick-reply', older = '986-outside-window';
  await control({ method: 'navigation_topics', topics: [
    { id: quick, title: 'Workshop photo' }, { id: older, title: 'Earlier workshop decisions' },
  ] });
  const must = receipt => { assert.equal(receipt.status, 'committed', JSON.stringify(receipt)); return receipt.result; };
  for (const topic of [quick, older]) {
    await control({ method: 'topic_participation', topic_id: topic, operation_id: topic + '-join', member: agent, present: true }).then(must);
  }
  const post = (topic, key, props) => control({ method: 'agent_message', topic_id: topic,
    operation_id: topic + '-' + key, ...props }).then(must);
  const replyTo = (topic, id) => post(topic, 'reply', {
    body: 'The workshop plan is confirmed.', sender: agent, reply_to: id,
    reply_without_quote: 'The reply concerns the whole workshop message.',
  });
  const section = root => page.locator(`#messages .reply-stack[data-stack="${root}"]`);
  const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
  const open = async topic => {
    await context?.close();
    context = await browser.newContext({ viewport: { width: engine === 'chromium' ? 1400 : 390, height: 800 } });
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
  };
  const assertInDossier = async (root, reply) => {
    await card(reply).waitFor({ state: 'attached' });
    assert.equal(await section(reply).count(), 0, 'the reply has no dossier of its own');
    const newAbove = page.locator('.new-above:visible');
    if (await newAbove.count()) await newAbove.click();
    await section(root).locator(`.message-card[data-id="${reply}"]`).waitFor({ state: 'visible' });
    assert.equal(await section(reply).count(), 0, 'the reply has no dossier of its own');
    assert.equal(await page.locator(`#messages .reply-stack[data-dossier="${root}"]`).count(), 1);
  };

  await open(quick);
  await page.locator('#inline-writing-body').fill('Photo of the workshop space');
  await page.locator('#inline-plus-button').click();
  const filePicker = page.waitForEvent('filechooser');
  await page.locator('#inline-choose-image').click();
  const png = await readFile(new URL('./fixtures/media/screen.png', import.meta.url));
  await (await filePicker).setFiles({ name: 'workshop.png', mimeType: 'image/png', buffer: png });
  const sent = page.waitForResponse(response => {
    try { return response.request().postDataJSON()?.kind === 'message.send'; }
    catch { return false; }
  });
  await page.locator('#inline-send').click();
  const photo = must(await (await sent).json());
  const immediate = await replyTo(quick, photo.message_id);
  await assertInDossier(photo.message_id, immediate.message_id);
  const read = await control({ method: 'agent_view', name: 'topic_messages', actor,
    args: { topic_id: quick, message_ids: [photo.message_id, immediate.message_id] } });
  const [source, answer] = read.items;
  assert.equal(source.attachments.length, 1);
  assert.deepEqual([source.acts.folded, source.acts.fold_revision], [false, 0], 'the agent leaves the image post open');
  assert.ok(answer.sent_ms - source.sent_ms < 15000, 'the reply arrived within 15 seconds');
  report.quick = { root: source.id, reply: answer.id, elapsed: answer.sent_ms - source.sent_ms };
  await page.screenshot({ path: join(output, 'quick-image-reply.png') });

  const offPage = await post(older, 'root', { sender: 'person', whole_topic: true, body: 'An older workshop message' });
  for (let n = 0; n < 12; n++) {
    await post(older, 'newer-' + n, { sender: 'person', whole_topic: true, body: 'Another workshop dossier ' + n });
  }
  await open(older);
  assert.equal(await card(offPage.message_id).count(), 0, 'the original is outside the loaded page');
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  const headRead = request => request.url().endsWith('/api/view') && request.method() === 'POST' &&
    request.postDataJSON()?.name === 'topic_messages' && request.postDataJSON()?.args?.message_ids?.includes(offPage.message_id);
  const held = new Promise(resolve => { releaseHead = resolve; });
  let firstHeadRead = true;
  await page.route('**/api/view', async route => {
    if (!headRead(route.request())) return route.fallback();
    await held;
    if (firstHeadRead) {
      firstHeadRead = false;
      return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', message: 'Fixture read interrupted.' } } });
    }
    await route.fulfill({ response: await route.fetch() });
  });
  const requested = page.waitForRequest(headRead);
  const delayed = await replyTo(older, offPage.message_id);
  await requested;
  const independent = await post(older, 'independent', { sender: agent, whole_topic: true,
    body: 'An unrelated live arrival', post_args: { divergence_reason: 'A new workshop subject.' } });
  await card(independent.message_id).waitFor({ state: 'attached' });
  report.pending = { root: offPage.message_id, reply: delayed.message_id,
    standalone: await section(delayed.message_id).count() };
  await page.screenshot({ path: join(output, 'head-read-held.png') });
  assert.equal(report.pending.standalone, 0, 'a reply cannot head a dossier while its original is being fetched');
  releaseHead();
  const notice = page.locator('#messages > .dossier-source-status').filter({ hasText: 'first message didn’t load' });
  await notice.waitFor();
  assert.match(await notice.textContent(), /A reply arrived in (?:“An older workshop message”|a dossier from .+), but its first message didn’t load/);
  await notice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'head-read-retry.png') });
  assert.equal(await section(delayed.message_id).count(), 0, 'an interrupted read still leaves the reply with its dossier');
  const retry = notice.getByRole('button', { name: 'Retry' });
  await retry.focus();
  const repaint = await post(older, 'repaint', { sender: agent, whole_topic: true,
    body: 'Another arrival while Retry has focus', post_args: { divergence_reason: 'A new workshop subject.' } });
  await card(repaint.message_id).waitFor({ state: 'attached' });
  assert.equal(await retry.evaluate(button => button === document.activeElement), true, 'another arrival keeps Retry focused');
  await page.keyboard.press('Enter');
  await assertInDossier(offPage.message_id, delayed.message_id);
  await notice.waitFor({ state: 'detached' });
  report.retried = true;
  await card(delayed.message_id).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'head-read-settled.png') });
  report.pageErrors = pageErrors;
  assert.deepEqual(pageErrors, []);
  report.passed = true;
} catch (error) {
  if (page) {
    report.feed = await page.locator('#messages [data-stack], #messages .message-card[data-id]')
      .evaluateAll(nodes => nodes.map(node => ({ id: node.dataset.id, stack: node.dataset.stack,
        dossier: node.closest('.reply-stack')?.dataset.dossier, hidden: !node.getClientRects().length })));
    await page.screenshot({ path: join(output, 'failure.png') });
  }
  throw error;
} finally {
  releaseHead?.();
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
