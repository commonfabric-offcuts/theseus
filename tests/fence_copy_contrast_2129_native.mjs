// Desktop contrast probe based on the actual fence and Copy glyph in the 2126 fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const controlInk = flags.includes('--live-ink');
const quick = flags.includes('--quick');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'feed-fence-copy.mjs']);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
const payload = 'const pier = 5;\nconsole.log(pier);';
let browser;

async function seed({ origin, actor, agent }, topicId, view) {
  const peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [{ id: topicId, title: 'Harbor walk', participants: [agent, peer] }] });
  async function commit(args) {
    const receipt = await control({ operation_id: crypto.randomUUID(), topic_id: topicId, ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  }
  const root = await commit({ method: 'agent_message', sender: agent, whole_topic: true, read: true,
    body: 'Where do the boats leave from?', post_args: { divergence_reason: 'Planning our walk.' } });
  const reply = sender => commit({ method: 'agent_message', sender, reply_to: root, read: true,
    body: 'Departure details\n\n~~~js\n' + payload + '\n~~~' });
  const peerId = await reply(peer), own = await reply(actor);
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view } });
  return { url: origin + '/?topic=' + topicId, root, own, peer: peerId };
}

function sample(button) {
  const fence = document.getElementById(button.getAttribute('aria-controls'));
  const icon = button.querySelector('svg');
  const surface = fence.closest('.message-card').querySelector('.chat-surface');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  const rgb = () => Array.from(paint.getImageData(0, 0, 1, 1).data).slice(0, 3);
  const fill = color => { paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); };
  const luminance = rgb => rgb.reduce((sum, channel, i) => {
    const v = channel / 255;
    return sum + (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
  }, 0);
  const ratio = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  const layers = [];
  for (let node = fence; node; node = node.parentElement) {
    if (surface && node === surface.parentElement) layers.unshift(getComputedStyle(surface).backgroundColor);
    layers.unshift(getComputedStyle(node).backgroundColor);
  }
  const { backgroundColor, opacity } = getComputedStyle(button);
  const stroke = getComputedStyle(icon).stroke;
  layers.forEach(fill);
  const backing = rgb();
  // The detached control composites its entire layer onto the fence.
  const composite = document.createElement('canvas');
  composite.width = composite.height = 1;
  const top = composite.getContext('2d');
  top.fillStyle = backgroundColor;
  top.fillRect(0, 0, 1, 1);
  paint.globalAlpha = Number(opacity);
  paint.drawImage(composite, 0, 0);
  const bg = rgb();
  top.fillStyle = stroke;
  top.fillRect(0, 0, 1, 1);
  paint.globalAlpha = 1;
  fill('rgb(' + backing.join(' ') + ')');
  paint.globalAlpha = Number(opacity);
  paint.drawImage(composite, 0, 0);
  const fg = rgb();
  paint.globalAlpha = 1;
  fill('rgb(' + backing.join(' ') + ')');
  fill(stroke);
  return { bg, fg, contrast: ratio(luminance(fg), luminance(bg)), fullInkContrast: ratio(luminance(rgb()), luminance(backing)),
    opacity: Number(opacity), label: button.dataset.label, hover: button.hasAttribute('data-hover') || button.matches(':hover'),
    focused: button === document.activeElement, focusVisible: button.matches(':focus-visible') };
}

async function scene(facts, view, look, scheme) {
  const key = [engine, view, look, scheme].join('-');
  const result = { key, sides: {}, violations: [], errors: [] };
  reports.push(result);
  const data = await seed(facts, key, view);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => result.errors.push(error.message));
  const verify = (condition, words) => { if (!condition) result.violations.push(words); };
  try {
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      // Record the native click's write without changing the host clipboard.
      window.copyContrastWrites = [];
      navigator.clipboard.writeText = text => {
        window.copyContrastWrites.push(text);
        return Promise.resolve();
      };
    }, look);
    await page.goto(data.url);
    await page.locator('body[data-ready=true]').waitFor();
    result.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    const stack = page.locator('#messages .reply-stack[data-stack="' + data.root + '"][data-view="' + view + '"]');
    await stack.waitFor();
    for (const side of ['peer', 'own']) {
      const id = data[side];
      const card = stack.locator('.message-card[data-id="' + id + '"]');
      if (view === 'cards' && !await card.isVisible()) await stack.locator('.stack-run[aria-expanded=false]:visible').first().click();
      await card.waitFor();
      for (const selector of ['.message-earlier', '.message-folded']) {
        const line = card.locator(':scope > ' + selector);
        if (await line.isVisible()) await line.click();
      }
      const fence = card.locator('.message-preview .md-fence');
      const button = page.locator('.feed-fence-copy.fence-copy[data-message="' + id + '"]');
      await page.mouse.move(1, 1);
      await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await button.waitFor();
      await button.evaluate(async button => {
        const fence = document.getElementById(button.getAttribute('aria-controls'));
        const icon = button.querySelector('svg'), started = performance.now();
        do {
          await new Promise(requestAnimationFrame);
          const box = icon.getBoundingClientRect(), anchor = fence.getBoundingClientRect();
          if (box.width > 0 && box.left >= anchor.left - 1 && box.right <= anchor.right + 1 &&
              box.top >= anchor.top - 1 && box.bottom <= anchor.bottom + 1 &&
              box.top >= 0 && box.bottom <= innerHeight + 1) return;
        } while (performance.now() - started < 3000);
        throw new Error('Copy glyph did not settle inside its visible fence');
      });
      const resting = await button.evaluate(sample);
      result.sides[side] = { resting };
      assert.equal(resting.label, 'Copy');
      assert.equal(resting.hover || resting.focused, false);
      // The separately approved ink fix owns the pre-existing light Paper
      // failure on the viewer's own card. Joint runs do not allow this case.
      const knownInk = controlInk && side === 'own' && look === 'paper' && scheme === 'light' && resting.fullInkContrast < 3;
      if (knownInk) result.sides[side].knownInk = true;
      else verify(resting.contrast >= 3, side + ' resting contrast ' + resting.contrast.toFixed(3) + ':1');
      await page.screenshot({ path: join(out, key + '-' + side + '.png'), animations: 'disabled' });

      await fence.hover();
      const hover = result.sides[side].hover = await button.evaluate(sample);
      verify(hover.hover && hover.opacity === 1, side + ' hover full opacity');
      await page.mouse.move(1, 1);
      await card.focus();
      const tab = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
      const active = () => button.evaluate(el => el === document.activeElement);
      for (let stop = 0; stop < 15 && !await active(); stop++) await page.keyboard.press(tab);
      assert.ok(await active(), side + ' native Tab reaches the Copy button');
      const focus = result.sides[side].focus = await button.evaluate(sample);
      verify(focus.focused && focus.opacity === 1, side + ' keyboard focus full opacity');
      await button.evaluate(el => el.blur());
      await button.click();
      await button.and(page.locator('[data-label="Copied"]')).waitFor();
      assert.equal(await page.evaluate(() => window.copyContrastWrites.at(-1)), payload);
      await page.mouse.move(1, 1);
      await button.evaluate(el => el.blur());
      const copied = result.sides[side].copied = await button.evaluate(sample);
      verify(copied.label === 'Copied' && !copied.hover && !copied.focused && copied.opacity === 1, side + ' Copied stays at full opacity');
    }
  } catch (error) {
    result.error = error.stack;
    await page.screenshot({ path: join(out, key + '-error.png') }).catch(() => {});
  } finally {
    result.passed = !result.error && !result.errors.length && !result.violations.length;
    if (!result.passed) console.error(key, result.violations, result.error ?? result.errors);
    await page.close();
  }
}

try {
  await mkdir(out, { recursive: true });
  const facts = await control({ method: 'ready' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const view of ['cards', 'chat']) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (!quick || (view === 'cards' && look === 'paper' && scheme === 'light')) await scene(facts, view, look, scheme);
  }
  console.log(engine, browser.version(), reports.filter(result => result.passed).length, 'of', reports.length, 'passed');
  if (controlInk) console.log(reports.filter(result => result.sides.own?.knownInk).length, 'existing own Paper light ink failures');
  if (reports.some(result => !result.passed)) process.exitCode = 1;
} finally {
  try {
    await writeFile(join(resolve(out), engine + '.json'), JSON.stringify({ version: browser?.version(), reports }, null, 2));
    await browser?.close();
  } finally {
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
