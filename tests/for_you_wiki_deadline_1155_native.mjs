import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
const now = new Date();
const future = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 3);
const label = 'You can comment until ' +
  new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(future);
const factWords = ('Send notes about the tide to the survey desk. ' +
  'Include the height and time of each observation. ').repeat(4).trim();
await mkdir(output, { recursive: true });
const browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function contrast(target) {
  return target.evaluate(node => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const paint = color => { context.fillStyle = color; context.fillRect(0, 0, 1, 1); };
    const luminance = () => [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(value => value / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      .reduce((sum, value, channel) => sum + value * [0.2126, 0.7152, 0.0722][channel], 0);
    const layers = [];
    for (let parent = node; parent; parent = parent.parentElement) layers.unshift(parent);
    for (const layer of layers) paint(getComputedStyle(layer).backgroundColor);
    const background = luminance();
    paint(getComputedStyle(node).color);
    const foreground = luminance();
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
}

async function check(width, look) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
    '--wiki-comment-deadline-fixture']);
  const { control, exit, errors } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width, height: 900 }, locale: 'en-US',
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce', hasTouch: phone });
  try {
    const { origin } = await control({ method: 'ready' });
    const { concept, ordinary, dated } = await control({ method: 'wiki_comment_deadline_setup', future,
      for_you: true, notice_only: phone });
    const observedWords = new Map();
    // Use the real notice read, then vary only the two fact previews for layout coverage.
    await page.route('**/api/view', async route => {
      if (route.request().postDataJSON()?.name !== 'for_you') return route.continue();
      const response = await route.fetch();
      const answer = await response.json();
      for (const item of answer.items ?? []) {
        const notice = item.wiki_deadline;
        if (notice?.fact_id === ordinary.fact_id || notice?.fact_id === dated.fact_id) {
          observedWords.set(notice.fact_id, notice.words);
          notice.words = notice.fact_id === ordinary.fact_id ? factWords : '';
        }
      }
      return route.fulfill({ response, json: answer });
    });
    const title = phone ? 'For you' : 'For you · 1';
    const pageErrors = [];
    const navigationCancellations = [];
    const fixtureHost = new URL(origin).host;
    let changingDocument = false;
    let lastList;
    page.on('pageerror', error => {
      if (engine === 'webkit' && changingDocument && ['view', 'command'].some(endpoint =>
        error.message === `/${fixtureHost}/api/${endpoint} due to access control checks.`)) {
        navigationCancellations.push(error.message);
        return;
      }
      pageErrors.push(error.message);
    });
    const arrive = async action => {
      changingDocument = true;
      try {
        await action();
        await page.locator('body[data-ready=true]').waitFor();
      } finally {
        changingDocument = false;
      }
    };
    page.on('response', async response => {
      if (new URL(response.url()).pathname === '/api/view' && response.request().postDataJSON()?.name === 'for_you') {
        lastList = await response.json().catch(() => null);
      }
    });
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    await arrive(() => page.goto(origin + '/?topic=t1'));
    const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const chip = page.locator('#phone-for-you');
    const press = control => phone ? control.tap() : control.click();
    const openPanel = async () => {
      if (phone && !await panel.isVisible()) {
        await chip.and(page.getByRole('button', { name: title, exact: true })).waitFor();
        await press(chip);
      }
      await panel.waitFor();
      if (!phone && !await panel.locator('.for-you-deadline').first().isVisible()) {
        await panel.locator('.floating-window-title').click();
      }
    };

    await openPanel();
    const rows = panel.locator('.for-you-deadline');
    const card = rows.filter({ hasText: 'Tidal flow' });
    const heading = card.getByText(label, { exact: true });
    try { await heading.waitFor({ timeout: 12000 }); }
    catch (error) {
      console.error({ width, look, pageErrors, lastList, panel: await panel.allTextContents() });
      throw error;
    }
    assert.equal(await panel.locator(phone ? 'h2' : '.floating-window-name').first().textContent(), title);
    assert.equal(observedWords.get(ordinary.fact_id), 'Send notes about the tide to the survey desk.');
    assert.equal(observedWords.get(dated.fact_id), 'Send views about the channel to the survey desk.');
    const preview = card.locator('.for-you-deadline-words');
    const beginning = await preview.evaluate(node => node.previousElementSibling.textContent);
    assert.equal(beginning, label);
    assert.equal(await preview.textContent(), factWords);
    assert.ok(await contrast(preview) >= 4.5, 'the muted fact text meets 4.5:1 contrast');
    const lines = await preview.evaluate(node => {
      const style = getComputedStyle(node);
      return { count: node.clientHeight / parseFloat(style.lineHeight),
        clipped: node.scrollHeight > node.clientHeight, clamp: style.webkitLineClamp };
    });
    assert.ok(Math.abs(lines.count - 2) < 0.1 && lines.clipped && lines.clamp === '2', JSON.stringify(lines));
    const empty = rows.filter({ hasNotText: 'Tidal flow' });
    await empty.getByText(label, { exact: true }).waitFor();
    assert.equal(await empty.locator('.for-you-deadline-words').count(), 0);
    const open = card.getByRole('link', { name: 'Open', exact: true });
    const thumb = card.getByRole('button', { name: 'Acknowledge comment deadline' });
    const href = new URL(await open.getAttribute('href'), origin);
    assert.ok(new URLSearchParams(href.hash.slice(1)).get('choice').endsWith(':' + concept));
    for (const target of [open, thumb]) {
      const tap = await target.boundingBox();
      assert.ok(tap && tap.width >= 43.99 && tap.height >= 43.99,
        `${engine} ${width} ${look} ${await target.textContent()}: ${JSON.stringify(tap)}`);
    }
    for (const target of [heading, open]) assert.ok(await contrast(target) >= 4.5);
    if (!phone) {
      await open.hover();
      assert.ok(await contrast(open) >= 4.5);
    }
    await card.screenshot({ path: join(output, `${engine}-${width}-${look}.png`) });
    await press(open);
    await page.locator('.wiki-page-title').filter({ hasText: /^Tidal flow$/ }).waitFor();
    if (!phone) {
      await press(page.getByRole('button', { name: '‹ Wikis', exact: true }));
      await openPanel();
      await press(open);
      await page.locator('.wiki-page-title').filter({ hasText: /^Tidal flow$/ }).waitFor();
    }
    await openPanel();
    await press(thumb);
    await card.waitFor({ state: 'detached' });
    await arrive(() => page.reload());
    await openPanel();
    await rows.first().waitFor();
    assert.equal(await card.count(), 0);
    assert.equal(await panel.locator(phone ? 'h2' : '.floating-window-name').first().textContent(), title);
    assert.deepEqual(pageErrors, []);
    if (navigationCancellations.length) console.log({ width, look, navigationCancellations });
    console.log(`${engine} ${width} ${look}: fact preview, two-line clamp, empty fact, contrast, open, acknowledge, tap targets`);
  } finally {
    await page.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  for (const width of [1280, 390]) {
    for (const look of ['black', 'paper']) await check(width, look);
  }
} finally {
  await browser.close();
}
