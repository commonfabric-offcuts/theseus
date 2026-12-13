import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const topics = [
    { id: 'filing-live', title: 'Live field notes', mode: 'live', facts: [['The gauge was steady.', true], ['The trail was wet.', false]] },
    { id: 'filing-off', title: 'Private reading mode', mode: 'off', facts: [['The cairn was rebuilt.', false]] },
    { id: 'filing-empty', title: 'Empty filing queue', mode: 'off', facts: [] },
  ];
  const home = 'filing-wiki';
  const opened = await control({ method: 'navigation_topics', topics: [...topics, { id: home, title: 'Field wiki' }] });
  for (const [i, item] of topics.entries()) item.root = opened[i].result.message_id;
  const { wiki_id } = await control({ method: 'wiki_filing_1024', home, topics });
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
  assert.equal(before, 3);
  await open(topics[0]);
  assert.equal(reads.some(wikiRead), false, 'opening the topic reads no filing data');
  assert.equal(modules.some(path => path.endsWith('/wiki-filing.mjs')), false, 'the filing sheet is lazy');
  await menuChoice(topics[0], 'File to wiki…');
  await sheet.getByText(/2 facts for 1 page · 1 without a page/).waitFor();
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
  await page.screenshot({ path: join(out, engine + '-filing.png') });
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

  const [marked] = await Promise.all([receipt('stack.aside'), menuChoice(topics[0], 'Mark done')]);
  assert.ok(marked.result.wiki_offer, JSON.stringify(marked.result));
  const offer = page.getByRole('button', { name: 'File to wiki (2)', exact: true });
  await offer.waitFor();
  if (phone) {
    const message = page.locator('.wiki-filing-done-notice .dossier-notice-line');
    const line = await message.boundingBox(), action = await offer.boundingBox();
    assert.ok(line.y + line.height <= action.y, 'the Mark done text has its own row above the actions');
  }
  await page.screenshot({ path: join(out, engine + '-mark-done.png') });
  await press(offer);
  await sheet.getByText(/2 facts for 1 page · 1 without a page/).waitFor();
  await press(sheet.getByRole('button', { name: 'Close', exact: true }));

  await open(topics[1]);
  await menuChoice(topics[1], 'File to wiki…');
  await sheet.getByText(/1 fact for 0 pages · 1 without a page/).waitFor();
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
  await sheet.getByText('Nothing new to file', { exact: true }).waitFor();
  assert.equal(await sheet.getByRole('checkbox').count(), 0);
  assert.equal(await count(), before);
  console.log(`${engine}: lazy filing, selective Record and Undo twice, Live offer, Off and empty states passed`);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
