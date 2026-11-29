import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const cases = [];
let browser;

async function geometry(page, surface) {
  return page.evaluate(surface => {
    const root = document.scrollingElement;
    const width = document.documentElement.clientWidth;
    const measure = node => {
      const { left, right } = node.getBoundingClientRect();
      return { left, right, width: node.clientWidth, scrollWidth: node.scrollWidth };
    };
    const originalScroll = root.scrollLeft;
    root.scrollLeft = width;
    const sideways = root.scrollLeft;
    root.scrollLeft = originalScroll;
    const menu = document.querySelector('.notebook-palette');
    const footer = document.querySelector('#main > .rail-foot');
    return {
      width, sideways, root: measure(root), surface: measure(document.querySelector(surface)),
      menu: menu && measure(menu),
      switches: surface === '#deck-page' && footer ? [...footer.querySelectorAll('.look-switch button')]
        .filter(button => button.getClientRects().length).map(measure) : [],
    };
  }, surface);
}

function assertFits(measured, label) {
  const detail = label + ' ' + JSON.stringify(measured);
  assert.equal(measured.sideways, 0, detail);
  for (const box of [measured.root, measured.surface, measured.menu, ...measured.switches].filter(Boolean)) {
    assert.ok(box.left >= -1 && box.right <= measured.width + 1, detail);
    assert.ok(box.scrollWidth <= box.width + 1, detail);
  }
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const item = 'notebook-viewport';
  const marker = 'TrailMarkerWithoutSeparators'.repeat(10);
  const body = '## Coast trail\n\n' + marker + '\n\n| Marker | Count |\n| --- | --- |\n| ' + marker + ' | 12 |\n\n## Estuary\n\nCompare the rock pools.';
  const created = await control({ method: 'agent_page', operation_id: 'create-' + item, item_id: item,
    topic_id: 't1', title: 'Coastal survey notes for the shoreline and the estuary', body });
  assert.equal(created.status, 'committed');
  const source = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: item } });
  const sheetRoute = '/?topic=t1&page=' + item;
  const surfaces = [
    { name: 'deck', route: '/?cards=' + item, selector: '#deck-page', ready: '#deck-page .deck-card',
      menuButton: '#deck-page .notebook-menu' },
    { name: 'sheet', route: sheetRoute, selector: '#notebook-sheet-dialog[open] .notebook-sheet-page',
      ready: '#notebook-sheet-dialog[open] .deck-card',
      menuButton: '.notebook-sheet .notebook-menu' },
    { name: 'reader', route: sheetRoute + '&revision=' + source.source_ref.revision, selector: '#reader[open] #source-body',
      ready: '#reader[open] #source-body', menuButton: '#reader-menu' },
  ];
  for (const engine of ['webkit', 'chromium']) {
    browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    for (const width of [320, 375, 390, 1280]) for (const colorScheme of ['light', 'dark']) {
      const phone = width < 760;
      const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, colorScheme });
      try {
        if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        for (const surface of surfaces) {
          const label = `${engine} ${width} ${colorScheme} ${surface.name}`;
          await page.goto(origin + surface.route);
          await page.locator(surface.ready).first().waitFor();
          const menuButton = page.locator(surface.menuButton);
          const menu = page.getByRole('menu', { name: 'This page' });
          const closed = await geometry(page, surface.selector);
          if (phone) await menuButton.tap();
          else await menuButton.click();
          await menu.waitFor();
          const open = await geometry(page, surface.selector);
          cases.push({ engine, width, colorScheme, surface: surface.name, closed, open });
          assert.equal(closed.width, width, label);
          assert.equal(open.width, width, label);
          assert.ok(open.menu, label);
          if (surface.name === 'deck') assert.ok(closed.switches.length >= 10, label);
          assertFits(closed, label + ' closed');
          assertFits(open, label + ' with menu');
          if (engine === 'chromium' && surface.name === 'deck' && [390, 1280].includes(width)) {
            const device = phone ? 'phone' : 'laptop';
            await page.screenshot({ path: join(output, `${device}-${colorScheme}.png`), animations: 'disabled' });
          }
        }
      } finally {
        await context.close();
      }
    }
    await browser.close();
    browser = null;
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify({ cases, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
