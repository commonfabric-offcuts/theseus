import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py',
  '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
const longName = 'a'.repeat(60) + '.txt';

async function showTopic(page, origin, topic) {
  if (page.url() !== 'about:blank') await page.waitForLoadState('networkidle');
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.locator('.knowledge-resources .things-sec:not([hidden])').last().waitFor();
  return page.locator('.knowledge-resources');
}

const shelfHeight = shelf => shelf.evaluate(el => el.getBoundingClientRect().height);

async function createTopic(id, attachments = []) {
  const receipt = attachments.length
    ? await control({ method: 'item_757', action: 'knowledge_topic_with_files', topic: id, attachments })
    : (await control({ method: 'navigation_topics', topics: [{ id, title: id }] }))[0];
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return id;
}

async function checkSparseRefresh(page, origin) {
  const files = (first, count) => Array.from({ length: count }, (_, index) => ({
    name: 'Boundary-' + (first + index) + '.txt', text: 'File contents',
  }));
  // The first file must be in the opening message at the exact 2,000-message boundary.
  const topic = await createTopic('knowledge-files-boundary', files(1, 7));
  const postFiles = (first, count) => control({ method: 'agent_message', sender: 'person', source: 'topic',
    operation_id: 'boundary-files-' + first, topic_id: topic, body: 'Boundary files', attachments: files(first, count) });
  for (const first of [8, 15]) await postFiles(first, 7);
  await control({ method: 'item_757', action: 'knowledge_paged_files_gap', topic, count: 1996 });
  await postFiles(22, 4);

  const shelf = (await showTopic(page, origin, topic)).locator('[data-key=images]');
  await shelf.getByRole('button', { name: 'All files ›', exact: true }).click();
  await shelf.getByRole('button', { name: 'Show more files', exact: true }).click();
  const oldest = shelf.getByRole('link', { name: 'Boundary-1.txt', exact: true });
  await oldest.waitFor();
  assert.equal(await shelf.locator('a.thumb:visible').count(), 25);
  await shelf.getByText('25', { exact: true }).waitFor();

  const replayed = page.waitForResponse(async response => {
    if (!response.ok() || !response.url().endsWith('/api/view')) return false;
    const request = response.request().postDataJSON();
    if (request.name !== 'topic_files' || request.args.topic_id !== topic || !request.args.cursor) return false;
    const reply = await response.json();
    return reply.next_cursor === null && reply.items.some(item => item.attachment.name === 'Boundary-1.txt');
  });
  await Promise.all([replayed, control({ method: 'agent_message', sender: 'person', whole_topic: true,
    operation_id: 'boundary-files-text', topic_id: topic, body: 'Text only' })]);
  assert.equal(await shelf.locator('a.thumb:visible').count(), 25);
  assert.ok(await oldest.isVisible());
  assert.ok(await shelf.getByText('25', { exact: true }).isVisible());
  await shelf.getByRole('button', { name: 'Show more files', exact: true }).waitFor({ state: 'hidden' });
  console.log('sparse Files boundary refresh passed');
}

async function checkAllDuringPagesRefresh(page, origin) {
  const topic = await createTopic('knowledge-files-open-all', [{ name: 'Oldest.txt', text: 'File contents' }]);
  await control({ method: 'item_757', action: 'knowledge_paged_files_gap', topic, count: 998 });
  await control({ method: 'agent_message', sender: 'person', source: 'topic',
    operation_id: 'open-all-newest', topic_id: topic, body: 'Files near the window boundary',
    attachments: ['Newest A.txt', 'Newest B.txt', 'Newest C.txt'].map(name => ({ name, text: 'File contents' })) });
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic, count: 101 });

  const shelf = (await showTopic(page, origin, topic)).locator('[data-key=images]');
  const all = shelf.getByRole('button', { name: 'All 4 ›', exact: true });
  await all.waitFor();
  const { promise: paused, resolve: resume } = Promise.withResolvers();
  let readingFreshFiles = false;
  const laterPages = request => {
    if (!readingFreshFiles || !request.url().endsWith('/api/view')) return false;
    const { name, args } = request.postDataJSON();
    return name === 'memory_items' && args.owner_scope?.id === topic && args.cursor != null;
  };
  const delayPages = async route => {
    const request = route.request();
    const { name, args } = request.postDataJSON();
    // The live commit can refresh the cached shelf before the topic version
    // arrives. Let that pass finish so we can hold the fresh Files pass.
    if (name === 'topic_files' && args.topic_id === topic && args.cursor == null) readingFreshFiles = true;
    if (laterPages(request)) await paused;
    await route.continue();
  };
  const filesRead = cursor => page.waitForResponse(async response => {
    if (!response.ok() || !response.url().endsWith('/api/view')) return false;
    const request = response.request().postDataJSON();
    if (request.name !== 'topic_files' || request.args.topic_id !== topic || Boolean(request.args.cursor) !== cursor) return false;
    const reply = await response.json();
    return cursor ? reply.items.some(item => item.attachment.name === 'Oldest.txt') : reply.items.length === 3;
  });
  await page.route('**/api/view', delayPages);
  try {
    await Promise.all([page.waitForRequest(laterPages), filesRead(false), control({ method: 'agent_message', sender: 'person', whole_topic: true,
      operation_id: 'open-all-text', topic_id: topic, body: 'Plain text shifts the Files window' })]);
    await all.click();
    const oldest = shelf.getByRole('link', { name: 'Oldest.txt', exact: true });
    await oldest.waitFor();
    await shelf.evaluate(details => {
      const observer = new MutationObserver(() => {
        if (![...details.querySelectorAll('a.thumb')].some(link => link.textContent.includes('Oldest.txt')))
          details.dataset.oldestFileDisappeared = '';
      });
      observer.observe(details, { childList: true, subtree: true });
    });
    const continuation = filesRead(true);
    resume();
    await continuation;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await oldest.isVisible());
    assert.equal(await shelf.locator('a.thumb:visible').count(), 4);
    assert.ok(await shelf.getByText('4', { exact: true }).isVisible());
    assert.equal(await shelf.getAttribute('data-oldest-file-disappeared'), null);
    console.log('All files stays open across the delayed Pages refresh');
  } finally {
    resume();
    await page.unroute('**/api/view', delayPages);
  }
}

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'item_757', action: 'knowledge_home_setup' });
  // Conversation pages have outcome-wide Knowledge. These shelves belong to ordinary topics.
  const singleTopic = await createTopic('resource-single-page');
  const emptyTopic = await createTopic('resource-empty');
  const pagedTopic = await createTopic('knowledge-paged-files');
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: 't1', count: 49 });
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: singleTopic, count: 1 });
  for (const [index, name] of ['Older.txt', 'Old.txt', 'Newer.txt', longName].entries()) {
    await control({ method: 'agent_message', sender: 'person', source: 'topic',
      operation_id: 'knowledge-resource-file-' + index, topic_id: 't1',
      body: '[Resource link ' + index + '](https://example.invalid/preview/resource-' + index + ')',
      attachments: [{ name, text: 'The resource contents for ' + name }] });
  }
  for (let batch = 0; batch < 4; batch++) {
    const names = Array.from({ length: 7 }, (_, index) => 'Archive-' + (batch * 7 + index + 1) + '.txt');
    await control({ method: 'agent_message', sender: 'person', source: 'topic',
      operation_id: 'knowledge-paged-file-' + batch, topic_id: pagedTopic, body: 'Archived Files',
      attachments: names.map(name => ({ name, text: 'Archived content for ' + name })) });
  }
  await control({ method: 'item_757', action: 'knowledge_paged_files_gap', topic: pagedTopic });
  await control({ method: 'agent_message', sender: 'person', source: 'topic',
    operation_id: 'knowledge-paged-file-recent', topic_id: pagedTopic, body: 'Recent file',
    attachments: [{ name: 'Recent.txt', text: 'One recent file' }] });
  await control({ method: 'agent_message', sender: 'person', whole_topic: true,
    operation_id: 'knowledge-paged-file-repost', topic_id: pagedTopic, body: 'Archive file resurfaced',
    post_args: { attachments: [{ id: 'knowledge-paged-file-3-media-6' }] } });

  for (const engine of ['chromium', 'webkit']) {
    if (process.env.AIM_ENGINE && engine !== process.env.AIM_ENGINE) continue;
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1512, 1280, 390]) {
        if (process.env.W && width !== Number(process.env.W)) continue;
        for (const look of ['black', 'paper']) {
          if (process.env.LOOK && look !== process.env.LOOK) continue;
          const phone = width === 390;
          const name = [engine, width, look].join('-');
          const context = await browser.newContext({ viewport: { width, height: 680 }, hasTouch: phone,
            isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
          const page = await context.newPage();
          try {
            await page.bringToFront();
            page.setDefaultTimeout(12000);
            const pageErrors = [];
            page.on('pageerror', error => pageErrors.push(error.message));
            await page.route('https://example.invalid/**', route => route.abort());
            await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
            const shelf = await showTopic(page, origin, 't1');
            const pages = shelf.locator('[data-key=notebook]');
            const files = shelf.locator('[data-key=images]');
            const links = shelf.locator('[data-key=previews]');
            await page.waitForFunction(() =>
              ['notebook', 'images', 'previews'].every(key => document.querySelector(
                '.knowledge-resources [data-key=' + key + '] .knowledge-resource-more')?.getClientRects().length),
            null, { polling: 100, timeout: 12000 });
            assert.equal(await pages.locator('.knowledge-resource-more').textContent(), 'All 50 ›');
            assert.equal(await files.locator('.knowledge-resource-more').textContent(), 'All 4 ›');
            assert.equal(await page.locator('#things').isVisible(), false);
            assert.equal(await page.locator('#things-open').isVisible(), false);
            if (!phone) assert.ok(await page.locator('#main').evaluate(el => innerWidth - el.getBoundingClientRect().right <= 20));
            await page.getByRole('button', { name: /^All facts/ }).waitFor();
            const boxes = await page.locator('.topic-knowledge').evaluate(host => {
              const selectors = ['.knowledge-home-search', '.topic-wiki-grid', '.knowledge-all-facts', '.knowledge-materials'];
              const tops = selectors.map(selector => host.querySelector(selector).getBoundingClientRect().top);
              const cards = [...host.querySelectorAll('.knowledge-resources > details')].map(el => {
                const { top, left } = el.getBoundingClientRect();
                return { top, left, overflow: el.scrollWidth - el.clientWidth };
              });
              return { tops, cards };
            });
            assert.ok(boxes.tops.every((top, index) => index === 0 || top > boxes.tops[index - 1]), JSON.stringify(boxes));
            assert.ok(boxes.cards.every(card => card.overflow <= 1), JSON.stringify(boxes.cards));
            if (phone) assert.ok(boxes.cards.every((card, index) => index === 0 || card.top > boxes.cards[index - 1].top),
              JSON.stringify(boxes.cards));
            else assert.ok(boxes.cards.every((card, index) => card.top === boxes.cards[0].top &&
              (index === 0 || card.left > boxes.cards[index - 1].left)));

            assert.equal(await pages.locator('a.row:visible').count(), 3);
            assert.match(await pages.locator('a.row:visible').first().textContent(), /Resource page 49/);
            assert.equal(await files.locator('a.thumb:visible').count(), 3);
            const longFile = files.locator('a.thumb[aria-label="' + longName + '"]');
            await longFile.waitFor();
            assert.deepEqual(await longFile.locator('.file-name').evaluate(el => {
              const style = getComputedStyle(el);
              return { whiteSpace: style.whiteSpace, overflow: style.textOverflow, truncated: el.scrollWidth > el.clientWidth };
            }), { whiteSpace: 'nowrap', overflow: 'ellipsis', truncated: true });
            assert.equal(await longFile.locator('.file-kind').textContent(), '');
            await longFile.locator('.file-kind svg').waitFor();
            const pageRow = pages.locator('a.row:visible').first();
            await pageRow.locator('.knowledge-page-title').waitFor();
            const opening = pageRow.locator('.things-opening');
            assert.equal(await opening.evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
            assert.equal(await opening.evaluate(el => getComputedStyle(el).fontFamily),
              await pageRow.evaluate(el => getComputedStyle(el).fontFamily));
            const linkTile = links.locator('.link-tile:visible').first();
            await linkTile.getByText('example.invalid', { exact: true }).waitFor();
            const menuBox = await linkTile.getByRole('button', { name: /^Menu for / }).boundingBox();
            const linkBox = await linkTile.getByRole('link').boundingBox();
            assert.ok(menuBox && linkBox && menuBox.x >= linkBox.x + linkBox.width - 1 &&
              Math.abs(menuBox.y - linkBox.y) <= 1, 'the link menu shares the row at its right edge');
            for (const row of [pageRow, longFile, linkTile]) {
              const dimensions = await row.evaluate(el => {
                const layout = node => {
                  const style = getComputedStyle(node);
                  return { classes: node.className.baseVal ?? node.className, height: node.getBoundingClientRect().height,
                    minHeight: style.minHeight, padding: style.padding, lineHeight: style.lineHeight };
                };
                return { ...layout(el), children: [...el.children].map(layout) };
              });
              assert.ok(Math.abs(dimensions.height - (phone ? 44 : 32)) <= 2, JSON.stringify(dimensions));
            }
            assert.equal(await files.locator('.sum').textContent(), '4');
            assert.equal(await files.locator('.things-section-name').textContent(), 'FILES 4');
            await files.getByRole('button', { name: 'Add file', exact: true }).waitFor();
            await page.screenshot({ path: join(output, name + '-shelves.png'), fullPage: true });
            const collapsedFileHeight = await shelfHeight(files);
            const collapsedLinkHeight = await shelfHeight(links);
            await pages.locator('.knowledge-resource-more').click();
            assert.equal(await pages.locator('a.row:visible').count(), 50);
            assert.ok(Math.abs(await shelfHeight(files) - collapsedFileHeight) <= 1, 'opening Pages keeps the Files card at its own height');
            assert.ok(Math.abs(await shelfHeight(links) - collapsedLinkHeight) <= 1, 'opening Pages keeps the Links card at its own height');
            await pages.locator('a.row').first().press('Shift+ArrowDown');
            assert.equal(await pages.locator('a.row[aria-selected=true]').count(), 2);
            await pages.locator('a.row[aria-selected=true]').first().click({ button: 'right' });
            const batchMenu = page.getByRole('menu', { name: /pages/i });
            await batchMenu.waitFor();
            await page.keyboard.press('Escape');
            await batchMenu.waitFor({ state: 'hidden' });
            await page.keyboard.press('Escape');
            assert.equal(await pages.locator('.knowledge-resource-more').getAttribute('aria-expanded'), 'true');
            await files.locator('.knowledge-resource-more').click();
            assert.equal(await files.locator('a.thumb:visible').count(), 4);
            await links.getByRole('button', { name: /^All \d+ ›$/ }).click();
            assert.ok(await links.locator('.outcome-link:visible').count() >= 4);

            const feed = page.getByRole('tab', { name: 'Feed' });
            const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
            await feed.click();
            await page.locator('#topic-knowledge').waitFor({ state: 'hidden' });
            await page.evaluate(() => window.scrollTo(0, 230));
            const feedY = await page.evaluate(() => window.scrollY);
            assert.ok(feedY > 0, 'the fixture can scroll on Feed');
            await knowledge.evaluate(el => el.focus({ preventScroll: true }));
            await knowledge.press('Enter');
            const expandedPages = pages.locator('.knowledge-resource-more[aria-expanded=true]');
            await expandedPages.waitFor();
            const lowerRow = pages.locator('a.row').nth(31);
            await lowerRow.evaluate(row => row.scrollIntoView({ block: 'center' }));
            const knowledgeY = await page.evaluate(() => window.scrollY);
            assert.ok(knowledgeY > 680, 'the reader is well inside the expanded list');
            await feed.evaluate(el => el.focus({ preventScroll: true }));
            await feed.press('Enter');
            await page.waitForFunction(y => Math.abs(window.scrollY - y) <= 2, feedY);
            await knowledge.evaluate(el => el.focus({ preventScroll: true }));
            await knowledge.press('Enter');
            await expandedPages.waitFor();
            await page.waitForFunction(y => Math.abs(window.scrollY - y) <= 2, knowledgeY);
            assert.equal(await pages.locator('a.row:visible').count(), 50);
            assert.equal(await files.locator('a.thumb:visible').count(), 4);
            assert.equal(await links.locator('.outcome-link:visible').count(), 4);
            assert.ok(await lowerRow.evaluate(row => {
              const box = row.getBoundingClientRect();
              return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
            }), 'the page row stays visible at the restored scroll offset');

            const singlePage = await showTopic(page, origin, singleTopic);
            const singleRow = singlePage.locator('[data-key=notebook] a.row').filter({ hasText: 'Resource page 01' });
            await singleRow.waitFor();
            assert.equal(await singlePage.locator('[data-key=notebook] a.row:visible').count(), 1);
            assert.ok(await singleRow.getAttribute('href'));
            await singlePage.getByText('No files yet', { exact: true }).waitFor();
            const empty = await showTopic(page, origin, emptyTopic);
            await empty.getByText('No pages yet', { exact: true }).waitFor();

            const pagedShelf = await showTopic(page, origin, pagedTopic);
            const pagedFiles = pagedShelf.locator('[data-key=images]');
            let retriedFiles = false;
            if (engine === 'chromium' && width === 1280 && look === 'paper') {
              await page.route('**/api/view', route => {
                const request = route.request().postDataJSON();
                if (retriedFiles || request.name !== 'topic_files' || !request.args.cursor) return route.continue();
                retriedFiles = true;
                return route.fulfill({ status: 503, json: { error: { code: 'CAPABILITIES_UNAVAILABLE' } } });
              });
            }
            await pagedFiles.getByText('2+', { exact: true }).waitFor();
            await pagedFiles.getByText('Older messages may have more files.', { exact: true }).waitFor();
            assert.equal(await pagedFiles.locator('a.thumb:visible').count(), 2);
            const pagedPages = pagedShelf.locator('[data-key=notebook]');
            const pagedLinks = pagedShelf.locator('[data-key=previews]');
            await pagedPages.getByText('No pages yet', { exact: true }).waitFor();
            await pagedLinks.getByText('No links yet', { exact: true }).waitFor();
            const emptyPageHeight = await shelfHeight(pagedPages);
            const emptyLinkHeight = await shelfHeight(pagedLinks);
            const allFiles = pagedFiles.getByRole('button', { name: 'All files ›', exact: true });
            const showMore = pagedFiles.getByRole('button', { name: 'Show more files', exact: true });
            await allFiles.click();
            await showMore.click(); // Skip the empty 1,000-message window in this same request for more.
            await pagedFiles.locator('a.thumb:visible').nth(24).waitFor();
            assert.equal(await pagedFiles.locator('a.thumb:visible').count(), 25);
            await pagedFiles.getByText('25+', { exact: true }).waitFor();
            await showMore.click();
            await pagedFiles.getByRole('link', { name: 'Archive-1.txt', exact: true }).waitFor();
            assert.equal(await pagedFiles.locator('a.thumb:visible').count(), 29);
            await pagedFiles.getByText('29', { exact: true }).waitFor();
            assert.equal(await pagedFiles.getByRole('link', { name: 'Archive-28.txt', exact: true }).count(), 1);
            await showMore.waitFor({ state: 'hidden' });
            assert.ok(Math.abs(await shelfHeight(pagedPages) - emptyPageHeight) <= 1, 'opening all Files keeps the Pages card at its own height');
            assert.ok(Math.abs(await shelfHeight(pagedLinks) - emptyLinkHeight) <= 1, 'opening all Files keeps the Links card at its own height');
            if (engine === 'chromium' && width === 1280 && look === 'paper') assert.ok(retriedFiles);
            await page.screenshot({ path: join(output, name + '-all-files.png'), fullPage: true });
            await page.getByRole('tab', { name: /^Feed/ }).click();
            await page.getByRole('tab', { name: /^Knowledge/ }).click();
            await pagedFiles.getByRole('link', { name: 'Archive-1.txt', exact: true }).waitFor();
            const [fileTab] = await Promise.all([context.waitForEvent('page'),
              pagedFiles.getByRole('link', { name: 'Archive-1.txt', exact: true }).click()]);
            await fileTab.getByRole('heading', { name: 'Archive-1.txt', exact: true }).waitFor();
            const [download] = await Promise.all([fileTab.waitForEvent('download'),
              fileTab.getByRole('link', { name: 'Download', exact: true }).click()]);
            assert.equal(download.suggestedFilename(), 'Archive-1.txt');
            assert.equal(await readFile(await download.path(), 'utf8'), 'Archived content for Archive-1.txt');
            await fileTab.close();
            if (engine === 'chromium' && width === 1280 && look === 'paper') {
              await checkSparseRefresh(page, origin);
              await checkAllDuringPagesRefresh(page, origin);
            }
            // Leave this write until the final case so the seeded page totals stay exact.
            if (engine === 'webkit' && phone && look === 'paper') {
              await page.waitForLoadState('networkidle');
              await page.goto(origin + '/?topic=t1');
              await page.locator('body[data-ready=true]').waitFor();
              await page.locator('#phone-note').tap();
              await page.locator('#new-message-sheet[open] #inline-kind-note-card[aria-selected=true]').waitFor();
              await page.locator('#inline-writing-body').fill('A note for Knowledge\nThis note belongs to the topic.');
              await page.locator('#inline-send').tap();
              const editor = page.locator('.notebook-window-mobile[open]');
              const firstCard = editor.getByRole('textbox', { name: 'First card' });
              await firstCard.waitFor();
              assert.equal(await firstCard.inputValue(), 'A note for Knowledge\nThis note belongs to the topic.');
              await editor.getByRole('button', { name: 'Done', exact: true }).tap();
              const saved = page.locator('#notebook-sheet-dialog[open]');
              await saved.getByText('This note belongs to the topic.', { exact: true }).waitFor();
              await saved.getByRole('button', { name: 'Back, keeping your writing' }).tap();
              await page.getByRole('tab', { name: /^Knowledge/ }).tap();
              await page.locator('.knowledge-resources [data-key=notebook]').getByRole('link', { name: /A note for Knowledge/ }).waitFor();
            }
            assert.deepEqual(pageErrors, []);
            results.push({ engine, width, look, status: 'passed' });
            console.log(name + ' passed');
          } catch (error) {
            const shelves = await page.locator('.knowledge-resources details').evaluateAll(cards =>
              cards.map(card => ({ key: card.dataset.key, hidden: card.hidden, open: card.open,
                inert: Boolean(card.closest('[inert], [aria-hidden=true]')), text: card.textContent })));
            await writeFile(join(output, name + '-failure.json'), JSON.stringify(shelves, null, 2) + '\n');
            await page.screenshot({ path: join(output, name + '-failure.png'), fullPage: true });
            results.push({ engine, width, look, status: 'failed', error: error.stack });
            console.error(name, error.stack);
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  if (fixture.stdin.writable) fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, fixtureExit }, null, 2) + '\n');
  if (fixtureExit.code !== 0) console.error(errors());
}
assert.ok(results.length && results.every(result => result.status === 'passed'), 'every selected browser case passed');
