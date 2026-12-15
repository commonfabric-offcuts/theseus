import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-comment-deadline-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const now = new Date();
const date = offset => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + offset);
const future = date(3);
const past = date(-1);
const label = 'You can comment until ' +
  new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(future);
const datedWords = 'Send views about the channel to the survey desk.';
const ordinaryWords = 'Send notes about the tide to the survey desk.';
let browser;

async function openHome(page, origin, look, home, reads) {
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  assert.ok(!reads.some(read => read.args?.page_id === home));
  await page.getByRole('button', { name: 'Tidal ecology Learns', exact: true }).click();
  const overview = page.locator('.research-home');
  await overview.locator('[data-section="Findings"] .wiki-comment-deadline').waitFor();
  const dated = overview.locator('[data-section="Dates"] .wiki-comment-deadline');
  await dated.getByRole('button', { name: label, exact: true }).waitFor();
  return { overview, dated };
}

async function contrast(target) {
  return target.evaluate(node => {
    const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 })
      .getContext('2d', { willReadFrequently: true });
    const paint = color => { context.fillStyle = color; context.fillRect(0, 0, 1, 1); };
    const luminance = () => [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(n => n / 255)
      .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
      .reduce((sum, n, channel) => sum + n * [0.2126, 0.7152, 0.0722][channel], 0);
    const layers = [];
    for (let parent = node; parent; parent = parent.parentElement) layers.unshift(parent);
    for (const layer of layers) paint(getComputedStyle(layer).backgroundColor);
    const background = luminance();
    paint(getComputedStyle(node).color);
    const foreground = luminance();
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
}

try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_comment_deadline_setup', future });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  let active;
  for (const width of [320, 390, 1280]) {
    for (const look of ['black', 'paper']) {
      for (const colorScheme of ['light', 'dark']) {
        const page = await browser.newPage({
          viewport: { width, height: 900 }, locale: 'en-US', colorScheme,
          isMobile: width < 600, hasTouch: width < 600,
        });
        page.setDefaultTimeout(12000);
        const reads = [], pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        page.on('request', request => {
          if (new URL(request.url()).pathname === '/api/view') {
            reads.push({ ...request.postDataJSON(), readClass: request.headers()['x-aim-read-class'] });
          }
        });
        const { overview, dated } = await openHome(page, origin, look, seed.home, reads);
        const undated = overview.locator('[data-section="Findings"] .wiki-comment-deadline');
        await undated.getByRole('button', { name: 'No date to comment yet', exact: true }).waitFor();
        await undated.getByText('The survey desk welcomes early notes.', { exact: true }).waitFor();
        await dated.getByText(datedWords, { exact: true }).waitFor();
        assert.equal(await dated.evaluate(node => node.parentElement.lastElementChild === node), true);
        assert.ok(reads.some(read => read.name === 'knowledge_page' && read.readClass === 'background' &&
          read.args.page_id === seed.home && read.args.section === 'Findings' && read.args.cursor));
        assert.equal(await dated.getByRole('heading', { name: 'Your say' }).evaluate(node =>
          getComputedStyle(node).textTransform), 'uppercase');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        const title = dated.getByRole('button', { name: label, exact: true });
        assert.equal(await title.evaluate(node => getComputedStyle(node).fontSize), '17px');
        assert.ok((await title.boundingBox()).height >= 44);
        for (const element of [title, dated.getByRole('heading'), dated.getByText(datedWords)]) {
          assert.ok(await contrast(element) >= 4.5, `${engine} ${width} ${look} ${colorScheme}`);
        }
        if (width === 1280) {
          await title.hover();
          assert.ok(await contrast(title) >= 4.5, `${engine} ${look} ${colorScheme} hover`);
        }
        if (colorScheme === 'dark') {
          await dated.locator('..').screenshot({ path: join(output, `${engine}-${width}-${look}.png`) });
        }
        assert.deepEqual(pageErrors, []);
        if (width === 1280 && look === 'black' && colorScheme === 'dark') active = { page, overview, dated, pageErrors };
        else await page.close();
      }
    }
  }

  const { page, overview, dated, pageErrors } = active;
  const title = dated.getByRole('button', { name: label, exact: true });
  await title.scrollIntoViewIfNeeded();
  const hit = await title.boundingBox();
  const refresh = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/view' && response.request().postDataJSON().name === 'knowledge_research');
  await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await page.mouse.down();
  try {
    await control({ method: 'wiki_comment_deadline_change', operation: '1151-home-past',
      page: seed.home, fact: seed.dated, date: past });
    await refresh;
    assert.ok(await title.isVisible());
  } finally { await page.mouse.up(); }

  const card = page.locator('.wiki-fact-card-host[open]');
  await card.getByText(datedWords, { exact: true }).first().waitFor();
  await card.getByRole('button', { name: 'Close', exact: true }).click();
  await dated.waitFor({ state: 'hidden' });
  await overview.locator('[data-section="Dates"] .wiki-timeline').getByRole('button', { name: datedWords, exact: true }).waitFor();

  await page.locator('.wiki-contents-list').getByRole('button', { name: 'Tidal flow' }).click();
  const ordinary = page.locator('.wiki-page-body > .wiki-comment-deadline');
  await ordinary.getByRole('button', { name: label, exact: true }).waitFor();
  await ordinary.getByText(ordinaryWords, { exact: true }).waitFor();
  assert.equal(await ordinary.getByRole('heading', { name: 'Your say' }).count(), 0);
  assert.ok(await ordinary.evaluate(node => node.previousElementSibling.id === 'wiki-section-facts'));
  const pageTitle = ordinary.getByRole('button', { name: label, exact: true });
  await pageTitle.scrollIntoViewIfNeeded();
  const pageHit = await pageTitle.boundingBox();
  const timeline = page.locator('.wiki-page-body .wiki-timeline');
  const more = timeline.getByRole('button', { name: 'A later tide measurement is ready.', exact: true });
  const rowsRead = page.waitForResponse(async response => {
    if (new URL(response.url()).pathname !== '/api/view') return false;
    const { name, args } = response.request().postDataJSON();
    if (name !== 'knowledge_page_view' || args.page_id !== seed.concept || args.section !== 'Dates') return false;
    const answer = await response.json().catch(() => ({}));
    return answer.items?.some(item => item.words === 'A later tide measurement is ready.');
  });
  await page.mouse.move(pageHit.x + pageHit.width / 2, pageHit.y + pageHit.height / 2);
  await page.mouse.down();
  try {
    await control({ method: 'wiki_comment_deadline_add', page: seed.concept, date: future });
    await rowsRead;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await more.isVisible(), false);
  } finally { await page.mouse.up(); }
  await card.getByText(ordinaryWords, { exact: true }).first().waitFor();
  await card.getByRole('button', { name: 'Close', exact: true }).click();
  await more.waitFor();
  await control({ method: 'wiki_comment_deadline_change', operation: '1151-page-undated',
    page: seed.concept, fact: seed.ordinary, date: null });
  await ordinary.getByRole('button', { name: 'No date to comment yet', exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);
  console.log('Checked both Wiki surfaces, the bounded follow-up read, expiry on the timeline, a held native press, 44px controls, and palette contrast.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  if (errors()) process.stderr.write(errors());
  assert.equal(status.code, 0, JSON.stringify(status));
}
