import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engines = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-table-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, modules: [], reads: [], writes: [], pageErrors: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const setup = await control({ method: 'wiki_table_setup' });
  const table = { page_id: setup.page, section: 'Quotes' };
  const args = { wiki_id: setup.wiki, page_id: setup.page, section: 'Quotes' };
  const view = (name, viewArgs) => control({ method: 'agent_view', actor, name, args: viewArgs });
  const { research_agent: agent } = await view('knowledge_page_view', args);
  assert.equal(agent.id, setup.agent);

  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true, colorScheme: 'dark' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.includes('wiki-table-view') || path.includes('wiki-table-controls')) report.modules.push(path);
    if (path === '/api/view' && request.postDataJSON().name.startsWith('knowledge')) report.reads.push(request.postDataJSON());
    if (path === '/api/command' && request.postDataJSON().kind.startsWith('knowledge.')) report.writes.push(request.postDataJSON());
  });
  let heldRefresh;
  await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (request.name !== 'knowledge_proposed' || request.args.table?.section !== 'Quotes') return route.continue();
    if (!request.args.cursor && heldRefresh) {
      const refresh = heldRefresh;
      heldRefresh = null;
      refresh.started.resolve();
      await refresh.release.promise;
      if (refresh.fail) return route.abort('failed');
      if (route.request().failure()) return;
    }
    return route.continue({ postData: JSON.stringify({ ...request, args: { ...request.args, limit: 1 } }) });
  });
  const command = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === 'knowledge.' + kind);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(report.modules, []);
  assert.deepEqual(report.reads, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Pier project', exact: true }).click();
  assert.deepEqual(report.modules, []);
  const frame = page.locator('.wiki-page-frame');
  await frame.getByRole('button', { name: /^Supplier comparison/ }).click();
  const quotes = frame.getByRole('tab', { name: 'Quotes' });
  await quotes.click();
  const grid = frame.getByRole('table');
  await grid.getByRole('rowheader', { name: 'Cedar Tools' }).waitFor();
  assert.deepEqual(await grid.getByRole('columnheader').allTextContents(), ['Vendor', 'Status', 'Price']);
  assert.equal(await grid.getByRole('button', { name: 'Shortlisted' }).getAttribute('data-status'), 'shortlisted');
  assert.equal(await grid.getByRole('rowheader', { name: 'Supplier comparison' }).count(), 0);

  const vendor = grid.getByRole('button', { name: 'Cedar Tools', exact: true });
  assert.equal(await vendor.evaluate(button => getComputedStyle(button).textDecorationLine), 'underline');
  assert.equal(await vendor.evaluate(button => getComputedStyle(button).textDecorationStyle), 'dotted');
  const status = grid.getByRole('button', { name: 'Shortlisted', exact: true });
  const chipHeight = (await status.boundingBox()).height;
  assert.ok(chipHeight >= 20 && chipHeight <= 26, 'desktop status chip is compact');
  await page.setViewportSize({ width: 390, height: 844 });
  const pressHeight = await status.evaluate(button => {
    const target = getComputedStyle(button, '::after');
    return button.getBoundingClientRect().height - parseFloat(target.top) - parseFloat(target.bottom);
  });
  assert.ok(pressHeight >= 42, 'phone status chip has an expanded press area');
  const statusCell = status.locator('..');
  const statusButtons = statusCell.getByRole('button');
  assert.equal(await statusButtons.count(), 3);
  for (const button of await statusButtons.all()) {
    await button.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await button.boundingBox();
    const factId = await button.getAttribute('data-fact-id');
    const [opened] = await Promise.all([
      page.waitForRequest(request => {
        if (!request.url().endsWith('/api/view')) return false;
        const input = request.postDataJSON();
        return input.name === 'knowledge_fact';
      }),
      page.touchscreen.tap(x + width / 2, y + height - 2),
    ]);
    assert.equal(opened.postDataJSON().args.fact_id, factId, 'touch opens this value at the edge of its chip');
    await frame.locator('.knowledge-card').getByRole('button', { name: 'Close', exact: true }).click();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await vendor.focus();
  const renamed = await control({ method: 'wiki_table_rename', page_id: setup.vendor, name: 'Cedar Toolworks' });
  assert.equal(renamed.status, 'committed');
  const renamedVendor = grid.getByRole('button', { name: 'Cedar Toolworks', exact: true });
  await renamedVendor.waitFor();
  assert.equal(await renamedVendor.evaluate(button => button === document.activeElement), true);
  await renamedVendor.press('Enter');
  await frame.getByRole('heading', { name: 'Cedar Toolworks', exact: true }).waitFor();
  await frame.getByRole('button', { name: /^Supplier comparison/ }).click();
  await quotes.click();

  const research = frame.getByRole('button', { name: '✦ Research with ' + agent.name + '…', exact: true });
  await research.click();
  await frame.getByRole('textbox', { name: 'What would you like to research?' }).fill('Find another supplier under $900');
  const asked = command('research');
  await frame.getByRole('button', { name: 'Send research' }).click();
  const answer = await (await asked).json();
  assert.equal(answer.status, 'committed');
  assert.deepEqual(report.writes[0].args, { query: 'Find another supplier under $900',
    table: { wiki_id: setup.wiki, ...table } });
  const { topic, message_id: dossier } = answer.result;
  const { items: deliveries } = await control({ method: 'agent_view', actor: agent.id, name: 'deliveries', args: {} });
  assert.equal(deliveries.some(delivery => delivery.topic.id === topic.id && delivery.message.id === dossier), true);
  await frame.getByRole('link', { name: 'Open research ↗' }).waitFor();
  await frame.getByRole('button', { name: 'Close', exact: true }).click();

  const proposed = await control({ method: 'wiki_table_offer', wiki: setup.wiki, table, agent: agent.id,
    topic: topic.id, dossier, name: 'Atlas Supply' });
  await control({ method: 'wiki_table_offer', wiki: setup.wiki, table, agent: agent.id,
    topic: topic.id, dossier, name: 'Delta Supply' });
  const offer = frame.locator('.wiki-table-offer');
  const review = offer.getByText(agent.name + ' found 2 more options · Review', { exact: true });
  await review.evaluate(summary => summary.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await review.click();
  await page.waitForFunction(details => details.open, await offer.elementHandle());
  const option = frame.locator('.wiki-table-offer-option').filter({ hasText: 'Atlas Supply' });
  const add = option.getByRole('button', { name: 'Add option: Atlas Supply', exact: true });
  assert.equal(await offer.getByRole('button', { name: /^Add option:/ }).first().isDisabled(), true);
  assert.equal(await frame.getByText('Brook Supply', { exact: true }).count(), 0);
  const more = offer.getByRole('button', { name: 'More proposals' });
  await more.and(page.locator(':enabled')).waitFor();
  const readStarted = async refresh => {
    const deadline = AbortSignal.timeout(12000);
    await Promise.race([refresh.started.promise, new Promise((_, reject) => {
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true });
    })]);
  };
  const background = heldRefresh = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  try {
    const rename = await control({ method: 'wiki_table_rename', step: 'background', page_id: setup.vendor,
      name: 'Cedar Tools and Co.' });
    assert.equal(rename.status, 'committed');
    await readStarted(background);
    assert.equal(await more.isDisabled(), false, 'More proposals stays enabled during a background refresh');
    await more.click();
  } finally {
    background.release.resolve();
  }
  await offer.locator('dd').nth(1).waitFor();
  const holdMore = async topOffset => {
    await more.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await more.click({ trial: true });
    const element = await more.elementHandle();
    const point = await page.waitForFunction(({ button, offset }) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      const position = { x: x + width / 2, y: y + Math.min(offset, height / 2) };
      return button.contains(document.elementFromPoint(position.x, position.y)) ? position : null;
    }, { button: element, offset: topOffset });
    const { x, y } = await point.jsonValue();
    await element.evaluate(button => button.addEventListener('pointerdown', () => {
      button.dataset.fixturePressed = 'true';
    }, { once: true }));
    await page.mouse.move(x, y);
    await page.mouse.down();
    assert.equal(await element.getAttribute('data-fixture-pressed'), 'true', 'the primary press reaches More proposals');
    await element.evaluate(button => { delete button.dataset.fixturePressed; });
    return element;
  };
  await page.setViewportSize({ width: 390, height: 844 });
  const offerStatus = offer.locator('[role=status]').first();
  const priorStatus = await offerStatus.textContent();
  await holdMore(8);
  const refresh = heldRefresh = { started: Promise.withResolvers(), release: Promise.withResolvers(), fail: true };
  let replay;
  try {
    const rename = await control({ method: 'wiki_table_rename', step: 'held-more', page_id: setup.vendor,
      name: 'Cedar Tools Co.' });
    assert.equal(rename.status, 'committed');
    await readStarted(refresh);
    const failed = page.waitForEvent('requestfailed', request => {
      if (!request.url().endsWith('/api/view')) return false;
      const read = request.postDataJSON();
      return read.name === 'knowledge_proposed' && read.args.table?.section === 'Quotes' && !read.args.cursor;
    });
    refresh.release.resolve();
    await failed;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await offerStatus.textContent(), priorStatus, 'a read error leaves the status steady during the press');
    assert.equal(await more.isDisabled(), false, 'More proposals stays enabled when a refresh crosses its press');
    // More can request its next page before the deferred refresh requests the first page.
    replay = page.waitForResponse(response => {
      if (!response.ok() || !response.url().endsWith('/api/view')) return false;
      const read = response.request().postDataJSON();
      return read?.name === 'knowledge_proposed' && read.args.table?.section === 'Quotes' && !read.args.cursor;
    });
    void replay.catch(() => {});
  } finally {
    await page.mouse.up();
    refresh.release.resolve();
  }
  await (await replay).finished();
  await offer.locator('dd').nth(2).waitFor();
  await page.setViewportSize({ width: 1280, height: 900 });

  const pressed = await holdMore(Infinity);
  try {
    const pageRead = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/view')) return false;
      const request = response.request().postDataJSON();
      return request?.name === 'knowledge_wiki_sections' && request.args.page_id === setup.page;
    });
    const rename = await control({ method: 'wiki_table_rename', step: 'table-page', page_id: setup.page,
      name: 'Supplier comparison updated' });
    assert.equal(rename.status, 'committed');
    await (await pageRead).finished();
  } finally {
    await page.mouse.up();
  }
  await frame.getByRole('heading', { name: 'Supplier comparison updated', exact: true }).waitFor();
  assert.equal(await pressed.evaluate(element => element.isConnected), true, 'renaming the Table page keeps the offer controls');
  await offer.locator('dd').nth(3).waitFor();
  await add.and(page.locator(':enabled')).waitFor();
  const addDelta = offer.getByRole('button', { name: 'Add option: Delta Supply', exact: true });
  await addDelta.and(page.locator(':enabled')).waitFor();
  assert.match(await option.textContent(), /\$740/);
  assert.equal(await option.getByRole('link', { name: 'from this message ↗' }).count(), 2);
  await page.screenshot({ path: join(output, 'table-offer.png') });
  const recording = command('record_proposed');
  await add.click();
  const record = await (await recording).json();
  assert.equal(record.status, 'committed');
  const recorded = report.writes.find(write => write.kind === 'knowledge.record_proposed');
  assert.deepEqual(new Set(recorded.args.facts.map(fact => fact.fact_id)),
    new Set(proposed.facts.map(fact => fact.fact_id)));
  await grid.getByRole('rowheader', { name: 'Atlas Supply' }).waitFor();
  const quoted = grid.getByRole('button', { name: 'Quote requested' });
  assert.equal(await quoted.getAttribute('data-status'), 'quote-requested');
  await page.locator('html').evaluate(html => { html.dataset.look = 'paper'; });
  const [quoteColor, amber] = await quoted.evaluate(button => {
    const sample = document.createElement('span');
    sample.style.color = 'var(--knowledge-amber)';
    button.append(sample);
    const colors = [getComputedStyle(button).color, getComputedStyle(sample).color];
    sample.remove();
    return colors;
  });
  assert.equal(quoteColor, amber);
  await page.locator('html').evaluate(html => { html.dataset.look = 'black'; });
  await offer.getByText(agent.name + ' found 1 more option · Review', { exact: true }).waitFor();
  await addDelta.and(page.locator(':enabled')).waitFor();
  for (const proposedFact of proposed.facts) {
    const fact = await view('knowledge_fact', { fact_id: proposedFact.fact_id });
    assert.equal(fact.fact.sources[0].ref, proposed.source);
  }
  const recordingDelta = command('record_proposed');
  await addDelta.click();
  const delta = await (await recordingDelta).json();
  assert.equal(delta.status, 'committed');
  await grid.getByRole('rowheader', { name: 'Delta Supply' }).waitFor();
  const notice = name => page.locator('.kept-dossier-toast').filter({ hasText: 'for “' + name + '”' });
  const atlasUndo = notice('Atlas Supply').getByRole('button', { name: 'Undo', exact: true });
  const deltaUndo = notice('Delta Supply').getByRole('button', { name: 'Undo', exact: true });
  assert.notEqual((await atlasUndo.boundingBox()).y, (await deltaUndo.boundingBox()).y);
  const undoing = command('record_undo');
  await atlasUndo.click();
  const undone = await (await undoing).json();
  assert.equal(undone.status, 'committed');
  assert.equal(report.writes.find(write => write.kind === 'knowledge.record_undo').target.operation_id, recorded.operation_id);
  await grid.getByRole('rowheader', { name: 'Atlas Supply' }).waitFor({ state: 'detached' });
  await grid.getByRole('rowheader', { name: 'Delta Supply' }).waitFor();
  const undoingDelta = command('record_undo');
  await deltaUndo.click();
  assert.equal((await (await undoingDelta).json()).status, 'committed');
  assert.equal(report.writes.filter(write => write.kind === 'knowledge.record_undo').at(-1).target.operation_id,
    delta.operation_id);
  await offer.getByText(agent.name + ' found 2 more options · Review', { exact: true }).waitFor();
  await add.and(page.locator(':enabled')).waitFor();

  await frame.getByRole('tab', { name: 'Alternatives' }).click();
  await frame.getByText(agent.name + ' found 1 more option · Review', { exact: true }).click();
  await frame.getByText('Brook Supply', { exact: true }).waitFor();
  assert.equal(await frame.getByText('Atlas Supply', { exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(output, 'table-phone.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const brook = offer.locator('.wiki-table-offer-option').filter({ hasText: 'Brook Supply' });
  const citation = brook.getByRole('link', { name: 'from this page ↗', exact: true }).first();
  assert.equal(await citation.getAttribute('href', { timeout: 4000 }),
    '?topic=' + setup.notebook.topic + '&page=' + setup.notebook.id + '&revision=1');
  await citation.tap();
  const notebookBody = page.locator('#reader[open] #source-body');
  await notebookBody.getByText('Brook originally quoted $740.', { exact: true }).waitFor();
  assert.equal(await notebookBody.getByText('Brook now quotes $880.', { exact: true }).count(), 0);
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
