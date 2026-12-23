import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--wiki-links-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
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
    const backdrop = pixels();
    paint(getComputedStyle(element).color);
    const foreground = pixels();
    const luminance = color => color.map(x => x / 255)
      .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], .05);
    return Math.max(luminance(foreground), luminance(backdrop)) / Math.min(luminance(foreground), luminance(backdrop));
  });
}

async function holdWikiRead(page, id, name = 'internal_link', field = 'id') {
  let release, ended;
  const matches = request => {
    if (!request.url().endsWith('/api/view') || request.method() !== 'POST') return false;
    const read = request.postDataJSON();
    return read.name === name && read.args[field] === id;
  };
  const gate = new Promise(resolve => { release = resolve; });
  const finished = new Promise(resolve => { ended = resolve; });
  let held = false;
  const view = '**/api/view';
  const handle = async route => {
    if (held || !matches(route.request())) return route.fallback();
    held = true;
    await gate;
    try { await route.fulfill({ response: await route.fetch() }); }
    finally { ended(); }
  };
  await page.route(view, handle);
  return {
    start: page.waitForRequest(matches),
    async finish() {
      release();
      await finished;
      await page.unroute(view, handle);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    },
  };
}

try {
  const { origin } = await control({ method: 'ready' });
  const ids = await control({ method: 'wiki_links_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const feedUrl = '/?topic=t1';
  const knowledgeUrl = feedUrl + '&view=knowledge';
  const homeUrl = feedUrl + '&wiki=' + ids.wiki;
  const pageUrl = homeUrl + '&page=' + ids.page;
  const nextUrl = homeUrl + '&page=' + ids.next_page;
  const savedPageUrl = homeUrl + '&wiki_page=' + ids.page;
  const secretUrl = '/?topic=' + ids.private_topic + '&wiki=' + ids.private_wiki + '&page=' + ids.private_page;

  for (const width of [1280, 390]) {
    for (const look of ['black', 'paper']) {
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
        colorScheme: look === 'black' ? 'dark' : 'light' });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const sample = look + '-' + width;
      const reads = [], resources = [], pageErrors = [], cancelledReads = [], cancelledTimingCommands = [];
      const departingCommand = 'wiki-links-departing-command';
      const commandFetchFailure = 'wiki-links-command-fetch-failure';
      const commandAddress = origin + '/api/command';
      const trackErrors = target => {
        let leaving = false;
        const departureCommands = [], pendingOtherCommands = new Map();
        target.on('console', message => {
          const words = message.text();
          if (words.startsWith(commandFetchFailure + ' ')) {
            pageErrors.push(words.slice(commandFetchFailure.length + 1));
          } else if (leaving && words.startsWith(departingCommand + ' ')) {
            departureCommands.push(words.slice(departingCommand.length + 1));
          }
        });
        target.on('request', request => {
          if (request.isNavigationRequest() && request.frame() === target.mainFrame()) {
            leaving = true;
            departureCommands.length = 0;
          }
          if (engine === 'webkit' && request.method() === 'POST' &&
              request.url().split('?')[0] === commandAddress) {
            let kind;
            try { kind = request.postDataJSON()?.kind; } catch { /* Keep unfamiliar failures visible. */ }
            if (kind !== 'performance.record') pendingOtherCommands.set(request, kind ?? 'unknown command');
          }
        });
        target.on('requestfinished', request => pendingOtherCommands.delete(request));
        target.on('framenavigated', frame => { if (frame === target.mainFrame()) leaving = false; });
        target.on('requestfailed', request => {
          if (request.isNavigationRequest() && request.frame() === target.mainFrame()) leaving = false;
          if (pendingOtherCommands.has(request)) {
            pageErrors.push(`${pendingOtherCommands.get(request)}: ${request.failure()?.errorText}`);
            pendingOtherCommands.delete(request);
          }
        });
        target.on('pageerror', error => {
          const detail = error.stack?.split('\n')[0] ?? error.message;
          // WebKit reports a cancelled fetch as a page error when its owning document navigates away.
          if (engine === 'webkit' && leaving && detail === `Fetch API cannot load ${origin}/api/view due to access control checks.`) {
            cancelledReads.push(detail);
          } else if (engine === 'webkit' && leaving &&
              detail === `Fetch API cannot load ${commandAddress} due to access control checks.` &&
              !pendingOtherCommands.size && departureCommands.length &&
              departureCommands.every(kind => kind === 'performance.record')) {
            departureCommands.shift();
            cancelledTimingCommands.push(detail);
          } else pageErrors.push(detail);
        });
      };
      trackErrors(page);
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/view') reads.push(request.postDataJSON().name);
        if (/wiki-links|wiki-page-frame|topic-knowledge/.test(path)) resources.push(path);
      });
      await context.addInitScript(({ look, phone, departingCommand, commandFetchFailure }) => {
        localStorage.setItem('theseus-look', look);
        // WebKit can refuse a pagehide fetch before Playwright sees a request.
        if (departingCommand) {
          let leaving = false;
          let pendingOtherCommands = 0;
          window.addEventListener('pagehide', event => {
            if (!event.isTrusted) return;
            leaving = true;
            // A command already on its way can fail after the timing upload starts.
            if (pendingOtherCommands) console.debug(departingCommand, 'unfinished command');
          }, { capture: true });
          const fetchFromPage = window.fetch;
          window.fetch = (input, options) => {
            if (typeof input !== 'string' || options?.method !== 'POST' ||
                new URL(input, location.href).href !== location.origin + '/api/command') {
              return fetchFromPage(input, options);
            }
            let kind;
            try { kind = JSON.parse(options.body)?.kind; } catch { /* Keep unfamiliar failures visible. */ }
            if (leaving) console.debug(departingCommand, kind ?? 'unknown command');
            const result = fetchFromPage(input, options);
            if (kind !== 'performance.record') {
              pendingOtherCommands++;
              void result.then(() => { pendingOtherCommands--; }, error => {
                pendingOtherCommands--;
                console.debug(commandFetchFailure, kind ?? 'unknown command', String(error));
              });
            }
            return result;
          };
        }
        Object.defineProperty(navigator, 'clipboard', { value: {
          writeText: async words => { window.copiedWikiAddress = words; },
        } });
        if (phone) Object.defineProperty(navigator, 'share', { value: async data => { window.sharedWikiAddress = data; } });
      }, { look, phone, departingCommand: engine === 'webkit' ? departingCommand : null, commandFetchFailure });
      const address = path => origin + path;
      const location = path => page.waitForURL(address(path));
      const visit = async (target, path) => {
        if (engine === 'webkit' && target.url() !== 'about:blank') await target.waitForLoadState('networkidle');
        await target.goto(address(path));
      };
      const screenshot = label => page.screenshot({ path: join(output, sample + '-' + label + '.png') });
      const topic = page.locator('#topic-knowledge');
      const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
      const home = topic.locator('.wiki-page-title').filter({ hasText: /^Harbor records$/ });
      const contents = topic.getByRole('complementary', { name: 'Wiki Contents' });
      const pier = contents.getByRole('link', { name: /^Outer Pier/ });
      const beacon = contents.getByRole('link', { name: /^Beacon Point/ });
      const pierTitle = topic.getByRole('heading', { name: 'Outer Pier', exact: true });
      const beaconTitle = topic.getByRole('heading', { name: 'Beacon Point', exact: true });
      const deleted = topic.getByRole('heading', { name: 'This page was deleted' });
      const linkStatus = phone ? page.locator('.toast-tray > .copy-toast').last() : topic.locator('.wiki-copy-notice');
      const press = control => phone ? control.tap() : control.click();
      const openContents = async () => {
        if (!phone) return;
        const toggle = contents.getByRole('button', { name: /^Contents/ });
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.tap();
      };
      const select = async (link, path, heading) => {
        if (link === pier || link === beacon) await openContents();
        assert.equal(await link.getAttribute('href'), path.slice(1));
        await press(link);
        await location(path);
        await heading.waitFor();
      };
      const minimum = async (locator, label) => {
        const ratio = await contrast(locator);
        assert.ok(ratio >= 4.5, sample + ' ' + label + ' contrast: ' + ratio);
        return ratio;
      };

      await visit(page, feedUrl);
      await page.locator('body[data-ready=true]').waitFor();
      assert.deepEqual(reads.filter(name => name.startsWith('knowledge') || name === 'internal_link'), []);
      assert.deepEqual(resources, []);
      assert.equal(await knowledge.evaluate(el => el.tagName), 'A');
      const chooseWiki = topic.getByRole('button', { name: 'Harbor records' });
      if (phone) await select(knowledge, knowledgeUrl, chooseWiki);
      else {
        assert.equal(await knowledge.getAttribute('href'), knowledgeUrl.slice(1));
        await knowledge.press('Space');
        await location(knowledgeUrl);
        await chooseWiki.waitFor();
      }
      await press(chooseWiki);
      await location(homeUrl);
      await home.waitFor();
      assert.equal(await knowledge.getAttribute('href'), knowledgeUrl.slice(1));
      await openContents();
      const ratios = { knowledge: await minimum(knowledge, 'Knowledge tab'), contents: await minimum(pier, 'Contents link') };
      if (phone) {
        const box = await pier.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
        await contents.getByRole('button', { name: /^Contents/ }).tap();
      }
      await screenshot('home');

      if (!phone) {
        await topic.getByRole('button', { name: 'Copy link to this wiki' }).click();
        await linkStatus.getByText('Link copied').waitFor();
        assert.equal(new URL(await page.evaluate(() => window.copiedWikiAddress)).search, homeUrl.slice(1));
        const modified = { modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] };
        if (engine === 'chromium') {
          for (const options of [{ button: 'middle' }, modified]) {
            const opened = context.waitForEvent('page', { timeout: 12000 });
            await pier.click(options);
            const separate = await opened;
            await separate.waitForURL(address(pageUrl));
            await separate.getByRole('heading', { name: 'Outer Pier', exact: true }).waitFor();
            assert.equal(page.url(), address(homeUrl));
            await separate.close();
          }
        } else {
          // Playwright's WebKit automation does not expose a native background tab for a middle press.
          const separate = await context.newPage();
          await separate.goto(address(homeUrl));
          const separatePier = separate.getByRole('link', { name: /^Outer Pier/ });
          await separatePier.evaluate(anchor => anchor.addEventListener('click', event => {
            window.wikiModifiedPress = { modified: event.metaKey || event.ctrlKey, prevented: event.defaultPrevented };
          }, { once: true }));
          await separatePier.click(modified);
          assert.deepEqual(await separate.evaluate(() => window.wikiModifiedPress), { modified: true, prevented: false });
          const href = await separatePier.evaluate(link => link.href);
          await separatePier.click({ button: 'middle' });
          if (separate.url() === address(homeUrl)) await separate.goto(href);
          await separate.waitForURL(address(pageUrl));
          await separate.getByRole('heading', { name: 'Outer Pier', exact: true }).waitFor();
          await separate.close();
        }
      }

      await select(pier, pageUrl, pierTitle);
      const copy = topic.getByRole('button', { name: 'Copy link to this page' });
      const more = topic.getByRole('button', { name: 'Page actions', exact: true });
      ratios.more = await minimum(more, 'Page actions');
      if (phone) {
        assert.equal(await copy.isVisible(), false);
        const box = await more.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
        await press(more);
        const share = page.getByRole('menuitem', { name: 'Share…' });
        await share.waitFor();
        assert.ok((await share.boundingBox()).height >= 44);
        ratios.share = await minimum(share, 'Share…');
        await screenshot('share-sheet');
        await press(share);
        const shared = await page.evaluate(() => window.sharedWikiAddress);
        assert.equal(new URL(shared.url).search, pageUrl.slice(1));
        await press(more);
        await press(page.getByRole('menuitem', { name: 'Copy link' }));
      } else {
        ratios.copy = await minimum(copy, 'Copy link glyph');
        await copy.click();
      }
      await linkStatus.getByText('Link copied').waitFor();
      ratios.status = await minimum(linkStatus, 'Link copied');
      const copied = await page.evaluate(() => window.copiedWikiAddress);
      assert.match(copied, /^https?:\/\//);
      assert.equal(new URL(copied).search, pageUrl.slice(1));
      await screenshot('page');
      await linkStatus.getByText('Link copied').waitFor({ state: 'hidden' });

      await select(beacon, nextUrl, beaconTitle);
      await page.goBack();
      await location(pageUrl);
      await pierTitle.waitFor();
      await page.goBack();
      await location(homeUrl);
      await home.waitFor();
      await page.goBack();
      await location(knowledgeUrl);
      await topic.getByRole('button', { name: 'Harbor records' }).waitFor();
      await page.goBack();
      await location(feedUrl);
      await topic.waitFor({ state: 'hidden' });
      await page.goForward();
      await location(knowledgeUrl);
      await page.goForward();
      await location(homeUrl);
      await home.waitFor();
      await page.goForward();
      await location(pageUrl);
      await pierTitle.waitFor();
      await press(page.getByRole('tab', { name: /^Feed/ }));
      await location(feedUrl);
      await topic.waitFor({ state: 'hidden' });
      await page.goBack();
      await location(pageUrl);
      await pierTitle.waitFor();
      await page.goForward();
      await location(feedUrl);
      const postedLink = page.getByRole('link', { name: 'pier records' });
      await select(postedLink, pageUrl, pierTitle);
      await page.goBack();
      await postedLink.waitFor();
      await location(feedUrl);
      await visit(page, feedUrl + '&message=' + ids.message);
      const reader = page.locator('#reader[open]');
      await select(reader.getByRole('link', { name: 'pier records' }), pageUrl, pierTitle);
      await reader.waitFor({ state: 'hidden' });
      await page.goBack();
      await location(feedUrl);
      await postedLink.waitFor();

      if (!phone && look === 'black') {
        const feed = page.getByRole('tab', { name: /^Feed/ });
        const agents = page.getByRole('tab', { name: /^Agents/ });
        for (const tab of [feed, agents]) {
          const stale = await holdWikiRead(page, ids.page);
          await press(postedLink);
          await stale.start;
          await press(tab);
          await tab.and(page.locator('[aria-selected=true]')).waitFor();
          await stale.finish();
          assert.equal(page.url(), address(feedUrl));
          await topic.waitFor({ state: 'hidden' });
          await press(feed);
        }

        await select(postedLink, pageUrl, pierTitle);
        await select(beacon, nextUrl, beaconTitle);
        const back = await holdWikiRead(page, ids.page);
        await page.evaluate(() => history.back());
        await back.start;
        await page.evaluate(() => history.forward());
        await location(nextUrl);
        await back.finish();
        await beaconTitle.waitFor();
        assert.equal(await pierTitle.count(), 0);

        const interrupted = await holdWikiRead(page, ids.page);
        await page.evaluate(() => history.back());
        await interrupted.start;
        const readCount = reads.filter(name => name === 'internal_link').length;
        await select(contents.getByRole('link', { name: 'Harbor records', exact: true }), homeUrl, home);
        await interrupted.finish();
        await home.waitFor();
        assert.equal(page.url(), address(homeUrl));
        assert.equal(reads.filter(name => name === 'internal_link').length, readCount);

        await select(pier, pageUrl, pierTitle);
        await select(beacon, nextUrl, beaconTitle);
        const leaving = await holdWikiRead(page, ids.page);
        await page.evaluate(() => history.back());
        await leaving.start;
        const chosen = await holdWikiRead(page, ids.page, 'knowledge_wiki_sections', 'page_id');
        await press(pier);
        await chosen.start;
        await leaving.finish();
        await location(nextUrl);
        await chosen.finish();
        await location(pageUrl);
        await pierTitle.waitFor();

        const outline = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
        const disclosure = outline.locator('.ol-disclosure');
        if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
        const topicLink = outline.locator('a[data-topic-id="t1"]').first();
        await topicLink.waitFor();
        await select(beacon, nextUrl, beaconTitle);
        const railBack = await holdWikiRead(page, ids.page);
        await page.evaluate(() => history.back());
        await railBack.start;
        await press(topicLink);
        await location(feedUrl);
        await railBack.finish();
        await topic.waitFor({ state: 'hidden' });
        assert.equal(page.url(), address(feedUrl));
      }

      await visit(page, savedPageUrl);
      await pierTitle.waitFor();
      if (phone) {
        await press(more);
        await press(page.getByRole('menuitem', { name: 'Copy link' }));
      } else await copy.click();
      await linkStatus.getByText('Link copied').waitFor();
      assert.equal(new URL(await page.evaluate(() => window.copiedWikiAddress)).search, pageUrl.slice(1));

      const denied = await context.newPage();
      denied.setDefaultTimeout(12000);
      trackErrors(denied);
      const deniedReads = [];
      denied.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') deniedReads.push(request.postDataJSON().name);
      });
      const denial = denied.locator('#topic-knowledge');
      const closed = denial.getByRole('heading', { name: 'This wiki page isn’t open to you' });
      const unrelated = feedUrl + '&wiki=' + ids.other_wiki + '&page=' + ids.page;
      for (const bad of [secretUrl, secretUrl.replace('&page=', '&wiki_page='), unrelated,
        unrelated.replace('&page=', '&wiki_page='), homeUrl + '&page=kp-unknown', feedUrl + '&wiki=wiki-unknown']) {
        await visit(denied, bad);
        await closed.waitFor();
        assert.deepEqual(deniedReads.filter(name => name.startsWith('knowledge')), [], 'a scope refusal requests no Wiki contents');
        assert.doesNotMatch(await denial.innerText(), /Harbor records|Private Guide|Restricted Survey|Outer Pier/);
      }
      ratios.closed = await minimum(denial.locator('.wiki-link-notice p'), 'closed reason');
      await denied.screenshot({ path: join(output, sample + '-closed.png') });
      await visit(denied, pageUrl + '&wiki_page=' + ids.page);
      await denied.getByText(/This destination link is incomplete or ambiguous/).waitFor();
      await denied.close();

      const removed = await control({ method: 'wiki_links_delete', page: ids.page, step: sample });
      await visit(page, savedPageUrl);
      await deleted.waitFor();
      await visit(page, pageUrl);
      await deleted.waitFor();
      const words = topic.getByText('Its facts are still in Knowledge. The rest of Harbor records is here.');
      ratios.deleted = await minimum(words, 'deleted reason');
      const openHome = topic.getByRole('button', { name: 'Open Harbor records' });
      ratios.openHome = await minimum(openHome, 'Open Harbor records');
      if (phone) assert.ok((await openHome.boundingBox()).height >= 44);
      await screenshot('deleted');
      await press(openHome);
      await location(homeUrl);
      await home.waitFor();
      await page.goBack();
      await deleted.waitFor();
      await control({ method: 'wiki_links_undo', page: ids.page, step: sample, operation_id: removed.operation_id,
        page_revision: removed.result.page_revision });
      await visit(page, pageUrl);
      await location(pageUrl);
      await pierTitle.waitFor();

      if (!phone && look === 'paper') {
        const initialDocument = await page.evaluateHandle(() => document.body);
        const titleLines = await pierTitle.evaluate(heading => {
          const range = heading.ownerDocument.createRange();
          range.selectNodeContents(heading);
          return new Set([...range.getClientRects()].map(rect => rect.top)).size;
        });
        assert.equal(titleLines, 1, 'the short page heading fits on one line');
        const findAcross = async label => {
          await contents.getByRole('button', { name: 'Search this wiki', exact: true }).click();
          await contents.getByRole('combobox', { name: 'Search scope' }).selectOption('all');
          await contents.getByRole('searchbox', { name: 'Search all wikis' }).fill(label);
          const result = contents.getByRole('link', { name: new RegExp('^' + label) });
          await result.waitFor();
          return result;
        };
        const local = await findAcross('East Pier Survey');
        const otherAddress = feedUrl + '&wiki=' + ids.other_wiki + '&page=' + ids.other_page;
        await select(local, otherAddress, topic.getByRole('heading', { name: 'East Pier Survey', exact: true }));
        const foreign = await findAcross('Far Pier Survey');
        const foreignAddress = '?topic=' + ids.foreign_topic + '&wiki=' + ids.foreign_wiki + '&page=' + ids.foreign_page;
        assert.equal(await foreign.getAttribute('href'), foreignAddress);
        await press(foreign);
        await topic.getByRole('heading', { name: 'Far Pier Survey', exact: true }).waitFor();
        await location(knowledgeUrl);
        assert.equal(await page.evaluate(body => body === document.body, initialDocument), true,
          'plain search link presses stay in the app');
      }

      assert.deepEqual(pageErrors, []);
      report.push({ engine, look, width, ratios, copied, cancelledReads: cancelledReads.length,
        cancelledTimingCommands: cancelledTimingCommands.length });
      await context.close();
    }
  }
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  if (status.code && status.code !== 0) throw Error(errors());
}
