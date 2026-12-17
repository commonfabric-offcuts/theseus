import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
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

async function showKnowledge(page, origin, topic) {
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  return page.locator('#topic-knowledge');
}

function wikiRead(request) {
  return request.method() === 'POST' && new URL(request.url()).pathname === '/api/view' &&
    request.postDataJSON().name === 'knowledge_wikis';
}

function mountainSearch(request) {
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return false;
  const { name, args } = request.postDataJSON();
  return name === 'search' && args.query === 'mountain';
}

async function assertCardFits(card, sources) {
  const list = card.locator('.knowledge-card-field .knowledge-source-list');
  await list.getByText(sources[1], { exact: true }).waitFor();
  const layout = await list.evaluate(element => {
    const box = element.closest('.knowledge-card').getBoundingClientRect();
    const links = [...element.querySelectorAll('.knowledge-source')].map(link => {
      const rect = link.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, height: rect.height,
        overflow: link.scrollWidth - link.clientWidth, display: getComputedStyle(link).display };
    });
    return { left: box.left, right: box.right, display: getComputedStyle(element).display, links };
  });
  assert.equal(layout.links.length, 2);
  assert.ok(layout.links[1].top >= layout.links[0].top + layout.links[0].height, JSON.stringify(layout));
  for (const link of layout.links) {
    assert.ok(link.left >= layout.left && link.right <= layout.right, JSON.stringify(layout));
    assert.ok(link.overflow <= 1, JSON.stringify(layout));
  }
}

try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'item_757', action: 'knowledge_home_setup' });
  // A Conversation opens Outcome Knowledge. Exercise ordinary wiki retry in a topic
  // with no wikis, where the fact linked into w1 stays visible during the failure.
  const blankTopic = 'knowledge-home-no-wiki';
  const [created] = await control({ method: 'navigation_topics', topics: [{ id: blankTopic, title: 'Unfiled records' }] });
  assert.equal(created.status, 'committed', JSON.stringify(created.error));
  for (const engine of ['chromium', 'webkit']) {
    if (process.env.AIM_ENGINE && engine !== process.env.AIM_ENGINE) continue;
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1512, 1280, 390]) {
        if (process.env.W && width !== Number(process.env.W)) continue;
        for (const look of ['black', 'paper']) {
          if (process.env.LOOK && look !== process.env.LOOK) continue;
          const name = [engine, width, look].join('-');
          const phone = width === 390;
          const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
            isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
          try {
            const page = await context.newPage();
            page.setDefaultTimeout(15000);
            const searches = [], pageErrors = [];
            page.on('pageerror', error => pageErrors.push(error.message));
            page.on('request', request => {
              if (new URL(request.url()).pathname !== '/api/view' || request.method() !== 'POST') return;
              const read = request.postDataJSON();
              if (read.name === 'search') searches.push(read.args);
            });
            await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
            let resumeWikis, resumeMountain;
            const delayedWikis = new Promise(resolve => { resumeWikis = resolve; });
            const delayedMountain = new Promise(resolve => { resumeMountain = resolve; });
            await page.route('**/api/view', async route => {
              if (wikiRead(route.request())) await delayedWikis;
              if (mountainSearch(route.request())) await delayedMountain;
              await route.continue();
            });
            const wikiRequest = page.waitForRequest(wikiRead);
            let knowledge;
            try {
              [knowledge] = await Promise.all([showKnowledge(page, origin, 't1'), wikiRequest]);
              await knowledge.locator('.knowledge-summary').filter({ hasText: /3 facts/ }).waitFor();
              assert.equal(await knowledge.locator('.knowledge-facts').isVisible(), false);
              assert.equal(await knowledge.locator('.knowledge-facts-back').isVisible(), false);
              assert.equal(await knowledge.locator('.knowledge-all-facts').isVisible(), false);
            } finally {
              resumeWikis();
            }
            const wiki = knowledge.getByRole('button', { name: seed.wiki_name, exact: true });
            await wiki.waitFor();
            assert.equal(await knowledge.locator('.topic-wiki-choice').count(), 3);
            assert.equal(await knowledge.locator('.topic-wiki-choice img').count(), 0);
            assert.match(await knowledge.locator('.knowledge-summary').textContent(), /3 facts · 3 wikis/);
            const wrap = await wiki.locator('.topic-wiki-label').evaluate(label => {
              const style = getComputedStyle(label);
              return { lines: label.getBoundingClientRect().height / parseFloat(style.lineHeight),
                clamp: style.webkitLineClamp, overflow: label.scrollWidth - label.clientWidth };
            });
            assert.equal(wrap.clamp, '2');
            assert.ok(wrap.lines <= 2.1 && wrap.overflow <= 1, JSON.stringify(wrap));
            const allFacts = knowledge.getByRole('button', { name: /^All facts/ });
            assert.match(await allFacts.textContent(), /2 not in a wiki yet/);
            await knowledge.getByRole('button', { name: /New wiki/ }).waitFor();
            const search = knowledge.getByRole('searchbox', { name: 'Search facts and pages' });
            if (phone) {
              assert.equal(await search.evaluate(el => getComputedStyle(el).fontSize), '16px');
              for (const button of [wiki, allFacts, knowledge.locator('.knowledge-tell'), knowledge.locator('.knowledge-new-wiki')]) {
                assert.ok((await button.boundingBox()).height >= 44);
              }
            }
            await page.screenshot({ path: join(output, name + '-home.png') });

            await allFacts.click();
            const back = knowledge.getByRole('button', { name: '‹ Knowledge' });
            await back.click();
            assert.equal(await allFacts.evaluate(row => row === document.activeElement), true);
            await search.fill('Harbor');
            const hits = knowledge.locator('.knowledge-search-row');
            await hits.first().waitFor();
            assert.equal(searches.length, 1);
            assert.deepEqual(searches[0].kinds, ['knowledge_page', 'knowledge']);
            assert.match(await hits.first().textContent(), /^Harbor insurance/);
            const mountainRequest = page.waitForRequest(mountainSearch);
            try {
              await search.fill('mountain');
              await mountainRequest;
              assert.equal(await hits.first().isVisible(), false, 'Harbor results are actionable during the Mountain search');
            } finally {
              resumeMountain();
            }
            await knowledge.getByText('No matching facts or pages.', { exact: true }).waitFor();
            await search.fill('Harbor');
            const factHit = hits.filter({ hasText: seed.fact_words });
            await factHit.click();
            const card = page.getByRole('complementary', { name: 'Fact card' });
            await assertCardFits(card, seed.sources);
            if (!phone) {
              const actions = await card.locator('[data-fact-action]').evaluateAll(buttons =>
                buttons.map(button => ({ action: button.dataset.factAction, top: button.offsetTop,
                  height: button.getBoundingClientRect().height,
                  overflow: button.scrollWidth - button.clientWidth })));
              assert.deepEqual(actions.map(button => button.action), ['pin', 'correct', 'retire', 'link']);
              assert.ok(actions.every(button => button.top === actions[0].top && Math.abs(button.height - 28) <= 1 &&
                button.overflow <= 1), JSON.stringify(actions));
            }
            await page.screenshot({ path: join(output, name + '-fact.png') });
            await card.getByRole('button', { name: 'Close', exact: true }).click();
            assert.ok(await factHit.evaluate(button => button === document.activeElement));
            await search.fill('paper copy');
            const linkedHit = hits.filter({ hasText: seed.linked_words });
            await linkedHit.click();
            await card.getByRole('button', { name: 'Link into…', exact: true }).waitFor();
            await card.getByRole('button', { name: 'Close', exact: true }).click();

            await wiki.click();
            const tell = knowledge.locator('.wiki-overview-tell');
            await tell.waitFor();
            const titleText = knowledge.locator('.wiki-overview-header .wiki-page-title');
            const title = await titleText.boundingBox();
            const titleSize = await titleText.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
            const button = await tell.boundingBox();
            if (phone) {
              assert.ok(button.y >= title.y + title.height && button.height >= 44);
              assert.ok(Math.abs(titleSize - 26.4) <= 0.1, String(titleSize));
            } else {
              assert.ok(button.x >= title.x + title.width && button.y < title.y + title.height);
              assert.equal(titleSize, 36);
            }
            await page.screenshot({ path: join(output, name + '-front.png') });
            await tell.click();
            const chip = page.locator('#inline-wiki-subject');
            await chip.waitFor();
            assert.match(await chip.textContent(), /^About Rivera household records/);
            await chip.click();
            await chip.waitFor({ state: 'hidden' });
            await page.locator('#new-message-close').click();
            await page.locator('#new-message-sheet').waitFor({ state: 'hidden' });
            await page.getByRole('tab', { name: 'Feed' }).click();
            const link = page.getByRole('link', { name: 'Open the Harbor policy fact' });
            await link.click();
            await page.locator('#topic-knowledge .knowledge-facts-back:not([hidden])').waitFor();
            await assertCardFits(page.getByRole('complementary', { name: 'Fact card' }), seed.sources);

            async function openOtherTopic(topic, failFirstWikiRead = false) {
              const other = await context.newPage();
              other.setDefaultTimeout(15000);
              other.on('pageerror', error => pageErrors.push(error.message));
              if (failFirstWikiRead) {
                await other.route('**/api/view', async route => {
                  if (!failFirstWikiRead || !wikiRead(route.request())) return route.continue();
                  failFirstWikiRead = false;
                  return route.fulfill({ status: 500, json: { error: { message: 'Wiki list is temporarily unavailable.' } } });
                });
              }
              return showKnowledge(other, origin, topic);
            }

            const blank = await openOtherTopic(blankTopic, true);
            await blank.getByText(seed.linked_words, { exact: true }).waitFor();
            await blank.getByRole('button', { name: 'Retry wikis' }).click();
            await blank.getByRole('button', { name: /New wiki/ }).waitFor();
            const shared = await openOtherTopic(seed.shared_topic);
            await shared.getByRole('button', { name: 'Shared records', exact: true }).waitFor();
            assert.equal(await shared.getByRole('button', { name: /New wiki/ }).count(), 0);
            assert.deepEqual(pageErrors, []);
            results.push({ engine, width, look, status: 'passed' });
            console.log(name + ' passed');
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
