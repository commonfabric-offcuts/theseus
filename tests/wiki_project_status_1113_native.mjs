import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

function contrast(first, second) {
  const luminance = rgb => rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }).reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const levels = [luminance(first), luminance(second)];
  return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
}

const engine = process.env.AIM_ENGINE ?? 'chromium';
const width = Number(process.env.W ?? 1280);
const look = process.env.LOOK ?? 'black';
const scheme = process.env.AIM_SCHEME ?? (look === 'black' ? 'dark' : 'light');
const touch = width === 390;
const previews = process.argv[2];
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_frame_setup', project_status: true });
  const writeStatus = async (key, words, page = seeded.project_page) => {
    const result = await control({ method: 'wiki_frame_project_status', key: '1113-' + key, words, page });
    assert.equal(result.status, 'committed');
  };
  await writeStatus('initial', 'In progress · about 60% done');
  await writeStatus('plant', 'Thriving at 80%', seeded.plant_page);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({
    viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch, colorScheme: scheme,
  });
  page.setDefaultTimeout(10000);
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  const press = control => touch ? control.tap() : control.click();
  const sectionReads = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/view') return;
    const view = request.postDataJSON();
    if (view.name === 'knowledge_wiki_sections') sectionReads.push(view.args.page_id);
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await press(page.getByRole('tab', { name: /^Knowledge/ }));
  await press(page.getByRole('button', { name: 'Harbor Field Guide Learns', exact: true }));
  const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
  const project = rail.locator('.wiki-contents-row').filter({ hasText: seeded.project_name });
  await project.waitFor();
  assert.deepEqual(sectionReads, []);
  await press(project);
  const header = page.locator('.wiki-page-header');
  const status = header.locator('.wiki-project-status-button');
  const progress = header.getByRole('progressbar', { name: 'Project progress' });
  await status.filter({ hasText: 'In progress · about 60% done' }).waitFor();
  assert.equal(await header.locator('.wiki-page-subtitle:not([hidden])').count(), 0);
  assert.equal(await status.locator('strong').textContent(), 'In progress');
  assert.equal(await progress.getAttribute('aria-valuenow'), '60');
  assert.equal(await progress.getAttribute('aria-valuetext'), 'About 60% done');
  const bar = await progress.boundingBox();
  assert.equal(bar.width, 160);
  assert.equal(bar.height, 6);
  const label = await status.locator('strong').boundingBox();
  if (touch) assert.ok(bar.y >= label.y + label.height, 'the phone bar sits below the status');
  else assert.ok(bar.x > label.x + label.width && bar.y >= label.y &&
    bar.y < label.y + label.height, 'the desktop bar sits beside the status');
  const palette = () => header.evaluate(node => {
    const canvas = document.createElement('canvas').getContext('2d');
    const status = node.querySelector('.wiki-project-status-button');
    const progress = node.querySelector('.wiki-project-progress');
    const paper = getComputedStyle(node.closest('.wiki-page-frame')).backgroundColor;
    const rgb = value => {
      for (const color of [paper, value]) {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      }
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    return [getComputedStyle(status.querySelector('strong')).color, getComputedStyle(status).color,
      getComputedStyle(status).backgroundColor, getComputedStyle(progress.firstElementChild).backgroundColor,
      getComputedStyle(progress).backgroundColor].map(rgb);
  });
  const [ink, muted, surface, fill, track] = await palette();
  assert.ok(contrast(ink, surface) >= 4.5, 'the status has at least 4.5 to 1 contrast');
  assert.ok(contrast(muted, surface) >= 4.5, 'the progress words have at least 4.5 to 1 contrast');
  assert.ok(contrast(fill, track) >= 3, 'the non-text bar has at least 3 to 1 contrast');
  if (touch) assert.ok((await status.boundingBox()).height >= 44);
  assert.ok(sectionReads.includes(seeded.project_page));
  if (previews) {
    await mkdir(previews, { recursive: true });
    await header.screenshot({ path: join(previews, `project-status-${engine}-${width}-${look}.png`) });
  }

  if (touch) await press(status);
  else {
    await status.hover();
    const [hoverInk, hoverMuted, hoverSurface] = await palette();
    assert.ok(contrast(hoverInk, hoverSurface) >= 4.5 && contrast(hoverMuted, hoverSurface) >= 4.5,
      'both text colors have at least 4.5 to 1 contrast on hover');
    const bounds = await status.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    try {
      const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
        response.request().postDataJSON()?.name === 'knowledge_wiki_sections');
      await writeStatus('refresh', 'In progress · about 60% complete');
      await refresh;
    } finally {
      await page.mouse.up();
    }
  }
  const fact = page.getByRole('dialog', { name: 'Fact card' });
  await fact.getByText('Pier progress report', { exact: true }).waitFor();
  await press(fact.getByRole('button', { name: 'Close', exact: true }));

  for (const [key, words, percent] of [
    ['plain', '60%', 60],
    ['decimal', 'About 0.5% done', 0.5],
    ['no-percent', 'Planning', null],
    ['two-percentages', '30% now · 70% next', null],
    ['dash-range', 'About 40–60% done', null],
    ['word-range', 'About 40 to 60% done', null],
    ['grouped-number', 'About 1\u202f050% of target', null],
    ['out-of-range', 'About 101% done', null],
    ['negative', 'About −1% done', null],
    ['lower-end', '0%', 0],
    ['upper-end', '100%', 100],
  ]) {
    await writeStatus(key, words);
    await status.filter({ hasText: words }).waitFor();
    if (percent === null) assert.equal(await progress.count(), 0, words);
    else assert.equal(await progress.getAttribute('aria-valuenow'), String(percent));
  }
  await press(rail.locator('.wiki-contents-row').filter({ hasText: 'Harbor grass' }));
  await header.getByRole('heading', { name: 'Harbor grass', exact: true }).waitFor();
  await status.waitFor({ state: 'detached' });
  assert.equal(await progress.count(), 0);
  console.log(`${engine} ${width} ${look} on ${scheme}: Project status, sourced fact card, and progress bounds passed.`);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  if (errors()) process.stderr.write(errors());
}
