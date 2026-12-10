import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const look of ['bookends', 'paper']) {
    if (!new RegExp(selected).test(look)) continue;
    const topic = 'window-landing-' + look, other = topic + '-other';
    await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Workshop decisions' }, { id: other, title: 'Other workshop' },
    ] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const page = await context.newPage(), faults = [];
      page.on('pageerror', error => faults.push(error.message));
      page.setDefaultTimeout(7500);
      const post = (label, body, { reply, ask } = {}) => commit({
        method: 'agent_message', sender: agent, join: true, member: Boolean(ask), topic_id: topic, operation_id: topic + label,
        source: 'topic', whole_topic: !reply, read: true, body, ...(reply && { reply_to: reply, reply_without_quote: 'Continue this fixture subject.' }),
        post_args: {
          ...(!reply && { divergence_reason: 'Isolated workshop subject.' }),
          ...(ask && { addressees: [actor], intent: 'ask', go_ahead: false,
            ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor,
              text: 'Which schedule should the workshop use?', options: ['Morning', 'Afternoon'],
              default: 'Morning', reason: null }] } }),
        },
      });
      const { message_id: askId } = await post('-ask', 'Choose the workshop schedule.', { ask: true });
      const blockers = [];
      for (const body of ['Morning notes', 'Afternoon notes']) blockers.push((await post('-' + body, body)).message_id);
      const { message_id: holder } = await post('-holder', 'Links to [the schedule](?topic=' + topic + '&message=' + askId + ').');
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const message = id => page.locator(`.message-card[data-id="${id}"]`);
      const popup = id => page.locator(`.message-window[data-window-message="${id}"]`);
      const title = panel => panel.locator('.message-window-title');
      const pop = async id => {
        await message(id).hover();
        await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
        await popup(id).waitFor();
      };
      const rail = id => page.locator(`#outline a[data-topic-id="${id}"]:visible`);
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      if (!await rail(topic).isVisible()) await disclosure.click();
      const waiting = rail(topic);
      const assertWaiting = async id => {
        await page.locator(`#outline a[data-topic-id="${topic}"][href*="land=waiting"][href*="message=${id}"]:visible`).waitFor();
      };
      const place = () => page.evaluate(() => window.scrollY);
      const isFolded = panel => panel.getAttribute('data-folded');
      const fold = async panel => {
        await title(panel).press('Enter');
        assert.equal(await isFolded(panel), 'true');
      };
      const front = panel => panel.evaluate(node => {
        const order = Number(node.style.zIndex);
        return [...node.parentElement.querySelectorAll('.message-window')].every(other => other === node || Number(other.style.zIndex) < order);
      });
      const landed = async (panel, target, label) => {
        await target.locator('xpath=self::*[contains(@class, "waiting-landing")]').waitFor({ timeout: 3000 });
        assert.equal(await isFolded(panel), 'false', label);
        assert.equal(await front(panel), true, label);
        assert.equal(await target.evaluate(node => document.activeElement === node), true, label);
        assert.equal(await target.evaluate(node => getComputedStyle(node).outlineWidth), '2px', label);
        assert.equal(await page.locator('#reader[open]').count(), 0, label);
        await page.screenshot({ path: join(output, look + '-' + label + '.png') });
      };
      await assertWaiting(askId);
      await pop(askId);
      const ask = popup(askId), askCard = ask.locator(`.message-card[data-id="${askId}"]`);
      await fold(ask);
      for (const id of blockers) await pop(id);
      assert.equal(await front(ask), false);
      await waiting.scrollIntoViewIfNeeded();
      const before = await place();
      await waiting.click();
      await landed(ask, askCard, 'same-topic');
      assert.equal(await place(), before, 'the feed stayed put');
      await assertWaiting(askId);

      await fold(ask);
      await message(holder).getByRole('link', { name: 'the schedule' }).click();
      await landed(ask, askCard, 'message-link');
      await assertWaiting(askId);

      await fold(ask);
      const reader = page.locator('#reader[open]');
      await page.goto(origin + '/?topic=' + topic + '&message=' + holder);
      await ask.locator('.message-window-title[aria-expanded="false"]').waitFor();
      await reader.getByRole('link', { name: 'the schedule' }).click();
      await reader.locator('#source-body').getByText('Choose the workshop schedule.', { exact: true }).waitFor();
      assert.equal(await isFolded(ask), 'true', 'a Reader link preserves the saved fold');
      await page.keyboard.press('Escape');
      await reader.waitFor({ state: 'hidden' });
      assert.equal(await isFolded(ask), 'true', 'leaving the Reader keeps the window folded');

      await rail(other).click();
      await page.waitForURL(url => url.searchParams.get('topic') === other);
      await assertWaiting(askId);
      await waiting.click();
      await page.waitForURL(url => url.searchParams.get('topic') === topic);
      await landed(ask, askCard, 'cross-topic');
      await assertWaiting(askId);
      const titleWait = page.locator('.topic-header-wait:visible');
      const pillWait = page.locator('#topic-people .pill-wait-count:visible');
      await titleWait.waitFor();
      await pillWait.waitFor();
      const waitingCount = page.locator('#outline-only-waiting .n');
      const beforeChoice = Number(await waitingCount.textContent());
      assert.ok(beforeChoice > 0);
      const choice = askCard.getByRole('button', { name: /Afternoon/ });
      let releaseChoice;
      const heldChoice = new Promise(resolve => { releaseChoice = resolve; });
      const isChoice = request => request.method() === 'POST' && request.postDataJSON()?.kind === 'message.choose';
      await page.route('**/api/command', async route => {
        if (!isChoice(route.request())) return route.continue();
        await heldChoice;
        return route.continue();
      });
      const choiceRequest = page.waitForRequest(request => request.url().endsWith('/api/command') && isChoice(request));
      try {
        await choice.press('Enter');
        await choiceRequest;
        await page.waitForFunction(count =>
          Number(document.querySelector('#outline-only-waiting .n').textContent) === count - 1, beforeChoice);
        await titleWait.waitFor({ state: 'hidden' });
      } finally { releaseChoice(); }
      await askCard.locator('[data-result=chosen]').waitFor();
      await page.locator(`#outline a[data-topic-id="${topic}"][href*="land=waiting"]`).waitFor({ state: 'hidden' });
      await pillWait.waitFor({ state: 'hidden' });
      await page.unroute('**/api/command');

      // A new reply remains unread while its window is folded. The unread
      // count selects it in the window, where normal sighting records it.
      const notes = popup(blockers[0]);
      await fold(notes);
      const longBody = Array.from({ length: 28 }, (_, at) =>
        `Details ${at + 1}. The sign-in desk is beside the workshop entrance.`).join('\n\n');
      const { message_id: unread } = await commit({
        method: 'agent_message', sender: agent, topic_id: topic, operation_id: topic + '-unread',
        source: 'topic', reply_to: blockers[0], reply_without_quote: 'Append the workshop details.',
        addressees: [actor], body: longBody,
      });
      await notes.locator('.message-window-new').filter({ hasText: /↩ 1/ }).waitFor();
      await page.locator(`#outline a[data-topic-id="${topic}"][href*="at=unread"]`).waitFor();
      const sighted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.args?.seen_revisions?.[unread] === 1);
      await waiting.click();
      const receipt = await (await sighted).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(await isFolded(notes), 'false');
      assert.equal(await front(notes), true);
      assert.equal(await notes.locator(`.message-card[data-id="${unread}"]`).evaluate(node =>
        document.activeElement === node && node.closest('.message-window-body').scrollTop > 0), true);

      await ask.getByRole('button', { name: 'Close (Esc)', exact: true }).press('Enter');
      for (const id of blockers) await popup(id).getByRole('button', { name: 'Close (Esc)', exact: true }).press('Enter');
      const { message_id: root } = await post('-root', 'Workshop materials');
      await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
        operation_id: topic + '-cover', args: { nature: 'Decision', stands: 'Decide where the materials go.' } });
      const options = ['North room', 'South room'];
      const { message_id: inCover } = await commit({ method: 'agent_ask_options', sender: agent, operation_id: topic + '-cover-ask',
        reply_to: root, body: 'Which room should hold the workshop materials?', options, default: options[0] });
      await page.goto(origin + '/?topic=' + topic + '&message=' + root + '&land=dossier');
      await page.locator('body[data-ready=true]').waitFor();
      const cover = page.locator(`.message-window[data-window-cover="${root}"]`);
      const sheet = page.locator(`#messages .reply-stack[data-dossier="${root}"] > .dossier-cover`);
      await sheet.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      await cover.waitFor();
      await fold(cover);
      await pop(blockers[0]);
      await titleWait.click();
      const forYou = page.locator('.for-you-window');
      await forYou.locator('.for-you-scope button[aria-pressed="true"]').waitFor();
      await forYou.getByRole('button', { name: 'Close For you' }).click();
      await waiting.click();
      const target = cover.locator(`[data-question-source="${inCover}"]`);
      await landed(cover, target, 'cover-question');
      await fold(cover);
      await pillWait.click();
      await landed(cover, target, 'cover-pill');

      const coverChoice = page.waitForResponse(response => response.url().endsWith('/api/command') && isChoice(response.request()));
      await target.getByRole('button', { name: /South room/ }).click();
      assert.equal((await (await coverChoice).json()).status, 'committed');
      await titleWait.waitFor({ state: 'hidden' });
      await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
        operation_id: topic + '-unlinked-cover-wait', args: {
          nature: 'Check', stands: 'Check the workshop materials.',
          waiting: [{ text: 'Please confirm the materials are ready.', default: 'Wait for the list.' }],
        } });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const groupedWait = waiting.locator('.topic-state.mine');
      await groupedWait.waitFor();
      const groupedRow = cover.locator(`[data-cover-wait-source="${root}"]`);
      await groupedRow.waitFor();
      await fold(cover);
      await groupedWait.click({ trial: true });
      const beforeCoverWait = await place();
      await groupedWait.click();
      await landed(cover, groupedRow, 'grouped-cover-wait');
      assert.equal(await place(), beforeCoverWait, 'a grouped wait in a cover window leaves the feed in place');
      assert.deepEqual(faults, []);
      console.log(look, 'passed');
    } catch (error) {
      const [page] = context.pages();
      if (page && !page.isClosed()) await page.screenshot({ path: join(output, look + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const { code, signal } = await exit;
  if (code || signal) console.error(`Fixture exited ${code ?? signal}: ${errors()}`);
}
