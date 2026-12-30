// Run from the checkout under test with OUT chromium|webkit [--before].
// The same fixture serves Cards and Chat, with ordinary and folded speakers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'look.css', 'feed-passages.mjs', 'dossier-chat.mjs',
  'message-format.mjs', 'message-menu.mjs', 'message-windows.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed() {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'morning', helper = 'fixture-planning-agent';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Morning notes', participants: [agent, helper] }] });
  const other = await control({ method: 'emoji_reactor', topic_id, register: true });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id, sender, body,
    read: true, whole_topic: true, post_args });
  const level = (message_id, view) => commit({ method: 'stack_act', sender: actor,
    kind: 'stack.level', message_id, args: { level: 'open', view } });
  const answer = [
    'Clear.', 'The **east** trail is open. The crew moved the fallen branches before sunrise and left a note at the gate.',
    '> Follow the creek until you see the red sign.',
    'The lower path is dry. Take the footbridge at the fork and keep the water on your left until you reach the mill.',
    'The group can meet by the old ticket office before the first ferry. I left the route in `maps` for anyone arriving later.',
  ].join('\n\n');
  const root = await post(other, 'What changed overnight?', {});
  const nested = await post('person', 'Yes.\n\nOn my way.\n\n> Gate A.\n> > At ten.', { reply_to: root });
  const own = await post('person', 'Yes.\n\nOn my way.\nGate  A.', { reply_to: root });
  const peer = await post(other, answer, { reply_to: root, intent: 'tell', addressees: [actor] });
  const outline = await post(helper, 'Ready.\n\nThe **boat** is here.', { reply_to: root, intent: 'tell',
    addressees: [agent], reply_without_quote: 'This concerns all the routes.' });
  await level(root, 'chat');
  const second = await post(other, 'Is the map up to date?', {});
  const cards = await post(other, answer, { reply_to: second, intent: 'tell', addressees: [actor] });
  await level(second, 'cards');
  return { url: origin + '/?topic=' + topic_id, ids: { cards, nested, own, peer, outline } };
}

function inspect(card) {
  const words = card.querySelector('.message-preview'), surface = card.querySelector('.chat-surface');
  const style = node => getComputedStyle(node);
  const visible = node => node.getClientRects().length > 0;
  const quote = [...words.querySelectorAll(':scope > .md-quote')].find(visible);
  const range = document.createRange();
  const letter = (match, last) => {
    const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode, at = node.data.indexOf(match);
      if (at < 0) continue;
      const pos = at + (last ? match.length - 1 : 0);
      range.setStart(node, pos);
      range.setEnd(node, pos + 1);
      return range.getBoundingClientRect();
    }
    throw Error('Missing word ' + match);
  };
  const side = card.dataset.chatBubble, own = side === 'own';
  const left = letter(own ? 'Yes.' : side === 'outline' ? 'Ready.' : 'Clear.', true);
  const right = letter(own ? 'On my way.' : 'The ', false);
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let node = card; node; node = node.parentElement) layers.unshift(style(node).backgroundColor);
  const paint = (color, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  };
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    .map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = node => {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of layers) paint(color);
    if (surface) paint(style(surface).backgroundColor, Number(style(surface).opacity));
    paint(style(node).backgroundColor);
    const bg = luminance();
    paint(style(node).color);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  };
  const samples = [words, ...words.querySelectorAll('strong, .md-code, .md-quote')].filter(visible);
  return { side: side ?? 'cards', size: style(words).fontSize, leading: style(words).lineHeight,
    gap: right.left - left.right, dy: right.top - left.top,
    quote: quote ? style(quote).display : null, nested: Boolean(quote?.querySelector('.md-quote')), text: words.innerText,
    contrast: samples.map(contrast), lit: card.classList.contains('lit'),
    fill: style(surface || card).backgroundColor, ring: style(surface || card).boxShadow,
    rowShadow: style(card).boxShadow, field: style(words).backgroundImage,
    passage: CSS.highlights?.has('lit-passage') ?? false,
    overflow: words.scrollWidth - words.clientWidth };
}

// Exercise the same view switch without clicking away the native selection.
async function switchSelection() {
  const url = document.querySelector('script[type=module][src$="/app.mjs"]').src;
  const { paintChatReplies, clearChatReply } = await import(new URL('dossier-chat.mjs', url));
  const { formatWords } = await import(new URL('message-format.mjs', url));
  const card = document.createElement('div'), words = document.createElement('span');
  const item = { id: 'switch', author_id: 'me', body: 'First.\n\nSecond.' };
  const state = { viewer: 'me', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() };
  const context = { state, messages: new Map([[item.id, item]]), nameOf: id => id };
  card.dataset.id = item.id;
  words.className = 'message-preview';
  card.append(words);
  document.body.append(card);
  formatWords(words, item.body, { editablePlain: true, displayRules: [] });
  const selection = document.getSelection();
  selection.setBaseAndExtent(words.firstChild, 14, words.firstChild, 8);
  const seen = [];
  for (let i = 0; i < 2; i++) {
    paintChatReplies([card], context, true);
    seen.push([words.textContent, selection.toString()]);
    if (i) clearChatReply(card);
    else paintChatReplies([card], context, false);
    seen.push([words.textContent, selection.toString()]);
  }
  card.remove();
  return seen;
}

async function scene({ url, ids }, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, errors: [] };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(6000);
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    for (const [side, id] of Object.entries(ids)) {
      const card = page.locator('#messages .message-card[data-id="' + id + '"]');
      const preview = card.locator(':scope > .message-preview');
      await preview.waitFor();
      await page.mouse.move(1, 1);
      await preview.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const row = report[side] = { rest: await card.evaluate(inspect) };
      const target = side === 'own' ? preview : preview.locator(':scope > .md-p').first();
      await target.hover();
      row.hover = await card.evaluate(inspect);
      if (side === 'peer' || side === 'cards') await shot(side);
    }
    for (const [side, { rest, hover }] of Object.entries(report).filter(([k]) => k in ids)) {
      assert.equal(rest.side, side === 'nested' ? 'own' : side);
      assert.ok(hover.lit, side + ' receives hover');
      if (side === 'cards') {
        assert.ok(rest.dy > 0);
        assert.equal(rest.quote, 'block');
        assert.ok(hover.passage);
        continue;
      }
      assert.equal(rest.quote, side === 'peer' || side === 'nested' ? 'block' : null);
      if (side === 'nested') assert.ok(rest.nested);
      if (before) {
        assert.ok(rest.dy > 0);
        assert.notEqual(hover.ring, 'none');
        continue;
      }
      assert.equal(rest.size, report.cards.rest.size);
      assert.equal(rest.leading, report.cards.rest.leading);
      assert.ok(rest.text.includes({ own: 'Yes. On my way.', peer: 'Clear. The east', outline: 'Ready. The boat' }[rest.side]),
        side + ' readable paragraph boundary');
      if (side === 'own') assert.ok(rest.text.endsWith('On my way.\nGate  A.'), 'single newline and spaces');
      if (side === 'peer') assert.match(rest.text, /\nFollow the creek.*\n/);
      assert.ok(Math.abs(rest.dy) < 1 && rest.gap > 0 && rest.gap < parseFloat(rest.size) / 2, side + ' single space');
      assert.notEqual(rest.fill, hover.fill);
      assert.equal(hover.ring, 'none');
      assert.equal(hover.rowShadow, 'none');
      assert.equal(hover.field, 'none');
      assert.equal(hover.passage, false);
      for (const sample of [rest, hover]) {
        assert.ok(sample.overflow <= 1, side + ' overflow');
        assert.ok(Math.min(...sample.contrast) >= 4.5, side + ' ' + sample.contrast);
      }
    }
    if (!phone) {
      // Navigate back to a bubble with the keyboard, then return the
      // pointer to those same words while the card still has focus.
      const peer = page.locator('#messages .message-card[data-id="' + ids.peer + '"]');
      await page.keyboard.press('ArrowUp');
      report.keyboard = await peer.evaluate(inspect);
      assert.ok(report.keyboard.lit, 'ArrowUp takes the previous Chat row');
      assert.notEqual(report.keyboard.ring, 'none', 'keyboard focus remains visible');
      const opening = peer.locator(':scope > .message-preview > .md-p').first();
      await opening.hover();
      report.reentry = await peer.evaluate(inspect);
      assert.ok(report.reentry.lit);
      if (!before) {
        assert.equal(report.reentry.ring, 'none', 'no keyboard ring after pointing again');
        assert.equal(report.reentry.passage, false);
        report.switches = await page.evaluate(switchSelection);
        const cycle = [['First. Second.', 'Second'], ['First.\n\nSecond.', 'Second']];
        assert.deepEqual(report.switches, [...cycle, ...cycle]);
      }
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    await shot('failure');
    console.error(key, error.message.slice(0, 200));
  } finally { await page.close(); }
}

try {
  const seedData = await seed();
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await scene(seedData, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
