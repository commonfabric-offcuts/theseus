import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', size = '1280', look = 'black', colorScheme = 'dark'] = process.argv.slice(2);
const width = Number(size);
const phone = width === 390;
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);

function messageBatchArgs(request) {
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return;
  const view = request.postDataJSON();
  if (view?.name === 'workspace_team_card_messages') return view.args;
}

function watchMessageBatches(page) {
  const attempts = [], received = [];
  page.on('request', request => {
    const args = messageBatchArgs(request);
    if (args) attempts.push(args);
  });
  page.on('response', response => {
    const args = messageBatchArgs(response.request());
    if (args && response.status() === 200) received.push(args);
  });
  return { attempts, received };
}

let browser, activePage;
try {
  const { origin } = await fixture.control({ method: 'ready' });
  const ids = await fixture.control({ method: 'agent-card-messages-1185' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width, height: 930 }, colorScheme,
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const page = activePage = await context.newPage();
  const { attempts, received: reads } = watchMessageBatches(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const press = locator => phone ? locator.tap() : locator.click();
  const card = page.locator('.team-agent-card[data-team-actor="agent-a"]');
  const asks = card.getByRole('region', { name: 'Asks you' });
  const latest = card.getByRole('region', { name: 'Latest' });
  const oldWaits = card.locator('.agent-card-waits');
  const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
  const question = id => asks.locator(`[data-agent-card-ask="${id}"]`);
  const listed = id => panel.locator(`.for-you-list-row[data-dossier="${id}"]`);
  const inTopic = 'The carry passed both browsers and waits for Audit.';
  const outsideTopic = 'Moved the station transfer into its own topic.';

  let allowCardBatch;
  const cardBatchGate = new Promise(resolve => { allowCardBatch = resolve; });
  await page.route('**/api/view', async route => {
    if (messageBatchArgs(route.request())) await cardBatchGate;
    await route.continue();
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(attempts, [], 'opening a topic leaves agent message reads idle');
  await press(page.getByRole('tab', { name: 'Agents', exact: true }));
  await press(oldWaits.getByRole('button', { name: /Reply/ }));
  const earlierReply = oldWaits.getByRole('textbox', { name: 'Reply', exact: true });
  await earlierReply.fill('Keep this reply through the card refresh.');
  allowCardBatch();
  await asks.getByRole('heading', { name: 'Asks you · 4', exact: true }).waitFor();
  assert.ok(await earlierReply.isVisible());
  assert.equal(await earlierReply.inputValue(), 'Keep this reply through the card refresh.');
  await earlierReply.press('Escape');
  await oldWaits.waitFor({ state: 'hidden' });
  await latest.getByText(inTopic, { exact: true }).waitFor();
  assert.equal(await latest.getByText(outsideTopic, { exact: true }).count(), 0);
  assert.deepEqual(await asks.locator('[data-agent-card-ask]').evaluateAll(rows => rows.map(row => row.dataset.agentCardAsk)),
    [ids.newest_ask, ids.other_ask]);
  assert.equal(reads.length, 1, 'the Agents visit batches its visible cards');
  assert.equal(reads[0].topic_id, 't1');
  assert.equal(reads[0].include_overflow, true);
  assert.equal(reads[0].limit, 10);
  assert.equal(await latest.getByRole('link').count(), 5);
  assert.match(await latest.locator('.agent-card-latest-time').first().textContent(), /now|ago/);
  const activity = card.locator('.agent-card-hours');
  await activity.getByRole('heading', { name: '12 hours' }).waitFor();
  assert.equal(await activity.getByRole('listitem').count(), 12);
  assert.match(await activity.locator('.agent-calendar-range').textContent(), /acts? · active/);
  assert.equal(await activity.locator('[data-today]').textContent(), 'now');
  const beforeMore = attempts.length;
  await press(latest.getByRole('button', { name: 'More ›', exact: true }));
  assert.equal(await latest.getByRole('link').count(), 10);
  await press(latest.getByRole('button', { name: 'Less ‹', exact: true }));
  assert.equal(await latest.getByRole('link').count(), 5);
  assert.equal(attempts.length, beforeMore, 'More and Less reuse the original read');
  assert.ok(reads[0].actor_ids.includes('agent-a'));
  assert.ok(!reads[0].actor_ids.includes('visitor'), 'a nonmember card supplies no previews');
  assert.ok(await card.evaluate(node => {
    const y = selector => node.querySelector(selector).getBoundingClientRect().top;
    return y('.agent-card-where') < y('.agent-card-messages') && y('.agent-card-messages') < y('.agent-card-queue');
  }), 'the new sections sit between the working line and queue');

  const line = question(ids.newest_ask).locator('.agent-card-ask-words');
  const metrics = await line.evaluate(node => {
    const luma = color => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => {
        const c = v / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const foreground = luma(getComputedStyle(node).color);
    const background = luma(getComputedStyle(node.parentElement).backgroundColor);
    return { height: node.offsetHeight, fullHeight: node.scrollHeight, line: parseFloat(getComputedStyle(node).lineHeight),
      contrast: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) };
  });
  assert.ok(metrics.contrast >= 4.5, JSON.stringify(metrics));
  assert.ok(metrics.fullHeight > metrics.height && Math.abs(metrics.height - 3 * metrics.line) <= 3, JSON.stringify(metrics));
  const choose = question(ids.newest_ask).getByRole('button', { name: /^Tonight/ });
  const reply = question(ids.newest_ask).getByRole('button', { name: 'Reply…', exact: true });
  assert.equal(await reply.evaluate(node => getComputedStyle(node).borderTopStyle), 'dashed');
  if (phone) for (const control of [choose, reply, latest.getByText(inTopic, { exact: true }).locator('..')]) {
    const box = await control.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
  }
  await card.screenshot({ path: join(output, 'agent-messages.png') });
  await press(reply);
  await page.locator('#reader[open] #source-body').getByText(/Ship the carry tonight/).waitFor();
  await page.locator('#reader[open] #writing-body').waitFor();
  await press(page.locator('#reader-close'));
  await page.locator('#reader').waitFor({ state: 'hidden' });

  const more = asks.getByRole('button', { name: '+3 more in For you ›', exact: true });
  await press(more);
  await listed(ids.newest_ask).waitFor();
  await listed(ids.preview).waitFor();
  await listed(ids.oldest_ask).waitFor();
  if (phone) await panel.getByRole('button', { name: 'Close For you', exact: true }).tap();

  await press(choose);
  await asks.getByRole('heading', { name: 'Asks you · 3', exact: true }).waitFor();
  assert.equal(await question(ids.newest_ask).count(), 0);
  await question(ids.oldest_ask).waitFor();
  if (phone) await press(asks.getByRole('button', { name: '+2 more in For you ›', exact: true }));
  await listed(ids.oldest_ask).waitFor();
  assert.equal(await listed(ids.newest_ask).count(), 0, 'the same answer clears For you');
  await press(panel.getByRole('button', { name: 'Close For you', exact: true }));
  const latestIds = region => region.getByRole('link').evaluateAll(links =>
    links.map(link => new URL(link.href).searchParams.get('message')));
  const leadingLatest = [ids.latest, ids.newest_ask, ids.preview, ids.first_ask];
  const recent = await latestIds(latest);
  assert.equal(recent.length, 5);
  assert.deepEqual(recent.slice(0, leadingLatest.length), leadingLatest);
  await page.evaluate(() => { window.agentCardVisit = true; });
  await press(latest.getByRole('link').filter({ hasText: inTopic }));
  await page.waitForFunction(id => window.agentCardVisit && document.activeElement?.dataset.id === id, ids.latest);
  assert.deepEqual(errors, []);

  const team = activePage = await context.newPage();
  const { attempts: teamAttempts, received: teamReads } = watchMessageBatches(team);
  let returnedBusy = false, allowForYou;
  const forYouGate = new Promise(resolve => { allowForYou = resolve; });
  await team.route('**/api/view', async route => {
    const request = route.request();
    if (messageBatchArgs(request) && !returnedBusy) {
      returnedBusy = true;
      return route.fulfill({ status: 503, json: { recorded: false,
        error: { code: 'SERVER_BUSY', message: 'The fixture is busy.', retryable: true } } });
    }
    if (request.postDataJSON()?.name === 'for_you') await forYouGate;
    await route.continue();
  });
  await team.goto(origin + '/?team=w1');
  const teamCard = team.locator('.team-agent-card[data-team-actor="agent-a"]');
  const teamLatest = teamCard.getByRole('region', { name: 'Latest' });
  await teamLatest.getByText(outsideTopic, { exact: true }).waitFor();
  assert.deepEqual(await latestIds(teamLatest),
    [ids.other_latest, ids.latest, ids.newest_ask, ids.other_ask, ids.oldest_ask]);
  assert.deepEqual(teamAttempts.slice(0, 2), [teamReads[0], teamReads[0]], 'the same batch retried after a busy reply');
  assert.ok(teamReads.length > 0 && teamReads.every(read => read.topic_id === undefined), JSON.stringify(teamReads));
  const teamActors = teamReads.flatMap(read => read.actor_ids);
  assert.equal(teamActors.filter(id => id === 'agent-a').length, 1, JSON.stringify(teamReads));
  if (!phone) assert.ok(teamReads[0].actor_ids.length >= 2, JSON.stringify(teamReads));
  const teamAsks = teamCard.getByRole('region', { name: 'Asks you' });
  const teamMore = teamAsks.getByRole('button', { name: '+2 more in For you ›', exact: true });
  const teamPanel = team.locator(phone ? '#for-you-sheet' : '.for-you-window');
  await press(teamMore);
  await teamPanel.getByText(/Loading…/).filter({ visible: true }).waitFor();
  assert.equal(await teamPanel.getByText(/Nothing.*needs you/).filter({ visible: true }).count(), 0);
  allowForYou();
  await teamPanel.locator(`.for-you-list-row[data-dossier="${ids.other_ask}"]`).waitFor();
  await teamPanel.locator(`.for-you-list-row[data-dossier="${ids.preview}"]`).waitFor();
  await press(teamPanel.getByRole('button', { name: 'Close For you', exact: true }));
  await team.waitForFunction(() => document.activeElement?.textContent === '+2 more in For you ›');

  const goAhead = teamAsks.getByRole('button', { name: /Go ahead/ });
  await goAhead.focus();
  await goAhead.evaluate(node => { window.previousAgentAskControl = node; });
  await fixture.control({ method: 'agent-day-refresh' });
  await teamLatest.getByText('Refresh the agent page', { exact: true }).waitFor();
  assert.ok(await goAhead.evaluate(node => document.activeElement === node && node === window.previousAgentAskControl),
    'the new reply arrives without replacing or blurring the Ask button');
  await press(goAhead);
  await teamAsks.getByRole('heading', { name: 'Asks you · 2', exact: true }).waitFor();
  assert.equal(await teamAsks.locator(`[data-agent-card-ask="${ids.other_ask}"]`).count(), 0);
  const link = teamLatest.getByRole('link').filter({ hasText: outsideTopic });
  assert.ok((await link.getAttribute('href')).includes('message=' + ids.other_latest));
  await press(link);
  await team.waitForURL(url => url.searchParams.get('topic') === 'build-topic' &&
    url.searchParams.get('message') === ids.other_latest);
  await team.getByText(outsideTopic, { exact: true }).filter({ visible: true }).first().waitFor();
  await fixture.control({ method: 'agent-card-withdraw-1185', asks: [ids.first_ask, ids.oldest_ask] });
  await press(page.getByRole('tab', { name: 'Agents', exact: true }));
  await oldWaits.getByRole('button', { name: 'Accept', exact: true }).waitFor();
  assert.equal(await asks.count(), 0, 'without Asks the existing preview remains actionable');
} catch (error) {
  await activePage?.screenshot({ path: join(output, 'failure.png'), timeout: 4000 }).catch(() => {});
  console.error(fixture.errors());
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
