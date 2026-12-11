import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic_id = 'new-for-reader';
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const other = 'fixture-outside-agent';
  const [created] = await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Workshop planning', participants: [agent, other] },
  ] });
  assert.equal(created.status, 'committed');
  let serial = 0;
  const post = async (sender, words, { parent, addressees = [], read = false } = {}) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'new-' + ++serial, topic_id,
      sender, whole_topic: true, read, body: words,
      post_args: { ...(parent ? { reply_to: parent, reply_without_quote: 'Workshop follow-up.' } :
        { divergence_reason: 'Separate workshop plans.' }),
        ...(addressees.length && { intent: 'tell', addressees }) },
    });
    assert.equal(receipt.status, 'committed');
    return receipt.result.message_id;
  };
  const opening = await post('person', 'Workshop supplies');
  const parent = await post(agent, 'Draft workshop plan', { parent: opening, read: true });
  const view = (name, args = {}) => control({ method: 'agent_view', actor, name, args: { topic_id, ...args } });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(12000);
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/api/command', route => route.request().postDataJSON()?.kind === 'topic.read_through'
    ? route.abort() : route.continue());
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  const entry = id => page.locator(`#messages .reply-stack > [data-id="${id}"], #messages .stack-replies > [data-id="${id}"]`);
  const row = page.locator(`#things button[data-open-dossier="${opening}"]`);
  const badge = page.locator(`#things li:has(> button[data-open-dossier="${opening}"]) .unread-count`);
  const expectNewDot = async () => {
    await badge.waitFor();
    await row.and(page.getByRole('treeitem', { name: /, 1 new(?:,|$)/ })).waitFor();
    assert.equal(await badge.getAttribute('data-signal'), 'new');
    assert.equal((await badge.textContent()).trim(), '');
    const dot = await badge.evaluate(mark => {
      const pseudo = getComputedStyle(mark, '::before');
      const colors = document.createElement('canvas').getContext('2d');
      colors.fillStyle = getComputedStyle(mark).getPropertyValue('--highlight').trim();
      const highlight = colors.fillStyle;
      colors.fillStyle = pseudo.backgroundColor;
      return { highlight, ink: colors.fillStyle, radius: pseudo.borderRadius,
        width: parseFloat(pseudo.width), height: parseFloat(pseudo.height), content: pseudo.content,
        display: pseudo.display, visibility: pseudo.visibility, opacity: Number(pseudo.opacity) };
    });
    assert.equal(dot.ink, dot.highlight, 'the dot uses the yellow highlight');
    assert.equal(dot.radius, '50%');
    assert.notEqual(dot.display, 'none');
    assert.equal(dot.visibility, 'visible');
    assert.ok(dot.opacity > 0);
    assert.ok(dot.width > 0 && dot.width === dot.height && dot.content === '""', JSON.stringify(dot));
  };
  await entry(parent).waitFor();
  if (!await row.isVisible()) await page.locator('#open-dossiers-count').click();
  await row.waitFor();

  const named = await post(other, 'The room is ready for you', { parent, addressees: [actor] });
  await entry(named).locator('.message-visit-new').waitFor();
  const open = await view('topic_open_dossiers');
  assert.equal(open.items.find(item => item.root_id === opening)?.unread, 1);
  await expectNewDot();
  assert.equal((await view('topic_unread', { agent_attention: true })).oldest_unread.id, named);
  if (output) {
    await entry(named).screenshot({ path: join(output, 'addressed-reply.png') });
    await row.locator('..').screenshot({ path: join(output, 'addressed-dossier-dot.png') });
  }
  await page.unroute('**/api/command');
  await badge.click();
  await page.waitForFunction(id => document.activeElement?.matches(`.message-card[data-id="${id}"]`), named);
  await badge.waitFor({ state: 'hidden' });
  console.log('addressed reply verified through the visible dot, accessible count and unread landing');

  // Start a fresh visit after proving the addressed landing. The former
  // visit can still show its New divider after its unread count has cleared.
  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  await entry(named).waitFor();
  if (!await row.isVisible()) await page.locator('#open-dossiers-count').click();
  await row.waitFor();
  await page.locator('#messages [data-line=new]').waitFor({ state: 'detached' });
  await page.route('**/api/command', route => route.request().postDataJSON()?.kind === 'topic.read_through'
    ? route.abort() : route.continue());
  const quiet = await post(other, 'Please check supplies', { parent, addressees: [agent] });
  await entry(quiet).locator('.fold-line').waitFor();
  assert.equal(await entry(quiet).locator('.message-visit-new').count(), 0, 'quiet live reply has no visit badge');
  assert.equal(await page.locator('#messages [data-line=new]').count(), 0, 'quiet live reply places no New line');
  assert.equal(await badge.isVisible(), false, 'the agent-only reply leaves the dossier mark hidden');
  assert.equal(await row.locator('.open-dossier-mark[data-state=new]').count(), 0);
  assert.doesNotMatch(await row.getAttribute('aria-label'), /, \d+ new(?:,|$)/);
  const quietState = await view('topic_unread', { agent_attention: true });
  assert.equal(quietState.oldest_unread, null);
  assert.deepEqual(quietState.agent_attention.unread_by_author, {});
  if (output) await entry(quiet).screenshot({ path: join(output, 'quiet-reply.png') });

  // A personal unread mark counts even when the message is between others.
  const [marked] = await control({ method: 'mark', message_ids: [quiet], marked: true, operation_id: 'mark-the-quiet-reply' });
  assert.equal(marked.marked, true);
  await entry(quiet).locator('.unread-mark:visible').waitFor();
  if (!await row.isVisible()) await page.locator('#open-dossiers-count').click();
  await expectNewDot();
  assert.equal((await view('topic_unread')).oldest_unread.id, quiet);
  if (output) await entry(quiet).screenshot({ path: join(output, 'manually-marked-reply.png') });
  await page.unroute('**/api/command');
  await badge.click();
  await page.waitForFunction(id => document.activeElement?.matches(`.message-card[data-id="${id}"]`), quiet);
  assert.deepEqual(failures, []);
  console.log('quiet, addressed, and manually marked replies verified through their badges, counts, and landings');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
