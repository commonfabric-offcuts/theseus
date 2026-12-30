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
const report = { engine, before, scenes: [], errors: [], interrupted: [] };
let browser, page;

function luminance(rgb) {
  return rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}

// Sample inside the circular chrome, excluding the ring and focus outline.
// Use painted pixels because a native emoji does not take its color from CSS.
function paint(bytes) {
  const image = pngPixels(bytes), pixels = new Map();
  for (let x = 0; x < image.width; x++) for (let y = 0; y < image.height; y++) {
    const dx = Math.max(0, Math.abs(x + .5 - image.width / 2) - (image.width - image.height) / 2);
    if (Math.hypot(dx, y + .5 - image.height / 2) > image.height / 2 - 4) continue;
    const rgb = image.pixel(x, y).join(',');
    pixels.set(rgb, (pixels.get(rgb) ?? 0) + 1);
  }
  const colors = Array.from(pixels, ([key, count]) => ({ rgb: key.split(',').map(Number), count }));
  const bg = colors.sort((a, b) => b.count - a.count)[0].rgb;
  const ink = colors.map(({ rgb, count }) => ({ rgb, count, ratio: contrast(rgb, bg) }))
    .sort((a, b) => b.ratio - a.ratio);
  // Require at least four interior pixels, so one stray pixel cannot pass.
  let n = 0;
  const sample = ink.find(({ count }) => (n += count) >= 4);
  return { bg, fg: sample.rgb, contrast: sample.ratio };
}

async function states(scene, name, button) {
  await button.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  for (const phase of ['rest', 'hover', 'press']) {
    if (phase === 'hover') await button.hover();
    if (phase === 'press') await page.mouse.down();
    const style = await button.evaluate(node => {
      const target = node.querySelector('.reaction-ungiven-emoji,svg') ?? node;
      const css = getComputedStyle(target);
      return { color: css.color, filter: css.filter, fill: getComputedStyle(node).backgroundColor,
        border: getComputedStyle(node).borderTopColor, hover: node.matches(':hover'), pressed: node.matches(':active'),
        given: node.getAttribute('aria-pressed') };
    });
    assert.equal(style.hover, phase !== 'rest', name + ' ' + phase);
    assert.equal(style.pressed, phase === 'press', name + ' ' + phase);
    const path = join(out, [scene.key, name, phase].join('-') + '.png');
    const pixels = paint(await button.screenshot({ path }));
    scene.samples.push({ name, phase, ...style, ...pixels });
  }
  // Release outside so checking the down state does not submit an action.
  await page.mouse.move(2, 2);
  await page.mouse.up();
}

async function scene({ origin, agent, actor }, look, colorScheme, cover, grey = false) {
  const key = [look || 'bookends', colorScheme, cover ? 'cover' : 'dossier'].join('-') + (grey ? '-grey' : '');
  const result = { key, samples: [] };
  report.scenes.push(result);
  const topic_id = 'workshop-' + key;
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Workshop plans', participants: [agent] }] });
  async function commit(fields) {
    const receipt = await control({ operation_id: crypto.randomUUID(), topic_id, ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  }
  const root = await commit({ method: 'agent_message', sender: cover ? agent : 'person', whole_topic: true,
    read: true, body: 'Plans for Saturday', ...(cover && { post_args: { divergence_reason: 'A new workshop.' } }) });
  if (cover) await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
    args: { nature: 'Tracking', stands: 'Two rooms are booked.' } });
  const post = (body, read) => commit({ method: 'agent_message', sender: agent, whole_topic: true, read, body,
    post_args: { reply_to: root, reply_without_quote: 'Workshop details.', addressees: [actor], intent: 'tell' } });
  await post('The workshop starts at ten.', true);
  page = await browser.newPage({ viewport: { width: 1280, height: 940 }, colorScheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8500);
  let reloading = false;
  page.on('pageerror', ({ message }) => {
    // WebKit can report the outgoing page's interrupted view read during navigation.
    const view = origin + '/api/view due to access control checks.';
    if (engine === 'webkit' && reloading && (message === view || message === view.slice('http:/'.length)))
      report.interrupted.push({ key, message });
    else report.errors.push(message);
  });
  await page.addInitScript(({ look, grey }) => {
    localStorage.setItem('theseus-look', look);
    if (grey) localStorage.setItem('theseus-agent-cards', 'grey');
  }, { look, grey });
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
  reloading = true;
  await page.reload({ waitUntil: 'commit' });
  reloading = false;
  await ready.waitFor();
  await panel.waitFor();
  result.served = await verifyPencilBuild(page, build);
  assert.equal(await page.locator('html').getAttribute('data-look'), look || null);
  assert.equal(await page.locator('html').getAttribute('data-agent-cards'), grey ? 'grey' : null);
  assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
  const id = await post('Your key is at the front desk.', false);
  const footer = panel.locator('[data-floating-entry][data-id="' + id + '"] .cover-window-message-footer');
  const thumb = footer.locator('button[data-thumb-chip]');
  await thumb.waitFor();
  assert.equal(await thumb.getAttribute('aria-pressed'), 'false');
  await states(result, 'reply', footer.locator('.message-window-reply'));
  await states(result, 'ungiven', thumb);
  await states(result, 'add', footer.locator('.emoji-add'));
  await panel.screenshot({ path: join(out, key + '.png') });
  await thumb.click();
  await footer.locator('button[data-thumb-chip][aria-pressed=true]:not([aria-busy=true])').waitFor();
  await states(result, 'given', thumb);
  assert.equal(await thumb.getAttribute('aria-pressed'), 'true');
  assert.equal(await thumb.locator('.reaction-ungiven-emoji').count(), 0);
  assert.ok(result.samples.filter(s => s.name === 'given').every(s => s.filter === 'none' && s.given === 'true'));
  await page.close();
  console.log(key, result.samples.map(s => s.contrast.toFixed(2)).join(' '));
}

try {
  const facts = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark'])
    for (const cover of [false, true]) await scene(facts, look, scheme, cover);
  await scene(facts, '', 'light', false);
  await scene(facts, 'paper', 'light', true, true);
  assert.deepEqual(report.errors, []);
  const failures = report.scenes.flatMap(s => s.samples.filter(r => r.contrast < 3).map(r => [s.key, r.name, r.phase]));
  if (before) {
    for (const key of ['paper-light-dossier', 'paper-light-cover']) {
      assert.deepEqual(failures.filter(([scene]) => scene === key), [
        [key, 'reply', 'hover'], [key, 'reply', 'press'], [key, 'ungiven', 'rest']
      ]);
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
