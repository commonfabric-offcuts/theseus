import { assetPath, pageGraph, modulePattern, servedNames } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { name, project_name: projectName, owner, health, page: pageId, wiki: wikiId, file_refs: fileRefs } = await control({
    method: 'wiki_frame_setup', discussions: true, paged_discussions: true,
  });
  const { other_wiki: otherWiki } = await control({ method: 'wiki_frame_search_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(10000);
  const reads = [], resources = [], pageErrors = [];
  const fileCountReads = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') {
      const read = request.postDataJSON();
      reads.push(read.name);
      if (read.name === 'knowledge_subject_counts') fileCountReads.push(read.args);
    }
    if (path.includes('wiki-page-frame') || modulePattern('topic-knowledge.mjs').test(path)) resources.push(path);
  });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const wikiModule = modulePattern('wiki-page-frame.mjs');
  await page.route(wikiModule, async route => {
    await held;
    await route.continue();
  });
  const panel = page.locator('#topic-knowledge');
  const feed = page.getByRole('tab', { name: /^Feed/ });
  const agents = page.getByRole('tab', { name: /^Agents/ });
  const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const wiki = panel.getByRole('button', { name: 'Harbor Field Guide Learns' });
  const frame = panel.locator('.wiki-page-frame');
  const rail = frame.getByRole('complementary', { name: 'Wiki Contents' });
  const things = page.locator('#things');
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  const assetName = await servedNames(origin);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await things.waitFor();
  const initialRail = await page.locator('#rail').boundingBox();
  assert.ok(initialRail);
  assert.deepEqual(reads.filter(read => read.startsWith('knowledge') || read === 'search'), []);
  assert.deepEqual(resources, []);
  await knowledge.click();
  await wiki.waitFor().catch(async error => {
    console.error({ content: await panel.innerText(), reads, resources, pageErrors });
    throw error;
  });
  assert.deepEqual(resources.map(path => assetName(path)), ['topic-knowledge.mjs']);
  assert.equal(reads.filter(read => read === 'knowledge_wikis').length, 1);
  assert.equal(reads.filter(read => read === 'knowledge_wiki_contents').length, 0);
  const pending = page.waitForRequest(wikiModule);
  await wiki.dblclick();
  const request = await pending;
  await feed.click();
  release();
  await page.evaluate(url => import(url).then(() => {}), request.url());
  assert.equal(await frame.count(), 0);
  assert.equal(reads.filter(read => read === 'knowledge_wiki_contents').length, 0);
  await things.waitFor();
  const insideColumn = async (view, value, card) => {
    const anchorBox = await value.boundingBox();
    const columnBox = await view.locator('.wiki-page-body').boundingBox();
    const cardBox = await card.boundingBox();
    assert.ok(cardBox.x >= columnBox.x + 7 && cardBox.x + cardBox.width <= columnBox.x + columnBox.width - 7,
      'fact card stays inside the reading column');
    assert.ok(Math.abs(cardBox.y - (anchorBox.y + anchorBox.height + 6)) <= 1 ||
      Math.abs(cardBox.y + cardBox.height - (anchorBox.y - 6)) <= 1,
      JSON.stringify({ anchorBox, columnBox, cardBox }));
  };
  await knowledge.click();
  await wiki.click();
  await rail.getByRole('link', { name: projectName + ' New ✓ done' }).waitFor();
  const frameRequests = resources.filter(path => modulePattern('wiki-page-frame.mjs').test(path));
  const modulePath = frameRequests[0];
  assert.ok(modulePath);
  if (engine === 'webkit') {
    // WebKit can fetch the same module again after the first Wiki navigation is abandoned.
    assert.ok(frameRequests.length <= 2 && frameRequests.every(path => path === modulePath), JSON.stringify(frameRequests));
  } else {
    assert.equal(frameRequests.length, 1);
  }
  assert.equal(reads.filter(read => read === 'knowledge_wiki_contents').length, 1);
  assert.equal(await frame.count(), 1);
  assert.ok(resources.includes(assetPath(await page.evaluate(pageGraph), 'wiki-page-frame.css')));
  assert.equal(await frame.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(23, 29, 32)');
  assert.equal(await things.isVisible(), false);
  const wikiRail = await page.locator('#rail').boundingBox();
  assert.equal(wikiRail.width, initialRail.width, 'Wiki preserves the current left rail width');
  assert.equal(await page.locator('main#main').evaluate(node => Math.round(node.getBoundingClientRect().right)),
    1280, 'Wiki reclaims the hidden Things column');
  assert.deepEqual(await rail.locator('h3').allTextContents(), ['people', 'pets', 'places', 'projects', 'plant', 'constructor']);
  assert.equal(await rail.locator('.wiki-contents-count').textContent(), '6');
  assert.equal(await rail.getByRole('button', { name: /Proposed/ }).isVisible(), false);
  assert.equal(await rail.locator('.wiki-avatar').first().evaluate(node => node.getBoundingClientRect().width), 16);

  const overview = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { header: box('.topic-header-bar'), page: box('.wiki-page'), rail: box('.wiki-contents') };
  });
  assert.ok(overview.header.left <= overview.page.left + 5 && overview.header.right >= overview.rail.right - 5, JSON.stringify(overview));
  await rail.getByRole('link', { name: 'West Pier New' }).click();
  await frame.getByRole('heading', { name: 'West Pier' }).waitFor();
  const shortHeader = await frame.locator('.wiki-page-header').evaluate(header => {
    const title = header.querySelector('h2').getBoundingClientRect();
    const controls = header.querySelector('.wiki-page-actions').getBoundingClientRect();
    const subtitle = header.querySelector('.wiki-page-subtitle');
    return { title: title.toJSON(), controls: controls.toJSON(),
      subtitleHidden: subtitle.hidden };
  });
  assert.ok(shortHeader.controls.top < shortHeader.title.bottom &&
    shortHeader.controls.left >= shortHeader.title.right - 1 && shortHeader.subtitleHidden, JSON.stringify(shortHeader));
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: join(output, 'wiki-desktop-black.png') });
  await rail.getByRole('link', { name: name + ' New', exact: true }).click();
  const title = frame.getByRole('heading', { name, exact: true });
  await title.waitFor();
  const layout = await frame.locator('.wiki-page-header').evaluate(header => {
    const box = selector => header.querySelector(selector).getBoundingClientRect().toJSON();
    return { title: box('h2'), actions: box('.wiki-page-actions'), titleWidth: header.querySelector('h2').scrollWidth,
      available: header.getBoundingClientRect().right, long: header.hasAttribute('data-long-title') };
  });
  assert.equal(layout.long, true);
  assert.ok(layout.title.height > 90 && layout.title.bottom < layout.actions.top &&
    layout.actions.right <= layout.available + 1 && layout.titleWidth <= Math.ceil(layout.title.width), JSON.stringify(layout));
  assert.equal(await frame.getByRole('button', { name: /Tell keeper/ }).isDisabled(), true);
  const tabs = frame.getByRole('tablist', { name: 'Page sections' });
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['Health', 'About', 'Notes']);
  // Wait for Documents to finish its own file-count read before opening the fact card.
  const documents = frame.getByRole('region', { name: 'Documents', exact: true });
  await documents.getByRole('button', { name: 'Discuss Survey.txt', exact: true }).waitFor();
  const factValue = frame.getByRole('button', { name: 'Harbor health facts' });
  await factValue.waitFor();
  const beforeFactCard = fileCountReads.length;
  await factValue.click();
  const factCard = frame.locator('.wiki-fact-card-host[open]');
  await factCard.getByText('Who reads', { exact: true }).waitFor();
  const populatedFile = factCard.getByRole('button', { name: 'Discuss Survey.txt', exact: true });
  await populatedFile.waitFor();
  assert.equal(await populatedFile.textContent(), '💬 1');
  const quietFile = factCard.getByRole('button', { name: 'Discuss Quiet.txt', exact: true });
  await quietFile.waitFor();
  assert.equal(await quietFile.textContent(), '💬');
  assert.equal(await factCard.getByRole('button', { name: 'Discuss Unfiled.txt', exact: true }).count(), 0);
  const factFileReads = fileCountReads.slice(beforeFactCard);
  assert.equal(factFileReads.length, 1, 'the fact card sends one discussion read for its own files');
  assert.equal(factFileReads[0].topic_id, 'wiki-origin-topic');
  assert.equal(factFileReads[0].kind, 'file');
  assert.deepEqual(factFileReads[0].refs.slice().sort(), fileRefs.slice().sort());
  await insideColumn(frame, factValue, factCard);
  await page.keyboard.press('Escape');
  assert.equal(await factCard.count(), 0);
  assert.equal(await factValue.evaluate(node => node === document.activeElement), true);
  await frame.getByRole('button', { name: 'Fields', exact: true }).click();
  const fieldValue = frame.getByRole('button', { name: 'Dr. Marlowe', exact: true });
  const discussion = frame.getByRole('button', { name: 'Discuss Vet' });
  const opacity = control => control.evaluate(button => Number(getComputedStyle(button).opacity));
  const healthTab = tabs.getByRole('tab', { name: 'Health', exact: true });
  await healthTab.focus();
  await page.mouse.move(0, 0);
  assert.equal(await opacity(discussion), 0, 'empty discussion stays quiet on an idle desktop row');
  await fieldValue.hover();
  assert.equal(await opacity(discussion), 1, 'hovering the fact reveals its discussion');
  await page.mouse.move(0, 0);
  // The Fields toolbar and column headings come before the first value.
  const fields = frame.getByRole('table', { name: 'Health fields' });
  await fields.getByRole('button', { name: 'Updated', exact: true }).press('Tab');
  // The macOS WebKit fixture may tab past buttons under the system keyboard setting.
  if (engine === 'webkit') await fieldValue.focus();
  assert.equal(await fieldValue.evaluate(node => node === document.activeElement), true);
  assert.equal(await opacity(discussion), 1, 'keyboard focus in the row reveals its discussion');
  await discussion.click();
  const replyBox = frame.getByRole('textbox', { name: 'Reply about Vet…' });
  await replyBox.fill('This is a reply about the harbor fact.').catch(async error => {
    console.error({ discussion: await frame.locator('.wiki-discussion').innerText(),
      fields: await frame.locator('.wiki-discussion textarea').evaluateAll(fields =>
        fields.map(field => [field.getAttribute('aria-label'), field.placeholder, field.disabled])),
      pageErrors, fixtureErrors: errors(), reads: reads.slice(-20) });
    throw error;
  });
  await replyBox.press('Meta+Enter');
  await frame.getByText('This is a reply about the harbor fact.', { exact: true }).waitFor();
  // Lose the committed send response and the first lookup. Automatic
  // recovery must confirm that same operation without submitting it again.
  let sendId, lostLookup = false;
  const loseSend = async route => {
    const command = route.request().postDataJSON();
    if (command.kind !== 'message.send') return route.continue();
    assert.equal(sendId, undefined, 'recovery must not resend the reply');
    sendId = command.operation_id;
    assert.equal((await (await route.fetch()).json()).status, 'committed');
    await route.abort();
  };
  const checksSend = request => {
    if (!sendId || new URL(request.url()).pathname !== '/api/view') return false;
    const read = request.postDataJSON();
    return read.name === 'operation' && read.args.operation_id === sendId;
  };
  const loseLookup = route => {
    if (lostLookup || !checksSend(route.request())) return route.continue();
    lostLookup = true;
    return route.abort();
  };
  await page.route('**/api/command', loseSend);
  await page.route('**/api/view', loseLookup);
  const secondReply = 'A second Wiki reply with a lost confirmation.';
  await replyBox.fill(secondReply);
  const confirmation = page.waitForResponse(response => checksSend(response.request()));
  await replyBox.press('Meta+Enter');
  const receipt = await (await confirmation).json();
  assert.equal(lostLookup, true);
  assert.equal(receipt.operation_id, sendId);
  assert.equal(receipt.status, 'committed');
  // A live refresh can show the message before the editor accepts the receipt.
  await page.waitForFunction(id => new Promise((resolve, reject) => {
    const open = indexedDB.open('aim-next-pending');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const rows = open.result.transaction('editors', 'readonly').objectStore('editors').getAll();
      open.result.close();
      rows.onerror = () => reject(rows.error);
      rows.onsuccess = () => resolve(rows.result.some(row => !row.superseded_by &&
        row.snapshot?.submissions?.some(item => item.sendOperationId === id &&
          item.status === 'confirmed' && item.receipt?.operation_id === id)));
    };
  }), sendId, { polling: 100 });
  const recovered = frame.getByRole('region', { name: 'Discussion about Vet' }).getByText(secondReply, { exact: true });
  await recovered.waitFor();
  assert.equal(await frame.getByText(secondReply, { exact: true }).count(), 1);
  await page.unroute('**/api/command', loseSend);
  await page.unroute('**/api/view', loseLookup);
  await replyBox.press('Escape');
  await replyBox.waitFor({ state: 'detached' });
  await healthTab.focus();
  await page.mouse.move(0, 0);
  assert.equal(await opacity(discussion), 1, 'a discussion with replies stays visible');

  await fieldValue.click();
  await factCard.getByRole('button', { name: 'Discuss Survey.txt', exact: true }).click();
  const fileReply = factCard.getByRole('textbox', { name: 'Reply about Survey.txt…' });
  await fileReply.fill('Follow-up about the survey file.');
  await fileReply.press('Meta+Enter');
  await factCard.getByText('Follow-up about the survey file.', { exact: true }).waitFor();
  await fileReply.press('Escape');
  await factCard.getByRole('button', { name: 'Close', exact: true }).click();

  const originFeed = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await originFeed.goto(origin + '/?topic=wiki-origin-topic');
  await originFeed.locator('body[data-ready=true]').waitFor();
  const about = originFeed.locator('.message-card').filter({ hasText: 'This is a reply about the harbor fact.' })
    .getByRole('button', { name: 'About · ' + name + ' · Vet ↗', exact: true });
  await about.click();
  const returned = originFeed.locator('.wiki-discussion');
  await returned.getByText('This is a reply about the harbor fact.', { exact: true }).waitFor({ timeout: 12000 })
    .catch(async error => {
      console.error(await originFeed.evaluate(() => ({
        notice: document.getElementById('topic-navigation-status')?.textContent,
        page: document.querySelector('.wiki-page-title')?.textContent,
        fields: document.querySelector('.wiki-section-facts')?.hasAttribute('data-fields'),
        discussion: document.querySelector('.wiki-discussion')?.textContent,
      })));
      await originFeed.screenshot({ path: join(output, 'discussion-destination.png') }).catch(() => {});
      throw error;
    });
  await originFeed.getByRole('tab', { name: /^Feed/ }).click();
  const aboutFile = originFeed.locator('.message-card').filter({ hasText: 'Follow-up about the survey file.' })
    .getByRole('button', { name: 'About · Survey.txt ↗', exact: true });
  await aboutFile.waitFor();
  const desktopChip = await aboutFile.boundingBox();
  assert.ok(desktopChip.height >= 24 && desktopChip.height <= 26, JSON.stringify(desktopChip));
  await aboutFile.click();
  await originFeed.locator('.wiki-fact-card-host[open] .wiki-discussion')
    .getByText('Follow-up about the survey file.', { exact: true }).waitFor();
  await originFeed.close();

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.goto(origin + '/?topic=t1');
  await phone.locator('body[data-ready=true]').waitFor();
  await phone.getByRole('tab', { name: /^Knowledge/ }).tap();
  await phone.getByRole('button', { name: 'Harbor Field Guide Learns' }).tap();
  const phoneRail = phone.getByRole('complementary', { name: 'Wiki Contents' });
  const phoneSearch = phoneRail.getByRole('button', { name: 'Search this wiki', exact: true });
  await phoneSearch.tap();
  const phoneScope = phoneRail.getByRole('combobox', { name: 'Search scope' });
  await phoneScope.getByRole('option', { name: 'All Knowledge (3 wikis)' }).waitFor({ state: 'attached' });
  assert.ok((await phoneScope.boundingBox()).height >= 44);
  assert.ok((await phoneRail.getByRole('searchbox').boundingBox()).height >= 44);
  assert.ok((await phoneSearch.boundingBox()).height >= 44);
  await phoneScope.selectOption('all');
  await phoneRail.getByRole('searchbox', { name: 'Search all wikis' }).fill('West Pier');
  await phoneRail.getByRole('link', { name: /West Pier Survey.*River Guide/ }).waitFor();
  assert.equal(await phoneRail.getByRole('heading', { name: 'Results', exact: true }).isVisible(), true);
  assert.equal(await phoneRail.locator('.wiki-contents-count').textContent(), '2');
  await phone.screenshot({ path: join(output, 'wiki-search-phone.png') });
  await phoneSearch.tap();
  const phoneContents = phoneRail.getByRole('button', { name: /^Contents · 6/ });
  assert.equal(await phoneContents.getAttribute('aria-expanded'), 'false');
  await phoneContents.tap();
  await phone.getByRole('link', { name: name + ' New', exact: true }).tap();
  await phone.getByRole('button', { name: 'Harbor health facts' }).tap();
  const sheet = phone.locator('.wiki-fact-card-host[open]');
  await sheet.getByText('Who reads', { exact: true }).waitFor();
  const bounds = await sheet.boundingBox();
  assert.ok(bounds.x >= 7 && bounds.x + bounds.width <= 383 &&
    bounds.y + bounds.height <= 837 && bounds.height <= 844 * .70 + 1, JSON.stringify(bounds));
  await phone.screenshot({ path: join(output, 'wiki-phone-fact-sheet.png') });
  await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
  await sheet.waitFor({ state: 'detached' });
  await phone.getByRole('tab', { name: 'About', exact: true }).tap();
  await phone.getByRole('button', { name: 'Fields', exact: true }).tap();
  const touchDiscussion = phone.getByRole('button', { name: 'Discuss Work', exact: true });
  await touchDiscussion.waitFor();
  const touchTarget = await touchDiscussion.boundingBox();
  assert.ok(touchTarget.width >= 44 && touchTarget.height >= 44, JSON.stringify(touchTarget));
  assert.equal(await touchDiscussion.textContent(), '💬');
  assert.equal(await opacity(touchDiscussion), 1, 'an empty Fields discussion stays visible on touch');
  await touchDiscussion.tap();
  await phone.getByRole('textbox', { name: 'Reply about Work…' }).waitFor();
  await touchDiscussion.tap();
  await phone.getByRole('textbox', { name: 'Reply about Work…' }).waitFor({ state: 'detached' });
  assert.equal(await opacity(touchDiscussion), 1, 'the empty bubble stays visible after a touch fold');
  const pageNames = [
    ['Milo New', 'Pet'], ['West Pier New', 'Place'], [projectName + ' New ✓ done', 'Project'],
  ];
  for (const [label, kind] of pageNames) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await phoneContents.tap();
    await phone.getByRole('link', { name: label, exact: true }).tap();
    for (const index of [1, 2]) {
      const value = `${kind} observation ${index}`;
      const sentence = new RegExp('^' + value + '\\.?' + '$');
      const desktopValue = frame.getByRole('button', { name: sentence });
      const phoneValue = phone.getByRole('button', { name: sentence });
      await desktopValue.click();
      await factCard.getByText('Who reads', { exact: true }).waitFor();
      await insideColumn(frame, desktopValue, factCard);
      await page.keyboard.press('Escape');
      await phoneValue.tap();
      await sheet.getByText('Who reads', { exact: true }).waitFor();
      const geometry = await sheet.boundingBox();
      assert.ok(geometry.x >= 7 && geometry.x + geometry.width <= 383 &&
        geometry.y + geometry.height <= 837 && geometry.height <= 844 * .70 + 1, JSON.stringify(geometry));
      await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
    }
  }
  await phone.goto(origin + '/?topic=wiki-origin-topic');
  await phone.locator('body[data-ready=true]').waitFor();
  const touchChip = phone.locator('.message-card').filter({ hasText: 'Follow-up about the survey file.' })
    .getByRole('button', { name: 'About · Survey.txt ↗', exact: true });
  await touchChip.waitFor();
  assert.ok((await touchChip.boundingBox()).height >= 44);
  await phone.close();
  await rail.getByRole('link', { name: name + ' New', exact: true }).click();
  await factValue.waitFor();
  await frame.getByRole('button', { name: 'Fields', exact: true }).click();
  await frame.getByRole('button', { name: 'Dr. Marlowe' }).waitFor();
  const modes = await frame.getByRole('group', { name: 'Page view' }).evaluate(group => {
    const [read, fields] = group.querySelectorAll('button');
    return { gap: fields.getBoundingClientRect().left - read.getBoundingClientRect().right,
      height: fields.getBoundingClientRect().height, on: getComputedStyle(fields).backgroundColor,
      off: getComputedStyle(read).backgroundColor };
  });
  assert.equal(modes.gap, 0);
  assert.equal(modes.height, 28);
  assert.notEqual(modes.on, modes.off);
  await tabs.getByRole('tab', { name: 'Health' }).press('ArrowRight');
  assert.equal(await tabs.getByRole('tab', { name: 'About' }).evaluate(tab => tab.matches(':focus-visible')), true);
  await frame.getByRole('button', { name: 'Survey lead' }).waitFor();
  assert.equal(await frame.getByRole('button', { name: 'Dr. Marlowe' }).count(), 0);
  const notesTab = tabs.getByRole('tab', { name: 'Notes' });
  await notesTab.click();
  await frame.getByRole('button', { name: 'December' }).waitFor();
  const selectedStyle = await notesTab.evaluate(tab => {
    const style = getComputedStyle(tab);
    return { line: style.borderBottomWidth, color: style.borderBottomColor, ring: style.outlineStyle };
  });
  assert.deepEqual(selectedStyle, { line: '2px', color: 'rgb(108, 195, 176)', ring: 'none' });
  assert.ok((await frame.getByRole('button', { name: /Tell keeper/ }).boundingBox()).height < 50);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: join(output, 'wiki-long-title-black.png'), fullPage: true });

  assert.equal(reads.filter(read => read === 'search').length, 0, 'opening the Wiki does not query search');
  let releaseCount;
  const heldCount = new Promise(resolve => { releaseCount = resolve; });
  const countRead = request => new URL(request.url()).pathname === '/api/view' &&
    request.postDataJSON()?.name === 'search' && request.postDataJSON().args.query === '';
  const holdCount = async route => {
    if (countRead(route.request())) await heldCount;
    await route.continue().catch(() => {});
  };
  const scope = rail.getByRole('combobox', { name: 'Search scope' });
  await page.route('**/api/view', holdCount);
  try {
    const openingCount = page.waitForRequest(countRead);
    await rail.getByRole('button', { name: 'Search this wiki', exact: true }).click();
    await openingCount;
    await rail.getByRole('searchbox', { name: 'Search this wiki', exact: true }).fill('West Pier');
    await scope.selectOption('all');
    await scope.selectOption('wiki');
    await rail.getByRole('link', { name: 'West Pier', exact: true }).waitFor();
  } finally {
    releaseCount();
    await page.unroute('**/api/view', holdCount);
  }
  assert.equal(await rail.getByRole('link', { name: /Harbor grass/ }).count(), 0);
  assert.equal(await rail.getByRole('button', { name: /River Guide/ }).count(), 0);
  await scope.getByRole('option', { name: 'All Knowledge (3 wikis)' }).waitFor({ state: 'attached' });
  await scope.selectOption('all');
  const remote = rail.getByRole('link', { name: /West Pier Survey.*River Guide/ });
  await remote.waitFor();
  const remoteAddress = new URL(await remote.getAttribute('href'), page.url());
  assert.equal(remoteAddress.searchParams.get('topic'), 'wiki-origin-topic');
  assert.equal(remoteAddress.searchParams.get('wiki'), otherWiki);
  assert.match(remoteAddress.searchParams.get('page'), /^kp-/);
  assert.equal(await remote.count(), 1, 'a page with two matching facts has one result');
  const caption = async () => (await rail.locator('.wiki-contents-caption').innerText()).replace(/\s+/g, ' ').trim().toLowerCase();
  assert.equal(await caption(), 'results 2', 'the heading counts what the search found');
  const badge = await remote.locator('.wiki-avatar').boundingBox(), named = await remote.locator('.wiki-contents-name').boundingBox();
  assert.ok(Math.abs(badge.y + badge.height / 2 - named.y - named.height / 2) < 4, 'the badge sits beside the page name');
  assert.match(await remote.innerText(), /West Pier tide gauge/);
  assert.match(await remote.innerText(), /West Pier copper rails/);
  assert.equal(await rail.getByText(/Private Guide|West Pier Restricted/).count(), 0);
  await page.screenshot({ path: join(output, 'wiki-search-desktop.png') });
  let admitWiki;
  const heldWiki = new Promise(resolve => { admitWiki = resolve; });
  const foreignRead = request => {
    if (new URL(request.url()).pathname !== '/api/view') return false;
    const read = request.postDataJSON();
    return read?.name === 'knowledge_wiki' && read.args.wiki_id === otherWiki;
  };
  const holdWiki = async route => {
    if (foreignRead(route.request())) await heldWiki;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/view', holdWiki);
  try {
    const pending = page.waitForRequest(foreignRead);
    await remote.click();
    await pending;
    await rail.getByRole('link', { name: 'West Pier', exact: true }).click();
    await frame.getByRole('heading', { name: 'West Pier', exact: true }).waitFor();
  } finally {
    admitWiki();
    await page.unroute('**/api/view', holdWiki);
  }
  await page.waitForLoadState('networkidle');
  assert.equal(await frame.getByRole('heading', { name: 'West Pier', exact: true }).isVisible(), true,
    'a delayed foreign result cannot displace a newer local search choice');
  await remote.hover();
  const original = await remote.elementHandle();
  let releaseContents;
  const heldContents = new Promise(resolve => { releaseContents = resolve; });
  const remoteContents = request => new URL(request.url()).pathname === '/api/view' &&
    request.postDataJSON()?.name === 'knowledge_wiki_contents' && request.postDataJSON().args.wiki_id === otherWiki;
  const holdContents = async route => {
    if (remoteContents(route.request())) await heldContents;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/view', holdContents);
  await page.mouse.down();
  try {
    await control({ method: 'wiki_frame_search_add', wiki: wikiId });
    assert.equal(await original.evaluate(button => button.isConnected), true, 'search keeps the pressed row until release');
    const openingContents = page.waitForRequest(remoteContents);
    await page.mouse.up();
    await openingContents;
    assert.equal(await rail.getByRole('button', { name: 'Search this wiki', exact: true }).isDisabled(), true,
      'destination search waits for its initial Contents');
  } finally {
    await page.mouse.up();
    releaseContents();
    await page.unroute('**/api/view', holdContents);
  }
  await frame.getByRole('heading', { name: 'West Pier Survey', exact: true }).waitFor();
  await page.waitForURL(url => url.searchParams.get('topic') === 't1' &&
    url.searchParams.get('view') === 'knowledge' && !url.searchParams.has('wiki') &&
    !url.searchParams.has('page'));
  const searchButton = rail.getByRole('button', { name: 'Search this wiki', exact: true });
  await searchButton.click();
  await rail.getByRole('combobox', { name: 'Search scope' }).selectOption('all');
  await rail.getByRole('searchbox', { name: 'Search all wikis', exact: true }).fill('West Pier');
  await rail.getByRole('link', { name: /^West Pier Cottage/ }).waitFor();
  await searchButton.click();
  await rail.getByRole('button', { name: 'New page', exact: true }).click();
  const newPage = page.getByRole('dialog', { name: 'New page' });
  const duplicates = page.waitForResponse(response => {
    const request = response.request();
    if (new URL(request.url()).pathname !== '/api/view') return false;
    return request.postDataJSON()?.name === 'knowledge_page_duplicates';
  });
  await newPage.getByLabel('Name', { exact: true }).fill('West Pier Survey');
  const lookup = await duplicates;
  assert.equal(lookup.request().postDataJSON().args.workspace_id, 'wiki-frame-origin');
  assert.equal(lookup.ok(), true);
  await newPage.getByRole('button', { name: 'Cancel', exact: true }).click();
  await rail.getByRole('button', { name: 'Search this wiki', exact: true }).click();
  await rail.getByRole('searchbox', { name: 'Search this wiki', exact: true }).fill('Unmatched query');
  const searchStatus = rail.getByText('No matching pages.', { exact: true });
  await searchStatus.waitFor();
  await rail.getByRole('button', { name: /Proposed/ }).click();
  assert.equal(await searchStatus.count(), 0, 'opening Proposed clears search status');
  assert.match(await caption(), /^contents \d+$/, 'closing the search brings the Contents heading back');
  const setupRead = page.waitForResponse(response => {
    const request = response.request();
    return new URL(request.url()).pathname === '/api/view' &&
      request.postDataJSON()?.name === 'knowledge_wiki_setup';
  });
  await frame.getByRole('button', { name: 'Start a wiki…', exact: true }).click();
  const setup = await setupRead;
  assert.equal(setup.request().postDataJSON().args.topic_id, 'wiki-origin-topic');
  const suggestedWiki = page.getByRole('dialog', { name: 'New wiki' });
  const suggestedName = suggestedWiki.getByLabel('Name', { exact: true });
  assert.equal(await suggestedName.inputValue(), 'Estuary records');
  await suggestedName.fill('Estuary field records');
  await suggestedWiki.getByRole('button', { name: 'Cancel', exact: true }).click();
  const draftNotice = page.locator('.release-toast').filter({ hasText: 'Wiki draft discarded' });
  await draftNotice.waitFor();
  await rail.getByRole('link', { name: /^West Pier Survey/ }).click();
  await frame.getByRole('heading', { name: 'West Pier Survey', exact: true }).waitFor();
  await draftNotice.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByText('Draft restored. Reopen the sheet to continue.', { exact: true }).waitFor();
  assert.equal(await suggestedWiki.count(), 0, 'foreign draft undo does not open the originating topic’s sheet');
  await rail.getByRole('button', { name: /Proposed/ }).click();
  await frame.getByRole('button', { name: 'Start a wiki…', exact: true }).click();
  assert.equal(await suggestedName.inputValue(), 'Estuary field records');
  await suggestedWiki.getByRole('button', { name: 'Create wiki', exact: true }).click();
  const created = page.locator('.kept-dossier-toast').filter({ hasText: 'Created “Estuary field records”' });
  await created.getByRole('button', { name: 'Open', exact: true }).click();
  await frame.getByRole('heading', { name: 'Estuary field records', exact: true }).waitFor();
  const createdDuplicates = page.waitForResponse(response => {
    const request = response.request();
    return new URL(request.url()).pathname === '/api/view' &&
      request.postDataJSON()?.name === 'knowledge_page_duplicates';
  });
  await rail.getByRole('button', { name: 'New page', exact: true }).click();
  await newPage.getByLabel('Name', { exact: true }).fill('Estuary');
  const createdLookup = await createdDuplicates;
  assert.equal(createdLookup.request().postDataJSON().args.workspace_id, 'wiki-frame-origin');
  assert.equal(createdLookup.ok(), true);
  await newPage.getByRole('button', { name: 'Cancel', exact: true }).click();
  await agents.click();
  await things.waitFor();
  assert.equal(await frame.count(), 0);
  await knowledge.click();
  await wiki.click();
  await rail.waitFor();
  await feed.click();
  await things.waitFor();
  assert.equal(await frame.count(), 0);
  assert.deepEqual(pageErrors, []);
  const notebookId = 'wiki-frame-side-notebook';
  const made = await control({ method: 'agent_page', operation_id: notebookId, item_id: notebookId,
    topic_id: 't1', title: 'Side notebook', body: 'Notes beside the harbor Wiki.' });
  assert.equal(made.status, 'committed');
  const beside = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await beside.goto(origin + '/?topic=t1&page=' + notebookId);
  const notebook = beside.locator('#notebook-sheet-dialog[open]');
  const dock = notebook.getByRole('button', { name: 'Side by side', exact: true });
  await notebook.waitFor();
  if (await dock.getAttribute('aria-pressed') !== 'true') await dock.click();
  await beside.locator('body.notebook-docked').waitFor();
  await beside.getByRole('tab', { name: /^Knowledge/ }).click();
  await beside.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
  const dockedContents = beside.getByRole('complementary', { name: 'Wiki Contents' });
  await dockedContents.waitFor();
  await dockedContents.getByRole('link', { name: projectName + ' New ✓ done', exact: true }).click();
  await beside.getByRole('heading', { name: projectName, exact: true }).waitFor();
  const measureContents = () => dockedContents.evaluate(contents => {
    const frame = contents.closest('.wiki-page-frame');
    const body = frame.querySelector('.wiki-page');
    const title = body.querySelector('.wiki-page-title');
    return {
      frame: frame.getBoundingClientRect().width,
      contents: contents.getBoundingClientRect().width,
      below: contents.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 1,
      body: body.getBoundingClientRect().width,
      titleFits: title.scrollWidth <= title.clientWidth + 1,
      overlap: frame.getBoundingClientRect().right -
        document.getElementById('notebook-sheet-dialog').getBoundingClientRect().left,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    };
  });
  const stacked = sizes => sizes.below && Math.abs(sizes.body - sizes.frame) <= 1 &&
    Math.abs(sizes.contents - sizes.frame) <= 1;
  const narrowDocked = await measureContents();
  assert.ok(narrowDocked.overlap <= 1, JSON.stringify(narrowDocked));
  assert.ok(stacked(narrowDocked) && narrowDocked.titleFits, JSON.stringify(narrowDocked));
  await beside.screenshot({ path: join(output, 'wiki-docked-1280.png') });
  await beside.setViewportSize({ width: 1440, height: 900 });
  const wideDocked = await measureContents();
  assert.ok(stacked(wideDocked) &&
    wideDocked.body >= narrowDocked.body - 1 && wideDocked.overlap <= 1 &&
    wideDocked.titleFits, JSON.stringify(wideDocked));
  await beside.screenshot({ path: join(output, 'wiki-docked-1440.png') });
  await beside.setViewportSize({ width: 1280, height: 900 });
  await dock.click();
  await beside.locator('body:not(.notebook-docked)').waitFor();
  await beside.keyboard.press('Escape');
  await notebook.waitFor({ state: 'hidden' });
  const undocked = await measureContents();
  assert.ok(Math.abs(undocked.contents - undocked.rem * 18) <= 1 &&
    undocked.body > narrowDocked.body && undocked.titleFits, JSON.stringify(undocked));
  await beside.screenshot({ path: join(output, 'wiki-undocked-1280.png') });
  await beside.close();
  const readerActor = 'fixture-new-person';
  await control({ method: 'people_directory_register_398' });
  const { origin: readerOrigin } = await control({ method: 'second_reader', actor_id: readerActor, workspace_id: 'w1' });
  let accessRevision = 0;
  const sourceAccess = present => control({
    method: 'outcome_change', sender: owner, workspace_id: 'wiki-frame-origin',
    member: readerActor, present, operation_id: 'wiki-frame-access-' + ++accessRevision,
  });
  assert.equal((await sourceAccess(true)).status, 'committed');
  const reader = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  reader.setDefaultTimeout(15000);
  const factCountBatches = [];
  reader.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/view') return;
    const query = request.postDataJSON();
    if (query.name === 'knowledge_page_discussion_counts') factCountBatches.push(query.args.refs);
  });
  await reader.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  await reader.goto(readerOrigin + '/?topic=t1');
  await reader.locator('body[data-ready=true]').waitFor();
  await reader.getByRole('tab', { name: /^Knowledge/ }).click();
  await reader.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
  const paper = reader.locator('.wiki-page-frame');
  await paper.getByRole('link', { name: 'Harbor grass New', exact: true }).click();
  await paper.getByRole('button', { name: 'Fields', exact: true }).click();
  const factRows = paper.locator('.wiki-field-row[data-fact-row]');
  const moreFacts = paper.getByRole('button', { name: 'More facts', exact: true });
  await moreFacts.waitFor();
  assert.equal(await factRows.count(), 20);
  await moreFacts.click();
  const secondPageRow = factRows.nth(20);
  await secondPageRow.waitFor();
  await moreFacts.click();
  const thirdPageLastRow = factRows.nth(50);
  await thirdPageLastRow.waitFor();
  const discussionButton = row => row.locator('.wiki-discussion-button');
  const checkedRows = [factRows.first(), secondPageRow, thirdPageLastRow];
  for (const row of checkedRows) assert.equal(await discussionButton(row).textContent(), '💬');
  await discussionButton(checkedRows[0]).click();
  const keptComposer = paper.getByRole('textbox', { name: /^Reply about/ });
  const writing = 'Keep this draft while a teammate posts.';
  await keptComposer.fill(writing);
  const composerNode = await keptComposer.elementHandle();
  const keptRows = [];
  for (const row of checkedRows) {
    const before = await row.elementHandle();
    const ref = await row.getAttribute('data-fact-row');
    keptRows.push({ row, before, ref });
    const posted = await control({ method: 'wiki_frame_discuss', fact_id: ref });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
  }
  for (const { row, before } of keptRows) {
    await row.locator('.wiki-discussion-button').filter({ hasText: '1' }).waitFor();
    assert.equal(await row.evaluate((element, original) => element === original, before), true);
  }
  const finalRef = keptRows.at(-1).ref;
  assert.ok(factCountBatches.some((refs, index) =>
    refs.length === 50 && factCountBatches[index + 1]?.length === 1 && factCountBatches[index + 1][0] === finalRef,
  ), JSON.stringify(factCountBatches));
  assert.equal(await keptComposer.evaluate((box, before) => box === before, composerNode), true);
  assert.equal(await keptComposer.inputValue(), writing);
  await keptComposer.fill('');
  await keptComposer.press('Escape');
  await paper.getByRole('link', { name: name + ' New', exact: true }).click();
  assert.equal(await paper.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(247, 244, 238)');
  await paper.getByRole('button', { name: 'Fields', exact: true }).click();
  await paper.getByRole('button', { name: 'Dr. Marlowe' }).waitFor();
  assert.equal((await control({ method: 'wiki_frame_rename', page: pageId, name: 'Tidal survey lead' })).status, 'committed');
  await paper.getByRole('heading', { name: 'Tidal survey lead', exact: true }).waitFor();
  await reader.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await reader.screenshot({ path: join(output, 'wiki-desktop-paper.png') });
  await paper.getByRole('button', { name: 'Read', exact: true }).click();
  assert.equal((await control({ method: 'wiki_frame_correct', fact: health })).status, 'committed');
  await paper.getByRole('button', { name: 'Harbor health checked again' }).click();
  const card = paper.getByRole('dialog', { name: 'Fact card', exact: true });
  await card.getByRole('button', { name: 'Correct…', exact: true }).click();
  const dialog = reader.getByRole('dialog').filter({ hasText: 'Correct fact' });
  await dialog.getByText('Correct fact', { exact: true }).waitFor();
  assert.equal((await sourceAccess(false)).status, 'committed');
  await paper.getByText('This page is no longer available.', { exact: true }).waitFor();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await paper.getByText('Tidal survey lead', { exact: true }).count(), 0);
  assert.equal(await paper.getByText('Harbor health facts', { exact: true }).count(), 0);
  await paper.getByRole('link', { name: 'West Pier New' }).click();
  await paper.getByRole('heading', { name: 'West Pier', exact: true }).waitFor();
  await reader.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  assert.equal((await sourceAccess(true)).status, 'committed');
  const sourceRow = paper.getByRole('link', { name: 'Tidal survey lead New', exact: true });
  await sourceRow.waitFor();
  let holdingSections, releaseSections;
  const holdSections = new Promise(resolve => { releaseSections = resolve; });
  const sectionsReady = new Promise(resolve => { holdingSections = resolve; });
  let heldSections = false;
  await reader.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (heldSections || request.name !== 'knowledge_wiki_sections' || request.args.page_id !== pageId) {
      return route.continue();
    }
    heldSections = true;
    const response = await route.fetch();
    assert.equal((await response.json()).page.id, pageId);
    holdingSections();
    await holdSections;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await sourceRow.click();
    await sectionsReady;
    assert.equal((await sourceAccess(false)).status, 'committed');
    await paper.getByText('This page is no longer available.', { exact: true }).waitFor();
  } finally {
    releaseSections();
  }
  await reader.unrouteAll({ behavior: 'wait' });
  assert.equal(await paper.getByText('Tidal survey lead', { exact: true }).count(), 0);
  assert.equal(await paper.getByText('Harbor health checked again', { exact: true }).count(), 0);

  // Losing access closes the composer even while its selected file is still
  // only in memory. A failed move must leave the recovery controls available.
  assert.equal((await sourceAccess(true)).status, 'committed');
  await sourceRow.click();
  await paper.getByRole('button', { name: 'Fields', exact: true }).click();
  await paper.getByRole('button', { name: 'Discuss Vet', exact: true }).click();
  const privateReply = paper.getByRole('textbox', { name: 'Reply about Vet…' });
  await privateReply.fill('Keep these words when the Wiki page closes.');
  await reader.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (value?.kind === 'upload-bytes-v1') throw new Error('Fixture could not save image bytes');
      return put.call(this, value, ...args);
    };
  });
  await paper.getByRole('button', { name: 'Add to this message', exact: true }).click();
  const fileChooser = reader.waitForEvent('filechooser');
  await paper.getByRole('button', { name: 'Add file', exact: true }).click();
  await (await fileChooser).setFiles({
    name: 'unsaved.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/mS0AAAAASUVORK5CYII=', 'base64'),
  });
  await paper.getByText('unsaved.png · Bytes not saved on this device', { exact: true }).waitFor();
  assert.equal((await sourceAccess(false)).status, 'committed');
  await paper.getByText('This page is no longer available.', { exact: true }).waitFor();
  const removeUnsaved = reader.getByRole('button', { name: 'Remove unsaved unsaved.png', exact: true });
  const retryDeviceSave = reader.getByRole('button', { name: 'Save Wiki reply again', exact: true });
  await retryDeviceSave.waitFor();
  await reader.locator('#outline a[data-workspace-id="w1"]').click();
  await reader.waitForFunction(() => {
    const notice = document.getElementById('topic-navigation-status');
    return !notice.hidden && notice.textContent.startsWith('Keep this page open until your Wiki reply can be saved.');
  });
  assert.equal(await retryDeviceSave.isVisible(), true);
  await removeUnsaved.click();
  await retryDeviceSave.waitFor({ state: 'detached' });
  assert.equal((await sourceAccess(true)).status, 'committed');
  await sourceRow.click();
  await paper.getByRole('button', { name: 'Fields', exact: true }).click();
  await paper.getByRole('button', { name: 'Discuss Vet', exact: true }).click();
  assert.equal(await privateReply.inputValue(), 'Keep these words when the Wiki page closes.');

  await writeFile(join(output, 'browser.json'), JSON.stringify({
    head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    engine, reads, resources, fileCountReads, factDiscussionBatchSizes: factCountBatches.map(refs => refs.length), overview, layout, narrowDocked, wideDocked, undocked,
  }, null, 2));
  console.log('Wiki frame: lazy navigation, 1280 header, grouped Contents, long title, fact sections and fields, scoped search, restored rails, live rename and fact edit, and access revocation passed.');
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.kill());
  await exit;
  if (errors()) process.stderr.write(errors());
}
