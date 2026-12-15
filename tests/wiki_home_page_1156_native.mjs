import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const width = Number(process.env.W ?? 1280);
const look = process.env.LOOK ?? 'black';
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const pageErrors = [];
const findings = Array.from({ length: 7 }, (_, index) => `Home finding number ${index + 1}.`);
const pageReads = new Set(['knowledge_wiki_sections', 'knowledge_page', 'knowledge_page_note_facts',
  'knowledge_page_dossiers', 'knowledge_page_linked_from', 'knowledge_page_mentions_in']);

async function appearance(button) {
  return button.evaluate(element => {
    const style = getComputedStyle(element);
    const surface = getComputedStyle(element.closest('.wiki-page-frame')).backgroundColor;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const luminance = () => {
      const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => {
        const value = channel / 255;
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      });
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    for (const color of [surface, style.backgroundColor]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const background = luminance();
    context.fillStyle = style.color;
    context.fillRect(0, 0, 1, 1);
    const foreground = luminance();
    const contrast = (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05);
    return { contrast, height: element.getBoundingClientRect().height };
  });
}

let browser, page;
try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_home_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({
    viewport: { width, height: 900 }, hasTouch: width < 600, isMobile: width < 600,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce',
  });
  const openOverview = async (reads = []) => {
    const tab = await context.newPage();
    tab.setDefaultTimeout(12000);
    tab.on('pageerror', error => pageErrors.push(error.message));
    tab.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
    });
    await tab.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
    await tab.goto(origin + '/?topic=t1');
    await tab.locator('body[data-ready=true]').waitFor();
    await tab.getByRole('tab', { name: /^Knowledge/ }).click();
    const panel = tab.locator('#topic-knowledge');
    await panel.getByRole('button', { name: 'Tidal ecology Learns', exact: true }).click();
    await panel.locator('.research-home').getByRole('heading', { name: 'Open questions', exact: true }).waitFor();
    return { tab, panel };
  };
  const reads = [];
  const { tab, panel } = await openOverview(reads);
  page = tab;
  const body = panel.locator('.wiki-page-body');
  const homeRow = panel.locator('.wiki-contents-row').filter({
    has: page.locator('.wiki-contents-name').filter({ hasText: /^Tidal ecology$/ }),
  });
  assert.equal(await homeRow.count(), 1);
  assert.equal(await panel.locator('.wiki-contents-name').getByText('Home', { exact: true }).count(), 0);
  const shown = body.locator('.research-home-sections');
  for (const words of findings) await shown.getByRole('button', { name: words, exact: true }).waitFor();
  const activeOverviewRead = call => (call.name === 'knowledge_wiki_sections' && call.args.overview) ||
    (call.name === 'knowledge_page' && call.args.section === 'Research findings');
  const fullPageReads = call => pageReads.has(call.name) && !activeOverviewRead(call);
  assert.deepEqual(reads.filter(fullPageReads), [], 'no full-page or Notes reads before pressing');
  const before = reads.map(call => call.name);
  await writeFile(join(output, 'before-press.json'), JSON.stringify(before, null, 2) + '\n');

  const button = body.getByRole('button', { name: 'All facts and notes on this page ›', exact: true });
  await button.waitFor();
  const rest = await appearance(button);
  await button.hover();
  const hover = await appearance(button);
  await button.focus();
  const focus = await appearance(button);
  for (const state of [rest, hover, focus]) assert.ok(state.contrast >= 4.5, JSON.stringify(state));
  if (width === 390) assert.ok(rest.height >= 44, JSON.stringify(rest));
  await page.screenshot({ path: join(output, 'research-home.png') });
  assert.deepEqual(reads.filter(fullPageReads), []);
  if (width < 600) await button.tap();
  else await button.click();

  const selected = body.getByRole('tab', { name: 'Research findings', exact: true });
  const expectFindings = async () => {
    assert.equal(await selected.getAttribute('aria-selected'), 'true');
    for (const words of findings) await body.getByRole('button', { name: words, exact: true }).waitFor();
  };
  await selected.waitFor();
  await expectFindings();
  assert.ok(reads.some(call => call.name === 'knowledge_wiki_sections' && call.args.page_id === seeded.home));
  assert.equal(await homeRow.getAttribute('aria-current'), 'page');
  await page.screenshot({ path: join(output, 'home-page.png') });

  const other = await openOverview();
  const refreshed = page.waitForResponse(response => {
    if (new URL(response.url()).pathname !== '/api/view') return false;
    const { name, args } = response.request().postDataJSON();
    return name === 'knowledge_wiki_sections' && args.page_id === seeded.home;
  });
  await other.panel.locator(`li[data-question-id="${seeded.frontier['Was the old marker moved?']}"]`)
    .getByRole('button', { name: 'Drop', exact: true }).click();
  await (await refreshed).finished();
  await expectFindings();
  assert.equal(await body.locator('.research-home').count(), 0);

  const fields = body.getByRole('button', { name: 'Fields', exact: true });
  await fields.click();
  for (const words of findings) {
    await body.locator('.wiki-section-fields').getByRole('button', { name: words, exact: true }).waitFor();
  }
  const notes = body.getByRole('tab', { name: 'Notes', exact: true });
  await notes.click();
  await body.locator('.wiki-notes-editor').getByText('Survey the estuary again in autumn.', { exact: true }).waitFor();
  assert.equal(await notes.getAttribute('aria-selected'), 'true');
  await homeRow.click();
  await button.waitFor();
  await button.click();
  await selected.waitFor();
  await expectFindings();

  if (width === 1280 && look === 'black') {
    await homeRow.click();
    await button.waitFor();
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'knowledge_research' || args.wiki_id !== seeded.wiki) return route.continue();
      return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'The wiki is no longer readable.' } } });
    });
    await other.panel.locator(`li[data-question-id="${seeded.frontier['How did salinity change?']}"]`)
      .getByRole('button', { name: 'Drop', exact: true }).click();
    await body.getByText('This Research Home is no longer available.', { exact: true }).waitFor();
    assert.equal(await button.isVisible(), false, 'a refused refresh clears the old Home button');
  }
  await other.tab.close();
  assert.deepEqual(pageErrors, []);
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, width, look, before, rest, hover, focus }, null, 2) + '\n');
  console.log(`${engine} ${width} ${look}: 7 facts, Fields, Notes, live refresh, return link, contrast and pre-press reads passed.`);
} catch (error) {
  console.error(errors());
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
