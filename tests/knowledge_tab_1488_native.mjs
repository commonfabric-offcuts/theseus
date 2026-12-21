import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py',
  '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [];
const fieldNotes = 'Field notes.txt';
const outcomeWikiName = 'Outcome records';
const outcomePageName = 'Harbor field office';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/mS0AAAAASUVORK5CYII=';

async function seedOutcomeWikiPage({ origin, token, actor, instance_id }) {
  const { items } = await control({
    method: 'agent_view', actor, name: 'outcome_knowledge_wikis', args: { workspace_id: 'w1' },
  });
  const wiki = items.find(row => row.name === outcomeWikiName);
  assert.ok(wiki);
  const api = new Api(token, (path, init) => fetch(new URL(path, origin), {
    ...init, headers: { ...init.headers, Origin: origin },
  }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const receipt = await api.command({
    v: 1, instance_id, operation_id: 'knowledge-tab-outcome-page',
    kind: 'knowledge.wiki_page_create', target: { wiki_id: wiki.id },
    args: { name: outcomePageName, kind: 'Place', allow_duplicate: false,
      instructions: '', attachments: [], photo_ref: null },
    expected: { authority: { authority_id, authority_epoch } },
  });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result.page_id;
}

async function seedFileDiscussion(topic, scope) {
  const operation = 'knowledge-tab-' + scope;
  const carrier = await control({
    method: 'agent_message', sender: 'person', source: 'topic', topic_id: topic,
    operation_id: operation, body: 'Field notes from the survey.',
    attachments: [{ name: fieldNotes, text: 'Survey notes.' }],
  });
  assert.equal(carrier.status, 'committed', JSON.stringify(carrier.error));
  const discussion = await control({
    method: 'agent_message', sender: 'person', whole_topic: true, topic_id: topic,
    operation_id: operation + '-discussion', body: 'Where are the field notes kept?',
    post_args: { subjects: [{ kind: 'file', ref: operation + '-media-0' }] },
  });
  assert.equal(discussion.status, 'committed', JSON.stringify(discussion.error));
}

async function protectSelectedImage(page, thread) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (value?.kind === 'upload-bytes-v1') throw Error('Fixture could not save image bytes');
      return put.call(this, value, ...args);
    };
  });
  await thread.getByRole('button', { name: 'Add to this message', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await thread.getByRole('button', { name: 'Add file', exact: true }).click();
  await (await chooser).setFiles({
    name: 'unsaved.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  });
  await thread.getByText('unsaved.png · Bytes not saved on this device', { exact: true }).waitFor();
}

try {
  const ready = await control({ method: 'ready' });
  const { origin } = ready;
  const seed = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  const outcomePage = await seedOutcomeWikiPage(ready);
  const scopes = [
    ['topic', 't1', seed.wiki_name, seed.page, 'Harbor insurance'],
    ['conversation', seed.conversation, outcomeWikiName, outcomePage, outcomePageName],
  ];
  for (const [scope, topic] of scopes) await seedFileDiscussion(topic, scope);
  for (const engine of ['chromium', 'webkit']) {
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) for (const [scope, topic, wikiName, pageId, title] of scopes) {
        const name = [engine, width, scope].join('-');
        if (process.env.AIM_CASE && process.env.AIM_CASE !== name) continue;
        const phone = width === 390;
        const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
          isMobile: phone, colorScheme: 'dark', reducedMotion: 'reduce' });
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        try {
          await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
          const feedUrl = origin + '/?topic=' + encodeURIComponent(topic);
          const overviewUrl = feedUrl + '&view=knowledge';
          const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
          const feed = page.getByRole('tab', { name: /^Feed/ });
          const agents = page.getByRole('tab', { name: /^Agents/ });
          const home = page.locator('#topic-knowledge .topic-knowledge-home[data-view="cards"]:visible');
          const wiki = page.getByRole('button', { name: wikiName, exact: true });
          const wikiPanel = page.locator('.wiki-overview-header');
          const press = locator => phone ? locator.tap() : locator.click();
          const reads = [];
          page.on('request', request => {
            if (request.url() === origin + '/api/view' && request.method() === 'POST') {
              reads.push(request.postDataJSON().name);
            }
          });
          const overview = async () => {
            await page.waitForURL(overviewUrl);
            await home.waitFor();
            assert.equal(await knowledge.evaluate(link => link.href), overviewUrl);
            assert.equal(await knowledge.getAttribute('aria-selected'), 'true');
          };
          await page.goto(feedUrl);
          await page.locator('body[data-ready=true]').waitFor();
          await press(knowledge);
          await overview();
          await press(wiki);
          await wikiPanel.waitFor();
          await page.waitForURL(url => url.searchParams.has('wiki'));
          const wikiUrl = page.url();
          const hrefInWiki = await knowledge.evaluate(link => link.href);
          await press(feed);
          await page.waitForURL(feedUrl);
          const beforeTabReads = reads.length;
          await press(knowledge);
          await page.waitForURL(url => url.href === overviewUrl || url.href === wikiUrl);
          const address = page.url();
          await (address === overviewUrl ? home : wikiPanel).waitFor();
          await page.screenshot({ path: join(output, name + '-feed-return.png') });
          console.log(name, JSON.stringify({ hrefInWiki, address }));
          assert.equal(address, overviewUrl, 'Feed → Knowledge must open the overview');
          assert.equal(hrefInWiki, overviewUrl, 'The tab link inside a wiki must target the overview');
          await overview();
          assert.ok(!reads.slice(beforeTabReads).includes('internal_link'), 'Tab must not resolve a saved wiki link');

          await page.goBack();
          await page.waitForURL(feedUrl);
          await page.goBack();
          await page.waitForURL(wikiUrl);
          await wikiPanel.waitFor();
          await page.goForward();
          await page.waitForURL(feedUrl);
          await page.goForward();
          await overview();

          await press(wiki);
          await page.waitForURL(wikiUrl);
          await wikiPanel.waitFor();
          await press(agents);
          await page.waitForURL(feedUrl + '&view=agents');
          await press(knowledge);
          await overview();
          await press(knowledge);
          await overview();
          await page.goBack();
          await page.waitForURL(feedUrl + '&view=agents');

          await press(knowledge);
          await overview();
          await press(wiki);
          await page.waitForURL(wikiUrl);
          await wikiPanel.waitFor();
          await press(knowledge);
          await overview().catch(error => {
            throw Error('The Knowledge tab must return from an open wiki', { cause: error });
          });
          await page.goBack();
          await page.waitForURL(wikiUrl);
          await wikiPanel.waitFor();
          await page.goForward();
          await overview();

          const allFacts = home.getByRole('button', { name: /^All facts/ });
          const facts = page.locator('#topic-knowledge .knowledge-facts:visible');
          await press(allFacts);
          await facts.waitFor();
          await press(knowledge);
          await overview();
          await facts.waitFor({ state: 'hidden' });
          await press(allFacts);
          await facts.waitFor();
          await press(feed);
          await page.waitForURL(feedUrl);
          await press(knowledge);
          await overview();

          await press(feed);
          await page.waitForURL(feedUrl);
          const subject = page.getByRole('button', { name: 'About · ' + fieldNotes + ' ↗', exact: true });
          await subject.click();
          const thread = page.locator('.knowledge-file-discussion');
          await thread.getByRole('heading', { name: fieldNotes, exact: true }).waitFor();
          await thread.getByText('Where are the field notes kept?', { exact: true }).waitFor();
          const reply = thread.getByRole('textbox', { name: 'Reply about ' + fieldNotes + '…' });
          const words = 'Keep this reply while the image is unsaved in ' + name + '.';
          await reply.fill(words);
          await protectSelectedImage(page, thread);
          const beforeGuard = page.url();
          await press(knowledge);
          await thread.getByText('Keep the discussion open until your writing and selected images are saved.',
            { exact: true }).waitFor();
          assert.equal(page.url(), beforeGuard);
          assert.equal(await reply.evaluate(el => el.value ?? el.textContent), words);
          await press(thread.getByRole('button', { name: 'Remove unsaved.png', exact: true }));
          await thread.locator('[data-save="saved"], [data-save="device"]').waitFor({ state: 'attached' });
          await press(knowledge);
          await overview();
          await thread.waitFor({ state: 'detached' });
          await press(feed);
          await page.waitForURL(feedUrl);
          await subject.click();
          await reply.waitFor();
          assert.equal(await reply.evaluate(el => el.value ?? el.textContent), words, 'The protected reply is restored');
          await press(knowledge);
          await overview();

          const direct = await context.newPage();
          direct.setDefaultTimeout(10000);
          try {
            const url = wikiUrl + '&page=' + pageId;
            await direct.goto(url);
            await direct.getByRole('heading', { name: title, exact: true }).waitFor();
            await direct.waitForURL(url);
            const directTab = direct.getByRole('tab', { name: /^Knowledge/ });
            assert.equal(await directTab.evaluate(link => link.href), overviewUrl);
            await press(directTab);
            await direct.waitForURL(overviewUrl);
            await direct.locator('.topic-knowledge-home[data-view="cards"]:visible').waitFor();
            await direct.goBack();
            await direct.waitForURL(url);
            await direct.getByRole('heading', { name: title, exact: true }).waitFor();
            await direct.goForward();
            await direct.waitForURL(overviewUrl);
            await direct.locator('.topic-knowledge-home[data-view="cards"]:visible').waitFor();
          } finally {
            await direct.close();
          }
          console.log(name, 'overview origins, guarded writing, and exact history passed');
        } catch (error) {
          failures.push(new Error(name, { cause: error }));
          console.error(name, error.message);
          await page.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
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
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}

if (failures.length) throw new AggregateError(failures, 'Knowledge overview navigation failed');
