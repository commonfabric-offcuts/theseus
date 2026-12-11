import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, selected] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const isSend = response => response.request().method() === 'POST' &&
  new URL(response.url()).pathname === '/api/command' && response.request().postDataJSON()?.kind === 'message.send';
const settledFrame = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const measure = page => page.locator('#messages').evaluate(list => {
  const first = [...list.children].find(node => node.matches('.reply-stack') && node.getClientRects().length);
  return {
    gap: first.getBoundingClientRect().top - list.getBoundingClientRect().top,
    start: list.style.getPropertyValue('--sent-room-start'),
    end: list.style.getPropertyValue('--sent-room-end'),
    padding: list.style.paddingTop,
  };
});

let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) for (const theme of ['dark', 'light']) for (const surface of ['card', 'inline', 'pencil']) {
    const key = [width, theme, surface].join('-');
    if (selected && key !== selected) continue;
    const topic = 'short-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Planning notes' }] });
    const post = (suffix, body, post_args) => commit({
      method: 'agent_message', sender: agent, operation_id: topic + suffix, topic_id: topic,
      join: true, whole_topic: true, read: true, body, post_args,
    });
    const { message_id: root } = await post('-root', 'The notes from the planning session.', {
      divergence_reason: 'The planning dossier in this isolated fixture.',
    });
    const { message_id: older } = await post('-prior', 'Previous reply on the planning session.', {
      reply_to: root, reply_without_quote: 'A prior reply for this isolated fixture.',
    });
    await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Tracking', stands: 'The planning session has its own cover.' } });
    const context = await browser.newContext({ viewport: { width, height: 940 },
      colorScheme: theme, reducedMotion: 'reduce', hasTouch: width === 390 });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const faults = [], runs = [];
    page.on('pageerror', error => faults.push(error.message));
    report.push({ key, runs, faults });
    const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
    const section = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.waitForFunction(() => !document.querySelector('#messages').inert);
      await section.waitFor();
      const initial = await measure(page);
      for (const number of [1, 2]) {
        let field = page.locator('#inline-writing-body'), send = page.locator('#inline-send');
        if (surface === 'card') {
          const chevron = section.locator(':scope > .stack-toggle');
          if (await chevron.getAttribute('data-state') !== 'open') await chevron.click();
          const source = card(older);
          const folded = source.locator(':scope > .message-folded');
          if (await folded.isVisible()) await folded.click();
          await source.locator(':scope > .message-preview').click();
          field = page.locator(`#reply-${older}-writing-body`);
          send = page.locator(`#reply-${older}-send`);
        } else if (surface === 'pencil') {
          await page.locator('#new-message').click();
          assert.equal(await page.locator('#new-message-sheet').evaluate(sheet => sheet.open), true);
        }
        await field.fill('Planning reply ' + number);
        await send.scrollIntoViewIfNeeded();
        const receipt = page.waitForResponse(isSend);
        if (width === 390) await send.tap();
        else await field.press('Meta+Enter');
        const { status, result } = await (await receipt).json();
        assert.equal(status, 'committed');
        await card(result.message_id).waitFor({ state: 'attached' });
        await page.locator('#messages [data-pending-send]').waitFor({ state: 'detached' });
        if (surface === 'card') await field.waitFor({ state: 'hidden' });
        await settledFrame(page);
        const settled = await measure(page);
        runs.push({ number, initial, settled });
        await page.screenshot({ path: join(out, key + '-' + number + '.png') });
        assert.equal(settled.start, '', JSON.stringify(settled));
        assert.equal(settled.end, '', JSON.stringify(settled));
        assert.equal(settled.padding, initial.padding);
        assert.ok(settled.gap <= initial.gap + 2, JSON.stringify({ initial, settled }));
        await page.mouse.move(width - 20, 380);
        await page.mouse.wheel(0, 240);
        await settledFrame(page);
        await page.mouse.wheel(0, -2500);
        await settledFrame(page);
        const afterScroll = await measure(page);
        runs.at(-1).afterScroll = afterScroll;
        assert.deepEqual(afterScroll, settled);
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ report, fixture: result, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(result, { code: 0, signal: null }, errors());
}
