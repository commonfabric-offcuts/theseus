// From either checkout run node PATH/outcome_card_contrast_1988_native.mjs OUT chromium|webkit.
// RESTORE_INLINE=1 also checks the inline owner action from item 1949 in a combined checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
assert(out && ['chromium', 'webkit'].includes(engine));
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });

// Paint the computed CSS in sRGB so the browser composites translucent preview text
// against the actual card, including when its selection changes the background.
function measure(card) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d');
  const fill = getComputedStyle(card).backgroundColor;
  function luminance(ink) {
    ctx.clearRect(0, 0, 1, 1);
    for (const color of [fill, ink].filter(Boolean)) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    if (pixel[3] !== 255) throw Error('Expected an opaque card');
    const [r, g, b] = Array.from(pixel, n => n / 255).map(s => s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
    return r * .2126 + g * .7152 + b * .0722;
  }
  const bg = luminance();
  function ratio(selector) {
    const el = card.querySelector(selector);
    if (!el?.getClientRects().length || !el.textContent.trim()) throw Error('Missing visible ' + selector);
    const fg = luminance(getComputedStyle(el).color);
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  }
  return { fill, back: ['::after', '::before'].map(p => getComputedStyle(card, p).backgroundColor),
    title: ratio('.outcome-topic-title'), body: ratio('.outcome-topic-latest'), author: ratio('.who'),
    hover: card.matches(':hover'), selected: card.hasAttribute('data-folder-selected'),
    look: document.documentElement.dataset.look || 'bookends', light: matchMedia('(prefers-color-scheme: light)').matches };
}

const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(child);
const results = [], failures = [], notices = [];
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  const outcome = 'weather-club', id = 'garden-week', workspace = origin + '/?workspace=' + outcome;
  const created = await control({ method: 'light_outcome', outcome, title: 'Weather club', topic: { id, title: 'Garden opening' } });
  assert.equal(created.status, 'committed');
  for (let i = 1; i <= 9; i++) {
    const sent = await control({ method: 'agent_message', sender: agent, topic_id: id, whole_topic: true,
      post_args: { divergence_reason: 'Separate garden reading.' },
      body: 'The garden opens after the morning rain.', operation_id: 'reading-' + i });
    assert.equal(sent.status, 'committed');
  }
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  console.log(engine, browser.version());
  for (const width of [1280, 390]) for (const look of ['black', 'paper', 'bookends']) for (const colorScheme of ['light', 'dark']) {
    const key = [engine, width, look, colorScheme].join('-');
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 960 }, colorScheme, hasTouch: width === 390 });
    if (look !== 'bookends') await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    let leaving = false;
    page.on('pageerror', ({ message }) => {
      const known = engine === 'webkit' && (message === 'ResizeObserver loop completed with undelivered notifications.' ||
        leaving && /\/api\/view due to access control checks\.$/.test(message));
      (known ? notices : failures).push(key + ' ' + message);
    });
    const open = async url => {
      leaving = true;
      await page.goto(url);
      leaving = false;
      await page.locator('body[data-ready=true]').waitFor();
    };
    await open(workspace);
    const card = page.locator('#outcome-page[data-outcome-wide] .outcome-topic-card[data-topic-id="' + id + '"][data-sheets="2"]');
    await card.waitFor();
    if (look === 'black' && colorScheme === 'light') {
      const archive = page.locator('[data-key="end:archived"]');
      await archive.click();
      await archive.waitFor({ state: 'hidden' });
      if (process.env.RESTORE_INLINE === '1') {
        // The standing row can appear while Archive is still reloading the page.
        // The owner gets focus on Bring back once that refresh finishes.
        await page.locator('#outcome-standing [data-hold="bring-back"]:focus').click();
      } else {
        await open(origin + '/');
        const ended = page.locator('.ended-outcomes');
        if (!await ended.evaluate(el => el.open)) await ended.locator('summary').click();
        const row = ended.locator('.ended-row[data-workspace-id="' + outcome + '"]');
        await row.locator('button').click();
        await row.waitFor({ state: 'detached' });
        await open(workspace);
      }
      await archive.waitFor();
      await card.waitFor();
    }
    await card.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    for (const state of ['rest', 'hover', 'selected']) {
      if (state === 'hover') await card.hover();
      if (state === 'selected') {
        await card.click({ modifiers: ['ControlOrMeta'] });
        await page.mouse.move(0, 0);
        await page.locator('.outcome-topic-card[data-folder-selected]').waitFor();
      }
      await card.evaluate(el => Promise.allSettled(el.getAnimations().map(anim => anim.finished)).then(() => true));
      const row = { key, state, ...await card.evaluate(measure) };
      results.push(row);
      assert.equal(row.look, look);
      assert.equal(row.light, colorScheme === 'light');
      assert.equal(row.selected, state === 'selected');
      assert.equal(row.hover, state === 'hover');
      const expected = look === 'black' ? ['rgb(0, 0, 0)', 'rgb(27, 27, 27)', 'rgb(38, 38, 38)'] : row.light
        ? ['rgb(255, 255, 255)', 'rgb(239, 237, 230)', 'rgb(230, 227, 218)']
        : ['rgb(42, 53, 56)', 'rgb(34, 43, 46)', 'rgb(26, 34, 37)'];
      if (row.selected) expected[0] = 'rgb(22, 75, 72)';
      if ([row.fill, ...row.back].some((color, i) => color !== expected[i]) || Math.min(row.title, row.body, row.author) < 4.5)
        failures.push(key + ' ' + state);
      if (state === 'rest' || look === 'black' && row.light)
        await page.screenshot({ path: join(out, key + '-' + state + '.png') });
    }
    leaving = true;
    await context.close();
  }
} finally {
  await browser?.close();
  child.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'result.json'), JSON.stringify({ engine, results, failures, notices, ended, errors: errors() }, null, 2));
  assert.equal(ended.code, 0);
  assert.equal(errors(), '');
}
assert.equal(results.length, 36);
assert.deepEqual(failures, []);
