import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', [
  '-B', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--wiki-links-fixture', '--migrate-wiki-stars',
]);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

async function contrast(locator) {
  return locator.evaluate(element => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const pixels = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const paint = value => { ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); };
    const chain = [];
    for (let node = element; node; node = node.parentElement) chain.unshift(node);
    paint(getComputedStyle(document.documentElement).colorScheme === 'dark' ? '#000' : '#fff');
    for (const node of chain) paint(getComputedStyle(node).backgroundColor);
    const back = pixels();
    paint(getComputedStyle(element).color);
    const luminance = color => color.map(x => x / 255)
      .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], .05);
    const front = pixels();
    return Math.max(luminance(front), luminance(back)) / Math.min(luminance(front), luminance(back));
  });
}

try {
  const { origin } = await control({ method: 'ready' });
  const pageName = 'Harbor Lamp Repairs';
  const ids = await control({ method: 'wiki_links_setup', page_name: pageName });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const home = '/?topic=t1&wiki=' + ids.wiki;
  const address = home + '&page=' + ids.page;
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const name = look + '-' + width;
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
      colorScheme: look === 'black' ? 'dark' : 'light' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const press = locator => phone ? locator.tap() : locator.click();
      const star = page.locator('.wiki-page-star');
      const link = page.locator('#outline a.ol-wiki-page[data-wiki-page-id="' + ids.page + '"]');
      const heading = page.getByRole('heading', { name: pageName, exact: true });
      const showSidebar = async () => {
        if (phone) {
          const open = page.locator('#rail-open');
          if (await open.getAttribute('aria-expanded') === 'false') await press(open);
        }
        const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
        await outcome.waitFor();
        const disclosure = outcome.locator('.ol-disclosure');
        if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
        await outcome.locator('a[data-topic-id="t1"]').first().waitFor();
      };
      await page.goto(origin + home);
      await page.getByRole('heading', { name: 'Harbor records', exact: true }).waitFor();
      assert.equal(await star.count(), 0);
      await press(page.getByRole('link', { name: new RegExp('^' + pageName) }));
      await heading.waitFor();
      assert.equal(await star.getAttribute('aria-label'), 'Star this page');
      assert.equal(await star.getAttribute('aria-pressed'), 'false');
      assert.deepEqual(await star.evaluate(button => [...button.parentElement.querySelectorAll('button')]
        .filter(element => element.getClientRects().length).map(element => element.getAttribute('aria-label'))),
      [...(phone ? [] : ['Copy link to this page']), 'Star this page', 'Page actions']);
      const starBox = await star.boundingBox();
      if (phone) {
        assert.ok(starBox.width >= 44 && starBox.height >= 44, JSON.stringify(starBox));
      } else {
        const lines = await heading.evaluate(title => {
          const range = document.createRange();
          range.selectNodeContents(title);
          return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
        });
        assert.equal(lines, 1, name + ' keeps the page name on one line');
      }
      await press(star);
      const notice = page.getByText('Starred · it’s in your sidebar', { exact: true });
      await notice.waitFor();
      if (!phone) {
        const titleBox = await heading.boundingBox();
        const noticeBox = await notice.boundingBox();
        assert.ok(noticeBox.y + 1 >= titleBox.y + titleBox.height, name + ' keeps the confirmation below the title');
      }
      assert.equal(await star.getAttribute('aria-pressed'), 'true');
      assert.equal(await star.getAttribute('aria-label'), 'Unstar this page');
      assert.ok(await star.evaluate(button => {
        const sample = document.createElement('span');
        sample.style.color = 'var(--knowledge-amber)';
        button.append(sample);
        try { return getComputedStyle(sample).color === getComputedStyle(button).color; }
        finally { sample.remove(); }
      }));
      const statusContrast = await contrast(notice);
      assert.ok(statusContrast >= 4.5, 'Status contrast ' + statusContrast);
      await page.screenshot({ path: join(output, name + '-starred.png') });
      await notice.waitFor({ state: 'hidden' });

      await showSidebar();
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), address.slice(1));
      assert.equal(await link.textContent(), '★ ' + pageName + ' · Harbor records');
      const sourceContrast = await contrast(link.locator('.ol-wiki-page-source'));
      assert.ok(sourceContrast >= 4.5, 'Wiki name contrast ' + sourceContrast);
      await page.screenshot({ path: join(output, name + '-sidebar.png') });
      if (!phone) {
        const modifiers = [process.platform === 'darwin' ? 'Meta' : 'Control'];
        if (engine === 'chromium') {
          const opened = context.waitForEvent('page');
          await link.click({ modifiers });
          const tab = await opened;
          await tab.waitForURL(origin + address);
          await tab.getByRole('heading', { name: pageName, exact: true }).waitFor();
          assert.equal(page.url(), origin + address);
          await tab.close();
        } else {
          await link.evaluate(anchor => anchor.addEventListener('click', event => {
            window.starModifierAllowed = (event.metaKey || event.ctrlKey) && !event.defaultPrevented;
          }, { once: true }));
          await link.click({ modifiers });
          assert.equal(await page.evaluate(() => window.starModifierAllowed), true);
        }
      }
      await page.goto(origin + home);
      await page.getByRole('heading', { name: 'Harbor records', exact: true }).waitFor();
      await showSidebar();
      await press(link);
      await page.waitForURL(origin + address);
      await heading.waitFor();

      const foreign = await context.newPage();
      await foreign.goto(origin + address);
      const peer = foreign.locator('.wiki-page-star[aria-pressed=true]');
      await peer.waitFor();
      await peer.click();
      await page.locator('.wiki-page-star[aria-pressed=false]').waitFor();
      await foreign.close();
      await showSidebar();
      await link.waitFor({ state: 'detached' });
      await page.goto(origin + address);
      await heading.waitFor();
      await press(star);
      await notice.waitFor();

      await showSidebar();
      await link.waitFor();
      const removed = await control({ method: 'wiki_links_delete', page: ids.page, step: name });
      await link.waitFor({ state: 'detached' });
      await control({ method: 'wiki_links_undo', page: ids.page, step: name, operation_id: removed.operation_id,
        page_revision: removed.result.page_revision });
      await link.waitFor();
      await press(link);
      await heading.waitFor();
      await page.locator('.wiki-page-star[aria-pressed=true]').waitFor();
      if (!phone && look === 'black') {
        const operations = [];
        const lostReceipt = async route => {
          const act = route.request().postDataJSON();
          if (act.kind !== 'knowledge.page_star') return route.continue();
          operations.push(act.operation_id);
          if (operations.length > 1) return route.continue();
          const response = await route.fetch();
          assert.equal((await response.json()).status, 'committed');
          await route.abort('failed');
        };
        await page.route('**/api/command', lostReceipt);
        await star.click();
        await page.locator('.wiki-page-star[aria-pressed=false][aria-disabled=false]').waitFor();
        const retry = page.getByRole('button', { name: 'Check star change' });
        const settled = page.getByRole('button', { name: 'Star this page' });
        await retry.or(settled).waitFor();
        if (await retry.isVisible()) {
          await retry.click();
          await settled.waitFor();
          assert.ok(operations.length >= 2, 'checking the lost receipt sends the same act again');
        }
        assert.equal(new Set(operations).size, 1, 'automatic and manual retries keep the original operation');
        await page.unroute('**/api/command', lostReceipt);
      } else await press(star);
      await showSidebar();
      await link.waitFor({ state: 'detached' });
      results.push({ name, statusContrast, sourceContrast });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, results, fixture: ended, errors: errors() }, null, 2));
}
