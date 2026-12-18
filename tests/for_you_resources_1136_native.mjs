import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });

const phone = engine === 'webkit';
const browser = await (phone ? webkit : chromium).launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(child);
try {
  const { origin } = await control({ method: 'ready' });
  const ids = await control({ method: 'for-you-resources' });
  const context = await browser.newContext({
    viewport: { width: phone ? 390 : 1280, height: 740 }, hasTouch: phone, reducedMotion: 'reduce',
  });
  await context.route('https://example.test/**', route => route.fulfill({ body: 'Mock fixture' }));
  const page = await context.newPage();
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  page.setDefaultTimeout(8000);
  const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
  const opener = phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title');
  const row = id => panel.locator(`.for-you-list-row[data-dossier="${id}"]`);
  const first = row(ids.root);
  const strip = first.locator('.for-you-question-resources');
  const press = locator => phone ? locator.tap() : locator.click();
  const requests = new Map(), reads = new Map();
  let lastMedia, allowSource, allowMedia, busyOnRemoval = false;
  const sourceId = request => {
    if (!request.url().endsWith('/api/view') || request.method() !== 'POST' ||
        request.headers()['x-aim-read-class'] !== 'background') return null;
    const body = request.postDataJSON();
    return body.name === 'source' ? body.args?.source_ref?.id : null;
  };
  page.on('response', response => {
    const id = sourceId(response.request());
    if (id && response.ok()) reads.set(id, (reads.get(id) ?? 0) + 1);
  });
  const sourceHeld = new Promise(resolve => { allowSource = resolve; });
  const mediaHeld = new Promise(resolve => { allowMedia = resolve; });
  await page.route('**/api/view', async route => {
    const id = sourceId(route.request());
    if (id) requests.set(id, (requests.get(id) ?? 0) + 1);
    if (id === ids.main && requests.get(id) === 1) await sourceHeld;
    if (id === ids.main && busyOnRemoval) {
      busyOnRemoval = false;
      return route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY', message: 'Fixture read lane busy' } } });
    }
    return route.continue();
  });
  await page.route('**/api/media/read', async route => {
    const args = route.request().postDataJSON();
    if (args.source_ref?.id === ids.main && !lastMedia) {
      lastMedia = args.media_id;
      await mediaHeld;
    }
    return route.continue();
  });

  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await press(opener);
  await first.getByRole('button', { name: /^Keep/ }).waitFor();
  assert.equal(await strip.isVisible(), false, 'the question and choices paint while the full source is held');
  assert.equal(requests.has(ids.offscreen), false, 'an offscreen card has made no source read');
  allowSource();

  const reserved = strip.locator('span[data-attachment-menu]').first();
  await reserved.waitFor();
  assert.equal(await reserved.locator('img').isVisible(), false);
  const beforeImage = await reserved.boundingBox();
  assert.equal(beforeImage.width, phone ? 74 : 62);
  assert.equal(beforeImage.height, phone ? 48 : 40);
  const beforeChoices = await first.getByRole('button', { name: /^Keep/ }).boundingBox();
  allowMedia();
  const image = reserved.locator('img');
  await image.waitFor();
  await strip.locator('img:visible').nth(2).waitFor();
  const afterImage = await image.boundingBox();
  const afterChoices = await first.getByRole('button', { name: /^Keep/ }).boundingBox();
  assert.deepEqual(afterImage, beforeImage, 'loading pixels keeps the reserved crop');
  assert.equal(afterChoices.y, beforeChoices.y, 'loading pixels does not move the choices');
  assert.equal(await image.evaluate(el => getComputedStyle(el).objectPosition), '0% 0%');
  assert.deepEqual(await strip.locator(':scope > *').evaluateAll(nodes => nodes.map(node => {
    if (node.matches('a')) return node.textContent;
    if (node.matches('span[data-attachment-menu]')) return node.querySelector('img')?.alt;
    return node.textContent;
  })), ['Plan 1', 'Plan 2', 'Plan 3', 'preview-1.png', 'preview-2.png', 'preview-3.png', '+2', 'FILEworkshop.txt']);
  assert.equal(reads.get(ids.main), 1);
  assert.equal(requests.has(ids.offscreen), false);
  assert.equal(await panel.locator('.for-you-question-resources:visible').count(), 1, 'text-only cards omit the row');

  const noAnswer = async () => {
    assert.equal(await first.getByRole('button', { name: /^Keep/ }).count(), 1);
    assert.equal(await page.locator('.card-reply-composer:visible').count(), 0);
  };
  const newTab = async (control, confirm) => {
    const opened = context.waitForEvent('page');
    await press(control);
    const tab = await opened;
    await confirm(tab);
    await tab.close();
    await noAnswer();
  };
  await first.screenshot({ path: join(output, engine + '-resources.png') });
  for (let repeat = 0; repeat < 2; repeat++) {
    await newTab(strip.getByRole('link', { name: 'Plan 1' }), tab => tab.waitForURL('https://example.test/plan-1'));
    if (phone) {
      await newTab(image, tab => tab.locator('#image-page img:visible').waitFor());
    } else {
      await press(image);
      const viewer = page.locator('.image-window');
      await viewer.locator('img:visible').waitFor();
      await viewer.getByRole('button', { name: 'Close window' }).click();
      await noAnswer();
    }
    await newTab(strip.getByRole('button', { name: 'Open workshop.txt in a new tab' }), async tab => {
      await tab.getByRole('heading', { name: 'workshop.txt' }).waitFor();
      assert.equal(await tab.getByRole('link', { name: 'Download' }).getAttribute('download'), 'workshop.txt');
    });
  }
  await first.scrollIntoViewIfNeeded();
  assert.equal(reads.get(ids.main), 1, 'opening controls and scrolling reuse the source');
  const editedRead = page.waitForResponse(response => sourceId(response.request()) === ids.main && response.ok());
  await control({ method: 'for-you-resource-edit', source: ids.main });
  // The projected context can show the new link before the full source arrives.
  await (await editedRead).finished();
  await strip.getByRole('link', { name: 'New plan' }).waitFor();
  assert.equal(await strip.getByRole('link', { name: 'Plan 1' }).count(), 0);
  assert.equal(reads.get(ids.main), 2, 'edit reads the new revision once');
  let outcomeStrip;
  if (!phone) {
    const outcome = await context.newPage();
    outcome.setDefaultTimeout(8000);
    await outcome.goto(origin + '/?workspace=w1');
    await outcome.locator('body[data-ready=true]').waitFor();
    const outcomePanel = outcome.locator('.for-you-window');
    await outcomePanel.locator('.floating-window-title').click();
    outcomeStrip = outcomePanel.locator(`[data-dossier="${ids.root}"] .for-you-question-resources`);
    await outcomeStrip.getByRole('button', { name: 'Open workshop.txt in a new tab' }).waitFor();
  }
  const attemptsBeforeRemoval = requests.get(ids.main);
  busyOnRemoval = true;
  await control({ method: 'for-you-resource-remove', file: ids.remove });
  const removedFile = list => list.getByRole('button', { name: 'Open workshop.txt in a new tab' });
  await removedFile(strip).waitFor({ state: 'detached' });
  if (outcomeStrip) await removedFile(outcomeStrip).waitFor({ state: 'detached' });
  await strip.getByRole('link', { name: 'preview-1.png' }).waitFor();
  if (outcomeStrip) await outcomeStrip.getByRole('link', { name: 'preview-1.png' }).waitFor();
  assert.equal(await strip.locator('.for-you-more-pictures').textContent(), '+2');
  assert.ok(requests.get(ids.main) >= attemptsBeforeRemoval + 2, 'a busy request is retried');
  assert.equal(reads.get(ids.main), 3, 'file removal revalidates the source once at the same message revision');
  assert.equal(await first.isVisible(), true);
  assert.equal(await page.locator('.card-reply-composer:visible').count(), 0);
  assert.deepEqual(faults, []);
  console.log(JSON.stringify({ engine, reservedPicture: [beforeImage.width, beforeImage.height],
    offscreenReads: 0, firstRevisionReads: 1, editReads: 1, removalReads: 1, repeatedOpenings: 2 }));
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
