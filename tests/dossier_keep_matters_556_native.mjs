import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only = '.', mode = 'check'] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
const reason = 'The fixture replies to the whole message.';
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const name = width + '-' + colorScheme;
    if (!new RegExp(only).test(name)) continue;
    const topic = 'dossier-keeps-' + name;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Community workshop' }] });
    const post = (key, body, fields = {}) => control({ method: 'agent_message', operation_id: name + '-' + key,
      topic_id: topic, whole_topic: true, body, ...fields }).then(committed);
    const root = await post('root', 'Plan the community workshop.', { sender: 'person' });
    const answerArgs = (parent, addressee = null) => ({ reply_to: parent.message_id, reply_without_quote: reason,
      ...(addressee ? { addressees: [addressee], intent: 'tell' } : {}) });
    const reply = (key, body, parent, fields = {}) => post(key, body, {
      sender: agent, post_args: answerArgs(parent), ...fields,
    });
    const missing = await reply('missing-parent', 'Where are the name tags?', root, { join: true });
    for (let index = 0; index < 28; index++) await reply('history-' + index, 'Settled workshop note ' + index + '.', root);
    const parent = await reply('context-parent', 'The workshop starts at the bridge.', root);
    const repeated = [];
    for (let index = 0; index < 10; index++) {
      const receipt = await reply('check-' + index, 'Route detail ' + index + '.', parent);
      repeated.push(receipt);
      await control({ method: 'agent_thumb', operation_id: name + '-thumb-' + index, sender: actor,
        message_id: receipt.message_id }).then(committed);
      if (index === 8) await reply('settled', 'A settled note between two marked details.', root);
    }
    const first = await reply('first-question', 'Who opens the doors?', root, { sender: 'person' });
    const second = await reply('second-question', 'Where do supplies go?', root, { sender: 'person', read: true });
    const firstAnswer = await reply('first-answer', 'Mia opens the doors.', first, { post_args: answerArgs(first, actor) });
    const secondAnswer = await reply('second-answer', 'Use the cupboard by the hall.', second, { post_args: answerArgs(second, actor) });
    const lone = await reply('lone-answer', 'The name tags are on the cart.', missing, { post_args: answerArgs(missing, actor) });
    await control({ method: 'stack_act', operation_id: name + '-fold', sender: actor,
      kind: 'stack.level', message_id: root.message_id, args: { level: 'folded' } }).then(committed);

    const context = await browser.newContext({ viewport: { width, height: 960 }, colorScheme, reducedMotion: 'reduce',
      hasTouch: width === 390, isMobile: width === 390 });
    let releaseReading;
    const held = new Promise(resolve => { releaseReading = resolve; });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      // Hold the fixture's read receipts until the open-state assertions have
      // sampled the unread-plus-parent policy. Allow them through for Send.
      await context.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command?.kind === 'topic.read_through' && command.target.topic_id === topic) await held;
        await route.continue();
      });
      const page = await context.newPage(), reads = [], pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).origin !== origin || !request.postData()) return;
        let payload;
        try { payload = request.postDataJSON(); } catch { return; }
        if (payload?.name) reads.push(payload);
      });
      page.setDefaultTimeout(12_000);
      const initialMembers = page.waitForResponse(response => {
        const request = response.request();
        if (!request.postData()) return false;
        const call = request.postDataJSON();
        return call?.name === 'topic_messages' && call.args?.dossier_id === root.message_id && !call.args.cursor;
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await initialMembers;
      const dossier = page.locator(`#messages .reply-stack[data-stack="${root.message_id}"]`);
      const toggle = dossier.locator('.stack-toggle').first();
      const card = receipt => dossier.locator(`.message-card[data-id="${receipt.message_id}"]`);
      const opening = reads.length;
      await toggle.click();
      await page.waitForFunction(id => document.querySelector(`[data-stack="${id}"]`)?.dataset.fold === 'open', root.message_id);
      const afterOpen = reads.slice(opening);
      await writeFile(join(output, name + '-reads.json'), JSON.stringify({ topic: reads.slice(0, opening), dossier: afterOpen }, null, 2));
      if (mode === 'observe') continue;
      const firstRun = dossier.locator('.stack-run').first();
      const internal = dossier.locator('.stack-run').nth(1);
      await firstRun.waitFor();
      assert.equal((await firstRun.locator('.stack-run-count').textContent()).trim(), '··· earlier replies');
      assert.match(await firstRun.locator('.stack-run-detail').textContent(), /until/);
      assert.equal(await dossier.getByRole('button', { name: 'Show earlier replies', exact: true }).count(), 0);
      assert.equal(afterOpen.filter(call => call.name === 'topic_messages' && call.args?.dossier_id).length, 0);
      assert.ok(!reads.some(call => call.args?.message_ids?.includes(missing.message_id)));
      assert.equal(await card(missing).count(), 0);
      for (const receipt of [root, first, second, firstAnswer, secondAnswer, lone]) {
        await card(receipt).waitFor();
        assert.notEqual(await card(receipt).getAttribute('data-earlier'), 'true');
      }
      const contextRows = dossier.locator('.reply-echo').filter({ has: page.locator('[data-words="The workshop starts at the bridge."]') });
      const routeMarkers = dossier.locator('.message-card').filter({ hasText: /Route detail \d+\./ }).locator('.reply-echo-marker');
      await firstRun.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, name + '-first-run.png') });
      await internal.focus();
      await internal.press('Enter');
      assert.equal(await internal.getAttribute('aria-expanded'), 'true');
      assert.equal(await internal.evaluate(button => button === document.activeElement), true);
      assert.match(await internal.textContent(), /Fold these 1/);
      await page.screenshot({ path: join(output, name + '-expanded.png') });
      await internal.press('Enter');
      assert.equal(await internal.getAttribute('aria-expanded'), 'false');
      assert.equal(await internal.evaluate(button => button === document.activeElement), true);

      const explicitRead = page.waitForRequest(request => {
        if (!request.postData()) return false;
        const call = request.postDataJSON();
        return call?.name === 'topic_messages' && call.args?.dossier_id === root.message_id;
      });
      await firstRun.press('Enter');
      await explicitRead;
      assert.equal(await firstRun.getAttribute('aria-expanded'), 'true');
      await card(repeated[0]).waitFor();
      for (let index = 0; index < 2; index++) {
        const more = dossier.getByRole('button', { name: 'Load earlier replies' });
        const response = page.waitForResponse(response => {
          const request = response.request();
          if (!request.postData()) return false;
          const call = request.postDataJSON();
          return call?.name === 'topic_messages' && call.args?.dossier_id === root.message_id;
        });
        await more.click();
        await response;
      }
      await card(missing).waitFor();
      const foldEarlier = dossier.locator('.stack-run[aria-expanded=true]').first();
      await foldEarlier.scrollIntoViewIfNeeded();
      await foldEarlier.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !document.activeElement.matches('.stack-run[aria-expanded=true]'));
      assert.equal(await contextRows.count(), 1, 'one full context row for the shared parent');
      assert.equal(await routeMarkers.count(), 9, 'the nine later replies each have a time marker');
      const marker = routeMarkers.last();
      assert.match(await marker.getAttribute('data-words'), /^↩ \d/);
      assert.deepEqual(await marker.evaluate(button => ({
        startsQuote: button.parentElement.firstChild === button && Boolean(button.closest('.md-quote')),
        inline: getComputedStyle(button).float === 'none',
        noTapHighlight: getComputedStyle(button).webkitTapHighlightColor === 'rgba(0, 0, 0, 0)',
      })), { startsQuote: true, inline: true, noTapHighlight: true });
      const bodyLeft = receipt => card(receipt).locator('.message-preview > .md-p').last().evaluate(node => node.getBoundingClientRect().left);
      assert.ok(Math.abs(await bodyLeft(repeated[0]) - await bodyLeft(repeated.at(-1))) < 0.5, 'context markers leave the body aligned');
      if (width === 390) await marker.tap(); else await marker.press('Enter');
      const parentCard = card(parent);
      await parentCard.waitFor();
      assert.notEqual(await parentCard.getAttribute('data-earlier'), 'true');
      const adjacent = card(repeated[0]);
      assert.equal(await adjacent.locator('.reply-echo-marker').count(), 0);
      assert.equal(await adjacent.locator('.reply-basis-mark').isVisible(), false, 'a directly visible parent needs no extra glyph');
      assert.equal(await adjacent.locator('.message-reply-to').isVisible(), true);
      await page.screenshot({ path: join(output, name + '-reply-context.png') });

      releaseReading();
      const retainedAnswer = card(secondAnswer);
      await retainedAnswer.locator(':scope > .message-preview').click();
      const composer = page.locator(`[id="reply-${secondAnswer.message_id}-composer"]`);
      await composer.waitFor();
      const input = composer.locator('[id$="-writing-body"]');
      await input.fill('I will bring the supplies.');
      const sent = page.waitForResponse(response => {
        if (!response.request().postData()) return false;
        return response.request().postDataJSON()?.kind === 'message.send';
      });
      await page.keyboard.press('Meta+Enter');
      const receipt = committed(await (await sent).json());
      await card(receipt).waitFor();
      await composer.waitFor({ state: 'hidden' });
      assert.equal(await dossier.getAttribute('data-fold'), 'open');
      await retainedAnswer.waitFor();
      assert.deepEqual(pageErrors, []);
      await page.screenshot({ path: join(output, name + '-after-send.png') });
      console.log(name + ': 44 replies, unread parents, repeated context, keyboard run toggles, explicit paging, and send');
    } finally {
      releaseReading();
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) process.stderr.write(errors());
}
