// Isolated Core and real native Send, keyboard and chevron gestures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const chromium = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE).chromium;
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
const openOnly = process.argv.includes('--open-only');
const selectedCase = process.argv.slice(3).find(arg => !arg.startsWith('--'));
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const cases = [
  { width: 390, theme: 'dark', arrivals: 2, reducedMotion: 'reduce' },
  { width: 390, theme: 'light', arrivals: 0, reducedMotion: 'no-preference' },
  { width: 1280, theme: 'dark', arrivals: 0, reducedMotion: 'reduce', keyboard: true },
  { width: 1280, theme: 'light', arrivals: 2, reducedMotion: 'no-preference' },
  { width: 1280, theme: 'dark', arrivals: 0, reducedMotion: 'reduce', manual: true },
  { width: 1280, theme: 'light', arrivals: 0, reducedMotion: 'reduce', reader: true },
];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const options of cases) {
    const { width, theme, arrivals, reducedMotion, keyboard, manual, reader } = options;
    const key = [width, theme, manual ? 'manual' : reader ? 'reader' : 'send'].join('-');
    if (selectedCase && selectedCase !== key) continue;
    const topic = 'trial-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Dossier send trial' }] });
    const post = (suffix, body, extra = {}) => commit({
      method: 'agent_message', sender: agent, operation_id: topic + suffix, topic_id: topic,
      join: true, whole_topic: true, read: !suffix.startsWith('-arrival-'), body, post_args: extra,
    });
    const { message_id: root } = await post('-root', 'The notes from the planning session.', {
      divergence_reason: 'The subject of the fold-after-send trial.',
    });
    await post('-older', 'Previous reply on the planning session.', {
      reply_to: root, reply_without_quote: 'A reply for the dossier fixture.',
    });
    await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
      operation_id: topic + '-cover', args: { stands: 'The planning session has its own cover.' } });
    if (manual) await commit({ method: 'stack_act', kind: 'stack.level', sender: actor, message_id: root,
      operation_id: topic + '-fold', args: { level: 'folded' } });
    for (let n = 0; n < 6; n++) {
      await post('-space-' + n, 'Other dossier ' + n + '\n\n' + 'Keep room to scroll around the sent row. '.repeat(22), {
        divergence_reason: 'An independent dossier gives the feed a scroll range.',
      });
    }
    const context = await browser.newContext({ viewport: { width, height: 940 }, reducedMotion,
      colorScheme: theme, hasTouch: width === 390 });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const views = [], pageErrors = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') views.push(request.postDataJSON()?.name);
    });
    page.on('pageerror', error => pageErrors.push(error.message));
    const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
    const section = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
    const chevron = section.locator(':scope > .stack-toggle');
    try {
      await page.goto(origin + '/?' + new URLSearchParams(reader ? { topic, message: root } : { topic }));
      await page.locator('body[data-ready=true]').waitFor();
      await page.waitForFunction(() => !document.querySelector('#messages').inert);
      assert.equal(await page.locator('html').getAttribute('data-look'), theme === 'light' ? 'paper' : null);
      assert.equal(await page.evaluate(() => innerWidth), width);
      if (manual) {
        await chevron.waitFor();
        assert.equal(await chevron.getAttribute('data-state'), 'folded');
        await chevron.click();
      }
      await section.locator(':scope > .stack-toggle[data-state="open"]').waitFor({ state: 'attached' });
      const observation = { key, options, openingReads: [...views] };
      report.push(observation);
      if (openOnly) continue;
      const source = card(root);
      const wording = 'My confirmed reply to ' + key;
      let field, send;
      if (reader) {
        await page.locator('#reader[open]').waitFor();
        field = page.locator('#writing-body');
        send = page.locator('#send-reply');
      } else {
        await source.locator(':scope > .message-preview').click();
        field = page.locator(`#reply-${root}-writing-body`);
        send = page.locator(`#reply-${root}-send`);
      }
      await field.fill(wording);
      const arrived = [];
      for (let n = 0; n < arrivals; n++) {
        const { message_id: id } = await post('-arrival-' + n, 'Unread arrival ' + n, {
          reply_to: root, reply_without_quote: 'A separate visible arrival.', addressees: [actor], intent: 'tell',
        });
        arrived.push(id);
        await card(id).waitFor({ state: 'attached' });
      }
      const fieldBox = field.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " field-box ")][1]');
      if (!reader) await send.scrollIntoViewIfNeeded();
      const before = reader ? null : (await fieldBox.boundingBox())?.y;
      const receipt = page.waitForResponse(response => {
        try { return response.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
      });
      if (keyboard) await field.press('Meta+Enter');
      else if (width === 390) await send.tap();
      else await send.click();
      const { status, result } = await (await receipt).json();
      assert.equal(status, 'committed');
      const sent = card(result.message_id);
      await sent.waitFor();
      await page.locator('#messages [data-pending-send]').waitFor({ state: 'detached' });
      if (manual || reader) {
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await chevron.getAttribute('data-state'), 'open');
        observation.remainedOpen = true;
      } else {
        await section.locator(':scope > .stack-toggle[data-state="folded"]').waitFor({ state: 'attached' });
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, result.message_id);
        assert.equal(await sent.getAttribute('data-folded'), 'true');
        assert.match(await sent.locator('.folded-author').textContent(), /You/);
        assert.equal(await sent.locator('.stack-record-time').count(), 1);
        assert.match(await sent.locator('.folded-words').textContent(), /My confirmed reply/);
        assert.match(await section.locator(':scope > .dossier-cover').textContent(), /planning session has its own cover/);
        for (const id of arrived) assert.equal(await card(id).isVisible(), true);
        const sharedContext = section.locator('.reply-echo').filter({
          has: page.locator('[data-words="The notes from the planning session."]'),
        });
        assert.equal(await sharedContext.count(), 1);
        assert.equal(await section.locator('.reply-echo-marker').count(), arrived.length);
        const sentHasContext = await sent.evaluate(el =>
          el.previousElementSibling?.classList.contains('reply-echo') || Boolean(el.querySelector('.reply-echo-marker')));
        assert.equal(sentHasContext, true);
        await page.waitForFunction(() => !document.querySelector('.fold-ghost'));
        const after = (await sent.boundingBox()).y;
        Object.assign(observation, { before, after, arrived: arrived.length, focused: true });
        assert.ok(Number.isFinite(before) && Math.abs(after - before) <= 2,
          `Sent row moved from ${before} to ${after} in ${key}`);
        await section.screenshot({ path: join(out, key + '-folded.png'), animations: 'disabled' });
        if (keyboard) await page.keyboard.press('Escape');
        else await chevron.click();
        await section.locator(':scope > .stack-toggle[data-state="open"]').waitFor({ state: 'attached' });
        await source.waitFor();
      }
      assert.deepEqual(pageErrors, []);
    } catch (error) {
      await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ report, fixtureExit, fixtureErrors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
