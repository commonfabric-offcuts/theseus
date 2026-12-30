// Use a clean local browser and the loopback fixture. Run once per engine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { checkIsolatedStyle, checkReplyFocus } from './chat_reply_style_2166.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
const engines = process.env.AIM_PLAYWRIGHT_CORE.endsWith('.mjs')
  ? await import(process.env.AIM_PLAYWRIGHT_CORE) : createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'stack-look.css', 'reader-dense.css']);
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person']);
const { control, exit, errors } = fixtureControl(child);
const cases = [];
let browser;

async function committed(request) {
  const answer = await control(request);
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
}

async function scene(facts, look, scheme, short = false) {
  const name = [engine, look, scheme, ...(short ? ['short'] : [])].join('-');
  const result = { name, returns: [], errors: [] };
  cases.push(result);
  const peer = 'fixture-other-person';
  const [opening] = await control({ method: 'navigation_topics', topics: [{
    id: name, title: 'Overnight watch', participants: [facts.agent, peer],
  }] });
  const root = opening.result.message_id;
  let serial = 0;
  const write = (body, read = true) => committed({
    method: 'agent_message', topic_id: name, sender: peer, body, read,
    operation_id: name + '-post-' + ++serial, whole_topic: true, post_args: { reply_to: root },
  });
  const text = Array.from({ length: short ? 1 : 5 }, (_, n) => 'Harbor watch row ' + (n + 1) + '.').join('\n\n');
  const replies = [];
  for (let n = 0; n < (short ? 3 : 9); n++) replies.push((await write(text + '\n\nLog ' + n)).message_id);
  if (!short) await committed({ method: 'agent_react', sender: facts.actor, message_id: replies.at(-3),
    operation_id: name + '-reaction', emoji: '🚀' });
  await committed({ method: 'stack_act', sender: facts.actor, message_id: root, kind: 'stack.level',
    operation_id: name + '-open', args: { view: 'chat', level: 'open' } });
  const reduced = short || scheme === 'dark';
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 },
    colorScheme: scheme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => result.errors.push(error.message));
  const shot = label => page.screenshot({ path: join(out, name + '-' + label + '.png') });
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const id = replies.at(-3);
  const target = page.locator('#messages .message-card[data-id="' + id + '"]');
  const composer = target.locator(':scope > .card-reply-composer');
  const field = composer.locator('textarea[id$="-writing-body"]');
  const dim = page.locator('.chat-reply-dim');
  const position = () => target.evaluate(el => ({ y: scrollY, top: el.querySelector('.chat-surface').getBoundingClientRect().top,
    end: document.scrollingElement.scrollHeight - innerHeight }));
  async function open() {
    await target.locator(':scope > .message-preview').hover();
    await frames();
    const before = await position();
    await page.locator('.message-bar:visible [data-act=reply]').click();
    await field.waitFor();
    await frames();
    assert.equal(await dim.count(), 1, 'one desktop Chat reply dim layer');
    assert.equal(await field.evaluate(el => el === document.activeElement), true);
    assert.equal(await target.evaluate(el => el.hasAttribute('data-chat-reply-focus')), true);
    if (!short) assert.equal(await target.locator('.emoji-chip[data-emoji="🚀"]').isVisible(), true);
    assert.equal(await page.locator('#messages .message-card').evaluateAll(cards =>
      cards.every(card => getComputedStyle(card).filter === 'none')), true);
    return before;
  }
  async function returned(before, arrivals = false) {
    await dim.waitFor({ state: 'detached' });
    await composer.waitFor({ state: 'hidden' });
    await frames();
    await checkReplyFocus(target);
    const after = await position();
    result.returns.push({ before, after });
    assert.ok(Math.abs(after.top - before.top) <= 1, JSON.stringify({ before, after }));
    // A new reply can reflow the dossier above the saved reading line.
    // With no arrival the scroll offset itself must also match.
    if (!arrivals) assert.ok(Math.abs(after.y - before.y) <= 1, JSON.stringify({ before, after }));
  }
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    await target.locator('.chat-surface').waitFor();
    await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frames();
    const before = await open();
    await checkIsolatedStyle(target, result, { phone: false, reduced });
    await shot('isolated');
    for (let n = 0; n < 12; n++) {
      await page.keyboard.press('Shift+Tab');
      assert.equal(await composer.evaluate(el => el.contains(document.activeElement)), true);
    }
    await page.keyboard.press('Escape');
    await returned(before);

    const second = await open();
    await field.fill('A reply that stays with its message.');
    const live = await write('The last boat is tied off.', false);
    const liveBubble = page.locator('#messages .message-card[data-id="' + live.message_id + '"] .chat-surface');
    await liveBubble.waitFor({ state: 'attached' });
    assert.equal(await page.locator('.new-below:visible').count(), 0);
    const outside = await target.evaluate(card => {
      const row = card.getBoundingClientRect(), bubble = card.querySelector('.chat-surface').getBoundingClientRect();
      const x = (row.right + bubble.right) / 2, y = (bubble.top + bubble.bottom) / 2;
      return { x, y, dim: document.elementFromPoint(x, y)?.matches('.chat-reply-dim') };
    });
    assert.ok(outside.dim, 'the empty gutter beside the raised bubble belongs to the dim layer');
    await page.mouse.click(outside.x, outside.y);
    await returned(second, true);
    if (short) assert.ok(await liveBubble.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
    }), 'the short dossier offers a new bubble even when it fits in the viewport');
    const pill = page.getByRole('button', { name: 'Read 1 new message below' });
    await pill.waitFor();
    assert.equal((await pill.textContent()).trim(), '↓ 1 new');
    await shot('returned');

    await open();
    assert.equal(await field.inputValue(), 'A reply that stays with its message.');
    const send = composer.locator('button.compose-send');
    result.sendLabel = (await send.locator('.send-word').textContent()).trim();
    await send.click();
    await dim.waitFor({ state: 'detached' });
    await page.locator('#messages .message-card[data-id^="m-"]:not([data-pending-send]) .message-preview')
      .getByText('A reply that stays with its message.', { exact: true }).waitFor();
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
  await mkdir(out, { recursive: true });
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (!process.argv.includes('--quick') || (look === 'paper' && scheme === 'light')) await scene(facts, look, scheme);
  }
  if (!process.argv.includes('--red')) await scene(facts, 'paper', 'light', true);
  if (cases.some(result => !result.passed)) process.exitCode = 1;
} finally {
  try {
    await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), cases }, null, 2));
    await browser?.close();
  } finally {
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
