// Newest long messages in a folded dossier, using a real browser and Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result.message_id;
};
const lastLine = label => label + ' paragraph 74 from the workshop.';
let browser;
const failures = [];
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const cases = [1280, 390].flatMap(width => [false, true].map(afterSend => ({ width, afterSend })));
  for (const { width, afterSend } of cases) {
    const topic = `newest-whole-${width}-${afterSend ? 'send' : 'arrival'}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
    const post = (label, body, read, post_args) => commit({
      method: 'agent_message', topic_id: topic, operation_id: topic + '-' + label,
      sender: agent, join: true, whole_topic: true, read, body, post_args,
    });
    const first = await post('root', 'Notes from the workshop.', true, {
      divergence_reason: 'The workshop dossier under test.',
    });
    const replyArgs = {
      reply_to: first, reply_without_quote: 'Add to the workshop notes.',
      addressees: [actor], intent: 'tell',
    };
    const longReply = label => post(label,
      Array.from({ length: 75 }, (_, index) => `${label} paragraph ${index} from the workshop.`).join('\n\n'),
      false, replyArgs);
    const initial = afterSend
      ? await post('earlier', 'The workshop has begun.', true, replyArgs)
      : await longReply('Initial');
    await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: first,
      operation_id: topic + '-cover', args: { nature: 'Tracking', stands: 'Workshop notes as they arrive.' } });

    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const section = page.locator(`#messages .reply-stack[data-stack="${first}"]`);
    const toggle = section.locator(':scope > .stack-toggle');
    const card = id => section.locator(`.message-card[data-id="${id}"]`);
    const words = id => card(id).locator(':scope > .message-preview');
    const heading = id => card(id).locator(':scope > .message-fold-header');
    const all = id => card(id).getByRole('button', { name: 'Show all', exact: true });
    const tap = target => phone ? target.tap() : target.click();
    const geometry = id => card(id).evaluate(node => ({
      whole: node.dataset.whole ?? null, endpoint: node.dataset.dossierEnd ?? null,
      maxHeight: getComputedStyle(node).maxHeight, overflow: node.scrollHeight - node.clientHeight,
    }));
    const whole = async (id, label) => {
      try {
        await heading(id).scrollIntoViewIfNeeded();
        await words(id).getByText(lastLine(label), { exact: true }).waitFor();
      } catch (error) {
        throw new Error(`${width}px ${label}: ${JSON.stringify({
          fold: await section.getAttribute('data-fold'), latest: await section.getAttribute('data-full-latest'),
          showAll: await all(id).count(), ...await geometry(id),
        })}`, { cause: error });
      }
      const { overflow, ...state } = await geometry(id);
      assert.deepEqual(state, { whole: 'shown', endpoint: 'true', maxHeight: 'none' }, label);
      assert.ok(overflow <= 1, label + ' has no internal scroll');
      assert.equal(await all(id).count(), 0, label + ' is whole');
    };
    try {
      await page.goto(origin + '/?' + new URLSearchParams({ topic }));
      await page.locator('body[data-ready=true]').waitFor();
      if (await toggle.getAttribute('data-state') !== 'open') await tap(toggle);
      await section.locator(':scope > .stack-toggle[data-state="open"]').waitFor();
      if (afterSend) {
        await tap(words(first));
        const field = page.locator(`#reply-${first}-writing-body`);
        await field.fill('I have read the workshop notes.');
        await tap(page.locator(`#reply-${first}-send`));
        await section.locator(':scope > .stack-toggle[data-state="folded"]').waitFor();
        await whole(await longReply('After send'), 'After send');
      } else {
        await whole(initial, 'Initial');
        if (!phone) await heading(initial).hover({ position: { x: 24, y: 8 } });
        const arrival = await longReply('Arrival');
        await whole(arrival, 'Arrival');
        const former = await geometry(initial);
        assert.equal(former.endpoint, null);
        assert.notEqual(former.maxHeight, 'none');
        assert.ok(former.overflow > 100);
        assert.equal(await words(initial).getByText(lastLine('Initial'), { exact: true }).count(), 1);
        await all(initial).waitFor();
      }
      assert.deepEqual(pageErrors, []);
      console.log(`${width}px: ${afterSend ? 'arrival after sending' : 'initial, live arrival and former endpoint'} passed`);
    } catch (error) {
      failures.push(error);
      await page.screenshot({ path: join(output, topic + '-failure.png') }).catch(() => {});
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
