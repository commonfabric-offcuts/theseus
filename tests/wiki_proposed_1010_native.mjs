import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE || 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-proposed-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const receipts = [], reads = [], modules = [], pageErrors = [];
const report = { engine, receipts, reads, modules, pageErrors };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const notebook = 'wiki-proposed-notebook';
  const pageSource = await control({ method: 'agent_page', operation_id: notebook, item_id: notebook,
    topic_id: 't1', title: 'Travel notes', body: 'Planning\nThe earlier trip took a train.' });
  assert.equal(pageSource.status, 'committed');
  const { wiki, source, facts, keeper } = await control({ method: 'wiki_proposed_setup', notebook });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path.endsWith('/wiki-proposed.mjs')) modules.push(path);
  });
  page.on('response', async response => {
    if (!response.url().endsWith('/api/command')) return;
    const request = response.request().postDataJSON();
    if (/^knowledge\.(record|dismiss|keep)/.test(request.kind)) {
      const result = await response.json();
      receipts.push({ kind: request.kind, status: result.status, id: request.operation_id });
    }
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(reads.filter(name => name === 'knowledge_proposed').length, 0);
  assert.deepEqual(modules, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Rivera household', exact: true }).click();
  const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
  const badge = count => rail.getByRole('button', { name: '✦ Proposed · ' + count, exact: true });
  let refreshRun = 0;
  const readRequest = request => new URL(request.url()).pathname === '/api/view' ? request.postDataJSON() : null;
  const painted = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const refreshWiki = async (name, matches = () => true) => {
    const read = page.waitForResponse(response => {
      const request = readRequest(response.request());
      return request?.name === name && matches(request.args);
    });
    assert.equal((await control({ method: 'wiki_proposed_refresh', wiki, run: ++refreshRun })).status, 'committed');
    await (await read).finished();
    await painted();
  };
  const pressThroughRefresh = async (button, view, matches) => {
    await button.scrollIntoViewIfNeeded();
    const original = await button.evaluateHandle(node => node.firstChild);
    const { x, y, width, height } = await button.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    try {
      await refreshWiki(view, matches);
      assert.equal(await button.evaluate((node, text) => node.firstChild === text, original), true,
        'an unchanged label keeps its text node during the press');
    } finally {
      await page.mouse.up();
      await original.dispose();
    }
  };
  await badge(2).waitFor();
  assert.equal(reads.filter(name => name === 'knowledge_proposed').length, 0);
  assert.deepEqual(modules, []);
  const phoneSummary = rail.getByRole('button', { name: /^Contents/ });
  const proposedCount = phoneSummary.locator('.wiki-contents-toggle-proposed');
  for (const [width, look] of [[320, 'black'], [390, 'paper']]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(theme => { document.documentElement.dataset.look = theme; }, look);
    await proposedCount.waitFor();
    assert.equal(await phoneSummary.getAttribute('aria-expanded'), 'false');
    assert.equal(await proposedCount.textContent(), '✦ 2');
    assert.equal(await rail.getByRole('button', { name: /^Contents.*\s2 proposed$/ }).count(), 1,
      await phoneSummary.ariaSnapshot());
    assert.equal(await proposedCount.evaluate(mark => {
      const box = mark.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === mark.closest('button');
    }), true);
    assert.equal(await badge(2).isVisible(), false);
    const controls = await Promise.all([
      rail.getByRole('button', { name: '‹ Wikis', exact: true }),
      phoneSummary,
      rail.getByRole('button', { name: 'Search this wiki', exact: true }),
      rail.getByRole('button', { name: '＋ New page', exact: true }),
    ].map(button => button.boundingBox()));
    assert.ok(controls.every(box => box.width >= 44 && box.height >= 44 &&
      Math.abs(box.y - controls[0].y) < 1), JSON.stringify(controls));
    assert.ok(await phoneSummary.evaluate(node => node.scrollWidth <= node.clientWidth));
    await page.screenshot({ path: join(output, `closed-contents-${look}-${width}.png`) });
  }
  await phoneSummary.click();
  assert.equal(await phoneSummary.getAttribute('aria-expanded'), 'true');
  await pressThroughRefresh(badge(2), 'knowledge_wiki_contents');
  assert.equal(await phoneSummary.getAttribute('aria-expanded'), 'false');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { document.documentElement.dataset.look = 'black'; });
  const queue = page.locator('.wiki-proposal-queue');
  const undo = words => page.locator('.wiki-proposal-notice').filter({
    has: page.getByText(words, { exact: true }),
  }).getByRole('button', { name: 'Undo', exact: true }).last();
  const select = text => queue.getByRole('checkbox', { name: 'Select ' + text, exact: true });
  const selectEarlier = select('The earlier trip took a train.');
  const selectRecord = select('Sam drove to the coast.');
  const selectAside = select('Sam stopped at the old bridge.');
  await selectRecord.waitFor();
  assert.equal(modules.length, 1);
  assert.equal(await selectEarlier.count(), 0, 'Tonight begins at the keeper’s last run');
  assert.equal(await queue.getByRole('link', { name: 'open dossier ↗' }).getAttribute('href'),
    '?topic=t1&message=' + source);
  await queue.getByRole('button', { name: 'All', exact: true }).click();
  await selectEarlier.waitFor();
  await queue.getByRole('heading', { name: 'From Travel notes · 1' }).waitFor();
  assert.equal(await queue.getByRole('link', { name: 'from this page ↗' }).getAttribute('href'),
    '?topic=t1&page=' + notebook + '&revision=1');
  await pressThroughRefresh(queue.getByRole('button', { name: '1 set aside · show', exact: true }),
    'knowledge_proposed', args => args.set_aside === true);
  await queue.getByText('Outside Keeps', { exact: true }).waitFor();
  await queue.getByRole('button', { name: 'Keep this' }).click();
  await selectAside.waitFor();
  await badge(3).waitFor();
  await queue.getByRole('button', { name: /set aside ·/ }).waitFor({ state: 'hidden' });
  await selectAside.check();
  await queue.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await badge(2).waitFor();
  const collapsedAside = queue.getByRole('button', { name: '1 set aside · show', exact: true });
  await collapsedAside.click();
  await queue.getByRole('button', { name: 'Keep this', exact: true }).click();
  await badge(3).waitFor();
  await collapsedAside.waitFor({ state: 'hidden' });

  const pageName = rail.getByRole('link', { name: /^Sam Rivera/ });
  const routePattern = '**/api/command';
  const allow = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  let intercepted = false;
  const deferRecord = async route => {
    if (route.request().postDataJSON().kind !== 'knowledge.record_proposed') return route.fallback();
    intercepted = true;
    await allow.promise;
    try {
      await route.continue();
    } finally {
      resumed.resolve();
    }
  };
  await page.route(routePattern, deferRecord);
  try {
    await selectRecord.check();
    await Promise.all([
      page.waitForRequest(request => request.url().endsWith('/api/command') &&
        request.postDataJSON().kind === 'knowledge.record_proposed'),
      queue.getByRole('button', { name: 'Record selected', exact: true }).click(),
    ]);
    await rail.getByRole('link', { name: 'Rivera household', exact: true }).click();
    await queue.waitFor({ state: 'detached' });
    await badge(3).click();
    await queue.getByText('Saving…', { exact: true }).waitFor();
    assert.equal(await queue.getByRole('button', { name: 'Retry same change' }).count(), 0);
  } finally {
    allow.resolve();
    if (intercepted) await resumed.promise;
    await page.unroute(routePattern, deferRecord);
  }
  await badge(2).waitFor();
  await selectRecord.waitFor({ state: 'detached' });
  await pageName.click();
  const frame = page.locator('.wiki-page-body');
  await frame.getByRole('button', { name: 'Sam drove to the coast.', exact: true }).waitFor();
  const recorded = await control({ method: 'agent_view', actor, name: 'knowledge_proposed', args: { wiki_id: wiki } });
  assert.equal(recorded.count, 2);
  assert(!recorded.groups.some(group => group.facts.some(fact => fact.fact_id === facts.record)));
  await undo('Recorded 1 fact').click();
  await badge(3).waitFor();
  await frame.getByRole('button', { name: 'Sam drove to the coast.', exact: true }).waitFor({ state: 'detached' });
  await frame.getByText('This page is no longer available.', { exact: true }).waitFor();
  await badge(3).click();
  await queue.getByRole('button', { name: 'All', exact: true }).click();
  await selectRecord.waitFor();
  await selectRecord.check();
  await queue.getByRole('button', { name: 'Record selected', exact: true }).click();
  await badge(2).waitFor();
  await selectRecord.waitFor({ state: 'detached' });

  const dismissEarlier = async () => {
    await selectEarlier.check();
    await queue.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await badge(1).waitFor();
    await selectEarlier.waitFor({ state: 'detached' });
  };
  await dismissEarlier();
  await undo('Dismissed 1 fact').click();
  await selectEarlier.waitFor();
  await badge(2).waitFor();
  await dismissEarlier();
  await queue.getByRole('button', { name: '1 set aside · show', exact: true }).click();
  await queue.getByText('dismissed', { exact: true }).waitFor();

  await selectAside.check();
  await queue.getByRole('button', { name: 'Record selected', exact: true }).click();
  const setAsideEntry = rail.getByRole('button', { name: 'Set-aside facts', exact: true });
  await setAsideEntry.waitFor();
  assert.equal(await rail.locator('.wiki-contents-toggle-proposed').getAttribute('hidden'), '');
  await pageName.click();
  await queue.waitFor({ state: 'detached' });
  const releaseInitialAside = Promise.withResolvers(), releaseRefreshedAside = Promise.withResolvers();
  const isAsideRead = request => {
    const view = readRequest(request);
    return view?.name === 'knowledge_proposed' && view.args.set_aside === true;
  };
  let asideReads = 0;
  const holdAsideDuringOpen = async route => {
    if (!isAsideRead(route.request())) return route.fallback();
    const attempt = ++asideReads;
    if (attempt === 1) await releaseInitialAside.promise;
    if (attempt === 2) await releaseRefreshedAside.promise;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/view', holdAsideDuringOpen);
  try {
    await Promise.all([
      page.waitForRequest(isAsideRead),
      pressThroughRefresh(setAsideEntry, 'knowledge_wiki_contents'),
    ]);
    const refreshedAside = page.waitForRequest(isAsideRead);
    const refresh = refreshWiki('knowledge_proposed', args => args.set_aside === true);
    await refreshedAside;
    releaseInitialAside.resolve();
    await painted();
    releaseRefreshedAside.resolve();
    await refresh;
    await queue.getByRole('button', { name: '1 set aside · hide', exact: true }).waitFor();
  } finally {
    releaseInitialAside.resolve();
    releaseRefreshedAside.resolve();
    await page.unroute('**/api/view', holdAsideDuringOpen);
  }
  await queue.getByText('dismissed', { exact: true }).waitFor();
  await queue.getByRole('button', { name: 'Keep this' }).click();
  await selectEarlier.waitFor();
  await badge(1).waitFor();
  await setAsideEntry.waitFor({ state: 'hidden' });

  const retried = [];
  const loseFirstReceipt = async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'knowledge.record_proposed') return route.fallback();
    retried.push(request.operation_id);
    if (retried.length !== 1) return route.continue();
    const headers = await route.request().allHeaders();
    delete headers['content-length'];
    const response = await fetch(route.request().url(), {
      method: 'POST', headers, body: route.request().postData(), signal: AbortSignal.timeout(8000),
    });
    assert.equal((await response.json()).status, 'committed');
    await route.abort();
  };
  await page.route(routePattern, loseFirstReceipt);
  try {
    await selectEarlier.check();
    await queue.getByRole('button', { name: 'Record selected', exact: true }).click();
    const retry = queue.getByRole('button', { name: 'Retry same change' });
    await retry.waitFor();
    const unnumbered = rail.getByRole('button', { name: '✦ Proposed', exact: true });
    await unnumbered.waitFor();
    await rail.getByRole('link', { name: 'Rivera household', exact: true }).click();
    await queue.waitFor({ state: 'detached' });
    await unnumbered.click();
    await retry.click();
    await retry.waitFor({ state: 'hidden' });
    assert.equal(retried.length, 2);
    assert.equal(retried[0], retried[1]);
    await undo('Recorded 1 fact').click();
    await badge(1).waitFor();
    if (!(await queue.isVisible())) await badge(1).click();
    await queue.getByRole('button', { name: 'All', exact: true }).click();
    await selectEarlier.waitFor();
  } finally {
    await page.unroute(routePattern, loseFirstReceipt);
  }

  const contents = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  await control({ method: 'wiki_proposed_crowd', wiki, source, keeper, page: contents.items[0].id });
  await badge(14).waitFor();
  const proposalCheckboxes = queue.locator('input[type=checkbox]');
  await proposalCheckboxes.nth(13).waitFor();
  assert.equal(await proposalCheckboxes.count(), 14);
  await select('Recorded trip 1 in Sam’s travel log.').check();
  const buttons = queue.locator('.wiki-proposal-actions');
  const assertSticky = async height => {
    const box = await buttons.boundingBox();
    assert(box.y >= 0 && box.y + box.height <= height + 1, 'actions remain inside the viewport');
    assert(box.y + box.height >= height - 16, 'actions are pinned to the viewport foot');
    return box;
  };

  await page.evaluate(() => window.scrollTo(0, 0));
  const layout = () => queue.evaluate(node => {
    const box = node.getBoundingClientRect();
    const wide = node.scrollWidth > node.clientWidth;
    return { x: box.x, width: box.width, wide };
  });
  const black = await layout();
  await assertSticky(900);
  await page.screenshot({ path: join(output, 'proposed-black.png'), fullPage: false });
  await page.evaluate(() => { document.documentElement.dataset.look = 'paper'; });
  const paper = await layout();
  assert.deepEqual(paper, black);
  assert.equal(paper.wide, false);
  await page.screenshot({ path: join(output, 'proposed-paper.png'), fullPage: false });

  await page.setViewportSize({ width: 390, height: 844 });
  const phone = await layout();
  assert.equal(phone.wide, false);
  const phoneTarget = await selectEarlier.boundingBox();
  assert(phoneTarget.height >= 44, 'phone checkboxes have a 44 px target');
  await page.evaluate(() => window.scrollTo(0, document.querySelector('.wiki-proposal-queue').getBoundingClientRect().top + window.scrollY - 75));
  await assertSticky(844);
  await page.screenshot({ path: join(output, 'proposed-phone.png') });

  const refuseContents = route => {
    const view = readRequest(route.request());
    if (view?.name !== 'knowledge_wiki_contents' || view.args.wiki_id !== wiki) return route.fallback();
    return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Wiki access ended.' } } });
  };
  await page.route('**/api/view', refuseContents);
  await refreshWiki('knowledge_wiki_contents');
  await rail.getByText('This wiki is no longer available.', { exact: true }).waitFor();
  assert.equal(await proposedCount.getAttribute('hidden'), '');
  await page.unroute('**/api/view', refuseContents);

  await page.getByRole('tab', { name: /^Feed/ }).click();
  await queue.waitFor({ state: 'detached' });
  assert.deepEqual(pageErrors, []);
  report.layout = { black, paper, phone };
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  assert.equal(report.fixtureExit.code, 0, report.fixtureErrors);
}
