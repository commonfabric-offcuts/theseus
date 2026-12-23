import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

// Run from either checkout. --control records the original board for the All comparison.
const [engine, output, baseline] = process.argv.slice(2);
assert.ok(engine === 'chromium' || engine === 'webkit');
const { [engine]: launcher } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE).href);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(output, 'fixture-cleanup.json')]);
const { control, exit, errors } = fixtureControl(child);
const workspace = 'tabs-board', other = 'tabs-other';
const names = { now: 'Work now', next: 'Queued next', later: 'Save for later', candidates: 'Ideas to consider' };
const matrix = [1440, 390].flatMap(width => ['paper', 'black'].map(look => ({ width, look, key: `${width}-${look}` })));
const report = { cells: {}, failures: [], navigationCancellations: {} };
let browser;
let serial = 0;
const board = id => `/?pipeline=${id}`;

async function write(kind, id, args, target = { workspace_id: id }) {
  const receipt = await control({ method: 'pipeline', kind: `pipeline.${kind}`, workspace_id: id, target, args,
    operation_id: `pipeline-tabs-${++serial}` });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error ?? {}));
  return receipt.result;
}

const add = (section, title, candidate_group) => write('item_add', workspace, {
  section, title, ...(candidate_group && { candidate_group }), sources: [{ note: 'Isolated section tabs check' }],
});

const row = number => `[data-key="item:${number}"]`;
const tab = name => `#pl-tab-${name}`;
const selected = page => page.locator('.pl-section-tab[aria-selected=true]').getAttribute('id');
const boardSections = page => page.locator('#pipeline-page .pl-section').evaluateAll(sections => sections
  .filter(section => section.getClientRects().length)
  .map(section => ({ label: section.getAttribute('aria-label'),
    rows: [...section.querySelectorAll('.pl-row')].map(item => item.dataset.number),
    groups: [...section.querySelectorAll('.pl-group>summary')].map(group => group.textContent) })));

try {
  const { origin } = await control({ method: 'ready' });
  for (const id of [workspace, other]) {
    await control({ method: 'light_outcome', outcome: id, title: id });
    await write('configure', id, { enabled: true, section_words: names });
  }
  const active = (await add('now', 'Already active')).number;
  const movable = (await add('next', 'Move this queued work')).number;
  const link = (await add('candidates', 'Candidate to reveal', 'Ideas')).number;
  for (let n = 0; n < 16; n += 1) await add('candidates', `Long candidate ${n + 1}`, 'Investigate');
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const controlCells = baseline && baseline !== '--control'
    ? JSON.parse(await readFile(baseline, 'utf8')).cells : null;
  for (const { width, look, key } of matrix) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'black' ? 'dark' : 'light' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(9500);
    const pageErrors = [];
    const navigationCancellations = report.navigationCancellations[key] = [];
    const viewUrl = `${origin}/api/view`;
    const cancelledRead = new Set([
      `Fetch API cannot load ${viewUrl} due to access control checks.`,
      `/${new URL(viewUrl).host}/api/view due to access control checks.`,
    ]);
    let changingDocument = false;
    page.on('pageerror', error => {
      if (engine === 'webkit' && changingDocument && cancelledRead.has(error.message)) {
        navigationCancellations.push(error.message);
      } else pageErrors.push(error.message);
    });
    const arrive = async navigate => {
      changingDocument = true;
      try {
        await navigate();
        await page.locator('body[data-ready=true]').waitFor();
      } finally { changingDocument = false; }
    };
    const open = url => arrive(() => page.goto(url));
    const returnToBoard = number => arrive(async () => {
      await page.locator('#pipeline-page').getByRole('link', { name: /^←/ }).click();
      await page.waitForURL(url => url.hash === `#pipeline-item-${number}`);
    });
    const pick = name => phone ? page.locator(tab(name)).tap() : page.locator(tab(name)).click();
    const checkSelected = async name => assert.equal(await selected(page), `pl-tab-${name}`);
    const checks = [];
    try {
      await open(origin + board(workspace));
      if (baseline === '--control') {
        report.cells[key] = await boardSections(page);
        continue;
      }

      await checkSelected('now');
      assert.deepEqual(await page.locator('.pl-section-tab').evaluateAll(tabs => tabs.map(button =>
        [button.childNodes[0].textContent, button.querySelector('span')?.textContent ?? null])),
      [[names.now, '1'], [names.next, '1'], [names.later, '0'], [names.candidates, '17'], ['All', null]]);
      assert.equal(await page.locator('#pl-panel-now').getAttribute('aria-labelledby'), 'pl-tab-now');
      assert.equal(await page.locator('.pl-section-tab[tabindex="0"]').count(), 1);
      assert.equal(await page.locator(row(active)).isVisible(), true);
      assert.equal(await page.locator(row(movable)).isVisible(), false);
      checks.push('default, renamed labels, grouped counts and ARIA');

      await pick('all');
      assert.deepEqual(await boardSections(page), controlCells[key], 'All retains the original sections and their rows');
      checks.push('All matches the serving board');
      await pick('candidates');
      await page.locator('#pl-panel-candidates summary').filter({ hasText: 'Investigate' }).click();
      await page.locator(row(link + 12)).scrollIntoViewIfNeeded();
      const sticky = await page.locator('.pl-section-tabs').evaluate(strip => ({
        position: getComputedStyle(strip).position, top: strip.getBoundingClientRect().top,
        tallEnough: [...strip.querySelectorAll('button')].every(button => button.getBoundingClientRect().height >= (matchMedia('(pointer:coarse)').matches ? 44 : 36)),
      }));
      assert.equal(sticky.position, 'sticky');
      assert.ok(Math.abs(sticky.top) < 2, JSON.stringify(sticky));
      assert.equal(sticky.tallEnough, true);
      await page.screenshot({ path: join(output, `${key}-sticky.png`) });
      if (phone) {
        const strip = page.locator('.pl-tab-list');
        await strip.evaluate(node => { node.scrollLeft = 0; });
        await page.locator('.pl-tab-list.pl-tab-fade').waitFor({ state: 'attached' });
        assert.ok(await strip.evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).maskImage !== 'none'));
        await page.screenshot({ path: join(output, `${key}-phone-fade.png`) });
        await pick('all');
        const visible = await strip.evaluate(node => {
          const edge = node.getBoundingClientRect(), button = node.querySelector('[aria-selected=true]').getBoundingClientRect();
          return node.scrollLeft > 0 && button.left >= edge.left - 1 && button.right <= edge.right + 1;
        });
        assert.equal(visible, true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      }
      checks.push('sticky strip and narrow scrolling');

      await pick('later');
      assert.match(await page.locator('#pl-panel-later').innerText(), /No items/);
      await arrive(() => page.reload());
      await checkSelected('later');
      await open(origin + board(other));
      await checkSelected('now');
      await pick('next');
      await open(origin + board(workspace));
      await checkSelected('later');
      checks.push('empty selection and per-outcome reload persistence');

      await pick('next');
      await page.locator(`${row(movable)} .pl-steer`).click();
      await page.getByRole('menuitem', { name: `Move to ${names.now}` }).click();
      await page.locator('#pl-tab-next .pl-tab-count').filter({ hasText: /^0$/ }).waitFor();
      await page.locator('#pl-tab-now .pl-tab-count').filter({ hasText: /^2$/ }).waitFor();
      await page.locator(`[hidden] ${row(movable)}`).waitFor({ state: 'attached' });
      await checkSelected('next');
      assert.equal(await page.locator(row(movable)).isVisible(), false);

      const threshold = (name, count) => page.locator(`#pl-tab-${name} .pl-tab-count`).filter({ hasText: new RegExp(`^${count}$`) }).waitFor();
      const moveOutsidePage = section => write('item_move', workspace, { section }, { workspace_id: workspace, number: movable });
      await moveOutsidePage('next');
      await threshold('next', 1);
      await page.locator(`${row(movable)} .pl-title`).focus();
      await moveOutsidePage('now');
      await threshold('next', 0);
      await page.locator('#pl-tab-next:focus').waitFor();
      checks.push('moves update counts and keep the selected tab and usable focus');

      await moveOutsidePage('next');
      await open(origin + `${board(workspace)}&item=${movable}`);
      await returnToBoard(movable);
      await checkSelected('next');
      await page.locator(`${row(movable)} .pl-title:focus`).waitFor();
      await pick('later');
      await arrive(() => page.reload());
      await checkSelected('later');
      assert.match(await page.locator('#pl-panel-later').innerText(), /No items/);
      assert.equal(new URL(page.url()).hash, '');
      checks.push('an explicit empty Later choice survives reload after returning from a Next item');

      await open(origin + `${board(workspace)}&item=${link}`);
      assert.match(await page.locator('#topic-title').innerText(), /Candidate to reveal/);
      await returnToBoard(link);
      await checkSelected('candidates');
      assert.equal(await page.locator(row(link)).isVisible(), true);
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Candidate to reveal');

      await moveOutsidePage('later');
      await threshold('later', 1);
      await page.locator(`${row(link)} .pl-title:focus`).waitFor();
      assert.equal(await page.locator(row(link)).isVisible(), true, 'a live repaint keeps the revealed group open');

      await pick('now');
      await page.evaluate(number => {
        history.replaceState(history.state, '', location.pathname + location.search);
        location.hash = `pipeline-item-${number}`;
      }, link);
      await page.locator(`${row(link)} .pl-title:focus`).waitFor();
      await checkSelected('candidates');

      await pick('now');
      const nativeFind = await page.locator('#pl-panel-candidates').evaluate(panel => 'onbeforematch' in panel);
      if (nativeFind) {
        const found = await page.evaluate(() => window.find('Long candidate 12', false, false, true));
        assert.equal(found, true, 'browser Find can discover text in the hidden section');
        // window.find queries text but does not dispatch beforematch in Chrome.
        // A link to a hidden-until-found element exercises the browser's reveal event.
        await page.evaluate(() => { location.hash = 'pl-panel-candidates'; });
        await page.locator('#pl-tab-candidates[aria-selected=true]').waitFor();
      }
      checks.push('item URLs, focus return, live refresh, hash links and supported browser Find');

      await pick('now');
      await page.locator('.pl-section-tab[tabindex="0"]').focus();
      await page.keyboard.press('ArrowRight');
      await checkSelected('now');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'pl-tab-next');
      assert.equal(await page.locator(tab('next')).evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
      await page.keyboard.press('Enter');
      await checkSelected('next');
      await page.keyboard.press('End');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'pl-tab-all');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'pl-tab-candidates');
      await page.keyboard.press('Home');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'pl-tab-now');
      await page.keyboard.press('Space');
      await checkSelected('now');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('.pl-tab-list'))), false);
      checks.push('keyboard focus, activation, focus ring, and tab stop');
      assert.deepEqual(pageErrors, []);
    } catch (error) {
      console.error(`${engine} ${key}: ${error.message}`);
      report.failures.push({ key, error: error.stack, pageErrors });
      await page.screenshot({ path: join(output, `${key}-failed.png`) }).catch(() => {});
    } finally {
      if (baseline !== '--control') {
        report.cells[key] = checks;
        await write('item_move', workspace, { section: 'next' }, { workspace_id: workspace, number: movable });
      }
      await context.close();
    }
  }
} finally {
  try { await browser?.close(); }
  finally {
    child.stdin.end();
    report.fixture = await exit;
    report.fixtureErrors = errors();
    await writeFile(join(output, 'observations.json'), JSON.stringify(report, null, 2));
  }
}
assert.equal(report.fixture.code, 0);
assert.deepEqual(report.failures, []);
assert.equal(Object.keys(report.cells).length, 4);
if (baseline !== '--control') assert.ok(Object.values(report.cells).every(checks => checks.length === 8));
console.log(JSON.stringify({ engine, checks: baseline === '--control' ? 'control board' : 32, fixture: report.fixture }));
