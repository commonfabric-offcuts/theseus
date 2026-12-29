// Run from the checkout under test. OUT chromium|webkit [--before]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_PALETTE } from '../web/author-colors.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'look.css', 'agent-colors.css', 'stack-look.css', 'person-pages.css', 'dossier-chat.mjs']);
await mkdir(out, { recursive: true });

function measure(card, probe) {
  const preview = card.querySelector('.message-preview');
  const surface = card.querySelector('.chat-surface');
  const style = node => getComputedStyle(node);
  // Resolve color-mix in the browser. The outline bubble shows its parent
  // through the transparent surface, and inline code can have its own fill.
  const pixel = () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return canvas.getContext('2d', { willReadFrequently: true });
  };
  const ctx = pixel(), group = pixel();
  const opacity = Number(style(card).opacity);
  const layers = [];
  function readFolder() {
    layers.length = 0;
    for (let node = card.parentElement; node; node = node.parentElement) layers.unshift(style(node).backgroundColor);
  }
  readFolder();
  const fill = (context, colors) => {
    context.clearRect(0, 0, 1, 1);
    for (const color of colors) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
  };
  // Card opacity, if present, applies to its words and backgrounds as a group.
  const paint = (alpha, ...colors) => {
    fill(group, [style(card).backgroundColor, surface && !probe?.faces ? style(surface).backgroundColor : 'transparent', ...colors]);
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
    const { color, backgroundColor, fontSize, lineHeight, fontWeight } = probe?.faces ? getComputedStyle(node, '::before') : style(node);
    const bg = paint(alpha, backgroundColor);
    const fg = paint(alpha, backgroundColor, color);
    const a = luminance(bg), b = luminance(fg);
    return { color, bg, fg, fontSize, lineHeight, fontWeight, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  };
  // The initials and their fill are one group beside the bubble. Measure
  // them over the folder, including the pseudo-element's own fade.
  if (probe?.faces) {
    const folder = card.closest('.reply-stack');
    const root = document.documentElement;
    const { className: cardClass } = card;
    const { className: folderClass } = folder;
    const saved = { color: folder.dataset.color, palette: root.dataset.agentColors };
    const face = getComputedStyle(card, '::before');
    const read = () => sample(card, opacity * Number(face.opacity));
    const results = [{ ...read(), content: face.content, initials: card.dataset.chatFace }];
    if (card.dataset.chatBubble === 'own') return results;
    try {
      if (card.dataset.chatBubble === 'peer') card.classList.add('person-card');
      // A coloured person's folder keeps its tint when agent folders go grey.
      for (const palette of ['quiet', 'vivid']) for (const hue of probe.faces) {
        root.dataset.agentColors = palette;
        for (const tone of probe.faces) card.classList.toggle('agent-' + tone, tone === hue);
        folder.dataset.color = 'agent';
        folder.className = folderClass + ' agent-' + hue;
        for (const agent of [false, true]) {
          folder.toggleAttribute('data-agent-tint', agent);
          readFolder();
          for (const fade of card.getAnimations({ subtree: true })) {
            if (fade.transitionProperty === 'background-color') fade.finish();
          }
          results.push({ palette, hue, agent, ...read() });
        }
      }
    } finally {
      card.className = cardClass;
      folder.className = folderClass;
      folder.removeAttribute('data-agent-tint');
      if (saved.color == null) delete folder.dataset.color;
      else folder.dataset.color = saved.color;
      if (saved.palette == null) delete root.dataset.agentColors;
      else root.dataset.agentColors = saved.palette;
    }
    return results;
  }
  const bold = preview.querySelector('strong'), code = preview.querySelector('.md-code');
  const words = { plain: sample(bold.parentElement), strong: sample(bold), code: sample(code) };
  if (surface && code.classList.contains('inline-code-click')) {
    code.dataset.copyFocus = '';
    words.codeCopy = sample(code);
    delete code.dataset.copyFocus;
  }
  // Structured headings ordinarily keep a full card. Probe the corresponding
  // selectors in the actual preview without altering bubble eligibility.
  for (const tag of surface && !probe ? ['b', 'h1', 'h2', 'h3', 'h4', 'span'] : []) {
    const node = document.createElement(tag);
    if (tag === 'span') node.className = 'md-heading';
    node.textContent = 'Plan';
    preview.append(node);
    words[node.className || tag] = sample(node);
    node.remove();
  }
  const row = { side: card.dataset.chatBubble, opacity, ink: style(card).color, words,
    background: style(card).backgroundColor };
  if (surface && card.dataset.talk === 'agents') {
    const author = card.querySelector('.message-author');
    const face = getComputedStyle(card, '::before');
    fill(group, [face.backgroundColor]);
    row.frame = [Number(style(surface).opacity), Number(face.opacity) * group.getImageData(0, 0, 1, 1).data[3] / 255];
    row.byline = sample(author.querySelector('.author-name') ?? author);
    row.bylineOpacity = Number(style(author).opacity);
    row.folder = style(card.closest('.reply-stack')).backgroundColor;
    // Record why a single opacity for the entire card would lose contrast.
    let low = 62, high = 101;
    while (low < high) {
      const i = (low + high) >> 1;
      if ([bold.parentElement, bold, code].every(node => sample(node, i / 100).contrast >= 4.5)) high = i;
      else low = i + 1;
    }
    row.floor = low <= 100 ? low / 100 : null;
  }
  return row;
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
  await post(helper, 'Take **extra** copies of `east`.', { reply_to: root, intent: 'tell', addressees: [agent],
    reply_without_quote: 'This concerns all the maps.' });
  await send({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  const { message_id: controlRoot } = await post(other, 'Which guide should we take?', {});
  await post(agent, 'Take **extra** copies of `east`.', { reply_to: controlRoot, intent: 'tell', addressees: [helper],
    reply_without_quote: 'This concerns all the guides.' });
  await send({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: controlRoot, args: { level: 'open', view: 'cards' } });
  return origin + '/?topic=' + topic_id;
}

// Apply the same folder marker and class as paintFolderColor for a person
// with an assigned color. Restore the neutral folder before leaving the probe.
async function folders(card, key, state) {
  const results = [];
  const folder = card.page().locator('#messages .reply-stack[data-view=chat]:not([data-agent-tint])');
  const saved = await folder.evaluate(el => [el.className, el.dataset.color, document.documentElement.dataset.agentColors]);
  try {
    for (const palette of ['quiet', 'vivid']) for (const hue of AGENT_PALETTE) {
      const shot = key.endsWith('-light-grey') && (key.includes('-paper-') ?
        palette === 'quiet' && hue === 'indigo' : palette === 'vivid' && hue === 'cyan');
      if (state === 'awake' && !shot) continue;
      await folder.evaluate((el, { palette, hue, saved }) => {
        document.documentElement.dataset.agentColors = palette === 'vivid' ? 'vivid' : '';
        el.dataset.color = 'agent';
        el.className = saved[0] + ' agent-' + hue;
      }, { palette, hue, saved });
      results.push({ palette, hue, ...await card.evaluate(measure, true) });
      if (shot) await card.page().screenshot({ path: join(out, [key, state, palette, hue].join('-') + '.png'), animations: 'disabled' });
    }
  } finally {
    await folder.evaluate((el, [name, color, palette]) => {
      el.className = name;
      el.dataset.color = color;
      if (palette == null) delete document.documentElement.dataset.agentColors;
      else document.documentElement.dataset.agentColors = palette;
    }, saved);
  }
  return results;
}

async function capture(card, state, out, key) {
  await card.locator('.message-preview .md-code').waitFor();
  await card.scrollIntoViewIfNeeded();
  if (state.endsWith('awake')) await card.focus();
  await card.evaluate(async node => {
    const fades = node.getAnimations({ subtree: true }).filter(a => ['opacity', 'background-color'].includes(a.transitionProperty));
    await Promise.all(fades.map(a => a.finished));
  });
  const row = { state, ...await card.evaluate(measure, false) };
  if (state.endsWith('rest') || state.endsWith('awake')) {
    await card.page().screenshot({ path: join(out, key + '-' + state + '.png'), animations: 'disabled' });
  }
  if (!before && row.side && (row.side !== 'own' || await card.getAttribute('data-chat-face'))) {
    row.faces = await card.evaluate(measure, { faces: AGENT_PALETTE });
    const [face] = row.faces;
    assert.ok(face.initials && face.content === JSON.stringify(face.initials), key + ' ' + state);
    if (row.side !== 'own') assert.equal(row.faces.length, 1 + 4 * AGENT_PALETTE.length);
    for (const value of row.faces) {
      if (!(value.contrast >= 4.5)) failures.push({ key, state, tag: 'initials', value });
    }
  }
  if (row.frame) row.folders = await folders(card, key, state);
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
        assert.equal(row.opacity, before && state === 'rest' ? .62 : 1, key);
        if (state === 'rest' || state === 'awake') {
          if (state === 'rest') assert.equal(row.folders.length, 2 * AGENT_PALETTE.length);
          const cue = !before && state === 'rest' ? .62 : 1;
          for (const sample of [row, ...row.folders]) {
            assert.equal(sample.frame[0], cue, key);
            if (cue === 1) assert.equal(sample.frame[1], 1, key);
            else assert.ok(sample.frame[1] > 0 && sample.frame[1] < 1, key);
            assert.equal(sample.bylineOpacity, 1, key);
            if (state === 'rest') resting.push(sample);
            for (const [tag, value] of Object.entries({ byline: sample.byline, ...sample.words })) {
              if (value.contrast < 4.5) failures.push({ key, state, hue: sample.hue, tag, value });
            }
          }
        }
        const { plain, ...formatted } = row.words;
        assert.equal(plain.color, row.ink, key + ' ' + state);
        assert.equal(plain.bg[3], 255);
        if (state !== 'own') assert.ok(formatted.codeCopy, key + ' ' + state);
        if (plain.contrast < 4.5) failures.push({ key, state, tag: 'plain', value: plain });
        for (const [tag, value] of Object.entries(formatted)) {
          if (value.contrast < 4.5 || !['code', 'codeCopy'].includes(tag) && (value.color !== row.ink || value.fontWeight !== '600'))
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
    console.log('Opacity required if dimming all the words', Math.max(...resting.map(r => r.floor)));
    assert.deepEqual(failures, []);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
