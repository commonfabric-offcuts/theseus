import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const args = process.argv.slice(2);
const actCase = args[2] === '--act-case' ? args[3] : null;
const [output, engine = 'chromium'] = actCase ? [args[1]] : args;
const actCases = ['show-all-visibility', 'show-all-expansion', 'pop-out', 'touch-pop-out', 'late-image'];
assert.ok(!actCase || actCases.includes(actCase));
assert.ok(['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browser = engine === 'chromium' ? await chromium.launch({
  executablePath: actCase ? args[0] : process.env.AIM_CHROME,
}) : await webkit.launch();
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
let actError;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const other = 'aim-ux';
  const long = Array.from({ length: 70 }, (_, index) => `Paragraph ${index + 1}. The rest of these words is read in place.`).join('\n\n');
  await control({ method: 'actor_name', actor_id: agent, name: 'A'.repeat(300) });
  let register = true;
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    if (actCase && (width !== 1280 || colorScheme !== (actCase === 'pop-out' ? 'dark' : 'light'))) continue;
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
    const second = await send('second', long, { ...reply, sender: agent });
    const own = await send('own', 'My short reply.', { ...reply, sender: 'person' });
    await send('reader', 'One reply from another reader.', { ...reply, sender: other, join: true });
    const last = await send('last', long, { ...reply, sender: agent });
    const person = await control({ method: 'emoji_reactor', topic_id: topic, register });
    register = false;
    for (const [message, senders] of [[middle, [actor, other, person]], [second, [actor, person]], [last, [actor, person]]]) {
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
      const row = id => card(id).locator(':scope > .message-reactions');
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
      assert.equal(await row(own).getByRole('button', { name: 'Show all', exact: true }).count(), 0,
        'a short middle card has no Show all button');
      assert.equal(await card(first).locator('.reaction-number').count(), 0);
      assert.equal(await card(middle).locator('.reaction-number').textContent(), '3');
      assert.equal(await card(last).locator('.reaction-number').textContent(), '2');
      assert.equal(await card(second).locator('.reaction-number').textContent(), '2');
      assert.equal(await row(second).getByRole('button', { name: 'Show all', exact: true }).isVisible(), true);
      const aligned = await row(second).evaluate(line => {
        const pill = line.querySelector('.message-card-tools').getBoundingClientRect();
        const reply = line.querySelector('.message-card-reply').getBoundingClientRect();
        return pill.right <= reply.left && Math.abs((pill.top + pill.bottom - reply.top - reply.bottom) / 2) <= 1;
      });
      assert.equal(aligned, true, 'the pill and reply sit next to each other in the row');
      await row(second).screenshot({ path: join(output, `${width}-${colorScheme}-show-all-row.png`) });
      if (!phone) await row(last).screenshot({ path: join(output, `${width}-${colorScheme}-pop-out-row.png`) });
      const pill = card(middle).locator('.message-card-tools');
      assert.equal((await pill.boundingBox()).height, 32);
      const offsets = await pill.evaluate(element => {
        const box = element.getBoundingClientRect(), center = (box.top + box.bottom) / 2;
        const content = [...element.querySelectorAll('button')].filter(button => button.getClientRects().length);
        return content.map(button => {
          const range = document.createRange();
          range.selectNodeContents(button);
          const { top, bottom } = range.getBoundingClientRect();
          return (top + bottom) / 2 - center;
        });
      });
      assert.ok(offsets.every(offset => Math.abs(offset) <= 1), `card tool centers differ from the pill by ${offsets} pixels`);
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
          ['thumb', 'reply', 'keep', 'more']);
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
      if (actCase === 'show-all-expansion') continue;
      await card(middle).focus();
      await page.keyboard.press('x');
      const folded = card(middle).locator(':scope > .message-folded > .folded-words');
      await folded.waitFor();
      assert.equal(await show.isVisible(), false);
      if (phone) await folded.tap();
      else await folded.click();
      await card(middle).waitFor();
      if (actCase === 'show-all-visibility') continue;
      if (!phone) {
        if (colorScheme === 'light') {
          // The production thumbnails reserve space. Simulate a late image
          // with intrinsic dimensions inside the real capped message card.
          await page.mouse.move(0, 0);
          await page.evaluate(() => document.activeElement?.blur());
          await page.waitForFunction(() => !document.querySelector('#messages .lit'));
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const pixels = await readFile('tests/fixtures/media/screen.png');
          let reveal;
          const waiting = new Promise(resolve => { reveal = resolve; });
          await page.route('**/card-tools-late.png', async request => {
            await waiting;
            await request.fulfill({ contentType: 'image/png', body: pixels });
          });
          const lateShow = row(own).getByRole('button', { name: 'Show all', exact: true });
          await card(own).evaluate(node => {
            node.style.maxHeight = (node.offsetHeight + 24) + 'px';
            node.style.overflowY = 'auto';
            const image = document.createElement('img');
            image.style.display = 'block';
            node.querySelector('.message-preview').append(image);
            image.src = '/card-tools-late.png';
          });
          assert.equal(await lateShow.isVisible(), false);
          reveal();
          await page.waitForFunction(() => document.querySelector('img[src="/card-tools-late.png"]')?.naturalWidth > 0);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await lateShow.isVisible(), true, 'the finished image load refreshes Show all before lighting the card');
          if (actCase === 'late-image') continue;
        }
        await card(own).hover({ position: { x: 45, y: 26 } });
        assert.deepEqual(await toolbar.locator('button:visible').evaluateAll(buttons => buttons.map(button => button.dataset.act)),
          ['edit', 'keep', 'more']);
        if (colorScheme === 'light') {
          // Keep the desktop's fine-pointer media queries while sending a finger press.
          const tool = pop(own);
          await tool.focus();
          const original = await tool.elementHandle();
          await original.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 7, isPrimary: true });
          assert.equal(await tool.isVisible(), false, 'touch hides Pop out on a fine-pointer desktop');
          await original.dispatchEvent('click', { detail: 1, pointerType: 'touch', pointerId: 7 });
          assert.equal(await page.locator('.message-window[data-window-message], #reader[open]').count(), 0);
          assert.equal(await card(own).evaluate(node => document.activeElement === node), true,
            'a focused Pop out hands focus to its card on touch');

          await page.mouse.move(1, 1);
          await page.mouse.move(8, 8);
          await tool.waitFor();
          await original.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 8, isPrimary: true });
          assert.equal(await tool.isVisible(), false, 'a new finger press hides desktop Pop out again');
          await page.keyboard.press('Tab');
          await tool.waitFor();
          if (actCase === 'touch-pop-out') continue;
          await tool.focus();
          await page.keyboard.press('Enter');
        } else await pop(own).click();
        await page.locator(`.message-window[data-window-message="${own}"]`).waitFor();
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(faults, []);
      results.push({ width, colorScheme, showedMiddle: true, popOut: !phone, reachedEndCards: true });
    } finally {
      await page.close();
    }
  }
} catch (error) {
  if (!actCase) throw error;
  actError = error.stack ?? String(error);
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
if (actCase) {
  await writeFile(join(output, 'native.json'), JSON.stringify({
    browserClosed: true, results: [{ name: actCase, passed: !actError, error: actError }],
  }, null, 2) + '\n');
  if (actError) process.exitCode = 1;
} else await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
