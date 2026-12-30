import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { newPageSuffix } from '../web/wiki-proposal-count.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const topics = [
    { id: 'filing-live', title: 'Live field notes', mode: 'live',
      facts: [['The gauge was steady.', true], ['The trail was wet.', false], ['A cliff path needs a new page.', 'Cliff trail']] },
    { id: 'filing-off', title: 'Private reading mode', mode: 'off', facts: [['The cairn was rebuilt.', false]] },
    { id: 'filing-empty', title: 'Empty filing queue', mode: 'off', facts: [] },
    { id: 'filing-many', title: 'Full filing queue', mode: 'off',
      facts: Array.from({ length: 25 }, (_, n) => [`Rain gauge reading ${n + 1}.`, false]) },
    { id: 'filing-named', title: 'Named pages', mode: 'off', facts: [
      ['The cliff trail starts at the bridge.', 'Cliff trail'],
      ['The cliff trail has a south entrance.', 'CLIFF TRAIL'],
      ['The ridge trail starts by the trees.', 'Ridge trail'],
    ] },
  ];
  const home = 'filing-wiki';
  const opened = await control({ method: 'navigation_topics', topics: [...topics, { id: home, title: 'Field wiki' }] });
  for (const [i, item] of topics.entries()) item.root = opened[i].result.message_id;
  const { wiki_id } = await control({ method: 'wiki_filing_1024', home, topics });
  const noWiki = { id: 'filing-no-wiki-topic', title: 'Dossier without a wiki', workspace_id: 'filing-no-wiki' };
  const [noWikiOpening] = await control({ method: 'navigation_topics', topics: [noWiki] });
  noWiki.root = noWikiOpening.result.message_id;
  const count = async () => (await control({ method: 'agent_view', actor, name: 'knowledge_proposed', args: { wiki_id } })).count;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const phone = engine === 'webkit', width = phone ? 390 : 1280;
  const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: phone, isMobile: phone, colorScheme: phone ? 'light' : 'dark' });
  page.setDefaultTimeout(8000);
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
  const reads = [], commands = [], modules = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON());
    if (path === '/api/command') commands.push(request.postDataJSON());
    if (path.endsWith('.mjs')) modules.push(path);
  });
  const press = locator => phone ? locator.tap() : locator.click();
  const open = async item => {
    await page.goto(origin + '/?topic=' + item.id);
    await page.locator('body[data-ready=true]').waitFor();
  };
  const menuChoice = async (item, label) => {
    const menu = page.locator(`#messages > [data-stack="${item.root}"] > .stack-tools > [data-tool="menu"]`);
    await menu.scrollIntoViewIfNeeded();
    await menu.evaluate(node => node.click());
    await press(page.getByRole('menuitem', { name: label, exact: true }));
  };
  const sheet = page.getByRole('dialog', { name: 'File to wiki', exact: true });
  const wikiRead = call => ['wiki_dossier_wikis', 'knowledge_proposed'].includes(call.name);
  const receipt = kind => page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
    response.request().postDataJSON().kind === kind).then(async response => {
    const answer = await response.json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer;
  });
  const before = await count();
  assert.equal(before, 32);
  await open(topics[0]);
  assert.equal(reads.some(wikiRead), false, 'opening the topic reads no filing data');
  assert.equal(modules.some(path => modulePattern('wiki-filing.mjs').test(path)), false, 'the filing sheet is lazy');
  await menuChoice(topics[0], 'File to wiki…');
  await sheet.getByText(/3 facts for 2 pages · 1 without a page/).waitFor();
  assert.equal(await sheet.getByRole('checkbox', { checked: true }).count(), 0);
  await sheet.getByText('Field guide › Observations', { exact: true }).waitFor();
  await sheet.getByText('NO PAGE YET', { exact: true }).waitFor();
  const layout = await sheet.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, height: rect.height, background: getComputedStyle(node).backgroundColor };
  });
  assert.ok(layout.left >= 0 && layout.right <= width && layout.height < 600, JSON.stringify(layout));
  assert.equal(layout.background, phone ? 'rgb(247, 244, 238)' : 'rgb(23, 29, 32)');
  await press(sheet.getByRole('checkbox', { name: /The trail was wet/ }));
  await page.screenshot({ path: join(out, engine + '-filing.png'), animations: 'disabled' });
  assert.equal(await count(), before, 'selection only prepares the write');
  for (const attempt of [1, 2]) {
    await press(sheet.getByRole('button', { name: 'Record 1', exact: true }));
    const success = page.locator('.kept-dossier-toast').filter({ hasText: 'Filed 1 fact from' });
    await success.waitFor();
    assert.equal(await count(), before - 1);
    const recorded = commands.filter(command => command.kind === 'knowledge.record_proposed');
    assert.equal(recorded.length, attempt);
    assert.equal(recorded.at(-1).args.facts.length, 1);
    await Promise.all([receipt('knowledge.record_undo'), press(success.getByRole('button', { name: 'Undo', exact: true }))]);
    await page.getByText('Returned 1 fact to Proposed', { exact: true }).last().waitFor();
    assert.equal(await count(), before);
    if (attempt === 1) {
      await menuChoice(topics[0], 'File to wiki…');
      await press(sheet.getByRole('checkbox', { name: /The gauge was steady/ }));
    }
  }

  await page.evaluate(() => { window.wikiFilingTestDocument = true; });
  const switchTopic = async topic => {
    await page.locator(`#outline a[data-topic-id="${topic.id}"]`).evaluate(link => link.click());
    await page.waitForURL(url => url.searchParams.get('topic') === topic.id);
    await page.locator(`#messages > [data-stack="${topic.root}"]`).waitFor();
    assert.equal(await page.evaluate(() => window.wikiFilingTestDocument), true);
  };
  for (const scenario of ['lost', 'retired', 'joined']) {
    const committed = Promise.withResolvers(), released = Promise.withResolvers();
    let recordRequest = null;
    const delayReply = async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'knowledge.record_proposed' || recordRequest) return route.continue();
      recordRequest = request;
      try {
        const response = await route.fetch();
        const answer = await response.json();
        assert.equal(answer.status, 'committed', JSON.stringify(answer));
        committed.resolve();
        await released.promise;
        if (scenario === 'lost') await route.abort('failed');
        else await route.fulfill({ response });
      } catch (error) { committed.reject(error); }
    };
    await page.route('**/api/command', delayReply);
    try {
      await menuChoice(topics[0], 'File to wiki…');
      await press(sheet.getByRole('checkbox', { name: /The trail was wet/ }));
      await press(sheet.getByRole('button', { name: 'Record 1', exact: true }));
      await committed.promise;
      await press(sheet.getByRole('button', { name: 'Close', exact: true }));
      assert.equal(await count(), before - 1, 'the actual Record committed before its reply arrived');
      if (scenario === 'lost') {
        const failed = page.waitForEvent('requestfailed', { predicate: request =>
          request.method() === 'POST' && new URL(request.url()).pathname === '/api/command' &&
          request.postDataJSON().operation_id === recordRequest.operation_id });
        released.resolve();
        await failed;
        await menuChoice(topics[0], 'File to wiki…');
        const [recovered] = await Promise.all([
          receipt('knowledge.record_proposed'), press(sheet.getByRole('button', { name: 'Retry', exact: true })),
        ]);
        assert.equal(recovered.operation_id, recordRequest.operation_id);
      } else {
        await switchTopic(topics[1]);
        if (scenario === 'joined') {
          await switchTopic(topics[0]);
          await menuChoice(topics[0], 'File to wiki…');
          await sheet.getByText('Recording facts…', { exact: true }).waitFor();
        }
        const delivered = receipt('knowledge.record_proposed');
        released.resolve();
        await delivered;
        if (scenario === 'retired') {
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await switchTopic(topics[0]);
          await menuChoice(topics[0], 'File to wiki…');
        }
      }
      const attempts = commands.filter(command => command.operation_id === recordRequest.operation_id);
      assert.deepEqual(attempts, scenario === 'lost' ? [recordRequest, recordRequest] : [recordRequest]);
      const restoredUndo = page.locator('.kept-dossier-toast').filter({ hasText: 'Filed 1 fact from' }).getByRole('button', { name: 'Undo', exact: true });
      await Promise.all([receipt('knowledge.record_undo'), press(restoredUndo)]);
      assert.equal(await count(), before);
    } finally {
      released.resolve();
      await page.unroute('**/api/command', delayReply);
    }
  }

  const [marked] = await Promise.all([receipt('stack.aside'), menuChoice(topics[0], 'Mark done')]);
  assert.ok(marked.result.wiki_offer, JSON.stringify(marked.result));
  const offer = page.getByRole('button', { name: 'File to wiki (3)', exact: true });
  await offer.waitFor();
  if (phone) {
    const message = page.locator('.wiki-filing-done-notice .dossier-notice-line');
    const line = await message.boundingBox(), action = await offer.boundingBox();
    assert.ok(line.y + line.height <= action.y, 'the Mark done text has its own row above the actions');
  }
  await page.screenshot({ path: join(out, engine + '-mark-done.png'), animations: 'disabled' });
  await press(offer);
  await sheet.getByText(/3 facts for 2 pages · 1 without a page/).waitFor();
  await press(sheet.getByRole('button', { name: 'Close', exact: true }));

  await open(topics[1]);
  await menuChoice(topics[1], 'File to wiki…');
  await sheet.getByText(/1 fact, none on a page yet\./).waitFor();
  assert.equal(await sheet.getByRole('checkbox').count(), 1);
  await press(sheet.getByRole('button', { name: 'Close', exact: true }));
  const offReadStart = reads.length;
  const [off] = await Promise.all([receipt('stack.aside'), menuChoice(topics[1], 'Mark done')]);
  assert.equal(off.result.wiki_offer, undefined);
  const done = page.locator('.kept-dossier-toast').filter({ hasText: 'Marked done' });
  await done.waitFor();
  assert.equal(await done.getByRole('button', { name: /File to wiki/ }).count(), 0);
  assert.equal(reads.slice(offReadStart).some(wikiRead), false, 'Off issues no filing offer read');

  await open(topics[2]);
  await menuChoice(topics[2], 'File to wiki…');
  await sheet.getByText('Nothing from Fixture conversation filing-empty is waiting in Field wiki.', { exact: true }).waitFor();
  assert.equal(await sheet.getByRole('checkbox').count(), 0);
  assert.equal(commands.filter(command => command.kind === 'wiki.file_dossier').length, 0);
  const eligible = await control({ method: 'agent_view', actor, name: 'wiki_dossier_wikis',
    args: { message_id: topics[2].root } });
  const keeper = eligible.items.find(item => item.id === wiki_id).keeper_name;
  assert.ok(keeper);
  const [asked] = await Promise.all([
    receipt('wiki.file_dossier'), press(sheet.getByRole('button', { name: 'Ask ' + keeper + ' to read it', exact: true })),
  ]);
  assert.equal(asked.result.keeper_name, keeper);
  await sheet.waitFor({ state: 'hidden' });
  await page.getByText('Asked ' + keeper + ' to read', { exact: false }).waitFor();
  const requests = commands.filter(command => command.kind === 'wiki.file_dossier');
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].target, { wiki_id, message_id: topics[2].root });
  const wikiTopic = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: home } });
  const ask = wikiTopic.items.find(item => item.id === asked.result.message_id);
  assert.equal(ask.intent, 'ask');
  assert.equal(ask.about.message_id, topics[2].root);
  assert.equal(await count(), before);

  await open(topics[3]);
  await menuChoice(topics[3], 'File to wiki…');
  await sheet.getByText(/25 facts, none on a page yet\./).waitFor();
  assert.equal(await sheet.getByRole('checkbox').count(), 25);
  if (phone) {
    const record = sheet.getByRole('button', { name: 'Record 0', exact: true });
    const bounds = await record.boundingBox();
    assert.equal(await sheet.evaluate(dialog => dialog.scrollTop), 0);
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 850, JSON.stringify(bounds));
    await page.screenshot({ path: join(out, engine + '-filing-25.png'), animations: 'disabled' });
  }
  await press(sheet.getByRole('button', { name: 'Close', exact: true }));
  await open(topics[4]);
  await menuChoice(topics[4], 'File to wiki…');
  await sheet.getByText(/3 facts for 2 pages/).waitFor();
  assert.equal(await sheet.getByText('NEW PAGE › Observations', { exact: true }).count(), 3);
  assert.equal(await sheet.locator('.wiki-filing-page-name').getByText('Cliff trail', { exact: true }).count(), 1);
  assert.equal(await sheet.locator('.wiki-filing-page-name').getByText('Ridge trail', { exact: true }).count(), 1);
  assert.doesNotMatch(await sheet.innerText(), /others need new pages|can’t make yet|can't make yet/);
  assert.equal(await sheet.getByRole('checkbox').count(), 3);
  assert.equal(await sheet.getByRole('button', { name: /^Ask / }).count(), 0);
  const [cliff, sameCliff, ridge] = topics[4].facts.map(([name]) => sheet.getByRole('checkbox', { name, exact: false }));
  await press(cliff);
  await sheet.getByRole('button', { name: 'Record 1 · 1 new page', exact: true }).waitFor();
  await press(sameCliff);
  await sheet.getByRole('button', { name: 'Record 2 · 1 new page', exact: true }).waitFor();
  await press(ridge);
  const recordPages = sheet.getByRole('button', { name: 'Record 3 · 2 new pages', exact: true });
  await recordPages.waitFor();
  const tonight = await control({ method: 'agent_view', actor, name: 'knowledge_proposed', args: { wiki_id, tonight: true } });
  assert.equal(tonight.new_page_count, 2);
  assert.ok((await recordPages.textContent()).endsWith(newPageSuffix(tonight.new_page_count)));
  await page.screenshot({ path: join(out, engine + '-filing-new-pages.png'), animations: 'disabled' });
  const [recordedPages] = await Promise.all([receipt('knowledge.record_proposed'), press(recordPages)]);
  assert.equal(recordedPages.result.created_page_ids.length, 2);
  const filedPages = page.locator('.kept-dossier-toast').filter({ hasText: 'Filed 3 facts from' });
  await Promise.all([receipt('knowledge.record_undo'), press(filedPages.getByRole('button', { name: 'Undo', exact: true }))]);
  assert.equal(await count(), before);

  await open({ id: home });
  await press(page.getByRole('tab', { name: /^Knowledge/ }));
  await press(page.getByRole('button', { name: 'Field wiki', exact: true }));
  await press(page.getByRole('button', { name: `✦ Proposed · ${before}`, exact: true }));
  const groupHeading = page.locator('.wiki-proposal-queue').getByRole('heading', { name: /· 3 · 2 new pages$/ });
  const group = page.locator('.wiki-proposal-list').getByRole('heading', { name: /filing-named/ });
  // The newest facts fit the first Proposed page, and the group matches the filing selection and Tonight count.
  await groupHeading.waitFor();
  assert.equal(await group.count(), 1);
  assert.ok((await group.textContent()).endsWith(newPageSuffix(tonight.new_page_count)));
  await page.locator('.wiki-proposal-list').getByText('New page · Cliff trail › Observations', { exact: true }).waitFor();
  await page.locator('.wiki-proposal-list').getByText('New page · Ridge trail › Observations', { exact: true }).waitFor();
  await page.screenshot({ path: join(out, engine + '-proposed-new-pages.png'), animations: 'disabled' });
  await open(noWiki);
  await menuChoice(noWiki, 'File to wiki…');
  await sheet.getByText('No wiki in this outcome yet.', { exact: true }).waitFor();
  assert.equal(await sheet.getByRole('button', { name: /^Ask / }).count(), 0);
  console.log(`${engine}: lazy filing, Record recovery after Close and topic switches, Undo, Live and Off, keeper Ask, and long list passed`);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
