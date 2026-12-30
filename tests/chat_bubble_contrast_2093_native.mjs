// Run from the checkout under test. OUT chromium|webkit [--before | --before-cards]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_PALETTE } from '../web/author-colors.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const beforeCards = before || flags.includes('--before-cards');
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
  for (let node = card.parentElement; node; node = node.parentElement) layers.unshift(style(node).backgroundColor);
  const fill = (context, colors) => {
    context.clearRect(0, 0, 1, 1);
    for (const color of colors) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
  };
  // Card opacity, if present, applies to its words and backgrounds as a group.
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
  if (code.classList.contains('inline-code-click')) {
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
  if (!surface) {
    const author = card.querySelector('.message-author');
    const name = author.querySelector('.author-name');
    row.words.author = sample(name);
    const time = author.querySelector('.message-time time'), reply = card.querySelector('.message-reply-to');
    const quote = preview.querySelector('.md-quote');
    row.words.time = sample(time);
    row.words.reply = sample(reply);
    row.words.quote = sample(quote);
    fill(ctx, [row.background]); // Test the card itself, before compositing its opaque ancestors.
    row.fillAlpha = ctx.getImageData(0, 0, 1, 1).data[3];
    row.contentOpacity = [author, name, preview, bold, code, time, time.parentElement, reply, quote]
      .map(el => Number(style(el).opacity));
    row.shadow = style(card).boxShadow;
    row.chip = style(name).backgroundColor;
    row.folder = style(card.closest('.reply-stack')).backgroundColor;
    row.frameOpacity = Number(style(card).getPropertyValue('--talk-frame-opacity') || '.62');
    // Name pills have a separate setting, independent of the card fill.
    const root = document.documentElement, pills = root.dataset.agentPills;
    root.dataset.agentPills = 'grey';
    row.words.greyPill = sample(name);
    if (pills == null) delete root.dataset.agentPills;
    else root.dataset.agentPills = pills;
    // Pins and windows keep the full agent tint even when the message
    // has been read. Probe the same ancestor selectors on the lowest-contrast tint.
    if (probe && root.dataset.agentColors === 'vivid' && card.matches('.agent-green[data-read]:not(:hover)')) {
      for (const host of ['topic-pin-panel', 'message-window', 'floating-window']) {
        card.parentElement.classList.add(host);
        words[host + '-time'] = sample(time);
        code.dataset.copyFocus = '';
        words[host + '-copy'] = sample(code);
        delete code.dataset.copyFocus;
        card.parentElement.classList.remove(host);
      }
    }
  }
  if (surface && card.dataset.talk === 'agents') {
    const author = card.querySelector('.message-author');
    row.frame = [Number(style(surface).opacity), Number(getComputedStyle(card, '::before').opacity)];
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

// Apply the palette markers used by paintFolderColor. A card also has
// its own author tint. Restore both without disturbing focus or selection.
async function folders(card, key, state) {
  const results = [], cards = state.startsWith('cards-');
  const classes = AGENT_PALETTE.map(hue => 'agent-' + hue);
  const saved = await card.evaluate((node, classes) => {
    const stack = node.closest('.reply-stack');
    const colors = el => classes.filter(c => el.classList.contains(c));
    return { stack: colors(stack), card: colors(node), color: stack.dataset.color,
      palette: document.documentElement.dataset.agentColors };
  }, classes);
  const paint = data => card.evaluate((node, { classes, cards, data }) => {
    const stack = node.closest('.reply-stack');
    const set = (el, key, value) => {
      if (value == null) delete el.dataset[key];
      else el.dataset[key] = value;
    };
    set(document.documentElement, 'agentColors', data.palette);
    set(stack, 'color', data.color);
    for (const el of cards ? [stack, node] : [stack]) {
      el.classList.remove(...classes);
      el.classList.add(...(el === stack ? data.stack : data.card));
    }
  }, { classes, cards, data });
  try {
    for (const palette of ['quiet', 'vivid']) for (const hue of AGENT_PALETTE) {
      const shot = key.includes(cards ? '-light-color' : '-light-grey') && (key.includes('-paper-') ?
        palette === 'quiet' && hue === 'indigo' : palette === 'vivid' && (hue === 'cyan' || cards && hue === 'green'));
      if (state === 'awake' && !shot) continue;
      const tint = ['agent-' + hue];
      await paint({ palette: palette === 'vivid' ? 'vivid' : '', color: 'agent', stack: tint, card: tint });
      results.push({ palette, hue, ...await card.evaluate(measure, true) });
      if (shot) {
        const code = card.locator('.md-code');
        if (cards) await code.evaluate(el => { el.dataset.copyFocus = ''; });
        await card.page().screenshot({ path: join(out, [key, state, palette, hue].join('-') + '.png'), animations: 'disabled' });
        if (cards) await code.evaluate(el => { delete el.dataset.copyFocus; });
      }
    }
  } finally {
    await paint(saved);
  }
  return results;
}

async function capture(card, state, out, key) {
  await card.locator('.message-preview .md-code').waitFor();
  await card.scrollIntoViewIfNeeded();
  if (state.endsWith('awake')) await card.focus();
  if (state === 'cards-hover') await card.locator('strong').hover();
  await card.evaluate(async node => {
    const fades = node.getAnimations({ subtree: true }).filter(a => ['opacity', '--talk-frame-opacity'].includes(a.transitionProperty));
    await Promise.all(fades.map(a => a.finished));
  });
  const row = { state, ...await card.evaluate(measure, false) };
  if (state.endsWith('rest') || state.endsWith('awake') || state === 'cards-hover') {
    await card.page().screenshot({ path: join(out, key + '-' + state + '.png'), animations: 'disabled' });
  }
  if (row.frame || state.startsWith('cards-')) row.folders = await folders(card, key, state);
  return row;
}

async function captureCards(card, key, phone) {
  const rows = [], page = card.page();
  const other = page.locator('#messages .reply-stack[data-view=chat] .message-card[data-talk=agents]').first();
  for (const type of ['system', 'terminal', 'editorial']) {
    // Blurring alone leaves the last focused card selected (.lit).
    await other.focus();
    await page.evaluate(async type => {
      document.activeElement.blur();
      document.documentElement.dataset.type = type === 'system' ? '' : type;
      await document.fonts.ready;
    }, type);
    await card.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const record = async state => rows.push({ type, ...await capture(card, state, out, key + '-' + type) });
    await record('cards-rest');
    // Reproduce both changes made by marking unread, without saving a
    // personal mark or navigating away from this fixture.
    const read = await card.evaluate(node => {
      const read = node.dataset.read;
      delete node.dataset.read;
      const mark = document.createElement('span');
      mark.className = 'unread-mark';
      mark.textContent = 'Unread';
      node.querySelector('.message-time').prepend(mark);
      return read;
    });
    assert.notEqual(read, undefined);
    await record('cards-unread');
    await card.evaluate((node, read) => {
      node.querySelector('.unread-mark').remove();
      node.dataset.read = read;
    }, read);
    if (!phone) {
      await record('cards-hover');
      assert.ok(await card.evaluate(node => node.matches(':hover')));
      await page.mouse.move(1, 1);
    }
    await record('cards-awake');
    assert.ok(await card.evaluate(node => node.matches(':focus-within') && !node.matches(':hover')));
  }
  // A press keeps the card awake after the pointer and focus leave.
  const target = card.locator('strong');
  if (phone) await target.tap();
  else await target.click();
  await page.mouse.move(1, 1);
  await other.focus();
  assert.ok(await card.evaluate(node => node.closest('.message-fold').hasAttribute('data-woken')));
  const pressed = await card.evaluate(measure, false);
  assert.equal(pressed.opacity, 1, key);
  if (!before) assert.equal(pressed.frameOpacity, 1, key);
  return rows;
}

const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [], resting = [], cardFailures = [];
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
    const report = { key, before, beforeCards, errors: [], bubbles: [] };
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
            assert.deepEqual(sample.frame, [cue, cue], key);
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
      report.control = await captureCards(controlCard, key, phone);
      for (const row of report.control) {
        const rest = row.state === 'cards-rest';
        assert.equal(row.folders.length, 2 * AGENT_PALETTE.length);
        for (const sample of [row, ...row.folders]) {
          assert.ok(sample.words.codeCopy, key + ' ' + row.state + ' Copy highlight');
          assert.equal(sample.opacity, beforeCards && rest ? .62 : 1, key);
          assert.ok(sample.contentOpacity.every(v => v === 1), key);
          if (!beforeCards) assert.equal(sample.fillAlpha, 255, key);
          if (!beforeCards) assert.equal(sample.frameOpacity, rest ? .62 : 1, key);
          for (const [tag, value] of Object.entries(sample.words)) {
            assert.equal(value.bg[3], 255, key);
            if (value.contrast < 4.5) cardFailures.push({ key, type: row.type, state: row.state, palette: sample.palette, hue: sample.hue, tag, value });
          }
        }
      }
      if (!beforeCards) {
        const [rest, unread] = report.control, awake = report.control.find(r => r.state === 'cards-awake');
        assert.notDeepEqual(rest.words.plain.bg, awake.words.plain.bg, key);
        assert.notEqual(rest.chip, awake.chip, key);
        // Focus can replace the contact shadow with a ring. Unread keeps the edge.
        assert.notEqual(rest.shadow, unread.shadow, key);
      }
      assert.deepEqual(report.errors, []);
      console.log(key, report.bubbles.map(({ state, words }) =>
        state + ' ' + Math.min(...Object.values(words).map(x => x.contrast)).toFixed(2)).join(' '));
    } finally {
      if (!report.control) await page.screenshot({ path: join(out, key + '-error.png'), animations: 'disabled' });
      await page.close();
      await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    }
  }
  await writeFile(join(out, engine + '-cards-failures.json'), JSON.stringify(cardFailures, null, 2));
  if (beforeCards) {
    for (const tag of ['strong', 'code', 'author', 'time'])
      assert.ok(cardFailures.some(row => row.state === 'cards-rest' && row.tag === tag), tag);
  } else {
    assert.equal(cardFailures.length, 0, JSON.stringify(cardFailures.slice(0, 2)));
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
