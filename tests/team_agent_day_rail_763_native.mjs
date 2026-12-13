import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-agent', '--agent-day-notebook']);
const fixture = fixtureControl(child);
const report = [];

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'name-pill-details', waiting: false });
  await fixture.control({ method: 'agent-day' });
  for (const width of [1180, 1181, 1280, 1440, 1920]) {
    for (const look of ['bookends', 'paper']) {
      const id = `${width}-${look}`;
      if (!id.includes(filter)) continue;
      const context = await browser.newContext({ viewport: { width, height: 920 },
        colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
      try {
        await context.addInitScript(selected => localStorage.setItem('theseus-look', selected), look);
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), look === 'paper' ? 'paper' : null);

        const rail = page.locator('#things');
        const files = rail.locator('.things-sec[data-key="images"]');
        const agents = page.locator('#topic-team-link');
        const paneButton = page.locator('#things-open');
        if (width === 1180) await paneButton.click();
        await rail.waitFor();
        await files.waitFor();
        if (await files.getAttribute('open') !== null) await files.getByRole('button', { name: 'Fold Files' }).click();
        await files.getByRole('button', { name: 'Open Files' }).waitFor();
        const railBefore = await rail.boundingBox();
        if (width === 1180) {
          await rail.getByRole('button', { name: 'Close', exact: true }).click();
          await rail.waitFor({ state: 'hidden' });
        }

        await agents.click();
        await page.locator('[data-team-actor="agent-a"]').getByRole('button', { name: 'Agent view ›', exact: true }).click();
        const day = page.locator('[data-agent-view="agent-a"]');
        await day.locator('.agent-output-grid .file-tile').nth(2).waitFor();
        assert.equal(await day.locator('h2.agent-day-pill').textContent(), 'smarter-agent');

        const layout = await day.evaluate(node => {
          const bounds = element => element.getBoundingClientRect().toJSON();
          const styles = getComputedStyle(node);
          const contentWidth = node.clientWidth - parseFloat(styles.paddingInlineStart) - parseFloat(styles.paddingInlineEnd);
          const heading = node.querySelector('.agent-day-pill');
          const output = node.querySelector('.agent-output-grid');
          const columns = node.querySelector('.agent-day-columns');
          const opening = output.querySelector('.agent-output-opening');
          const title = document.createRange();
          title.selectNode(opening.previousSibling);
          const range = document.createRange();
          range.selectNodeContents(heading);
          return {
            contentWidth,
            columns: getComputedStyle(columns).gridTemplateColumns.split(' ').length,
            outputs: getComputedStyle(output).gridTemplateColumns.split(' ').length,
            outputWidth: output.getBoundingClientRect().width,
            openingOnOwnLine: getComputedStyle(opening).display === 'block' &&
              opening.getBoundingClientRect().top > title.getBoundingClientRect().top,
            headingFits: range.getBoundingClientRect().width <= heading.clientWidth,
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
            rightRail: bounds(document.querySelector('#things')),
            main: bounds(document.querySelector('#main')),
          };
        });
        assert.equal(layout.headingFits, true, id);
        assert.equal(layout.openingOnOwnLine, true, id);
        assert.equal(layout.overflow, false, id);
        await page.evaluate(() => scrollTo(0, 0));
        if (width >= 1181) {
          assert.ok(await rail.isVisible(), 'the right rail stays visible on the agent page');
          assert.equal(layout.rightRail.width, railBefore.width, id);
          assert.equal(layout.rightRail.left, railBefore.x, id);
          assert.ok(layout.main.right <= layout.rightRail.left + 1, id);
          assert.equal(layout.columns, layout.contentWidth >= 760 ? 2 : 1, id);
          assert.equal(layout.outputs, layout.outputWidth >= 480 ? 3 : layout.outputWidth >= 310 ? 2 : 1, id);
          await page.screenshot({ path: join(output, `${id}.png`), fullPage: true });
        } else {
          assert.equal(await rail.isVisible(), false, id);
          assert.equal(layout.columns, 2, id);
          assert.equal(layout.outputs, 3, id);
        }
        if (width === 1280) {
          assert.equal(layout.columns, 1, id);
          assert.equal(layout.outputs, 3, id);
          const notebook = rail.locator('.things-sec[data-key="notebook"]');
          await notebook.waitFor();
          if (await notebook.getAttribute('open') === null) await notebook.getByRole('button', { name: 'Open Notebook' }).click();
          await notebook.locator('a[data-page-id="agent-day-notebook"]').click();
          const dock = page.locator('#notebook-sheet-dialog.notebook-docked[open]');
          await dock.waitFor();
          await rail.waitFor({ state: 'hidden' });
          assert.ok(await day.isVisible());
          const main = await page.locator('#main').boundingBox();
          assert.ok((await dock.boundingBox()).x >= main.x + main.width - 1, 'the Notebook sits beside the day');
          await page.screenshot({ path: join(output, `${id}-notebook.png`) });
          await dock.getByRole('button', { name: 'Close, keeping your writing', exact: true }).click();
          await rail.waitFor();

          // Widen the left rail at the same viewport to narrow the Outputs panel.
          const handle = await page.getByRole('separator', { name: 'Rail width' }).boundingBox();
          await page.mouse.move(handle.x + handle.width / 2, 100);
          await page.mouse.down();
          try { await page.mouse.move(490, 100, { steps: 8 }); }
          finally { await page.mouse.up(); }
          const outputs = day.locator('.agent-output-grid');
          assert.equal(await outputs.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 2, id);
          assert.ok(await rail.isVisible(), id);
          const widths = await outputs.evaluate(grid => {
            const panel = grid.closest('.agent-card-outputs');
            try {
              return [309, 310, 479, 480].map(width => {
                panel.style.inlineSize = width + 'px';
                return getComputedStyle(grid).gridTemplateColumns.split(' ').length;
              });
            } finally { panel.style.removeProperty('inline-size'); }
          });
          assert.deepEqual(widths, [1, 2, 2, 3], id);
        }
        if (width === 1920) {
          assert.equal(layout.columns, 2, id);
          assert.equal(layout.outputs, 2, id);
        }
        await day.getByRole('button', { name: '‹ Agents', exact: true }).click();
        await day.waitFor({ state: 'detached' });
        await page.getByRole('tab', { name: 'Feed', exact: true }).click();
        await page.locator('#messages').waitFor();
        if (width === 1180) await paneButton.click();
        await files.getByRole('button', { name: 'Open Files' }).waitFor();
        assert.equal(await files.getAttribute('open'), null, id);
        assert.deepEqual(errors, [], id);
        report.push({ id, layout });
        console.log(`PASS ${id} day ${Math.round(layout.contentWidth)}px, ${layout.columns} day columns, ${layout.outputs} output columns at ${Math.round(layout.outputWidth)}px`);
      } catch (error) {
        await context.pages()[0]?.screenshot({ path: join(output, `${id}-failure.png`) }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
assert.ok(report.length, 'Select at least one viewport and look');
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
