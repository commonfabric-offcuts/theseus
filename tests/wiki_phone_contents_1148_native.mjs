import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine = 'chromium', look = 'black', scheme = 'dark', output] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const pageErrors = [];
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { wiki, project_name: projectName } = await control({
    method: 'wiki_frame_setup', second_wiki: true, discussions: true, records_contents: true,
  });
  const contents = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  const project = contents.items.find(item => item.name === projectName);
  const projectFacts = await control({
    method: 'agent_view', actor, name: 'knowledge_page',
    args: { wiki_id: wiki, page_id: project.id, section: 'About' },
  });
  const discussion = await control({ method: 'wiki_frame_discuss', fact_id: projectFacts.items[0].fact_id });
  assert.equal(discussion.status, 'committed');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  if (output) await mkdir(output, { recursive: true });

  const newPageAt = async (width, mobile) => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme: scheme,
      hasTouch: mobile, isMobile: mobile });
    page.on('pageerror', error => pageErrors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    return page;
  };

  const open = async (width, mobile, name = 'Harbor Field Guide Learns', count = 6,
    { retry = false, firstPaintDelay = null } = {}) => {
    const page = await newPageAt(width, mobile);
    const reads = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
    });
    let firstContentsRead = true;
    if (retry || firstPaintDelay) await page.route(url => url.pathname === '/api/view', async route => {
      if (!firstContentsRead || route.request().postDataJSON().name !== 'knowledge_wiki_contents') return route.continue();
      firstContentsRead = false;
      if (retry) {
        return route.fulfill({ status: 503, json: { error: { code: 'UNREADABLE_CONTENTS', message: 'Contents read failed.' } } });
      }
      await new Promise(resolve => setTimeout(resolve, firstPaintDelay));
      return route.continue();
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.deepEqual(reads.filter(name => name.startsWith('knowledge_')), []);
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    if (firstPaintDelay !== null) await page.evaluate(() => {
      window.frontPaints = [];
      function sample() {
        const frame = document.querySelector('.wiki-page-frame');
        const title = frame?.querySelector('.wiki-overview-header .wiki-page-title');
        const firstRow = frame?.querySelector('.wiki-contents-row[data-page-key]:not([data-page-key=""])');
        const state = {
          title: title?.getClientRects().length ? Math.round(title.getBoundingClientRect().top) : null,
          list: Boolean(firstRow?.getClientRects().length),
          opening: frame?.querySelector('.wiki-page-body [role=status]')?.textContent === 'Opening wiki…',
        };
        const prior = window.frontPaints.at(-1);
        if (!prior || prior.title !== state.title || prior.list !== state.list || prior.opening !== state.opening) {
          window.frontPaints.push(state);
        }
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    await page.getByRole('button', { name, exact: true }).click();
    const frame = page.locator('.wiki-page-frame');
    const rail = frame.getByRole('complementary', { name: 'Wiki Contents' });
    if (retry) {
      const retryButton = rail.getByRole('button', { name: 'Retry Contents', exact: true });
      await retryButton.waitFor();
      const title = frame.getByRole('heading', { name, exact: true });
      assert.equal(await title.evaluate(heading => heading === document.activeElement), true);
      await retryButton.tap();
    }
    await rail.locator('.wiki-contents-count').filter({ hasText: new RegExp('^' + count + '$') })
      .waitFor({ state: 'attached' });
    return { page, rail, frame, reads };
  };

  const { page, rail, frame, reads } = await open(390, true);
  const toggle = rail.getByRole('button', { name: /^Contents · 6/ });
  const back = rail.getByRole('button', { name: '‹ Wikis', exact: true });
  const search = rail.getByRole('button', { name: 'Search this wiki', exact: true });
  const newPage = rail.getByRole('button', { name: '＋ New page', exact: true });
  const list = rail.locator('.wiki-contents-list');
  assert.equal(await toggle.count(), 1, 'phones start with a Contents disclosure');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await list.isVisible(), false);
  const bar = await Promise.all([back, toggle, search, newPage].map(button => button.boundingBox()));
  assert.ok(bar.every(box => box.width >= 44 && box.height >= 44 && Math.abs(box.y - bar[0].y) < 1),
    JSON.stringify(bar));
  assert.ok(await toggle.evaluate(button => button.scrollWidth <= button.clientWidth));
  const contrast = () => toggle.evaluate(button => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const layer = color => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    };
    const luminance = () => {
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(component => {
        const value = component / 255;
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const style = getComputedStyle(button);
    layer(getComputedStyle(button.closest('.wiki-page-frame')).backgroundColor);
    layer(style.backgroundColor);
    const background = luminance();
    layer(style.color);
    const text = luminance();
    return (Math.max(background, text) + .05) / (Math.min(background, text) + .05);
  });
  assert.ok(await contrast() >= 4.5);
  await toggle.hover();
  assert.ok(await contrast() >= 4.5);
  const heading = frame.locator('.wiki-page-title').filter({ hasText: /^Harbor Field Guide$/ });
  const start = await heading.boundingBox();
  assert.ok(start.y < bar[0].y + 135, JSON.stringify({ bar, start }));
  if (output) await page.screenshot({ path: join(output, 'closed.png') });

  const narrow = await open(320, true);
  const reply = 'A new project discussion reply while Contents is closed.';
  const narrowTitle = narrow.frame.locator('.wiki-page-title');
  const narrowUnread = narrow.rail.locator('.wiki-contents-toggle-unread');
  const unreadRefresh = narrow.page.waitForResponse(async response => {
    const request = response.request();
    return new URL(request.url()).pathname === '/api/view' &&
      request.postDataJSON().name === 'knowledge_wiki_contents' &&
      (await response.json()).unread_counts?.[project.id] === 1;
  });
  const heldTitle = await narrowTitle.boundingBox();
  await narrow.page.mouse.move(heldTitle.x + heldTitle.width / 2, heldTitle.y + heldTitle.height / 2);
  await narrow.page.mouse.down();
  try {
    await control({ method: 'wiki_frame_cli_reply', parent: discussion.result.message_id, body: reply });
    await (await unreadRefresh).finished();
    await narrow.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await narrowUnread.isVisible(), false, 'unread waits while a press is held on the page');
    assert.deepEqual(await narrowTitle.boundingBox(), heldTitle);
  } finally {
    await narrow.page.mouse.up();
  }
  for (const phone of [{ page, rail }, narrow]) {
    const summary = phone.rail.getByRole('button', { name: /^Contents · 6/ });
    const unread = summary.locator('.discussion-unread');
    await unread.filter({ hasText: /^1 new$/ }).waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    assert.ok(await summary.evaluate(button => button.scrollWidth <= button.clientWidth));
    assert.equal(await unread.evaluate(mark => {
      const box = mark.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === mark.closest('button');
    }), true);
    await summary.tap();
    assert.equal(await unread.isVisible(), false);
    const projectMark = phone.rail.locator('[data-page-key="' + project.id + '"] .discussion-unread');
    await projectMark.filter({ hasText: /^1 new$/ }).waitFor();
    await summary.tap();
    await unread.waitFor();
    const width = phone.page.viewportSize().width;
    if (output) await phone.page.screenshot({ path: join(output, 'unread-' + width + '.png') });

    const searchButton = phone.rail.getByRole('button', { name: 'Search this wiki', exact: true });
    await searchButton.tap();
    const input = phone.rail.getByRole('searchbox', { name: 'Search this wiki', exact: true });
    const results = phone.rail.locator('.wiki-contents-caption');
    const resultsHeading = results.getByRole('heading', { name: 'Results', exact: true });
    const resultCount = results.locator('.wiki-contents-count');
    await input.fill('West Pier');
    await phone.rail.getByRole('link', { name: 'West Pier', exact: true }).waitFor();
    assert.equal(await resultsHeading.isVisible(), true, 'the phone search shows Results at ' + width + ' px');
    assert.equal(await resultCount.isVisible(), true, 'the result count is visible');
    assert.equal(await resultCount.textContent(), '1');
    if (output) await phone.page.screenshot({ path: join(output, 'results-' + width + '.png') });
    await input.fill('Unmatched query');
    await phone.rail.getByText('No matching pages.', { exact: true }).waitFor();
    assert.equal(await resultsHeading.isVisible(), true);
    assert.equal(await resultCount.textContent(), '0');
    await searchButton.tap();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    assert.equal(await results.isVisible(), false);
    assert.equal(await phone.rail.locator('.wiki-contents-list').isVisible(), false);
  }
  await narrow.page.close();

  const contentsReads = reads.filter(name => name === 'knowledge_wiki_contents').length;
  await toggle.tap();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await list.waitFor({ state: 'visible' });
  assert.equal(reads.filter(name => name === 'knowledge_wiki_contents').length, contentsReads);
  const milo = rail.getByRole('link', { name: /^Milo/ });
  assert.ok((await milo.boundingBox()).height >= 44);
  const west = contents.items.find(item => item.name === 'West Pier');
  const refreshed = page.waitForResponse(async response => {
    const request = response.request();
    return new URL(request.url()).pathname === '/api/view' && request.postDataJSON().name === 'knowledge_wiki_contents' &&
      (await response.json()).items?.some(item => item.name === 'West Dock');
  });
  await milo.scrollIntoViewIfNeeded();
  const pressed = await milo.boundingBox();
  await page.mouse.move(pressed.x + pressed.width / 2, pressed.y + pressed.height / 2);
  await page.mouse.down();
  try {
    assert.equal((await control({ method: 'wiki_frame_rename', page: west.id, name: 'West Dock' })).status, 'committed');
    await (await refreshed).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await milo.boundingBox(), pressed);
    assert.equal(await rail.getByRole('link', { name: /^West Dock/ }).count(), 0);
  } finally {
    await page.mouse.up();
  }
  const selected = frame.getByRole('heading', { name: 'Milo', exact: true });
  await selected.waitFor();
  assert.equal(await selected.evaluate(node => node === document.activeElement), true);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await list.isVisible(), false);

  await search.tap();
  const query = rail.getByRole('searchbox', { name: 'Search this wiki', exact: true });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await query.fill('West Dock');
  await rail.getByRole('link', { name: 'West Dock', exact: true }).tap();
  await frame.getByRole('heading', { name: 'West Dock', exact: true }).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await query.isVisible(), false);
  await newPage.tap();
  const sheet = page.getByRole('dialog', { name: 'New page' });
  await sheet.waitFor();
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).tap();

  await search.tap();
  await query.fill('Milo');
  await rail.getByRole('link', { name: 'Milo', exact: true }).waitFor();
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'knowledge_wiki_contents' || args.wiki_id !== wiki) return route.continue();
    return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Wiki access ended.' } } });
  });
  const grass = contents.items.find(item => item.name === 'Harbor grass');
  assert.equal((await control({ method: 'wiki_frame_rename', page: grass.id, name: 'Broadleaf grass' })).status, 'committed');
  const unavailable = rail.getByText('This wiki is no longer available.', { exact: true });
  await unavailable.waitFor();
  await rail.getByRole('button', { name: 'Contents', exact: true }).tap();
  assert.equal(await unavailable.isVisible(), true);
  assert.equal(await list.getByRole('link', { includeHidden: true }).count(), 0);

  await back.tap();
  await page.getByRole('button', { name: 'Harbor Archive', exact: true }).tap();
  await frame.getByRole('heading', { name: 'Harbor Archive', exact: true }).waitFor();
  const archiveToggle = rail.getByRole('button', { name: 'Contents · 0', exact: true });
  assert.equal(await archiveToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await list.isVisible(), true);
  const empty = rail.getByText('No pages in this wiki yet.', { exact: true });
  assert.equal(await empty.isVisible(), true);
  await archiveToggle.tap();
  assert.equal(await empty.isVisible(), false);
  await archiveToggle.tap();
  await empty.waitFor();
  await page.close();

  const desktop = await open(1280, false);
  assert.equal(await desktop.rail.getByRole('button', { name: /^Contents/ }).isVisible(), false);
  const overview = desktop.frame.locator('.wiki-page-title').filter({ hasText: /^Harbor Field Guide$/ });
  assert.ok((await desktop.rail.boundingBox()).x > (await overview.boundingBox()).x);
  await desktop.rail.getByRole('link', { name: /^Milo/ }).click();
  await desktop.frame.getByRole('heading', { name: 'Milo', exact: true }).waitFor();
  assert.equal(await desktop.rail.locator('.wiki-contents-list').isVisible(), true);
  await desktop.rail.getByRole('button', { name: 'Search this wiki', exact: true }).click();
  await desktop.rail.getByRole('searchbox', { name: 'Search this wiki', exact: true }).fill('West Dock');
  const result = desktop.rail.getByRole('link', { name: 'West Dock', exact: true });
  await result.waitFor();
  await desktop.page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await desktop.rail.getByRole('button', { name: /^Contents/ }).getAttribute('aria-expanded'), 'true');
  assert.equal(await result.isVisible(), true);
  await desktop.page.close();

  let smallRecordHref;
  for (const width of [320, 390]) {
    const name = 'Records with 8 pages';
    const small = await open(width, true, name, 8);
    const disclosure = small.rail.getByRole('button', { name: /^Contents · 8/ });
    const smallList = small.rail.locator('.wiki-contents-list');
    const record = small.rail.getByRole('link', { name: /^Record 1\b/ });
    const front = small.frame.getByRole('heading', { name, exact: true });
    const recordHeading = small.frame.getByRole('heading', { name: 'Record 1 in 8', exact: true });
    const searchButton = small.rail.getByRole('button', { name: 'Search this wiki', exact: true });

    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true', 'eight-page Records front page opens');
    await record.waitFor();
    smallRecordHref = await record.getAttribute('href');
    await searchButton.tap();
    await searchButton.tap();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true', 'dismissing search keeps Contents open');
    if (output) await small.page.screenshot({ path: join(output, 'records-front-' + width + '.png') });
    await record.tap();
    await recordHeading.waitFor();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    await smallList.waitFor({ state: 'hidden' });
    if (output) await small.page.screenshot({ path: join(output, 'records-page-' + width + '.png') });
    await small.page.goBack();
    await front.waitFor();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true', 'returning to the front reopens Contents');

    await disclosure.tap();
    await smallList.waitFor({ state: 'hidden' });
    await searchButton.tap();
    await searchButton.tap();
    await smallList.waitFor({ state: 'hidden' });
    await small.page.goForward();
    await recordHeading.waitFor();
    await small.page.goBack();
    await front.waitFor();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false', 'front page remembers a manual close');
    await smallList.waitFor({ state: 'hidden' });
    await disclosure.tap();
    await record.tap();
    await recordHeading.waitFor();
    await disclosure.tap();
    await small.rail.getByRole('link', { name, exact: true }).tap();
    await front.waitFor();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true', 'manually reopening restores the front default');
    await small.page.close();
  }

  const large = await open(390, true, 'Records with 9 pages', 9);
  const largeToggle = large.rail.getByRole('button', { name: /^Contents · 9/ });
  assert.equal(await largeToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await large.rail.locator('.wiki-contents-list').isVisible(), false);
  if (output) await large.page.screenshot({ path: join(output, 'records-large-390.png') });
  await largeToggle.tap();
  const ninth = large.rail.getByRole('link', { name: /^Record 9 in 9/ });
  const deletedHref = await ninth.getAttribute('href');
  await ninth.tap();
  await large.frame.getByRole('button', { name: 'Page actions' }).tap();
  const menu = large.page.getByRole('menu', { name: 'Page actions', exact: true });
  await menu.getByRole('menuitem', { name: 'Delete page…' }).tap();
  await large.frame.getByRole('button', { name: 'Delete page', exact: true }).tap();
  await large.frame.getByRole('heading', { name: 'Records with 9 pages', exact: true }).waitFor();
  const reducedToggle = large.rail.getByRole('button', { name: /^Contents · 8/ });
  await reducedToggle.waitFor();
  assert.equal(await reducedToggle.getAttribute('aria-expanded'), 'true', 'retiring the ninth page refreshes the front default');
  await large.page.close();

  for (const [href, heading] of [[smallRecordHref, 'Record 1 in 8'], [deletedHref, 'This page was deleted']]) {
    const direct = await newPageAt(390, true);
    await direct.addInitScript(() => {
      window.contentsOpenings = 0;
      new MutationObserver(records => {
        window.contentsOpenings += records.filter(record => record.oldValue === null).length;
      }).observe(document, { subtree: true, attributes: true, attributeOldValue: true,
        attributeFilter: ['data-contents-open'] });
    });
    await direct.goto(new URL(href, origin).href);
    await direct.getByRole('heading', { name: heading, exact: true }).waitFor();
    assert.equal(await direct.evaluate(() => window.contentsOpenings), 0, 'a page link never opens the overview Contents');
    await direct.close();
  }

  const retry = await open(390, true, 'Records with 8 pages', 8, { retry: true });
  assert.equal(await retry.rail.getByRole('button', { name: /^Contents · 8/ }).getAttribute('aria-expanded'), 'true',
    'a successful Contents retry applies the front default');
  await retry.page.close();

  for (const firstPaintDelay of [0, 900]) {
    const slow = await open(390, true, 'Records with 8 pages', 8, { firstPaintDelay });
    const title = slow.frame.getByRole('heading', { name: 'Records with 8 pages', exact: true });
    await title.waitFor();
    const frames = await slow.page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return window.frontPaints;
    });
    const visibleTitle = frames.filter(state => state.title !== null);
    assert.ok(visibleTitle.length > 0 && visibleTitle.every(state => state.list), JSON.stringify(frames));
    assert.equal(new Set(visibleTitle.map(state => state.title)).size, 1, JSON.stringify(frames));
    if (firstPaintDelay) assert.ok(frames.some(state => state.opening && state.title === null && !state.list));
    assert.equal(await title.evaluate(heading => heading === document.activeElement), true);
    console.log(engine, 'front paints', firstPaintDelay, JSON.stringify(frames));
    await slow.page.close();
  }

  for (const [width, mobile, expanded] of [[760, false, 'true'], [761, true, 'false']]) {
    const boundary = await open(width, mobile, 'Records with 8 pages', 8);
    assert.equal(await boundary.rail.getByRole('button', { name: /^Contents · 8/ }).getAttribute('aria-expanded'), expanded);
    await boundary.page.close();
  }
  const desktopRecords = await open(1280, false, 'Records with 8 pages', 8);
  assert.equal(await desktopRecords.rail.getByRole('button', { name: /^Contents/ }).isVisible(), false);
  assert.equal(await desktopRecords.rail.locator('.wiki-contents-list').isVisible(), true);
  await desktopRecords.page.close();
  assert.deepEqual(pageErrors, []);
  console.log(engine, look, scheme, 'phone Contents and desktop rail pass');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
