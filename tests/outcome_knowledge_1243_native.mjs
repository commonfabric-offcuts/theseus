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

async function assertKnowledgeWidth(page, density) {
  const { main, rail, width } = await page.evaluate(() => ({
    main: document.getElementById('main').getBoundingClientRect().right,
    rail: document.getElementById('things').getBoundingClientRect().width,
    width: document.documentElement.clientWidth,
  }));
  assert.equal(rail, 0, density);
  assert.ok(main >= width - 1, JSON.stringify({ main, width, density }));
  assert.equal(await page.locator('#things-open').isVisible(), false);
}

try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  await control({ method: 'agent_message', sender: 'person', source: 'topic',
    operation_id: 'outcome-knowledge-file', topic_id: seeded.conversation,
    body: 'See the Harbor notes.', attachments: [{ name: 'Harbor.txt', text: 'Harbor' }] });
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
          await context.route('https://example.invalid/**', route => route.abort());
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
          const railOrder = () => page.locator('#things .things-sections > .things-sec').evaluateAll(rows => rows.map(row => row.dataset.key));
          const originalOrder = await railOrder();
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
          await assertKnowledgeWidth(page, 'Regular');
          if (!phone) {
            await page.locator('#settings-open').click();
            await page.locator('#settings-dialog [data-section="Side rail"]').click();
            const spacing = page.getByRole('group', { name: 'Rail spacing' });
            await spacing.getByRole('button', { name: 'Compact', exact: true }).click();
            await page.keyboard.press('Escape');
            await assertKnowledgeWidth(page, 'Compact');
            const resize = page.getByRole('separator', { name: 'Rail width' });
            await resize.press('ArrowRight');
            await assertKnowledgeWidth(page, 'Custom width');
            await resize.dblclick({ position: { x: 2, y: 20 } });
            await page.locator('#settings-open').click();
            await page.locator('#settings-dialog [data-section="Side rail"]').click();
            await spacing.getByRole('button', { name: 'Regular', exact: true }).click();
            await page.keyboard.press('Escape');
          }
          await panel.getByRole('button', { name: /New wiki/ }).waitFor();
          const boxes = panel.locator('.knowledge-resources');
          const pages = boxes.locator('.outcome-knowledge-pages');
          const files = boxes.locator('[data-key=images]');
          const links = boxes.locator('[data-key=previews]');
          await files.getByText('Harbor.txt', { exact: true }).waitFor();
          await files.getByRole('button', { name: 'Add file' }).waitFor();
          const addLink = links.getByRole('button', { name: 'Add link' });
          await addLink.waitFor();
          if (results.length === 1) {
            for (const title of ['Harbor guide', 'Policy terms']) {
              await addLink.click();
              const form = links.getByRole('form', { name: 'Save outcome link' });
              await form.getByLabel('Link URL').fill('https://example.invalid/' + title.split(' ')[0]);
              await form.getByLabel('Link title').fill(title);
              await form.getByRole('button', { name: 'Add link' }).click();
              await form.waitFor({ state: 'hidden' });
              await links.getByText(title, { exact: true }).waitFor();
            }
          }
          await links.getByText('Policy terms', { exact: true }).waitFor();
          await links.getByText('Harbor guide', { exact: true }).waitFor();
          const allPages = pages.getByRole('button', { name: 'All 26 ›' });
          await allPages.waitFor();
          await panel.getByRole('button', { name: /^Follow-ups, 1 item/ }).waitFor();
          assert.equal(await pages.locator('.outcome-knowledge-page-row').count(), 3);
          const edit = pages.locator('.outcome-knowledge-page-edit').first();
          assert.match(await edit.textContent(), / · edited .+/);
          assert.equal(await edit.locator('time').getAttribute('data-form'), 'editDay');
          // Both headings sit on the Feed background, even when cards use the opposite color scheme.
          const colors = await panel.evaluate(el => [
            '.knowledge-eyebrow', '.knowledge-summary', '#knowledge-materials-title', '.knowledge-materials-head > span',
          ].map(selector => getComputedStyle(el.querySelector(selector)).color));
          assert.deepEqual(colors.slice(2), colors.slice(0, 2));
          const order = await panel.evaluate(element => [
            '.knowledge-home-search', '.topic-wikis', '.knowledge-materials-head',
            '.knowledge-resources', '.knowledge-all-facts', '#outcome-knowledge-tags',
          ].map(selector => element.querySelector(selector).getBoundingClientRect().toJSON()));
          assert.ok(order.every((box, i) => box.width > 0 && (!i || box.top >= order[i - 1].bottom - 1)), JSON.stringify(order));
          assert.ok(Math.abs(order[5].width - order[3].width) < 2);
          const cards = await boxes.locator(':scope > .things-sec:visible').evaluateAll(items => items.map(el => ({
            key: el.dataset.key, overflow: el.scrollWidth - el.clientWidth, ...el.getBoundingClientRect().toJSON(),
          })));
          assert.deepEqual(cards.map(c => c.key), ['notebook', 'images', 'previews']);
          assert.ok(cards.every((c, i) => c.overflow <= 1 && (!i || (phone ? c.top >= cards[i - 1].bottom
            : c.top === cards[0].top && c.left >= cards[i - 1].right))), JSON.stringify(cards));
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await page.screenshot({ path: join(output, name + '-home.png'), fullPage: phone, animations: 'disabled' });

          await boxes.scrollIntoViewIfNeeded();
          if (phone) await page.locator('.topic-header-bar[data-pinned]').waitFor();
          await page.screenshot({ path: join(output, name + '-resources.png') });
          await allPages.click();
          await pages.getByRole('button', { name: /^Harbor Notebook 9/ }).click();
          await closePage(page);
          const showFewer = pages.getByRole('button', { name: 'Show fewer' });
          if (name === 'chromium-1440-black-dark') {
            const title = 'Added while all pages are open';
            await newPage(page, pages, title);
            await pages.getByRole('button', { name: /^Added while all pages/ }).waitFor();
            await pages.getByRole('button', { name: /^Harbor Notebook 9/ }).waitFor();
            await showFewer.click();
            await pages.getByRole('button', { name: /^Added while all pages/ }).waitFor();
            assert.equal(await pages.locator('.outcome-knowledge-page-row').count(), 3);
            await control({ method: 'item_757', action: 'outcome_knowledge_remove_test_page', title });
            await allPages.waitFor();
          } else {
            await showFewer.click();
          }
          await allPages.click();
          const lastPage = pages.getByRole('button', { name: /^Appendix 25/ });
          await pages.getByRole('button', { name: 'More pages' }).click();
          await lastPage.waitFor();
          await page.getByRole('tab', { name: /^Feed/ }).click();
          if (phone) await page.locator('#things-open').click();
          await page.locator('#things [data-key=images]').getByText('Harbor.txt', { exact: true }).waitFor();
          await page.locator('#things [data-key=previews]').getByText('Policy terms', { exact: true }).waitFor();
          assert.deepEqual(await railOrder(), originalOrder, 'return resources to their original Feed slots');
          assert.equal(await page.locator('#things :is(.knowledge-link-site, .knowledge-resource-more)').count(), 0,
            'Feed redraws resources without Knowledge-only controls and site names');
          if (phone) await page.locator('#things .things-close').click();
          await openKnowledge(page);
          await showFewer.waitFor();
          assert.equal(await lastPage.isVisible(), true, 'switching tabs keeps all loaded Notebook pages');
          await showFewer.click();
          await allPages.waitFor();
          await assertKnowledgeWidth(page, 'Reopened');
          await panel.getByRole('button', { name: /^All facts/ }).click();
          assert.equal(await boxes.isVisible(), false);
          assert.equal(await panel.locator('#outcome-knowledge-tags').isVisible(), false);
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
          await blank.getByText('No files yet', { exact: true }).waitFor();
          await blank.getByText('No links yet', { exact: true }).waitFor();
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
