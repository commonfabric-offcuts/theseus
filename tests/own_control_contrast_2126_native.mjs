// From the checkout under test, use OUT chromium|webkit [--before] [--rich-bubbles].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), richBubbles = flags.includes('--rich-bubbles');
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'feed-fence-copy.mjs', 'dossier-chat.mjs']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed({ origin, actor, agent }, topic_id, view) {
  const peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Harbor walk', participants: [agent, peer] }] });
  const commit = async args => {
    const result = await control({ operation_id: crypto.randomUUID(), topic_id, ...args });
    assert.equal(result.status, 'committed', JSON.stringify(result.error));
    return result.result.message_id;
  };
  const root = await commit({ method: 'agent_message', sender: agent, whole_topic: true, read: true,
    body: 'Where do the boats leave from?', post_args: { divergence_reason: 'Planning our walk.' } });
  const reply = sender => commit({ method: 'agent_message', sender, reply_to: root, read: true,
    body: 'Ferry details\n\n~~~js\nconst pier = 5;\n~~~', attachments: [{ name: 'Harbor.txt', text: 'Gate 2' }] });
  const other = await reply(peer), own = await reply(actor);
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view } });
  return { url: origin + '/?topic=' + topic_id, root, own, other };
}

// WebKit can leave the last touch target hovered across a layout switch.
// Stay at the outer edge of the 16px gutter. Chromium can redirect a tap
// at x=8 to the nearby stack header, folding the replies being measured.
async function clearTouch(page) {
  const point = await page.evaluate(() => {
    const y = Math.floor(innerHeight / 2);
    for (const x of [1, innerWidth - 1]) {
      const inset = x === 1 ? 13 : innerWidth - 13;
      if ([x, inset].every(i => document.elementFromPoint(i, y)?.matches('html, body, #main, #messages')))
        return { x, y };
    }
  });
  assert.ok(point, 'no empty gutter for a neutral tap');
  await page.touchscreen.tap(point.x, point.y);
  await page.evaluate(() => document.activeElement?.blur());
}

// The Copy button is outside the card. Paint its actual backing fence and
// compose its resting opacity separately from the unattenuated stroke.
function inspect(card) {
  const fence = card.querySelector('.message-preview .md-fence');
  const copy = document.querySelector('.feed-fence-copy.fence-copy[aria-controls="' + fence.id + '"]');
  const state = { ':hover': copy.matches(':hover'), '[data-hover]': copy.hasAttribute('data-hover'),
    ':focus-visible': copy.matches(':focus-visible'), 'data-label': copy.getAttribute('data-label') };
  // Check the same button in the same frame as its paint, before sampling any ink.
  if (state[':hover'] || state['[data-hover]'] || state[':focus-visible'] || state['data-label'] === 'Copy failed') return { state };
  const label = card.querySelector('.card-documents .sent-file-tile .file-kind');
  const surface = card.querySelector('.chat-surface');
  const style = el => getComputedStyle(el);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
  const rgb = () => Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  const luminance = color => color.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const ratio = (fg, bg) => (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
  function sample(node, backing) {
    const layers = [];
    for (let el = backing; el; el = el.parentElement) {
      if (el === card && surface) layers.unshift(style(surface).backgroundColor);
      layers.unshift(style(el).backgroundColor);
    }
    if (backing === fence) layers.push(style(copy).backgroundColor);
    const opacity = backing === fence ? Number(style(copy).opacity) : Number(style(node).opacity);
    const ink = node.tagName === 'svg' ? style(node).stroke : style(node).color;
    const box = node.getBoundingClientRect();
    const visible = box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth + 1 &&
      box.top >= 0 && box.bottom <= innerHeight + 1 && style(node).visibility === 'visible';
    ctx.clearRect(0, 0, 1, 1);
    layers.forEach(paint);
    const bg = rgb();
    ctx.globalAlpha = opacity;
    paint(ink);
    const fg = rgb();
    ctx.globalAlpha = 1;
    paint(ink);
    return { ink, bg, fg, opacity, visible, contrast: ratio(luminance(fg), luminance(bg)),
      fullContrast: ratio(luminance(rgb()), luminance(bg)) };
  }
  // The 44px hit target can extend below a one-line desktop fence.
  const icon = copy.querySelector('svg'), box = icon.getBoundingClientRect(), rect = fence.getBoundingClientRect();
  return { state, bubble: card.dataset.chatBubble ?? null, cardInk: style(card).getPropertyValue('--ink').trim(),
    label: label.textContent, onFence: box.left >= rect.left - 1 && box.right <= rect.right + 1 &&
      box.top >= rect.top - 1 && box.bottom <= rect.bottom + 1,
    copy: sample(icon, fence), glyph: sample(label.querySelector('svg'), label), file: sample(label, label) };
}

async function scene(facts, view, width, look, colorScheme) {
  const key = [engine, view, width, look, colorScheme].join('-'), phone = width === 390;
  const data = await seed(facts, key, view);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  const report = { key, errors: [], copyStates: [] };
  reports.push(report);
  page.on('pageerror', error => report.errors.push(error.message));
  page.setDefaultTimeout(10000);
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(data.url);
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    const stack = page.locator('#messages .reply-stack[data-stack="' + data.root + '"]');
    const press = target => phone ? target.tap() : target.click();
    const check = async (layout, sample) => {
      await stack.and(page.locator('[data-view="' + layout + '"]')).waitFor();
      for (const side of ['other', 'own']) {
        const card = stack.locator('.message-card[data-id="' + data[side] + '"]');
        if (layout === 'cards' && !await card.isVisible())
          await press(stack.locator('.stack-run[aria-expanded=false]:visible').first());
        await card.waitFor();
        for (const selector of ['.message-earlier', '.message-folded']) {
          const line = card.locator(':scope > ' + selector);
          if (await line.isVisible()) await press(line);
        }
        await card.locator('.sent-file-tile .file-kind svg').waitFor();
        if (phone) await clearTouch(page);
        else await page.mouse.move(1, 1);
        await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const button = page.locator('.fence-copy.feed-fence-copy[data-message="' + data[side] + '"]');
        await button.waitFor();
        // Scroll and resize observers position the external Copy button on a later frame.
        await button.evaluate(async b => {
          const visible = r => r.width && r.height && r.left >= 0 && r.top >= 0 &&
            r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
          const anchor = document.getElementById(b.getAttribute('aria-controls'));
          const tile = anchor.closest('.message-card').querySelector('.sent-file-tile');
          const start = performance.now();
          do {
            await new Promise(requestAnimationFrame);
            const box = b.getBoundingClientRect(), rect = anchor.getBoundingClientRect();
            if (visible(box) && visible(tile.getBoundingClientRect()) &&
                Math.abs(rect.top - box.top) < 1 && Math.abs(rect.right - box.right) < 1) return;
          } while (performance.now() - start < 3000);
          throw new Error('Copy and file tile did not settle in view');
        });
        assert.equal(await button.getAttribute('data-own-message'), !before && side === 'own' ? '' : null);
        const { state, ...row } = await card.evaluate(inspect);
        report.copyStates.push({ layout, side, ...state });
        assert.ok(row.copy, side + ' Copy must be at rest');
        sample[side] = row;
        assert.equal(row.label, 'FILE');
        assert.ok(row.onFence && row.copy.visible && row.glyph.visible && row.file.visible, side + ' controls visible');
        if (layout === 'cards') assert.equal(row.bubble, null);
        if (side !== 'own') {
          assert.ok(row.copy.fullContrast >= 3 && row.glyph.contrast >= 3, 'peer icons');
          continue;
        }
        if (layout === 'chat' && richBubbles) assert.equal(row.bubble, 'own');
        if (sample === report) await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
        const defect = before && look === 'paper' && colorScheme === 'light';
        assert.ok(row.file.contrast >= 4.5);
        if (defect) {
          assert.ok(row.copy.fullContrast < 3 && row.glyph.contrast < 3);
        } else {
          assert.ok(row.copy.contrast >= 3 && row.copy.fullContrast >= 14);
          assert.ok(row.glyph.contrast >= 3);
          if (look === 'paper' && colorScheme === 'light') assert.equal(row.glyph.ink, row.file.ink);
        }
      }
    };
    await check(view, report);
    if (view === 'cards') {
      for (const layout of ['chat', 'cards']) {
        const more = stack.locator(':scope > .stack-tools [data-tool=menu]');
        if (phone && await more.evaluate(el => getComputedStyle(el).opacity === '0'))
          await stack.locator('.stack-who:visible').first().tap();
        await press(more);
        await press(page.locator('[data-dossier-view="' + layout + '"]:visible'));
        await check(layout, report[layout] = {});
      }
      assert.deepEqual(report.cards.own, report.own);
      // Tapping a folded peer reply can leave its hover fill active until the next tap.
      for (const field of ['copy', 'glyph', 'file'])
        assert.equal(report.cards.other[field].ink, report.other[field].ink);
    }
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    console.error(key, error.message.slice(0, 300), JSON.stringify(report.copyStates));
    await page.screenshot({ path: join(out, key + '-error.png') }).catch(() => {});
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const view of ['cards', 'chat']) for (const width of [390, 1280])
    for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) await scene(facts, view, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  assert.equal(reports.length, 16);
  assert.ok(reports.every(r => r.passed && !r.errors.length));
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
