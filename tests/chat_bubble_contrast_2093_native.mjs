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
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'person-pages.css', 'dossier-chat.mjs']);
await mkdir(out, { recursive: true });

function measure(card) {
  const preview = card.querySelector('.message-preview');
  const surface = card.querySelector('.chat-surface');
  const style = node => getComputedStyle(node);
  // Resolve color-mix in the browser. The outline bubble shows its parent
  // through the transparent surface, and inline code can have its own fill.
  const pixel = () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return canvas.getContext('2d');
  };
  const ctx = pixel(), group = pixel();
  const opacity = Number(style(card).opacity);
  const layers = [];
  for (let node = card.parentElement; node; node = node.parentElement) layers.unshift(style(node).backgroundColor);
  const fill = (context, colors) => {
    context.clearRect(0, 0, 1, 1);
    for (const color of colors) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
  };
  // The whole agent card fades together over its folder, including code fills.
  const paint = (alpha, ...colors) => {
    fill(group, [style(card).backgroundColor, surface ? style(surface).backgroundColor : 'transparent', ...colors]);
    fill(ctx, layers);
    ctx.globalAlpha = alpha;
    ctx.drawImage(group.canvas, 0, 0);
    ctx.globalAlpha = 1;
    return [...ctx.getImageData(0, 0, 1, 1).data];
  };
  const luminance = rgb => rgb.slice(0, 3).map(v => v / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
  const sample = (node, alpha = opacity) => {
    const { color, backgroundColor, fontSize, lineHeight, fontWeight } = style(node);
    const bg = paint(alpha, backgroundColor);
    const fg = paint(alpha, backgroundColor, color);
    const a = luminance(bg), b = luminance(fg);
    return { color, bg, fg, fontSize, lineHeight, fontWeight, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  };
  const bold = preview.querySelector('strong'), code = preview.querySelector('.md-code');
  const words = { plain: sample(bold.parentElement), strong: sample(bold), code: sample(code) };
  // Structured headings ordinarily keep a full card. Probe the corresponding
  // selectors in the actual preview without altering bubble eligibility.
  for (const tag of surface ? ['b', 'h1', 'h2', 'h3', 'h4', 'span'] : []) {
    const node = document.createElement(tag);
    if (tag === 'span') node.className = 'md-heading';
    node.textContent = 'Plan';
    preview.append(node);
    words[node.className || tag] = sample(node);
    node.remove();
  }
  // Keep the lowest passing hundredth for the comparison across looks.
  let floor;
  if (surface && opacity < 1) {
    for (let i = 62; i <= 100; i++) {
      if ([bold.parentElement, bold, code].every(node => sample(node, i / 100).contrast >= 4.5)) {
        floor = i / 100;
        break;
      }
    }
  }
  return { side: card.dataset.chatBubble, opacity, floor, ink: style(card).color, words };
}

async function seed(control) {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'trail', helper = 'fixture-planning-agent';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail maps', participants: [agent, helper] }] });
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
  await post(agent, 'Take **extra** copies of `east`.', { reply_to: root, intent: 'tell', addressees: [helper],
    reply_without_quote: 'This concerns all the maps.' });
  await send({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  const { message_id: controlRoot } = await post(other, 'Which guide should we take?', {});
  await post(agent, 'Take **extra** copies of `east`.', { reply_to: controlRoot, intent: 'tell', addressees: [helper],
    reply_without_quote: 'This concerns all the guides.' });
  await send({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: controlRoot, args: { level: 'open', view: 'cards' } });
  return origin + '/?topic=' + topic_id;
}

async function capture(card, state, out, key) {
  await card.locator('.message-preview .md-code').waitFor();
  await card.scrollIntoViewIfNeeded();
  if (state.endsWith('awake')) await card.focus();
  await card.evaluate(async node => {
    const fades = node.getAnimations().filter(a => a.transitionProperty === 'opacity');
    await Promise.all(fades.map(a => a.finished));
  });
  const row = { state, ...await card.evaluate(measure) };
  if (state.endsWith('rest') || state.endsWith('awake')) {
    await card.page().screenshot({ path: join(out, key + '-' + state + '.png'), animations: 'disabled' });
  }
  return row;
}

const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [], resting = [];
let browser;
try {
  const url = await seed(control);
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const [colorScheme, cards] of [
    ['light', 'color'], ['dark', 'color'], ['light', 'grey'], ['dark', 'grey'],
  ]) {
    const key = [engine, width, look, colorScheme, cards].join('-'), phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
    const report = { key, before, errors: [], bubbles: [] };
    page.on('pageerror', error => report.errors.push(error.message));
    page.setDefaultTimeout(10000);
    try {
      await page.addInitScript(({ look, cards }) => {
        localStorage.setItem('theseus-look', look);
        if (cards === 'grey') localStorage.setItem('theseus-agent-cards', cards);
      }, { look, cards });
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
      assert.equal(await page.locator('html').getAttribute('data-agent-cards') === 'grey', cards === 'grey');
      report.served = await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      const replies = page.locator('#messages .reply-stack[data-view=chat]:not([data-agent-tint]) .stack-replies');
      for (const [state, selector] of [
        ['own', '[data-chat-bubble=own]'], ['peer', '[data-chat-bubble=peer]'],
        ['outline', '.agent-card[data-chat-bubble=outline]:not([data-talk=agents])'],
        ['rest', '.agent-card[data-chat-bubble=outline][data-talk=agents]'],
        ['awake', '.agent-card[data-chat-bubble=outline][data-talk=agents]'],
      ]) {
        const row = await capture(replies.locator(selector), state, out, key);
        report.bubbles.push(row);
        if (state === 'rest') {
          assert.ok(row.opacity > 0 && row.opacity < 1, key);
          resting.push(row);
        } else assert.equal(row.opacity, 1, key);
        const { plain, ...formatted } = row.words;
        assert.equal(plain.color, row.ink, key + ' ' + state);
        assert.equal(plain.bg[3], 255);
        if (plain.contrast < 4.5) failures.push({ key, state, tag: 'plain', value: plain });
        for (const [tag, value] of Object.entries(formatted)) {
          if (value.contrast < 4.5 || tag !== 'code' && (value.color !== row.ink || value.fontWeight !== '600'))
            failures.push({ key, state, tag, value });
        }
      }
      const fold = page.locator('#messages .reply-stack[data-view=cards] .message-fold[data-talk=agents]');
      // Only expand the fold. A pointer click would also wake it for the visit.
      await fold.locator('.fold-line').evaluate(line => line.onclick());
      const controlCard = fold.locator('.message-card[data-talk=agents]');
      report.control = [
        await capture(controlCard, 'cards-rest', out, key),
        await capture(controlCard, 'cards-awake', out, key),
      ];
      assert.ok(report.control[0].opacity < 1);
      assert.equal(report.control[1].opacity, 1);
      assert.deepEqual(report.errors, []);
      console.log(key, report.bubbles.map(({ state, words }) =>
        state + ' ' + Math.min(...Object.values(words).map(x => x.contrast)).toFixed(2)).join(' '));
    } finally {
      if (!report.control) await page.screenshot({ path: join(out, key + '-error.png'), animations: 'disabled' });
      await page.close();
      await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    }
  }
  if (before) {
    for (const state of ['peer', 'outline', 'rest']) {
      assert.ok(failures.some(x => x.state === state && x.tag === 'strong' && x.value.contrast < 4.5), state);
    }
  } else {
    console.log('Minimum opacity across sampled folders', Math.max(...resting.map(r => r.floor)));
    assert.deepEqual(failures, []);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
