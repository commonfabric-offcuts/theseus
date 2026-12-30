// Run from each checkout with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_PALETTE } from '../web/author-colors.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
const before = mode === '--before';
const build = pencilBuild(['aim.css', 'look.css', 'agent-colors.css', 'stack-look.css', 'person-pages.css', 'dossier-chat.mjs']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
function fixture(...args) {
  const child = spawn('/usr/bin/python3', ['-IB', ...args]);
  return { ...fixtureControl(child), close: () => child.stdin.end() };
}
const chat = fixture('tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person', '--agent-colors');
const dm = fixture('tests/fixtures/person_pages.py', '--bubbles');
const cases = [];
let browser;

async function seed({ actor, agent }, topic) {
  const peer = 'fixture-other-person';
  await chat.control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Harbor walk', participants: [peer, agent] },
  ] });
  const commit = async fields => {
    const receipt = await chat.control({ operation_id: crypto.randomUUID(), ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id: topic,
    sender, body, post_args, whole_topic: true, read: true });
  const root = await post(agent, 'Where shall we meet?', { divergence_reason: 'Planning our walk.' });
  await post(peer, 'I can walk to the pier.', { reply_to: root });
  const body = 'Meet **here** at `Pier 7`. [Map](https://example.org)';
  const own = await post(actor, 'See you on the pier.', { reply_to: root });
  await commit({ method: 'agent_edit', sender: actor, message_id: own, body });
  const other = await post(peer, 'What should I put on the notice?', {});
  const reference = await post(actor, body, { reply_to: other });
  await commit({ method: 'stack_act', sender: actor, message_id: other, kind: 'stack.level',
    args: { view: 'cards', level: 'open' } });
  await commit({ method: 'stack_act', sender: actor, message_id: root, kind: 'stack.level',
    args: { view: 'chat', level: 'open' } });
  return { own, root, reference };
}

// The bubble is a sibling behind the words. Time and the editor sit outside
// it, so composite those against their own ancestors, including the folder.
function measure(card, hues) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const style = node => getComputedStyle(node);
  const surface = card.querySelector('.chat-surface');
  const luminance = rgb => rgb.slice(0, 3).map(c => c / 255)
    .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
    .reduce((total, c, i) => total + c * [.2126, .7152, .0722][i], 0);
  const sample = el => {
    if (!el?.getClientRects().length) throw Error('Missing text in ' + card.outerHTML.slice(0, 320));
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      if (node === card && surface && el.closest('.message-preview')) layers.unshift(style(surface).backgroundColor);
      layers.unshift(style(node).backgroundColor);
    }
    ctx.clearRect(0, 0, 1, 1);
    const paint = color => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const bg = layers.map(paint).at(-1), fg = paint(style(el).color);
    const a = luminance(bg), b = luminance(fg);
    return { bg, fg, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  };
  const byline = () => {
    const star = card.querySelector('.card-star');
    return {
      time: sample(card.querySelector('.message-time time')),
      revised: sample(card.querySelector('.message-edited')),
      changes: sample(card.querySelector('.message-edit-history-button')),
      ...(style(star).visibility === 'visible' && { star: sample(star) }),
    };
  };
  // Exercise paintFolderColor's combinations while the empty star is visible.
  if (hues) {
    const folder = card.closest('.reply-stack'), root = document.documentElement;
    const { className } = folder, { color } = folder.dataset, { agentColors } = root.dataset;
    const samples = {};
    try {
      const neutral = className.split(' ').filter(name => !hues.some(hue => name === 'agent-' + hue)).join(' ');
      folder.dataset.color = '';
      folder.className = neutral;
      samples.neutral = byline();
      folder.dataset.color = 'agent';
      for (const palette of ['quiet', 'vivid']) {
        root.dataset.agentColors = palette === 'vivid' ? 'vivid' : '';
        for (const hue of hues) {
          folder.className = neutral + ' agent-' + hue;
          samples[palette + '-' + hue] = byline();
        }
      }
      return samples;
    } finally {
      folder.className = className;
      folder.dataset.color = color;
      if (agentColors == null) delete root.dataset.agentColors;
      else root.dataset.agentColors = agentColors;
    }
  }
  const editor = card.querySelector('.message-edit-in-card');
  const text = editor?.querySelector('.message-edit-field') ?? card.querySelector('.message-preview');
  const select = selector => text.querySelector(selector);
  const result = { words: sample(select('.md-p') ?? text), bold: sample(select('strong')),
    code: sample(select('.md-code, code')), link: sample(select('a')) };
  if (surface) Object.assign(result, byline());
  if (editor) for (const act of ['cancel', 'save']) result[act] = sample(editor.querySelector('[data-act=' + act + ']'));
  return result;
}

async function check(facts, direct, width, look, scheme) {
  const name = [engine, width, look, scheme].join('-');
  const phone = width === 390, result = { name, errors: [] };
  cases.push(result);
  const { own, root, reference } = await seed(facts, name);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  context.setDefaultTimeout(6000);
  const page = await context.newPage();
  const messages = await context.newPage();
  messages.on('pageerror', e => result.errors.push(e.message));
  page.on('pageerror', e => result.errors.push(e.message));
  const press = el => phone ? el.tap() : el.click();
  const shot = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png') });
  const open = async (page, server, topic) => {
    await page.goto(server.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
  };
  try {
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await open(page, facts, name);
    const stack = page.locator('.reply-stack[data-stack="' + root + '"]');
    const card = stack.locator('.message-card[data-id="' + own + '"]');
    const words = card.locator(':scope > .message-preview strong');
    await card.locator('.chat-surface').waitFor();
    await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const record = async phase => {
      result[phase] = await card.evaluate(measure);
      await shot(phase);
    };
    await record('rest');
    const bar = page.locator('.message-bar:visible');
    if (!phone) {
      await words.hover();
      await bar.waitFor();
      await record('hover');
    }
    for (let i = 0; i < 2; ++i) {
      // Cancel can leave this bubble selected. A second tap would fold it.
      if (!phone) await words.hover();
      else if (!await card.evaluate(el => el.classList.contains('lit'))) await press(words);
      await bar.waitFor();
      await record('pressed' + i);
      if (!i) result.folders = await card.evaluate(measure, AGENT_PALETTE);
      await press(bar.getByRole('button', { name: 'More for this message' }));
      await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
      const field = card.locator('.message-edit-field[contenteditable=true]');
      await field.waitFor();
      await record('editor' + i);
      await press(card.getByRole('button', { name: 'Cancel', exact: true }));
      await field.waitFor({ state: 'detached' });
    }
    await record('restored');
    const ownCard = page.locator('.reply-stack[data-view=cards] .message-card[data-id="' + reference + '"]');
    await ownCard.locator('.message-preview strong').waitFor();
    await ownCard.scrollIntoViewIfNeeded();
    result.cards = await ownCard.evaluate(measure);
    await shot('cards');
    await open(messages, direct, direct.dm);
    const mine = messages.locator('#messages[data-direct] > .dm-bubble.own-message').filter({ hasText: 'garden' });
    await mine.waitFor();
    await mine.scrollIntoViewIfNeeded();
    result.dm = await mine.evaluate(el => getComputedStyle(el).backgroundColor);
    await messages.screenshot({ path: join(out, name + '-dm.png') });
    assert.equal(result.dm, 'rgb(61, 122, 98)');
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.cards.words.bg, [0, 0, 0, 255]);
    for (const [folder, labels] of Object.entries(result.folders)) {
      assert.ok(labels.star, folder + ' shows the empty star');
      if (!before) for (const [label, s] of Object.entries(labels)) {
        assert.ok(s.ratio >= 4.5, folder + ' ' + label + ' ' + s.ratio);
      }
    }
    for (const [state, samples] of Object.entries(result)) {
      if (!samples.words || state === 'cards') continue;
      if (before) {
        if (!state.startsWith('editor')) assert.deepEqual(samples.words.bg, [61, 122, 98, 255]);
        continue;
      }
      assert.deepEqual(samples.words.bg, result.cards.words.bg, state);
      for (const label of ['words', 'bold', 'link']) {
        assert.deepEqual(samples[label].fg, result.cards.bold.fg, state + ' ' + label + ' uses own card ink');
      }
      for (const [label, s] of Object.entries(samples)) assert.ok(s.ratio >= 4.5, state + ' ' + label + ' ' + s.ratio);
    }
    result.passed = true;
  } catch (e) {
    result.error = e.stack;
    await shot('failure').catch(() => {});
    console.error(name, e.message.slice(0, 350));
  } finally { await context.close(); }
}

try {
  const facts = await chat.control({ method: 'ready' }), direct = await dm.control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    await check(facts, direct, width, look, scheme);
  }
  console.log(engine, browser.version(), cases.filter(c => c.passed).length, 'of', cases.length, 'passed');
  if (cases.some(c => !c.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify(cases, null, 2));
  await browser?.close();
  for (const fixture of [chat, dm]) {
    fixture.close();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
