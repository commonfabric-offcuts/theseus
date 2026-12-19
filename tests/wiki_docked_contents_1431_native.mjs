import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(child);
const results = [], failures = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki, project_name: project } = await control({ method: 'wiki_frame_setup', discussions: true });
  const note = 'wiki-side-notebook';
  const saved = await control({ method: 'agent_page', operation_id: note, item_id: note,
    topic_id: 't1', title: 'Side notebook', body: 'Notes beside the harbor Wiki.' });
  assert.equal(saved.status, 'committed');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  const regular = ['black', 'paper'].flatMap(look => [1280, 1440, 390].map(width => [look, width, 'regular']));
  for (const [look, width, spacing, savedWidth, draft = false] of [...regular,
    ['black', 1280, 'compact'], ['paper', 1440, 'roomy'], ['black', 1440, 'regular', 340],
    ['paper', 1280, 'regular', null, true], ['black', 1600, 'regular']]) {
    const name = [look, width, draft ? 'draft' : savedWidth || spacing].join('-');
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
    page.setDefaultTimeout(6000);
    const press = target => phone ? target.tap() : target.click();
    const record = { look, width, spacing, savedWidth, draft, clicks: [], errors: [] };
    results.push(record);
    page.on('pageerror', error => record.errors.push(error.message));
    try {
      await page.addInitScript(({ look, spacing, savedWidth }) => {
        localStorage.setItem('theseus-look', look);
        localStorage.setItem('theseus-rail-spacing', spacing);
        if (savedWidth) localStorage.setItem('theseus-rail-width', String(savedWidth));
      }, { look, spacing, savedWidth });
      // New page lives in the Knowledge resources. The draft stays beside
      // Knowledge without setting the body class used by saved pages.
      await page.goto(origin + '/?topic=t1' + (draft ? '' : '&page=' + note));
      if (draft) {
        await page.getByRole('tab', { name: /^Knowledge/ }).click();
        await page.locator('.knowledge-resources [data-key=notebook] .notebook-create').click();
      }
      const sheet = page.locator(draft ? '.notebook-draft-sheet[open]' : '#notebook-sheet-dialog[open]');
      await sheet.waitFor();
      const dock = sheet.getByRole('button', { name: 'Side by side', exact: true });
      if (phone) {
        assert.equal(await sheet.evaluate(node => node.matches(':modal')), true);
        await page.screenshot({ path: join(output, look + '-sheet.png') });
        await sheet.getByRole('button', { name: 'Back, keeping your writing' }).tap();
        await sheet.waitFor({ state: 'hidden' });
      } else {
        if (draft) {
          await sheet.getByRole('textbox', { name: 'Page title' }).waitFor();
        } else {
          if (await dock.getAttribute('aria-pressed') !== 'true') await dock.click();
          await page.locator('body.notebook-docked').waitFor();
        }
        const rail = await page.locator('#rail').boundingBox();
        assert.equal(rail.width, savedWidth || { compact: 264, regular: 280, roomy: 288 }[spacing]);
      }
      if (!draft) await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await press(page.getByRole('button', { name: 'Harbor Field Guide Learns' }));
      const frame = page.locator('.wiki-page-frame');
      const contents = frame.getByRole('complementary', { name: 'Wiki Contents' });
      for (const [title, label, fact] of [[project, project + ' New ✓ done', 'Project observation 1'],
        ['West Pier', 'West Pier New', 'Place observation 1']]) {
        if (phone) await contents.getByRole('button', { name: /^Contents · 6/ }).tap();
        const link = contents.getByRole('link', { name: label, exact: true });
        const url = new URL(await link.getAttribute('href'), origin);
        assert.equal(url.searchParams.get('wiki'), wiki);
        assert.match(url.searchParams.get('page'), /^kp-/);
        const hit = await link.evaluate(node => {
          // Contents can sit below a still-loading overview. Scroll and sample
          // in the same frame, then let the browser perform the real click.
          node.scrollIntoView({ block: 'center', behavior: 'instant' });
          const r = node.getBoundingClientRect();
          const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { received: node.contains(target), target: target?.className };
        });
        const click = { title, hit };
        record.clicks.push(click);
        if (!phone) {
          if (draft) assert.ok(await page.locator('body:not(.notebook-docked) > .notebook-draft-sheet.notebook-docked[open]').count());
          const rail = await contents.boundingBox(), notebook = await sheet.boundingBox();
          click.rail = rail;
          click.notebook = notebook;
          assert.ok(rail.width >= 208 && rail.x + rail.width <= notebook.x + 1, JSON.stringify(click));
          assert.ok(notebook.width > 0 && notebook.x + notebook.width <= width, JSON.stringify(click));
        }
        assert.ok(hit.received, JSON.stringify(click));
        await press(link);
        await page.waitForURL(url.href);
        click.route = new URL(page.url()).search;
        const heading = frame.getByRole('heading', { name: title, exact: true });
        await heading.waitFor();
        if (!phone) {
          click.titleLines = await heading.evaluate(node =>
            Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)));
          const article = await frame.locator('.wiki-page').boundingBox();
          const body = await frame.locator('.wiki-page-body').boundingBox();
          const bounds = await frame.boundingBox();
          const column = await contents.boundingBox();
          click.article = article;
          click.readingWidth = body.width;
          click.contents = column;
          if (width === 1600) {
            assert.ok(bounds.width >= 600 && column.width === 288 && article.x + article.width <= column.x + 1,
              JSON.stringify(click));
          } else {
            assert.ok(bounds.width < 600 && Math.abs(article.width - bounds.width) <= 1 &&
              Math.abs(column.width - bounds.width) <= 1 && column.y >= article.y + article.height - 1,
              JSON.stringify(click));
          }
          assert.ok(click.titleLines <= (title === project ? (width === 1600 ? 3 : 2) : 1), JSON.stringify(click));
          const tell = frame.locator('.wiki-page-actions .wiki-tell');
          assert.ok(await tell.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1),
            JSON.stringify(click));
        }
        const sentence = frame.getByRole('button', { name: fact + '.', exact: true });
        await sentence.waitFor();
        if (!phone) await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await page.screenshot({ path: join(output, name + '-' + record.clicks.length + '.png') });
        if (!phone && title === project) {
          await frame.getByRole('button', { name: 'Page actions', exact: true }).click();
          const menu = page.getByRole('menu', { name: 'Page actions', exact: true });
          await menu.waitFor();
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
          await sentence.click();
          const card = frame.locator('.wiki-fact-card-host[open]');
          await card.waitFor();
          // The desktop dialog uses viewport coordinates. It must stay
          // inside the reading column and adjacent to its fact after scroll.
          const placement = async () => {
            const box = await card.boundingBox(), anchor = await sentence.boundingBox();
            const gap = Math.max(box.y - anchor.y - anchor.height, anchor.y - box.y - box.height);
            assert.ok(box.x >= click.article.x - 1 && box.x + box.width <= click.article.x + click.article.width + 1 &&
              Math.abs(gap - 6) <= 1, JSON.stringify({ box, anchor, article: click.article }));
            return { box, anchor, gap };
          };
          click.card = await placement();
          if (width !== 1600) {
            await page.evaluate(async () => {
              window.scrollBy({ top: 80, behavior: 'instant' });
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            click.scrolledCard = await placement();
            assert.ok(click.scrolledCard.anchor.y < click.card.anchor.y - 40, JSON.stringify(click));
          }
          await page.keyboard.press('Escape');
          await card.waitFor({ state: 'hidden' });
        }
      }
      if (!phone) {
        if (draft) {
          await sheet.getByRole('button', { name: 'Close, keeping your writing' }).click();
        } else {
          assert.equal(await dock.getAttribute('aria-pressed'), 'true');
          await dock.click();
          await page.locator('body:not(.notebook-docked)').waitFor();
          await page.keyboard.press('Escape');
        }
        await sheet.waitFor({ state: 'hidden' });
        const main = await page.locator('main#main').boundingBox();
        assert.ok(Math.abs(main.x + main.width - width) <= 1);
        assert.equal((await contents.boundingBox()).width, 288);
      }
      assert.deepEqual(record.errors, []);
      console.log(engine, name, 'passed');
    } catch (error) {
      await page.screenshot({ path: join(output, name + '-failure.png') });
      record.failure = error.message;
      failures.push(error);
      console.error(engine, name, error.message);
    } finally {
      await page.close();
    }
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({ head, engine, results }, null, 2));
  if (failures.length) throw new AggregateError(failures);
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => child.kill());
  await exit;
  if (errors()) process.stderr.write(errors());
}
