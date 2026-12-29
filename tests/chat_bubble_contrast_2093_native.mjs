// Run from the checkout under test. OUT chromium|webkit [--before]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['look.css', 'stack-look.css', 'person-pages.css', 'dossier-chat.mjs']);
await mkdir(out, { recursive: true });

function measure(card) {
  const preview = card.querySelector('.message-preview');
  const surface = card.querySelector('.chat-surface');
  const style = node => getComputedStyle(node);
  // Resolve color-mix in the browser. The outline bubble shows its parent
  // through the transparent surface, and inline code can have its own fill.
  const ctx = document.createElement('canvas').getContext('2d');
  const layers = [];
  for (let node = surface; node; node = node.parentElement) layers.unshift(style(node).backgroundColor);
  const paint = (...colors) => {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of colors) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    return [...ctx.getImageData(0, 0, 1, 1).data];
  };
  const luminance = rgb => rgb.slice(0, 3).map(v => v / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
  const sample = node => {
    const { color, backgroundColor, fontSize, lineHeight, fontWeight } = style(node);
    const bg = paint(...layers, backgroundColor);
    const fg = paint(...layers, backgroundColor, color);
    const a = luminance(bg), b = luminance(fg);
    return { color, bg, fg, fontSize, lineHeight, fontWeight, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  };
  const bold = preview.querySelector('strong'), code = preview.querySelector('.md-code');
  const words = { plain: sample(bold.parentElement), strong: sample(bold), code: sample(code) };
  // Structured headings ordinarily keep a full card. Probe the corresponding
  // selectors in the actual preview without altering bubble eligibility.
  for (const tag of ['b', 'h1', 'h2', 'h3', 'h4', 'span']) {
    const node = document.createElement(tag);
    if (tag === 'span') node.className = 'md-heading';
    node.textContent = 'Plan';
    preview.append(node);
    words[node.className || tag] = sample(node);
    node.remove();
  }
  return { side: card.dataset.chatBubble, ink: style(card).color, words };
}

async function seed(control) {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'trail';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail maps', participants: [agent] }] });
  const other = await control({ method: 'emoji_reactor', topic_id, register: true });
  const send = async fields => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (sender, body, post_args) => send({ method: 'agent_message', sender, body,
    topic_id, read: true, whole_topic: true, post_args });
  const { message_id: root } = await post(other, 'Which trail maps should we bring?', {});
  await post('person', 'Print **two** copies of `north`.', { reply_to: root });
  await post(other, 'Bring **one** copy of `west`.', { reply_to: root, intent: 'tell', addressees: [actor] });
  await post(agent, 'I marked **both** in `routes`.', { reply_to: root, intent: 'tell', addressees: [other],
    reply_without_quote: 'This answers the full question.' });
  await send({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  return origin + '/?topic=' + topic_id;
}

const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [];
let browser;
try {
  const url = await seed(control);
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const colorScheme of ['light', 'dark']) {
    const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
    const report = { key, before, errors: [], bubbles: [] };
    page.on('pageerror', error => report.errors.push(error.message));
    page.setDefaultTimeout(10000);
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
      report.served = await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      for (const side of ['own', 'peer', 'outline']) {
        const card = page.locator('#messages .message-card[data-chat-bubble=' + side + ']');
        await card.locator('.message-preview .md-code').waitFor();
        await card.scrollIntoViewIfNeeded();
        const row = await card.evaluate(measure);
        report.bubbles.push(row);
        const { plain, ...formatted } = row.words;
        assert.equal(plain.color, row.ink, key + ' ' + side);
        assert.equal(plain.bg[3], 255);
        for (const [tag, value] of Object.entries(formatted)) {
          if (value.contrast < 4.5 || tag !== 'code' && (value.color !== row.ink || value.fontWeight !== '600'))
            failures.push({ key, side, tag, value });
        }
      }
      assert.deepEqual(report.errors, []);
      console.log(key, report.bubbles.map(({ side, words }) =>
        side + ' ' + Math.min(...Object.values(words).map(x => x.contrast)).toFixed(2)).join(' '));
    } finally {
      await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
      await page.close();
      await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    }
  }
  if (before) assert.ok(failures.some(x => x.side === 'peer' && x.tag === 'strong' && x.value.contrast < 4.5));
  else assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
