// From either checkout, run this driver with OUT chromium|webkit [--before] [--quick].
// A real touch browser drives the local fixture. Only keyboard geometry is simulated.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { checkIsolatedStyle, checkReplyFocus } from './chat_reply_style_2166.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...args] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
const before = args.includes('--before');
const engines = process.env.AIM_PLAYWRIGHT_CORE.endsWith('.mjs')
  ? await import(process.env.AIM_PLAYWRIGHT_CORE) : createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['compose-bar.mjs', 'card-replies.mjs', 'stack-look.css', 'reader-dense.css', 'in-place-navigation.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser;

async function committed(request) {
  const answer = await control(request);
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
}

async function scene(facts, look, scheme, long = false) {
  const name = [engine, look, scheme, long ? 'long' : 'short'].join('-');
  const result = { name, errors: [], layouts: [] };
  cases.push(result);
  const peer = 'fixture-other-person';
  const [opening] = await control({ method: 'navigation_topics', topics: [{
    id: name, title: 'Overnight summary', participants: [facts.agent, peer],
  }] });
  const root = opening.result.message_id;
  let serial = 0;
  const write = (body, read = true) => committed({
    method: 'agent_message', topic_id: name, sender: peer, body, read, whole_topic: true,
    operation_id: name + '-post-' + ++serial, post_args: { reply_to: root },
  });
  const replies = [];
  // A full card breaks the run so the next bubble carries a byline.
  const first = long && look === 'black';
  for (let n = 0; n < 10; n++) {
    const body = first && n === 5 ? '# Previous log' : n === 6 ? 'The 7:10 ferry is running on time.' +
      (long ? '\n\n' + 'The upper deck is open for boarding. '.repeat(14) : '') :
      'Harbor log ' + n + '.\n\nThe east pier was quiet overnight.';
    replies.push((await write(body)).message_id);
  }
  const reactions = long ? (scheme === 'light' ? ['🚀'] : ['🚀', '🎉', '✅']) : [];
  for (const [index, emoji] of reactions.entries()) {
    await committed({ method: 'agent_react', sender: facts.actor, message_id: replies[6],
      operation_id: name + '-reaction-' + index, emoji });
  }
  await committed({ method: 'stack_act', sender: facts.actor, message_id: root, kind: 'stack.level',
    operation_id: name + '-open', args: { view: 'chat', level: 'open' } });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    colorScheme: scheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => result.errors.push(e.message));
  const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png') });
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  const target = page.locator('#messages .message-card[data-id="' + replies[6] + '"]');
  const words = target.locator(':scope > .message-preview');
  const chips = target.locator(':scope > .message-reactions .emoji-chip:visible');
  const chipPositions = () => chips.evaluateAll(nodes => nodes.map(node => {
    const bubble = node.closest('.message-card').querySelector('.chat-surface').getBoundingClientRect();
    const chip = node.getBoundingClientRect();
    return { emoji: node.dataset.emoji, x: Math.round(chip.left - bubble.left), y: Math.round(chip.top - bubble.top) };
  }));
  const composer = target.locator(':scope > .card-reply-composer');
  const field = composer.locator('textarea[id$="-writing-body"]');
  const dim = page.locator('.chat-reply-dim');
  const back = composer.getByRole('button', { name: 'Back', exact: true });
  const send = composer.locator('button.compose-send');
  const keyboard = async (height, offsetTop = 0) => {
    await page.evaluate(({ height, offsetTop }) => {
      const resize = visualViewport.height !== height;
      for (const [key, value] of Object.entries({ height, offsetTop }))
        Object.defineProperty(visualViewport, key, { value, configurable: true });
      visualViewport.dispatchEvent(new Event(resize ? 'resize' : 'scroll'));
    }, { height, offsetTop });
    await frames();
  };
  async function measure(phase) {
    const info = await target.evaluate(card => {
      const bounds = selector => {
        const el = card.querySelector(selector), rect = el?.getBoundingClientRect();
        if (!rect) return null;
        const { top, bottom, left, right, height } = rect;
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return { top, bottom, left, right, height, hit: el.contains(hit) || hit?.className, scroll: el.scrollHeight };
      };
      return { width: innerWidth, top: visualViewport.offsetTop, bottom: visualViewport.offsetTop + visualViewport.height,
        rows: getComputedStyle(card).gridTemplateRows, cardHeight: card.getBoundingClientRect().height,
        bubble: bounds(':scope > .chat-surface'), words: bounds(':scope > .message-preview'),
        author: bounds(':scope > .message-author'),
        composer: bounds(':scope > .card-reply-composer'), field: bounds('.field-box textarea'),
        excerpt: bounds('.reply-target'), send: bounds('button.compose-send'), back: bounds('.chat-reply-back'),
        active: document.activeElement.id, y: scrollY, place: history.state?.aimPlace,
        filters: [...document.querySelectorAll('#messages .message-card')].filter(c =>
          getComputedStyle(c).filter !== 'none' || (getComputedStyle(c).backdropFilter || getComputedStyle(c).webkitBackdropFilter || 'none') !== 'none').length };
    });
    result.layouts.push({ phase, ...info, visibleChips: await chips.count() });
    if (before) return;
    for (const key of ['bubble', 'words', 'composer', 'field', 'excerpt', 'send', 'back']) {
      const box = info[key];
      assert.ok(box && box.height > 0 && box.top >= info.top - 1 && box.bottom <= info.bottom + 1 &&
        box.left >= 0 && box.right <= info.width, phase + ' ' + key + ' ' + JSON.stringify(info));
    }
    for (const key of ['words', 'field', 'send', 'back']) assert.equal(info[key].hit, true, phase + ' ' + key);
    assert.ok(info.words.height >= 20, phase + ' needs a readable line of the source');
    if (first) assert.equal(info.author.height > 0, info.bottom - info.top >= 360, phase + ' byline');
    assert.match(await composer.locator('.reply-target').textContent(), /The 7:10/);
    assert.ok(info.bubble.bottom <= info.composer.top);
    assert.equal(info.filters, 0);
    assert.equal(await dim.count(), 1);
  }
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    const initial = await page.evaluate(() => ({ url: location.href, place: history.state.aimPlace }));
    result.chips = await chipPositions();
    assert.deepEqual(result.chips.map(c => c.emoji).sort(), [...reactions].sort());
    const position = () => target.locator(':scope > .chat-surface').evaluate(el => el.getBoundingClientRect().top);
    let start;
    async function open() {
      if (!(await target.evaluate(el => el.classList.contains('lit')))) await words.tap();
      await frames();
      start = await position();
      const reply = page.locator('.message-bar:visible [data-act=reply]');
      assert.equal(await reply.evaluate(button => {
        const { left, top, right, bottom } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
      }), true, 'Reply is reachable where the toolbar opened');
      await reply.tap();
      await field.waitFor();
      await frames();
      assert.equal(await field.evaluate(el => el === document.activeElement), true);
      assert.equal(await dim.count(), before ? 0 : 1);
    }
    async function returned(sent = false) {
      await dim.waitFor({ state: 'detached' });
      await composer.waitFor({ state: 'hidden' });
      await keyboard(844);
      await frames();
      assert.equal(await page.locator('[data-chat-reply-focus], [data-chat-reply-isolated], .chat-reply-back').count(), 0);
      assert.deepEqual(await chipPositions(), result.chips, 'reaction chips return in place after ' + (sent ? 'Send' : 'Back'));
      if (first) assert.equal(await target.locator(':scope > .message-author').isVisible(), true);
      if (!sent) {
        const end = await position();
        result.returns ??= [];
        result.returns.push({ start, end });
        assert.ok(Math.abs(start - end) <= 1, JSON.stringify({ start, end }));
      }
      assert.deepEqual(await page.evaluate(() => ({ url: location.href, place: history.state.aimPlace })), initial);
    }
    // Center the message once. After Back, tap Reply at the restored reading
    // position. Centering just the words again can scroll the toolbar offscreen.
    await words.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frames();
    await open();
    if (!before) {
      await checkIsolatedStyle(target, result, { phone: true, reduced: true });
      await shot('isolated');
      if (!long) {
        for (const method of ['Escape', 'outside']) {
          if (method === 'Escape') await page.keyboard.press('Escape');
          else await page.touchscreen.tap(3, 180);
          await returned();
          await checkReplyFocus(target);
          await open();
        }
      }
    }
    const draft = 'I will meet you at the pier.';
    await field.fill(draft);
    await keyboard(390);
    await shot('keyboard');
    await measure('keyboard');
    if (!before) {
      assert.equal(await dim.evaluate(el => document.elementFromPoint(3, 180) === el), true);
      if (long) {
        const through = await words.evaluate(el => {
          el.scrollTop = el.scrollHeight;
          return el.scrollTop;
        });
        assert.ok(through > 0, 'the end of a long bubble is reachable above the keyboard');
      }
      await keyboard(390, 76);
      await measure('panned');
      await field.fill('Line for the next watch.\n'.repeat(18));
      await keyboard(328, 42);
      await shot('tall');
      await measure('long draft');
      if (long) {
        await page.setViewportSize({ width: 667, height: 375 });
        for (const height of [265, 252, 220, 185]) {
          await keyboard(height);
          await measure('landscape-' + height);
          await shot('landscape-' + height);
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await keyboard(328, 42);
        await measure('portrait again');
      }
      // Shortening a fixed reply must not add scroll room to the page
      // behind it. Changing that room can trigger another resize.
      const feedHeight = () => page.locator('#messages').evaluate(list => list.offsetHeight);
      const previousHeight = await feedHeight();
      await field.fill(draft);
      await frames();
      assert.equal(await feedHeight(), previousHeight);
      const live = await write('There is a second sailing.', false);
      await page.locator('#messages .message-card[data-id="' + live.message_id + '"] .chat-surface').waitFor({ state: 'attached' });
      await frames();
      assert.equal(await page.locator('.new-below:visible').count(), 0);
      await measure('arrival');
      await page.goBack();
      await returned();
      await page.getByRole('button', { name: 'Read 1 new message below' }).waitFor();
      await open();
      assert.equal(await field.inputValue(), draft);
      await keyboard(413);
      await back.tap();
      await returned();
      await open();
      assert.equal(await field.inputValue(), draft);
      await keyboard(346, 65);
      await measure('send');
      for (const layout of result.layouts) assert.equal(layout.visibleChips, 0, layout.phase);
      await send.tap();
      await returned(true);
      // Sending follows the posted reply, even when the original scrolls out of the feed.
      const posted = page.locator('#messages .message-card[data-id^="m-"]:not([data-pending-send]) .message-preview').getByText(draft, { exact: true });
      await posted.waitFor();
      await frames();
      assert.equal(await posted.count(), 1);
      // History traversal and a live repaint may both finish after the receipt first appears.
      result.sent = await posted.evaluate(async el => {
        const start = performance.now();
        let above = Infinity, below = Infinity, samples = 0;
        do {
          await new Promise(requestAnimationFrame);
          const box = el.getBoundingClientRect();
          const header = document.querySelector('.topic-header-bar');
          above = Math.min(above, box.top - (header?.getBoundingClientRect().bottom ?? 0));
          below = Math.min(below, innerHeight - box.bottom);
          samples++;
          if (!el.isConnected || !box.height) throw Error('posted reply disappeared');
        } while (performance.now() - start < 1000);
        return { above, below, samples };
      });
      assert.ok(result.sent.above >= 0 && result.sent.below >= 0, JSON.stringify(result.sent));
      await shot('sent');
    }
    assert.deepEqual(result.errors, []);
    result.passed = true;
    console.log(name, 'passed');
  } catch (error) {
    result.error = error.stack;
    await shot('failure').catch(() => {});
    console.error(name, error.message);
  } finally {
    await page.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (args.includes('--quick') && (look !== 'paper' || scheme !== 'light')) continue;
    await scene(facts, look, scheme);
    await scene(facts, look, scheme, true);
  }
  if (cases.some(row => !row.passed)) process.exitCode = 1;
} finally {
  try {
    await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, before, version: browser?.version(), cases }, null, 2));
    await browser?.close();
  } finally {
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
