import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness',
  '--live', '--wiki-research-sections-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, reads: [], pageErrors: [], appearances: [] };
let browser;

function appearance(list) {
  return list.locator('.wiki-record-list-title, .wiki-record-list-chip, .wiki-record-list-detail, .wiki-record-list-disputed')
    .evaluateAll(elements => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const paint = color => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
          const channel = value / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      };
      return elements.map(element => {
        const style = getComputedStyle(element);
        paint(style.getPropertyValue('--knowledge-paper').trim());
        paint(getComputedStyle(element.closest('button')).backgroundColor);
        const background = paint(style.backgroundColor);
        const foreground = paint(style.color);
        return { text: element.textContent, contrast: (Math.max(background, foreground) + .05) /
          (Math.min(background, foreground) + .05) };
      });
    });
}

try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_sections_setup', records: true, list_sample: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true, colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/view') return;
    const view = request.postDataJSON();
    if (view.name.startsWith('knowledge')) report.reads.push(view);
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(report.reads, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  assert.equal(report.reads.some(view => view.name === 'knowledge_page_view'), false);
  await page.getByRole('button', { name: 'Tidal ecology Learns', exact: true }).click();
  const frame = page.locator('.wiki-page-frame');
  const sites = frame.locator('.research-home-sections [data-section="Sites"]');
  const list = sites.locator('.wiki-record-list');
  const marsh = list.getByRole('button', { name: /^Marsh trail/ });
  await marsh.getByText('Field notes · Dry at ebb', { exact: true }).waitFor();
  assert.equal(await marsh.locator('.wiki-record-list-disputed').count(), 2);
  const announcedDisputes = await marsh.ariaSnapshot();
  assert.match(announcedDisputes, /Disputed:\s*The depth chart still says 60 cm\./);
  assert.match(announcedDisputes, /Disputed:\s*The old sign says the trail is closed\./);
  assert.equal(await marsh.getByText('The depth chart still says 60 cm.').isVisible(), true);
  assert.equal(await marsh.getByText('The old sign says the trail is closed.').isVisible(), true);
  assert.equal(await list.locator('.wiki-record-list-pin').count(), 0);
  assert.equal(await list.evaluate(node => getComputedStyle(node).maxInlineSize), '610px');
  assert.deepEqual((await list.locator('.wiki-record-list-chip').allTextContents()).sort(),
    ['Being built', 'Closed', 'Open', 'Planned', 'Proposed', 'Waiting for sample']);

  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    for (const look of ['Black', 'Paper']) {
      await page.getByRole('button', { name: look, exact: true }).click();
      await list.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      const rest = await appearance(list);
      const hover = [];
      for (const row of await list.getByRole('button').all()) {
        await row.hover();
        assert.ok(await row.evaluate(button => button.matches(':hover')));
        hover.push(...await appearance(row));
      }
      for (const measurement of [...rest, ...hover]) {
        assert.ok(measurement.contrast >= 4.5, JSON.stringify({ look, colorScheme, ...measurement }));
      }
      report.appearances.push({ look, colorScheme, rest, hover });
      await page.mouse.move(0, 0);
      await page.screenshot({ path: join(output, `desktop-${look}-${colorScheme}.png`) });
    }
  }
  await page.getByRole('button', { name: 'Black', exact: true }).click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await list.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `phone-${width}.png`) });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.ok(await list.evaluate(node => node.scrollWidth <= node.clientWidth));
    for (const row of await list.getByRole('button').all()) {
      assert.ok((await row.boundingBox()).height >= 44);
    }
    const long = list.getByRole('button', { name: /^The north breakwater/ });
    const title = await long.locator('.wiki-record-list-title').boundingBox();
    const chip = await long.locator('.wiki-record-list-chip').boundingBox();
    assert.ok(title.height > 30 && title.x + title.width <= chip.x);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  const pier = list.getByRole('button', { name: /^North Pier/ });
  const card = frame.locator('.wiki-fact-card-host .knowledge-card');
  await pier.click();
  await card.getByText('Waiting for sample', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Close' }).click();
  assert.ok(await pier.evaluate(row => row === document.activeElement));
  const pressed = await pier.elementHandle();
  await pressed.evaluate(row => row.addEventListener('click', () => { row.dataset.activated = 'true'; }, { once: true }));
  const bounds = await pressed.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  const refresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
    response.request().postDataJSON().name === 'knowledge_wiki_sections' &&
    response.request().postDataJSON().args.overview === true);
  assert.equal((await control({ method: 'wiki_research_sections_update_site', site: seeded.site_status })).status, 'committed');
  await (await refresh).finished();
  assert.ok(await pressed.evaluate(row => row.isConnected && row.textContent.includes('Waiting for sample')));
  await page.mouse.up();
  assert.equal(await pressed.getAttribute('data-activated'), 'true');
  await pier.getByText('Ready for survey', { exact: true }).waitFor();
  if (await card.isVisible()) await card.getByRole('button', { name: 'Close' }).click();

  await frame.getByRole('button', { name: 'All facts and notes on this page ›' }).click();
  const section = name => frame.getByRole('tab', { name, exact: true }).click();
  await section('Sites');
  await frame.getByRole('table').waitFor();
  const saveLayout = async (layout, ready) => {
    const gear = frame.getByRole('button', { name: 'View settings' });
    await gear.click();
    await frame.getByRole('button', { name: 'Edit view…' }).click();
    await frame.getByRole('combobox', { name: 'Layout' }).selectOption(layout);
    await frame.getByRole('button', { name: 'Save view' }).click();
    await ready.waitFor();
    await gear.press('Escape');
  };
  const fullList = frame.locator('.wiki-record-list');
  await saveLayout('list', fullList);
  await saveLayout('table', frame.getByRole('table'));
  await section('Methods');
  await frame.getByRole('table').waitFor();
  await saveLayout('list', fullList);
  assert.equal(await fullList.locator('.wiki-record-list-chip').count(), 0);
  await section('Sites');
  await saveLayout('list', fullList);
  const target = fullList.locator(`[data-page-id="${seeded.row_page}"]`);
  await target.click();
  await frame.locator('.wiki-contents-row[aria-current=page] .wiki-contents-name').getByText('Marsh trail').waitFor();
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
