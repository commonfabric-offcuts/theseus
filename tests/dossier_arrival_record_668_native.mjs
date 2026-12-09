import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  if (output) await mkdir(output, { recursive: true });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const label = `${width}-${theme}`, topic = `record-668-${label}`;
    const mobile = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 },
      hasTouch: mobile, colorScheme: theme, reducedMotion: mobile ? 'reduce' : 'no-preference' });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop decisions' }] });
    let serial = 0;
    const post = async (sender, body, { parent, exchange, read = false } = {}) => {
      const receipt = await control({ method: 'agent_message', operation_id: `${topic}-${++serial}`,
        sender, topic_id: topic, join: sender !== 'person', whole_topic: true, read, body, post_args: {
          ...(parent && { reply_to: parent, reply_without_quote: 'An answer to the whole message.' }),
          ...(exchange && { exchange }),
          ...(sender !== 'person' && { intent: 'tell', addressees: [actor] }),
        } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const other = 'fixture-outside-agent';
    const root = await post('person', 'Plans for the workshop');
    const oldA = await post(agent, 'The first room plan', { parent: root, exchange: 'Rooms', read: true });
    const oldB = await post(other, 'The first signs plan', { parent: root, exchange: 'Signs', read: true });
    const latestA = await post(agent, 'The rooms are confirmed', { parent: oldA, read: true });
    const latestB = await post(other, 'The signs are confirmed', { parent: oldB, read: true });
    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();
    const stack = page.locator(`.reply-stack[data-stack="${root}"]`);
    const card = id => stack.locator(`.message-card[data-id="${id}"]`);
    const record = stack.locator(':scope > .stack-record-toggle');
    const press = target => mobile ? target.tap() : target.click();
    await stack.waitFor();
    const first = await post(agent, 'One more room update', { parent: latestA });
    await card(first).waitFor();
    await record.getByText('3 earlier messages', { exact: true }).waitFor();
    for (const id of [latestA, latestB, first]) await card(id).waitFor();
    assert.equal(await card(oldA).isVisible(), false);
    assert.equal(await card(oldB).isVisible(), false);
    assert.equal(await stack.locator('.reply-echo').count(), 0, 'echo rows stay out of the live cards');
    if (output) await page.screenshot({ path: join(output, `${label}-earlier.png`) });
    await press(record);
    await stack.getByText('Exchanges · 2', { exact: true }).waitFor();
    assert.equal(await record.getAttribute('aria-expanded'), 'true');
    assert.equal(await stack.getByRole('button', { name: /Rooms/ }).count(), 1);
    await press(record);
    await press(stack.locator(':scope > .stack-toggle'));
    await record.getByText('Record · 3', { exact: true }).waitFor();
    assert.match(await record.innerText(), /first signs plan/);
    if (output) await page.screenshot({ path: join(output, `${label}-closed.png`) });
    await press(stack.locator(':scope > .stack-toggle'));

    // A real read-through receipt can release these cards for a later arrival.
    // The receipt alone leaves both cards where they were.
    const watchRead = id => page.waitForResponse(response => {
      const request = response.request();
      if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
      const command = request.postDataJSON();
      return command.kind === 'topic.read_through' && command.args.seen_revisions?.[id] === 1;
    });
    const burstA = await post(other, 'A new sign for the hall', { parent: latestB });
    const seenA = watchRead(burstA);
    await card(burstA).scrollIntoViewIfNeeded();
    assert.equal((await (await seenA).json()).status, 'committed');
    const burstB = await post(other, 'A new sign for the entrance', { parent: latestB });
    const seenB = watchRead(burstB);
    await card(burstB).scrollIntoViewIfNeeded();
    assert.equal((await (await seenB).json()).status, 'committed');
    assert.equal(await card(burstA).isVisible(), true);
    const next = await post(agent, 'Another room update', { parent: latestA });
    await card(next).waitFor();
    await card(burstA).waitFor({ state: 'hidden' });
    assert.equal(await card(burstB).isVisible(), true);

    const own = await post('person', 'Can we open early?', { parent: next });
    await card(own).waitFor();
    const answer = await post(agent, 'Yes, at eight', { parent: own });
    await card(answer).waitFor();
    assert.equal(await card(own).isVisible(), true);
    assert.equal(await card(answer).evaluate(node => node.hasAttribute('data-reply-parent-visible')), true);
    assert.deepEqual(errors, []);
    if (output) await page.screenshot({ path: join(output, `${label}-answer.png`) });
    await context.close();
    console.log(`${label} passed`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
