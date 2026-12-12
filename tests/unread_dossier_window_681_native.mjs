import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness']);
const fixture = fixtureControl(child);
const other = 'fixture-notebook-agent';

const ready = page => page.locator('body[data-ready="true"]').waitFor();
const outcomeCard = (page, id) => page.locator(`a.outcome-topic-card[data-topic-id="${id}"]`);
const unread = row => row.locator('.unread-count[data-lands="unread"]');
const windowTip = 'Show the oldest unread message · ⌥-click: open in a window';
const windowOf = (page, topic, root) => page.locator(`[data-cross-topic-window="${topic}"][data-window-dossier="${root}"]`);
const atTopic = (page, id) => page.waitForURL(url => url.searchParams.get('topic') === id);

try {
  const { origin, actor } = await fixture.control({ method: 'ready' });
  const ids = ['681-rail', '681-outcome', '681-multiple', '681-narrow', '681-phone', '681-plain', '681-command', '681-trash'];
  await fixture.control({ method: 'navigation_topics', topics: ids.map(id => ({ id, title: id })) });
  async function post(topic, words, replyTo = null, { join = false, read = false } = {}) {
    const result = await fixture.control({ method: 'agent_message', operation_id: topic + '-' + words,
      sender: other, topic_id: topic, whole_topic: true, join, read, body: words,
      post_args: { addressees: [actor], intent: 'tell', ...(replyTo ? {
        reply_to: replyTo, reply_without_quote: 'A reply in the native fixture',
      } : { divergence_reason: 'A separate dossier for the native fixture' }) },
    });
    assert.equal(result.status, 'committed');
    return result.result.message_id;
  }
  const roots = new Map();
  for (const id of ids) roots.set(id, await post(id, `${id} root`, null, { join: true, read: id === '681-trash' }));
  await post('681-rail', 'Unread inside the rail dossier', roots.get('681-rail'));
  await post('681-outcome', 'Unread inside the outcome dossier', roots.get('681-outcome'));
  await post('681-multiple', 'Another unread dossier');
  const trashed = await fixture.control({ method: 'stack_act', kind: 'stack.trash', operation_id: '681-trash-root',
    sender: actor, message_id: roots.get('681-trash'), args: { trashed: true } });
  assert.equal(trashed.status, 'committed');
  await post('681-trash', 'Unread reply in Trash', roots.get('681-trash'));

  const context = await browser.newContext({ viewport: { width: 1280, height: 880 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const faults = [], downloads = [], views = [];
  page.on('pageerror', error => faults.push(error.message));
  page.on('download', download => downloads.push(download.suggestedFilename()));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/view')) views.push(request.postDataJSON());
  });
  try {
    await page.goto(origin + '/?topic=t1');
    await ready(page);
    const outline = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    const rail = outline.locator('.ol-own a[data-topic-id="681-rail"]');
    if (await outline.locator('.ol-topics').evaluate(list => list.hidden)) {
      await outline.locator('.ol-disclosure').click();
    }
    const fold = outline.locator('.ol-own .ol-topic-more[aria-expanded="false"]');
    if (!await rail.isVisible() && await fold.isVisible()) await fold.click();
    await rail.waitFor();
    assert.equal(await unread(rail).getAttribute('title'), windowTip);
    assert.match(await rail.textContent(), /Option\+Return opens it in a window/);
    assert.equal(await unread(rail).textContent(), '2');
    const start = views.length;
    await unread(rail).click({ modifiers: ['Alt'] });
    const fromRail = windowOf(page, '681-rail', roots.get('681-rail'));
    await fromRail.getByText('Unread inside the rail dossier', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');
    assert.ok(views.slice(start).some(call => call.name === 'topic_unread' && call.args?.window_target === true));
    assert.ok(views.slice(start).some(call => call.name === 'topic_messages' &&
      call.args?.topic_id === '681-rail' && call.args?.dossier_id === roots.get('681-rail')));
    assert.equal(views.slice(start).some(call => call.name === 'topic_opening' || call.name === 'topic_dossiers'), false);
    await page.screenshot({ path: join(output, 'desktop-outline.png') });
    await page.keyboard.press('Escape');
    await fromRail.waitFor({ state: 'detached' });
    await unread(rail).click({ modifiers: ['Alt'] });
    await fromRail.locator('.cross-topic-cover-card .message-card').waitFor();
    await rail.click({ modifiers: ['Alt'], position: { x: 30, y: 12 } });
    await page.waitForFunction(() => document.querySelector('#outline a[data-topic-id="681-rail"]').dataset.dimmed === 'true');
    assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');

    await page.goto(origin + '/?workspace=w1');
    await ready(page);
    const card = outcomeCard(page, '681-outcome');
    assert.equal(await unread(card).getAttribute('title'), windowTip);
    await card.focus();
    await card.press('Alt+Enter');
    const fromOutcome = windowOf(page, '681-outcome', roots.get('681-outcome'));
    await fromOutcome.getByText('Unread inside the outcome dossier', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('workspace'), 'w1');
    await page.screenshot({ path: join(output, 'desktop-outcome.png') });

    const newTab = context.waitForEvent('page');
    await unread(outcomeCard(page, '681-command')).click({ modifiers: ['Meta'] });
    const commandTab = await newTab;
    await atTopic(commandTab, '681-command');
    await commandTab.close();
    assert.equal(new URL(page.url()).searchParams.get('workspace'), 'w1');

    await unread(outcomeCard(page, '681-plain')).click();
    await atTopic(page, '681-plain');
    await page.goto(origin + '/?workspace=w1');
    await ready(page);
    await unread(outcomeCard(page, '681-multiple')).click({ modifiers: ['Alt'] });
    await atTopic(page, '681-multiple');
    assert.equal(await page.locator('[data-cross-topic-window]').count(), 0);

    await page.goto(origin + '/?workspace=w1');
    await ready(page);
    const trashStart = views.length;
    await unread(outcomeCard(page, '681-trash')).click({ modifiers: ['Alt'] });
    await atTopic(page, '681-trash');
    assert.equal(views.slice(trashStart).some(call => call.name === 'topic_messages' &&
      call.args?.topic_id === '681-trash' && call.args?.window_snapshot), false);

    await page.setViewportSize({ width: 750, height: 850 });
    await page.goto(origin + '/?workspace=w1');
    await ready(page);
    await unread(outcomeCard(page, '681-narrow')).click({ modifiers: ['Alt'] });
    await atTopic(page, '681-narrow');
    assert.deepEqual(downloads, []);
    assert.deepEqual(faults, []);
  } catch (error) {
    console.error(JSON.stringify({ url: page.url(), faults, downloads,
      views: views.filter(call => call.name === 'topic_unread' || ['681-rail', '681-outcome'].includes(call.args?.topic_id)),
      windowCount: await page.locator('[data-cross-topic-window]').count(),
      status: await page.locator('#app-status').textContent().catch(() => null) }));
    await page.screenshot({ path: join(output, 'failure.png') });
    throw error;
  } finally {
    await context.close();
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await phone.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin + '/?workspace=w1');
    await ready(page);
    const bubble = unread(outcomeCard(page, '681-phone'));
    assert.equal(await bubble.getAttribute('title'), 'Show the oldest unread message');
    await page.screenshot({ path: join(output, 'phone-outcome.png') });
    await bubble.tap();
    await atTopic(page, '681-phone');
    assert.equal(await page.locator('[data-cross-topic-window]').count(), 0);
  } finally {
    await phone.close();
  }
  console.log('PASS repeat rail Option-click, outcome Option+Return, rail dimming, Command-click, plain click, multi-dossier, Trash and narrow fallbacks, and phone tap');
} finally {
  try { await browser.close(); }
  finally {
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}
