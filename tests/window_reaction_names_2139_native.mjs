// Run in the checkout under test with OUTPUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { pngPixels } from './png-bands.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'aim.css', 'look.css', 'message-windows.mjs']);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, scenes: [], errors: [] };
let browser, page;

function luminance(rgb) {
  return rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}

// The emoji has its own colors. Compare the label's text ink with the
// most frequent painted interior color of its own button, after compositing.
function background(bytes) {
  const { width, height, pixel } = pngPixels(bytes), colors = new Map();
  for (let y = 5; y < height - 5; y++) for (let x = 8; x < width - 8; x++) {
    const color = pixel(x, y).join(',');
    colors.set(color, (colors.get(color) ?? 0) + 1);
  }
  const [rgb, count] = [...colors].sort((a, b) => b[1] - a[1])[0];
  assert.ok(count > (width - 16) * (height - 10) / 3, 'a clear chip background');
  return rgb.split(',').map(Number);
}

async function measure(scene, name, button) {
  await button.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  for (const phase of ['rest', 'hover']) {
    if (phase === 'hover') await button.hover();
    const path = join(out, [scene.key, name, phase].join('-') + '.png');
    const bg = background(await button.screenshot({ path }));
    const detail = await button.evaluate(node => {
      const text = node.querySelector('.reaction-who') ?? node;
      const style = getComputedStyle(text);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = style.color;
      ctx.fillRect(0, 0, 1, 1);
      return {
        label: text.innerText, visible: text.getBoundingClientRect().width > 0 && text.scrollWidth <= text.clientWidth + 1,
        ink: [...ctx.getImageData(0, 0, 1, 1).data], hover: node.matches(':hover'),
        filter: getComputedStyle(node).filter, font: getComputedStyle(node).fontSize,
      };
    });
    assert.equal(detail.hover, phase === 'hover');
    assert.equal(detail.label, name === 'thumb' ? 'You' : '🙂 Cynthia');
    assert.ok(detail.visible);
    assert.equal(detail.ink.pop(), 255);
    assert.equal(detail.filter, 'none');
    scene.samples.push({ name, phase, ...detail, bg, contrast: contrast(detail.ink, bg) });
  }
}

async function scene({ origin, agent, actor }, look, colorScheme, cover, grey, type) {
  const key = [look || 'bookends', colorScheme, cover ? 'cover' : 'dossier', grey && 'grey', type].filter(Boolean).join('-');
  const result = { key, samples: [] };
  report.scenes.push(result);
  const topic_id = 'workshop-' + key;
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Workshop plans', participants: [agent] }] });
  async function commit(fields) {
    const receipt = await control({ operation_id: crypto.randomUUID(), topic_id, ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  }
  const sender = await control({ method: 'emoji_reactor', topic_id, register: report.scenes.length === 1 });
  const root = await commit({ method: 'agent_message', sender: cover ? agent : 'person', whole_topic: true,
    read: true, body: 'Plans for Saturday', ...(cover && { post_args: { divergence_reason: 'A new workshop.' } }) });
  if (cover) await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
    args: { nature: 'Tracking', stands: 'Two rooms are booked.' } });
  const post = (body, read) => commit({ method: 'agent_message', sender: agent, whole_topic: true, read, body,
    post_args: { reply_to: root, reply_without_quote: 'Workshop details.', addressees: [actor], intent: 'tell' } });
  await post('The workshop starts at ten.', true);
  page = await browser.newPage({ viewport: { width: 1280, height: 940 }, colorScheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8500);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(({ look, grey, type }) => {
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-type', type);
    if (grey) localStorage.setItem('theseus-agent-cards', 'grey');
  }, { look, grey, type });
  await page.goto(origin + '/?topic=' + topic_id);
  const ready = page.locator('body[data-ready=true]');
  await ready.waitFor();
  const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const more = stack.locator(':scope > .stack-tools').getByRole('button', { name: 'More for this dossier' });
  await more.focus();
  await more.click();
  await page.getByRole('menuitem', { name: 'Floating window', exact: true }).click();
  const panel = page.locator('[data-window-' + (cover ? 'cover' : 'dossier') + '="' + root + '"]');
  await panel.waitFor();
  result.served = await verifyPencilBuild(page, build);
  assert.equal(await page.locator('html').getAttribute('data-look'), look || null);
  assert.equal(await page.locator('html').getAttribute('data-type'), type || null);
  assert.equal(await page.locator('html').getAttribute('data-agent-cards'), grey ? 'grey' : null);
  assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
  const id = await post('Your key is at the front desk.', false);
  const footer = panel.locator('[data-floating-entry][data-id="' + id + '"] .cover-window-message-footer');
  await commit({ method: 'agent_react', sender, message_id: id, emoji: '🙂' });
  const smile = footer.locator('button.emoji-chip[data-emoji="🙂"]');
  await smile.waitFor();
  const thumb = footer.locator('button[data-thumb-chip]');
  await thumb.click();
  await footer.locator('button[data-thumb-chip][aria-pressed=true]:not([aria-busy=true]) .reaction-who').waitFor();
  assert.match(await thumb.textContent(), /^👍/);
  assert.equal(await thumb.locator('.reaction-ungiven-emoji').count(), 0);
  await measure(result, 'thumb', thumb);
  await measure(result, 'smile', smile);
  await panel.screenshot({ path: join(out, key + '.png') });
  await page.close();
  console.log(key, result.samples.map(s => s.contrast.toFixed(2)).join(' '));
}

try {
  const facts = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const look of ['paper', 'black', '']) for (const scheme of ['light', 'dark'])
    for (const cover of [false, true]) for (const grey of [false, true])
      for (const type of ['', 'terminal']) await scene(facts, look, scheme, cover, grey, type);
  assert.deepEqual(report.errors, []);
  const failures = report.scenes.flatMap(s => s.samples.filter(r => r.contrast < 4.5).map(r => [s.key, r.name, r.phase]));
  if (before) {
    for (const kind of ['dossier', 'cover']) {
      assert.ok(failures.some(([key, name, phase]) => key === 'paper-light-' + kind && name === 'thumb' && phase === 'hover'));
      assert.ok(failures.some(([key, name, phase]) => key === 'paper-light-' + kind + '-grey' && name === 'smile' && phase === 'hover'));
    }
  } else assert.deepEqual(failures, []);
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.closed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  report.stderr = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.stderr, '');
}
