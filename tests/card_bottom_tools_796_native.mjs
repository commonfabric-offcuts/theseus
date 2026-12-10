import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browser = engine === 'chromium' ? await chromium.launch({ executablePath: process.env.AIM_CHROME }) : await webkit.launch();
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const other = 'aim-ux';
  const long = Array.from({ length: 70 }, (_, index) => `Paragraph ${index + 1}. The rest of these words is read in place.`).join('\n\n');
  await control({ method: 'actor_name', actor_id: agent, name: 'A'.repeat(300) });
  let register = true;
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, topic = `card-bottom-tools-${width}-${colorScheme}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Card tools' }] });
    const send = async (operation, words, options) => {
      const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-' + operation,
        body: words, ...options });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const first = await send('first', long, { sender: agent, join: true, whole_topic: true,
      post_args: { divergence_reason: 'A separate dossier for the card tools fixture.' } });
    const reply = { reply_to: first, reply_without_quote: 'The whole fixture dossier is relevant.' };
    const middle = await send('middle', long, { ...reply, sender: agent });
    const own = await send('own', 'My short reply.', { ...reply, sender: 'person' });
    await send('reader', 'One reply from another reader.', { ...reply, sender: other, join: true });
    const last = await send('last', long, { ...reply, sender: agent });
    const person = await control({ method: 'emoji_reactor', topic_id: topic, register });
    register = false;
    for (const [message, senders] of [[middle, [actor, other, person]], [last, [actor, person]]]) {
      for (const sender of senders) {
        const receipt = await control({ method: 'agent_thumb', sender, message_id: message,
          operation_id: topic + '-thumb-' + message + '-' + sender });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      }
    }
    const emoji = await control({ method: 'agent_react', sender: other, message_id: middle,
      operation_id: topic + '-emoji', emoji: '🚀' });
    assert.equal(emoji.status, 'committed', JSON.stringify(emoji));
    const page = await browser.newPage({ viewport: { width, height: 870 }, colorScheme, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(7500);
    try {
      await page.goto(`${origin}/?topic=${topic}&message=${first}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
      const show = card(middle).getByRole('button', { name: 'Show all', exact: true });
      const pop = id => card(id).getByRole('button', { name: 'Pop out message', exact: true });
      const toolbar = page.getByRole('toolbar', { name: 'This message' });
      await show.waitFor().catch(async error => {
        const drawn = await card(middle).evaluateAll(nodes => nodes.map(node => ({
          data: { ...node.dataset }, stack: { ...node.closest('.reply-stack')?.dataset },
          height: node.clientHeight, scroll: node.scrollHeight, tools: node.querySelector('.message-card-tools')?.outerHTML
        })));
        throw Error(`${width} ${colorScheme}, ${JSON.stringify(drawn)}\n${error.message}`);
      });
      await card(first).waitFor();
      await card(last).waitFor();
      for (const id of [first, last]) {
        const end = card(id);
        assert.equal(await end.getByRole('button', { name: 'Show all', exact: true }).count(), 0,
          JSON.stringify(await end.evaluate(node => ({ card: { ...node.dataset }, stack: { ...node.closest('.reply-stack')?.dataset } }))));
      }
      assert.equal(await pop(middle).isVisible(), !phone);
      assert.equal(await pop(own).isVisible(), !phone);
      assert.equal(await card(first).locator('.reaction-number').count(), 0);
      assert.equal(await card(middle).locator('.reaction-number').textContent(), '3');
      assert.equal(await card(last).locator('.reaction-number').textContent(), '2');
      const pill = card(middle).locator('.message-card-tools');
      assert.equal((await pill.boundingBox()).height, 32);
      await card(middle).scrollIntoViewIfNeeded();
      const geometry = await pill.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const fits = [...element.parentElement.querySelectorAll('[data-react], [data-emoji], .emoji-add')]
          .filter(control => control.getClientRects().length)
          .every(control => {
            const box = control.getBoundingClientRect();
            return box.right <= bounds.x || box.bottom <= bounds.y || box.y >= bounds.bottom;
          });
        return fits && bounds.right <= innerWidth;
      });
      assert.equal(geometry, true, 'the reaction chips and the card tools have separate space');
      if (phone) {
        await pill.screenshot({ path: join(output, `${width}-${colorScheme}-pill.png`) });
        await show.tap();
      }
      else {
        await card(middle).hover({ position: { x: 45, y: 26 } });
        assert.deepEqual(await toolbar.locator('button:visible').evaluateAll(buttons => buttons.map(button => button.dataset.act)),
          ['thumb', 'reply', 'more']);
        await toolbar.getByRole('button', { name: 'More for this message' }).focus();
        const visited = [];
        for (let index = 0; index < 12; index++) {
          await page.keyboard.press('Tab');
          const stop = await page.evaluate(() => {
            const el = document.activeElement;
            if (el.dataset.react === 'thumb') return 'thumb';
            if (el.classList.contains('emoji-chip')) return 'emoji';
            if (el.classList.contains('emoji-add')) return 'add';
            if (el.classList.contains('message-card-reply')) return 'reply';
            return el.dataset.cardTool || '';
          });
          if (stop) visited.push(stop);
          if (stop === 'reply') break;
        }
        assert.deepEqual(visited, ['thumb', 'emoji', 'add', 'full', 'pop', 'reply']);
        await pill.screenshot({ path: join(output, `${width}-${colorScheme}-pill.png`) });
        if (colorScheme === 'dark') await show.press('Enter');
        else await show.click();
      }
      await show.waitFor({ state: 'hidden' });
      assert.equal(await card(middle).getAttribute('data-full'), 'shown');
      assert.equal(await page.locator('#reader[open]').count(), 0);
      await card(middle).focus();
      await page.keyboard.press('x');
      const folded = card(middle).locator(':scope > .message-folded > .folded-words');
      await folded.waitFor();
      assert.equal(await show.isVisible(), false);
      if (phone) await folded.tap();
      else await folded.click();
      await card(middle).waitFor();
      if (!phone) {
        await card(own).hover({ position: { x: 45, y: 26 } });
        assert.deepEqual(await toolbar.locator('button:visible').evaluateAll(buttons => buttons.map(button => button.dataset.act)),
          ['edit', 'more']);
        await pop(own).click();
        await page.locator(`.message-window[data-window-message="${own}"]`).waitFor();
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(faults, []);
      results.push({ width, colorScheme, showedMiddle: true, popOut: !phone, reachedEndCards: true });
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
