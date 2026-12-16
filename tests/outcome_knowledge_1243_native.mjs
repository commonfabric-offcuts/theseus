import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, errors, exit } = fixtureControl(fixture);
const results = [];

async function openKnowledge(page) {
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  const panel = page.locator('#topic-knowledge');
  await panel.getByRole('searchbox', { name: 'Search facts and pages' }).waitFor();
  return panel;
}

async function closePage(page) {
  const sheet = page.locator('#notebook-sheet-dialog[open]');
  await sheet.waitFor();
  await sheet.locator('.notebook-sheet-close').click();
  await sheet.waitFor({ state: 'hidden' });
}

async function newPage(page, panel, words) {
  await panel.getByRole('button', { name: '+ New page', exact: true }).click();
  const draft = page.getByRole('dialog', { name: 'New page', exact: true });
  const field = draft.getByRole('textbox', { name: 'Page title', exact: true });
  await field.fill(words);
  const done = draft.getByRole('button', { name: 'Done', exact: true });
  if (await done.isVisible()) await done.click();
  else await field.press('Enter');
  await closePage(page);
}

async function assertDesktopRailBesideKnowledge(page, density) {
  const { main, rail } = await page.evaluate(() => ({
    main: document.getElementById('main').getBoundingClientRect().toJSON(),
    rail: document.getElementById('things').getBoundingClientRect().toJSON(),
  }));
  assert.ok(rail.width > 0 && rail.left >= main.right - 1 && rail.top < 100,
    density + ' keeps the Outcome rail beside Knowledge: ' + JSON.stringify({ main, rail }));
}

try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  for (const engine of ['chromium', 'webkit']) {
    if (process.env.AIM_ENGINE && process.env.AIM_ENGINE !== engine) continue;
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const colorScheme of ['light', 'dark']) {
        const name = [engine, width, look, colorScheme].join('-');
        if (process.env.AIM_CASE && process.env.AIM_CASE !== name) continue;
        const phone = width === 390;
        const context = await browser.newContext({
          viewport: { width, height: phone ? 844 : 900 }, colorScheme, hasTouch: phone, isMobile: phone,
        });
        const result = { name };
        results.push(result);
        try {
          const pageErrors = [];
          // Keep each independent fixture open. A forced reload can cancel in-flight
          // draft writes or reads in WebKit while the next fixture is opening.
          const openTopic = async topic => {
            const tab = await context.newPage();
            tab.on('pageerror', error => pageErrors.push(error.message));
            tab.setDefaultTimeout(10000);
            await tab.addInitScript(look => localStorage.setItem('theseus-look', look), look);
            await tab.goto(origin + '/?topic=' + encodeURIComponent(topic));
            await tab.locator('body[data-ready=true]').waitFor();
            return tab;
          };
          const page = await openTopic(seeded.conversation);
          if (phone) await page.locator('#things-open').click();
          assert.equal(await page.locator('#things .things-sec[data-key=notebook]').isVisible(), false);
          if (phone) await page.locator('#things .things-close').click();
          await page.evaluate(() => {
            const tab = document.querySelector('[role=tab][aria-controls=topic-knowledge]');
            tab.addEventListener('click', () => {
              const started = performance.now();
              const panel = document.querySelector('#topic-knowledge');
              const watch = new MutationObserver(() => {
                if (!panel.querySelector('.topic-wiki-choice')) return;
                window.firstWikiMs = performance.now() - started;
                watch.disconnect();
              });
              watch.observe(panel, { childList: true, subtree: true });
            }, { capture: true, once: true });
          });
          const panel = await openKnowledge(page);
          await panel.getByRole('button', { name: 'Outcome records' }).waitFor();
          result.firstWikiMs = await page.evaluate(() => window.firstWikiMs);
          assert.ok(result.firstWikiMs < 300, JSON.stringify(result));
          assert.equal(await panel.locator('.topic-wiki-choice').count(), 4);
          assert.equal(await panel.locator('.knowledge-resources').count(), 0);
          if (phone) {
            await page.locator('#things-open').click();
            assert.equal(await page.locator('#things .things-sec[data-key=notebook]').isVisible(), false);
            await page.locator('#things .things-close').click();
          } else {
            await page.locator('#things').waitFor();
            await assertDesktopRailBesideKnowledge(page, 'Regular');
            const spacing = page.getByRole('group', { name: 'Rail spacing' });
            await spacing.getByRole('button', { name: 'Compact', exact: true }).click();
            await assertDesktopRailBesideKnowledge(page, 'Compact');
            const resize = page.getByRole('separator', { name: 'Rail width' });
            await resize.press('ArrowRight');
            await assertDesktopRailBesideKnowledge(page, 'Custom width');
            await resize.dblclick({ position: { x: 2, y: 20 } });
            await spacing.getByRole('button', { name: 'Regular', exact: true }).click();
          }
          await panel.getByRole('button', { name: /New wiki/ }).waitFor();
          const pages = panel.locator('.outcome-knowledge-pages');
          const allPages = pages.getByRole('button', { name: 'All 10 pages ›' });
          await allPages.waitFor();
          await panel.getByRole('button', { name: /^Follow-ups, 1 item/ }).waitFor();
          assert.equal(await pages.locator('.outcome-knowledge-page-row').count(), 7);
          const order = await panel.evaluate(element => [
            '.knowledge-home-search', '.topic-wikis', '.outcome-knowledge-pages', '.outcome-tags', '.knowledge-all-facts',
          ].map(selector => element.querySelector(selector).getBoundingClientRect().top));
          assert.deepEqual(order, [...order].sort((a, b) => a - b));
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
          await page.screenshot({ path: join(output, name + '-home.png') });

          await allPages.click();
          await pages.getByRole('button', { name: /^Harbor Notebook 9/ }).click();
          await closePage(page);
          const backToKnowledge = pages.getByRole('button', { name: '‹ Knowledge' });
          if (name === 'chromium-1440-black-dark') {
            const title = 'Added while all pages are open';
            await newPage(page, pages, title);
            await pages.getByRole('button', { name: /^Added while all pages/ }).waitFor();
            await pages.getByRole('button', { name: /^Harbor Notebook 9/ }).waitFor();
            await backToKnowledge.click();
            await pages.getByRole('button', { name: /^Added while all pages/ }).waitFor();
            assert.equal(await pages.locator('.outcome-knowledge-page-row').count(), 7);
            await control({ method: 'item_757', action: 'outcome_knowledge_remove_test_page', title });
            await allPages.waitFor();
          } else {
            await backToKnowledge.click();
          }
          await panel.getByRole('button', { name: /^All facts/ }).click();
          assert.equal(await panel.locator('.knowledge-row').first().locator('.knowledge-fact-words').textContent(), seeded.newest);
          await panel.getByRole('button', { name: 'Actions for ' + seeded.fact_words, exact: true }).click();
          await page.getByRole('menu', { name: 'Fact actions' }).getByRole('menuitem', { name: 'Correct…' }).click();
          const correction = page.getByRole('dialog', { name: 'Correct fact' });
          await correction.waitFor();
          assert.equal(await correction.getByLabel('Subject', { exact: true }).inputValue(), 'Harbor insurance');
          assert.equal(await correction.getByLabel('Fact', { exact: true }).inputValue(), seeded.fact_words);
          await correction.getByRole('button', { name: 'Cancel', exact: true }).click();
          await correction.waitFor({ state: 'hidden' });
          const card = panel.getByRole('complementary', { name: 'Fact card' });
          assert.deepEqual(await card.locator('[data-fact-action]').evaluateAll(
            buttons => buttons.map(button => button.dataset.factAction)), ['pin', 'correct', 'retire', 'link']);
          await card.getByRole('button', { name: 'Close', exact: true }).click();
          await panel.getByRole('button', { name: '‹ Knowledge' }).click();
          const search = panel.getByRole('searchbox');
          await search.fill('Harbor');
          const hits = panel.locator('.knowledge-search-row');
          await hits.filter({ hasText: seeded.fact_words }).waitFor();
          const wikiHit = hits.filter({ hasText: 'Harbor insurance' }).filter({ hasText: seeded.wiki_name });
          await wikiHit.waitFor();
          await hits.filter({ hasText: 'Harbor Notebook 1' }).click();
          await closePage(page);

          // The composer still belongs to the Conversation when browsing another topic's wiki.
          const backToWikis = panel.getByRole('button', { name: '‹ Wikis', exact: true });
          await panel.getByRole('button', { name: seeded.wiki_name, exact: true }).click();
          await panel.locator('.wiki-overview-header').waitFor();
          assert.equal(await panel.locator('.wiki-overview-tell').isVisible(), false);
          await backToWikis.click();
          await wikiHit.click();
          await panel.locator('.wiki-prose-sentence').filter({ hasText: seeded.fact_words }).waitFor();
          const keeperLink = panel.getByRole('link', { name: "Tell fixture-notebook-agent in this wiki's topic ›", exact: true });
          await keeperLink.waitFor();
          assert.equal(await keeperLink.getAttribute('href'), `?topic=t1&wiki=${seeded.wiki}&page=${seeded.page}`);
          const tell = panel.locator('.wiki-tell-action .wiki-tell');
          assert.equal(await tell.isVisible(), false);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
          await page.screenshot({ path: join(output, name + '-wiki-page.png'), animations: 'disabled' });
          await keeperLink.click();
          await tell.waitFor();
          assert.ok(await tell.isEnabled());
          for (let attempt = 0; attempt < 2; attempt++) {
            await tell.click();
            await page.getByRole('button', { name: 'Remove subject: Harbor insurance', exact: true }).waitFor();
            await page.locator('#new-message-close').click();
            await page.locator('#new-message-sheet').waitFor({ state: 'hidden' });
          }
          await backToWikis.click();
          await panel.locator('.knowledge-resources .things-sec[data-key=notebook]').waitFor();
          assert.equal(await panel.locator('.outcome-knowledge-pages').count(), 0);
          assert.equal(await page.locator('#things').isVisible(), false);
          const shared = await openKnowledge(await openTopic(seeded.shared_topic));
          await shared.getByRole('button', { name: 'Shared records' }).waitFor();
          assert.equal(await shared.getByRole('button', { name: /New wiki/ }).isVisible(), false);

          const empty = await control({ method: 'item_757', action: 'outcome_knowledge_empty', name });
          const emptyPage = await openTopic(empty.conversation_id);
          const blank = await openKnowledge(emptyPage);
          await blank.getByText('No pages yet.').waitFor();
          assert.equal(await blank.locator('.topic-wiki-choice').count(), 0);
          await newPage(emptyPage, blank, 'A page in this outcome');
          await blank.getByRole('button', { name: /^A page in this outcome/ }).waitFor();
          assert.deepEqual(pageErrors, []);
          result.passed = true;
        } catch (error) {
          result.error = error.stack;
          await context.pages().at(-1)?.screenshot({ path: join(output, name + '-failure.png') });
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ results, fixtureErrors: errors() }, null, 2));
}
assert.ok(results.length && results.every(result => result.passed), JSON.stringify(results));
