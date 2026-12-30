// Run in each checkout with an output directory and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_PALETTE } from '../web/author-colors.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'stack-look.css', 'look.css', 'agent-colors.css', 'dossier-chat.mjs']);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors'],
  { env: { ...process.env, THESEUS_DELEGATED_ACTS: '1' } });
const { control, exit, errors } = fixtureControl(child);
const results = [], failures = [];
let browser;

async function seed({ actor }) {
  const topic_id = 'harbor';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Ferry', participants: ['fable'] }] });
  const commit = async fields => {
    const receipt = await control({ ...fields, operation_id: crypto.randomUUID() });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id, sender, body,
    whole_topic: true, read: true, post_args });
  const root = await post('fable', 'Where shall we meet?', { divergence_reason: 'Arrange a walk.' });
  const own = await post(actor, 'Meet at the pier.', { reply_to: root });
  await commit({ method: 'agent_edit', sender: actor, message_id: own, body: 'Meet at the **east** pier at nine.' });
  await post('fable', 'What time shall we leave?', { reply_to: root, reply_without_quote: 'About the whole walk.' });
  const delegated = await commit({ method: 'dossier_fold_delegated', topic_id, reply_to: root });
  await control({ method: 'actor_name', actor_id: topic_id + '-writer', name: 'Jo' });
  await commit({ method: 'stack_act', sender: actor, message_id: root, kind: 'stack.level',
    args: { level: 'open', view: 'chat' } });
  return { own, delegated };
}

function measure(card, { kind, hues }) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const style = node => getComputedStyle(node);
  const surface = card.querySelector(':scope > .chat-surface');
  const byline = card.querySelector(':scope > .message-author');
  const luminance = rgb => rgb.slice(0, 3).reduce((sum, value, i) => {
    const c = value / 255;
    return sum + [.2126, .7152, .0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  }, 0);
  function sample(node) {
    if (!node?.getClientRects().length || style(node).visibility !== 'visible') throw Error('Missing ' + (node?.className ?? 'field'));
    const layers = [];
    for (let el = node; el; el = el.parentElement) {
      const s = style(el);
      if (Number(s.opacity) !== 1) throw Error('Unexpected opacity on ' + el.className);
      layers.unshift(s.backgroundColor);
    }
    // The byline is above the bubble. Only the words have a painted sibling behind them.
    const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
    const pixel = () => [...ctx.getImageData(0, 0, 1, 1).data];
    ctx.clearRect(0, 0, 1, 1);
    layers.forEach(paint);
    const bg = pixel();
    if (bg[3] !== 255) throw Error('No opaque background');
    paint(style(node).color);
    const fg = pixel();
    const a = luminance(fg), b = luminance(bg);
    return { fg, bg, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  }
  const get = selector => byline.querySelector(selector);
  const read = () => ({
    time: sample(get('.message-time time')),
    ...(kind === 'own' ? {
      revised: sample(get('.message-edited')), revisionTime: sample(get('.message-edited time')),
      star: sample(get('.card-star')), changes: sample(get('.message-edit-history-button')),
    } : {
      writer: sample(get('.author-name')),
      credit: sample(get('.chat-for-you') ?? get('.delegated-for')),
    }),
  });
  const folder = card.closest('.reply-stack'), root = document.documentElement;
  const { className } = folder, { color } = folder.dataset, { agentColors } = root.dataset;
  const neutral = className.split(' ').filter(c => !hues.some(h => c === 'agent-' + h)).join(' ');
  const samples = {};
  try {
    folder.className = neutral;
    folder.dataset.color = '';
    samples.neutral = read();
    folder.dataset.color = 'agent';
    for (const palette of ['quiet', 'vivid']) {
      root.dataset.agentColors = palette === 'vivid' ? 'vivid' : '';
      for (const hue of hues) {
        folder.className = neutral + ' agent-' + hue;
        samples[palette + '-' + hue] = read();
      }
    }
  } finally {
    folder.className = className;
    folder.dataset.color = color;
    if (agentColors == null) delete root.dataset.agentColors;
    else root.dataset.agentColors = agentColors;
  }
  const words = card.querySelector(':scope > .message-preview');
  return { samples, bubble: { ink: style(words).color, fill: style(surface).backgroundColor,
    bold: words.querySelector('strong') && style(words.querySelector('strong')).color } };
}

async function visit(origin, ids, width, look, scheme) {
  const key = [engine, width, look, scheme].join('-'), phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=harbor');
    await page.locator('body[data-ready=true]').waitFor();
    const served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    await page.evaluate(() => document.fonts.ready);
    for (const [kind, id] of Object.entries(ids)) {
      const card = page.locator('#messages .message-card[data-chat-bubble=own][data-id="' + id + '"]');
      const label = card.locator(':scope > .message-author');
      await label.waitFor();
      const capture = async phase => {
        const { samples, bubble } = await card.evaluate(measure, { kind, hues: AGENT_PALETTE });
        for (const [folder, fields] of Object.entries(samples)) for (const [name, field] of Object.entries(fields)) {
          if (field.ratio < 4.5) failures.push([key, kind, phase, folder, name, field.ratio]);
        }
        results.push({ key, kind, phase, samples, bubble, served });
      };
      if (kind === 'delegated') {
        await capture('credit');
      } else {
        // A touch on the words puts the toolbar below the bubble. Keyboard
        // focus alone can put it across the byline on a narrow screen.
        if (phone) await card.locator('.message-preview strong').tap();
        else await card.focus();
        const star = label.locator('.card-star');
        await star.waitFor();
        await capture('empty');
        if (!phone) {
          await star.hover();
          assert.ok(await star.evaluate(el => el.matches(':hover')));
          await capture('hover');
        }
        for (const pressed of [true, false]) {
          const [reply] = await Promise.all([
            page.waitForResponse(response => response.url().endsWith('/api/command') &&
              response.request().postDataJSON()?.kind === 'message.star'),
            phone ? star.tap() : star.click(),
          ]);
          assert.equal(reply.request().postDataJSON().target.message_id, id);
          assert.equal((await reply.json()).status, 'committed');
          await label.locator('.card-star[aria-pressed="' + pressed + '"]').waitFor({ state: 'attached' });
          if (!phone) {
            await card.focus();
            await page.mouse.move(0, 0);
          }
          await capture(pressed ? 'starred' : 'restored');
        }
      }
      await card.screenshot({ path: join(out, key + '-' + kind + '.png'), animations: 'disabled' });
    }
    assert.deepEqual(errors, []);
    console.log(key, 'cumulative failures', failures.length);
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
    throw error;
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' }), ids = await seed(facts);
  browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    await visit(facts.origin, ids, width, look, scheme);
  }
  assert.deepEqual(failures.slice(0, 8), []);
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify({ results, failures }, null, 2) + '\n');
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
