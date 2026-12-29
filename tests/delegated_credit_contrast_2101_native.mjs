// Run from the checkout being measured. Pass an output directory and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'stack-look.css', 'look.css']);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live'],
  { env: { ...process.env, THESEUS_DELEGATED_ACTS: '1' } });
const { control, exit, errors } = fixtureControl(child);
const reports = [];
let browser;

async function commit(request) {
  const receipt = await control({ ...request, operation_id: crypto.randomUUID() });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result.message_id;
}

function measure(pill) {
  const style = getComputedStyle(pill);
  let opacity = 1;
  for (let el = pill; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixel = color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  };
  // The pill paints over the card. Require an opaque fill before using it as the background.
  const background = pixel(style.backgroundColor);
  const foreground = pixel(style.color);
  const luminance = rgba => rgba.slice(0, 3).reduce((sum, value, i) => {
    const c = value / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  const a = luminance(foreground), b = luminance(background);
  const contrast = background[3] === 255 ? (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) : null;
  return { text: pill.innerText, foreground, background, opacity, contrast };
}

async function visit(origin, id, role, width, look, scheme) {
  const phone = width === 390;
  const key = [engine, role, width, look, scheme].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: scheme, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  const failures = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => failures.push(e.message));
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=walk&message=' + id + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    const served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    const card = page.locator('#messages .message-card[data-id="' + id + '"]');
    const credit = card.locator(':scope > .message-author > :is(.delegated-for,.chat-for-you):visible');
    await credit.waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await card.evaluate(c => c.classList.contains('own-message')), role !== 'peer');
    assert.equal(await card.getAttribute('data-chat-bubble'), role === 'chat' ? 'own' : null);
    const sample = await credit.evaluate(measure);
    assert.equal(sample.text, role === 'chat' && await credit.evaluate(c => c.classList.contains('chat-for-you'))
      ? 'for you' : 'for fixture-person');
    if (role !== 'chat') {
      assert.equal(sample.background[3], 255);
      assert.equal(sample.opacity, 1);
    }
    if (role === 'own') await card.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
    assert.deepEqual(failures, []);
    reports.push({ key, role, ...sample, served });
    console.log(key, sample.contrast?.toFixed(3) ?? 'inline');
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
    throw error;
  } finally { await page.close(); }
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'walk';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Harbor walk', participants: [agent] }] });
  const peer = await control({ method: 'emoji_reactor', topic_id, register: true });
  const second = await control({ method: 'second_reader', actor_id: peer, workspace_id: 'w1' });
  const root = await commit({ method: 'agent_message', sender: agent, topic_id, whole_topic: true, read: true,
    body: 'Where shall we meet?', post_args: { divergence_reason: 'Planning our walk.' } });
  const id = await commit({ method: 'dossier_fold_delegated', topic_id, reply_to: root });
  await control({ method: 'actor_name', actor_id: topic_id + '-writer', name: 'Harbor guide' });
  browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const role of ['own', 'peer', 'chat']) {
    await commit({ method: 'stack_act', sender: role === 'peer' ? peer : actor, message_id: root, kind: 'stack.level',
      args: { level: 'open', view: role === 'chat' ? 'chat' : 'cards' } });
    for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
      await visit(role === 'peer' ? second.origin : origin, id, role, width, look, scheme);
    }
  }
  assert.deepEqual(reports.filter(r => r.role !== 'chat' && r.contrast < 4.5).map(r => r.key), []);
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2) + '\n');
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
